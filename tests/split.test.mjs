import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import {
	allocate, balances, checkpoints, expenseShares, parseAmount, settle, settledBy, splitLabel, validateExpense,
	validatePayment,
} from '../split.js';
import { tripWorkbook } from '../xlsx.js';

const trip = () => ({
	id: 't1',
	name: 'Công tác Tokyo',
	baseCurrency: 'VND',
	members: [{ id: 'a', name: 'An' }, { id: 'b', name: 'Bình' }, { id: 'c', name: 'Chi' }, { id: 'd', name: 'Dũng "D"' }],
	expenses: [],
	rates: {},
});

test('allocate keeps the exact total', () => {
	assert.deepEqual(allocate(100000, [1, 1, 1], 0), [33334, 33333, 33333]);
	assert.deepEqual(allocate(10, [1, 1, 1], 2), [3.34, 3.33, 3.33]);
	assert.deepEqual(allocate(0, [1, 1], 0), [0, 0]);
});

test('parseAmount reads Vietnamese and English styles', () => {
	assert.equal(parseAmount('1.200.000', 0), 1200000);
	assert.equal(parseAmount('1,200,000', 0), 1200000);
	assert.equal(parseAmount('1.500', 0), 1500);
	assert.equal(parseAmount('12,5', 2), 12.5);
	assert.equal(parseAmount('12.50', 2), 12.5);
	assert.equal(parseAmount('1.234,56', 2), 1234.56);
	assert.equal(parseAmount('1,234.56', 2), 1234.56);
	assert.equal(parseAmount('1 200 000', 0), 1200000);
	assert.ok(Number.isNaN(parseAmount('abc', 0)));
	assert.ok(Number.isNaN(parseAmount('', 0)));
});

test('equal split among a subset of members', () => {
	const t = trip();
	const e = { amount: 900000, currency: 'VND', rate: 1, payer: 'a', mode: 'equal', participants: ['a', 'b', 'c'] };
	const s = expenseShares(e, t);
	assert.deepEqual([...s], [['a', 300000], ['b', 300000], ['c', 300000]]);
	assert.equal(splitLabel(e, t), 'Chia đều 3/4 người');
});

test('foreign currency converts with rate and keeps total', () => {
	const t = trip();
	const e = { amount: 10, currency: 'USD', rate: 25400, payer: 'b', mode: 'equal', participants: ['a', 'b', 'c'] };
	const s = expenseShares(e, t);
	assert.equal([...s.values()].reduce((a, b) => a + b, 0), 254000);
	assert.deepEqual([...s.values()], [84667, 84667, 84666]);
});

test('exact split is proportional in base currency', () => {
	const t = trip();
	const e = { amount: 30, currency: 'USD', rate: 25000, payer: 'a', mode: 'exact', exact: { a: 10, d: 20 } };
	assert.equal(validateExpense({ ...e, desc: 'x', date: '2026-12-01' }, t), null);
	assert.deepEqual([...expenseShares(e, t)], [['a', 250000], ['d', 500000]]);
	assert.match(validateExpense({ ...e, desc: 'x', date: '2026-12-01', exact: { a: 10 } }, t), /Tổng chia riêng/);
});

test('balances and settlement', () => {
	const t = trip();
	t.expenses = [
		{ id: '1', date: '2026-12-01', desc: 'Taxi', amount: 400000, currency: 'VND', rate: 1, payer: 'a', mode: 'equal', participants: ['a', 'b', 'c', 'd'] },
		{ id: '2', date: '2026-12-01', desc: 'Ăn tối', amount: 900000, currency: 'VND', rate: 1, payer: 'b', mode: 'equal', participants: ['a', 'b', 'c'] },
		{ id: '3', date: '2026-12-02', desc: 'Quà', amount: 30, currency: 'USD', rate: 25000, payer: 'd', mode: 'exact', exact: { a: 10, d: 20 }, note: 'Quà cho đối tác, công ty hoàn lại sau khi nộp hóa đơn đỏ <VAT> & biên nhận' },
	];
	const bal = balances(t);
	assert.equal(bal.reduce((a, b) => a + b.net, 0), 0);
	const byId = Object.fromEntries(bal.map((b) => [b.id, b]));
	assert.equal(byId.a.owed, 100000 + 300000 + 250000);
	assert.equal(byId.d.paid, 750000);
	const tr = settle(bal, 0);
	const after = Object.fromEntries(bal.map((b) => [b.id, b.net]));
	for (const x of tr) {
		after[x.from] += x.amount;
		after[x.to] -= x.amount;
	}
	assert.ok(Object.values(after).every((v) => v === 0));
	assert.ok(tr.length <= 3);

	// file Excel mẫu để mở thử
	const out = process.env.XLSX_OUT;
	const bytes = tripWorkbook(t);
	assert.equal(bytes[0], 0x50);
	if (out) writeFileSync(out, bytes);
});

test('three-decimal currencies (KWD) parse and split exactly', () => {
	assert.equal(parseAmount('1.500', 3), 1.5);
	assert.equal(parseAmount('12,345', 3), 12.345);
	const t = { ...trip(), baseCurrency: 'KWD' };
	const e = { amount: 10, currency: 'KWD', rate: 1, payer: 'a', mode: 'equal', participants: ['a', 'b', 'c'] };
	assert.deepEqual([...expenseShares(e, t).values()], [3.334, 3.333, 3.333]);
	t.expenses = [{ ...e, id: 'k', date: '2026-12-05', desc: 'Taxi' }];
	assert.equal(tripWorkbook(t)[0], 0x50);
});

test('payments reduce debts and create a checkpoint when everyone is even', () => {
	const t = trip();
	const ex = (id, at, amount, payer) => ({
		id, createdAt: at, date: '2026-12-01', desc: id, amount, currency: 'VND', rate: 1, payer, mode: 'equal', participants: ['a', 'b', 'c', 'd'],
	});
	t.expenses = [ex('e1', 100, 400000, 'a'), ex('e2', 200, 800000, 'b')];
	// a: +100k, b: +500k, c: -300k, d: -300k
	const tr = settle(balances(t), 0);
	t.payments = [{ id: 'p1', from: tr[0].from, to: tr[0].to, amount: tr[0].amount, date: '2026-12-02', createdAt: 300 }];
	assert.equal(checkpoints(t).length, 0, 'partial payment is not a checkpoint');
	const left = settle(balances(t), 0);
	t.payments.push(...left.map((x, i) => ({ id: `q${i}`, ...x, date: '2026-12-03', createdAt: 400 })));
	assert.ok(balances(t).every((b) => b.net === 0));
	const marks = checkpoints(t);
	assert.deepEqual(marks, [{ at: 400, date: '2026-12-03' }]);
	assert.equal(settledBy(t.expenses[0], marks)?.date, '2026-12-03');
	// chi tiếp sau khi chốt sổ: chưa thanh toán, số dư tính tiếp
	t.expenses.push(ex('e3', 500, 200000, 'c'));
	assert.equal(settledBy(t.expenses[2], checkpoints(t)), null);
	assert.equal(balances(t).find((b) => b.id === 'c').net, 150000);
	assert.match(validatePayment({ from: 'a', to: 'a', amount: 1, date: 'x' }, t), /khác nhau/);

	const out = process.env.XLSX_PAY_OUT;
	const bytes = tripWorkbook(t);
	assert.equal(bytes[0], 0x50);
	if (out) writeFileSync(out, bytes);
});

test('validation catches missing participants', () => {
	const t = trip();
	const e = { desc: 'x', date: '2026-12-01', amount: 1, currency: 'VND', rate: 1, payer: 'a', mode: 'equal', participants: [] };
	assert.match(validateExpense(e, t), /ít nhất một người/);
});
