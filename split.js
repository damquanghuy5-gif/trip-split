// Logic thuần (không đụng DOM): làm tròn tiền, chia khoản chi, số dư, gợi ý chuyển tiền.
// Dùng chung cho app (trình duyệt) và test (node).

const decimalsCache = new Map();

/** Số chữ số thập phân của loại tiền (VND/JPY/KRW = 0, USD/EUR = 2...). */
export function currencyDecimals(code) {
	if (decimalsCache.has(code)) return decimalsCache.get(code);
	let d = 2;
	try {
		d = new Intl.NumberFormat('en', { style: 'currency', currency: code })
			.resolvedOptions().maximumFractionDigits;
	} catch {
		d = 2;
	}
	decimalsCache.set(code, d);
	return d;
}

export function roundTo(x, decimals) {
	const f = 10 ** decimals;
	return Math.round((x + Number.EPSILON * Math.sign(x)) * f) / f;
}

/**
 * Chia `total` theo tỉ lệ `weights`, làm tròn tới `decimals` chữ số mà tổng vẫn đúng bằng total
 * (phần lẻ dồn cho người có phần dư lớn nhất, hòa thì người đứng trước).
 */
export function allocate(total, weights, decimals) {
	const f = 10 ** decimals;
	const units = Math.round(total * f);
	const sumW = weights.reduce((a, b) => a + b, 0);
	if (weights.length === 0 || sumW <= 0) return weights.map(() => 0);
	const raw = weights.map((w) => (units * w) / sumW);
	const floors = raw.map((r) => Math.floor(r + 1e-9));
	let left = units - floors.reduce((a, b) => a + b, 0);
	const order = raw
		.map((r, i) => ({ i, frac: r - floors[i] }))
		.sort((a, b) => b.frac - a.frac || a.i - b.i);
	for (let k = 0; left > 0 && k < order.length; k++, left--) floors[order[k].i] += 1;
	return floors.map((u) => u / f);
}

/**
 * Đọc số người dùng gõ: "1.200.000", "1,200,000", "12,5", "12.50", "1 200 000".
 * Chỉ có một dấu chấm/phẩy, theo sau đúng 3 chữ số: tiền không có số lẻ (VND) thì coi là phân cách
 * hàng nghìn, còn lại coi là dấu thập phân.
 */
export function parseAmount(text, decimals = 2) {
	if (text == null) return NaN;
	let s = String(text).trim().replace(/[\s _']/g, '');
	if (s === '') return NaN;
	if (!/^[0-9.,]+$/.test(s)) return NaN;
	const dots = (s.match(/\./g) || []).length;
	const commas = (s.match(/,/g) || []).length;
	if (dots > 0 && commas > 0) {
		const decSep = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ',';
		const groupSep = decSep === '.' ? ',' : '.';
		s = s.split(groupSep).join('').replace(decSep, '.');
	} else if (dots + commas > 1) {
		s = s.replace(/[.,]/g, '');
	} else if (dots + commas === 1) {
		const sep = dots ? '.' : ',';
		const after = s.length - s.indexOf(sep) - 1;
		if (after === 3 && decimals === 0) s = s.replace(sep, '');
		else s = s.replace(sep, '.');
	}
	const n = Number(s);
	return Number.isFinite(n) ? n : NaN;
}

/** Số tiền khoản chi quy về tiền gốc của chuyến đi. */
export function baseTotal(expense, baseCurrency) {
	const rate = expense.currency === baseCurrency ? 1 : expense.rate;
	return roundTo(expense.amount * rate, currencyDecimals(baseCurrency));
}

/** Trả về lỗi (chuỗi tiếng Việt) hoặc null nếu khoản chi hợp lệ. */
export function validateExpense(expense, trip) {
	if (!expense.desc || !expense.desc.trim()) return 'Nhập tên khoản chi.';
	if (!(expense.amount > 0)) return 'Số tiền phải lớn hơn 0.';
	if (expense.currency !== trip.baseCurrency && !(expense.rate > 0)) return 'Nhập tỉ giá quy đổi.';
	if (!trip.members.some((m) => m.id === expense.payer)) return 'Chọn người trả.';
	if (!expense.date) return 'Chọn ngày.';
	if (expense.mode === 'exact') {
		const dec = currencyDecimals(expense.currency);
		const values = trip.members.map((m) => Number(expense.exact?.[m.id]) || 0);
		if (values.some((v) => v < 0)) return 'Số tiền từng người không được âm.';
		const sum = roundTo(values.reduce((a, b) => a + b, 0), dec);
		if (sum <= 0) return 'Nhập số tiền cho ít nhất một người.';
		if (Math.abs(sum - roundTo(expense.amount, dec)) > 0.5 / 10 ** dec) {
			return 'Tổng chia riêng phải bằng số tiền khoản chi.';
		}
	} else {
		const ids = new Set(trip.members.map((m) => m.id));
		if (!(expense.participants || []).some((id) => ids.has(id))) return 'Chọn ít nhất một người cùng chia.';
	}
	return null;
}

/**
 * Phần mỗi người phải chịu, tính bằng tiền gốc (đã làm tròn, tổng = baseTotal).
 * Trả về Map memberId -> số tiền; người không tham gia không có trong Map.
 */
export function expenseShares(expense, trip) {
	const dec = currencyDecimals(trip.baseCurrency);
	const total = baseTotal(expense, trip.baseCurrency);
	let ids;
	let weights;
	if (expense.mode === 'exact') {
		ids = trip.members.map((m) => m.id).filter((id) => (Number(expense.exact?.[id]) || 0) > 0);
		weights = ids.map((id) => Number(expense.exact[id]));
	} else {
		const memberIds = trip.members.map((m) => m.id);
		ids = memberIds.filter((id) => (expense.participants || []).includes(id));
		weights = ids.map(() => 1);
	}
	const parts = allocate(total, weights, dec);
	return new Map(ids.map((id, i) => [id, parts[i]]));
}

/** Mô tả ngắn cách chia: "Chia đều 4 người", "Chia đều 3/4 người", "Chia riêng". */
export function splitLabel(expense, trip) {
	if (expense.mode === 'exact') return 'Chia riêng';
	const n = trip.members.filter((m) => (expense.participants || []).includes(m.id)).length;
	const all = trip.members.length;
	return n === all ? `Chia đều ${n} người` : `Chia đều ${n}/${all} người`;
}

/**
 * Từng người: đã trả (khoản chi) / phải chịu / đã chuyển / đã nhận / còn lại (tiền gốc).
 * Khoản chuyển tiền (trip.payments: {from, to, amount}) không tính vào "phải chịu" hay "đã trả":
 * người chuyển còn nợ ít đi, người nhận được nhận ít đi.
 * net > 0: được nhận thêm; net < 0: còn phải trả.
 */
export function balances(trip, upTo = Infinity) {
	const dec = currencyDecimals(trip.baseCurrency);
	const rows = new Map(trip.members.map((m) => [m.id, {
		id: m.id, name: m.name, paid: 0, owed: 0, sent: 0, received: 0, net: 0,
	}]));
	for (const e of trip.expenses) {
		if ((e.createdAt ?? 0) > upTo) continue;
		const payer = rows.get(e.payer);
		if (payer) payer.paid += baseTotal(e, trip.baseCurrency);
		for (const [id, part] of expenseShares(e, trip)) {
			const r = rows.get(id);
			if (r) r.owed += part;
		}
	}
	for (const p of trip.payments || []) {
		if ((p.createdAt ?? 0) > upTo) continue;
		const from = rows.get(p.from);
		const to = rows.get(p.to);
		if (from) from.sent += p.amount;
		if (to) to.received += p.amount;
	}
	for (const r of rows.values()) {
		r.paid = roundTo(r.paid, dec);
		r.owed = roundTo(r.owed, dec);
		r.sent = roundTo(r.sent, dec);
		r.received = roundTo(r.received, dec);
		r.net = roundTo(r.paid - r.owed + r.sent - r.received, dec);
	}
	return [...rows.values()];
}

/** Lỗi (chuỗi) hoặc null nếu khoản chuyển tiền hợp lệ. */
export function validatePayment(p, trip) {
	const ids = new Set(trip.members.map((m) => m.id));
	if (!ids.has(p.from) || !ids.has(p.to)) return 'Chọn người chuyển và người nhận.';
	if (p.from === p.to) return 'Người chuyển và người nhận phải khác nhau.';
	if (!(p.amount > 0)) return 'Số tiền phải lớn hơn 0.';
	if (!p.date) return 'Chọn ngày.';
	return null;
}

/**
 * Các mốc "chốt sổ": thời điểm (createdAt) của khoản chuyển tiền mà sau nó mọi người đều hết nợ.
 * Tính lại từ dữ liệu mỗi lần, nên sửa / xóa khoản chi hay chuyển tiền thì mốc tự đúng theo.
 * Trả về [{ at, date }] theo thứ tự thời gian (date = ngày của khoản chuyển cuối cùng trong lần đó).
 */
export function checkpoints(trip) {
	const dec = currencyDecimals(trip.baseCurrency);
	const half = 0.5 / 10 ** dec;
	const payments = [...(trip.payments || [])].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
	const out = [];
	let last = -Infinity;
	for (const p of payments) {
		const at = p.createdAt ?? 0;
		if (at <= last) continue;
		// nhiều khoản ghi cùng lúc ("Đã thanh toán hết") có cùng createdAt: xét sau khoản cuối của nhóm
		const bal = balances(trip, at);
		const hasExpenses = trip.expenses.some((e) => (e.createdAt ?? 0) <= at && (e.createdAt ?? 0) > last);
		if (hasExpenses && bal.every((b) => Math.abs(b.net) < half)) {
			out.push({ at, date: p.date });
			last = at;
		}
	}
	return out;
}

/** Mốc chốt sổ đã bao gồm khoản chi này (khoản chi ghi trước mốc), hoặc null nếu chưa thanh toán. */
export function settledBy(expense, marks) {
	return marks.find((m) => (expense.createdAt ?? 0) <= m.at) ?? null;
}

/** Gợi ý ít lượt chuyển tiền: người nợ nhiều nhất trả cho người được nhận nhiều nhất. */
export function settle(rows, decimals) {
	const f = 10 ** decimals;
	const debtors = rows.filter((r) => r.net < 0).map((r) => ({ id: r.id, u: Math.round(-r.net * f) }));
	const creditors = rows.filter((r) => r.net > 0).map((r) => ({ id: r.id, u: Math.round(r.net * f) }));
	const out = [];
	while (debtors.length && creditors.length) {
		debtors.sort((a, b) => b.u - a.u);
		creditors.sort((a, b) => b.u - a.u);
		const d = debtors[0];
		const c = creditors[0];
		const u = Math.min(d.u, c.u);
		if (u > 0) out.push({ from: d.id, to: c.id, amount: u / f });
		d.u -= u;
		c.u -= u;
		if (d.u <= 0) debtors.shift();
		if (c.u <= 0) creditors.shift();
	}
	return out;
}

/** Khoản chi sắp theo ngày, cùng ngày thì theo thứ tự nhập. */
export function sortedExpenses(trip) {
	return trip.expenses
		.map((e, i) => ({ e, i }))
		.sort((a, b) => (a.e.date < b.e.date ? -1 : a.e.date > b.e.date ? 1 : a.i - b.i))
		.map((x) => x.e);
}
