import {
	allocate, balances, baseTotal, checkpoints, currencyDecimals, parseAmount, roundTo, settle, settledBy, splitLabel,
	validateExpense, validatePayment,
} from './split.js';
import { tripWorkbook } from './xlsx.js';

const KEY = 'tripsplit.v1';
const CURRENCY_GROUPS = [
	['Đông Nam Á', ['VND', 'THB', 'SGD', 'MYR', 'IDR', 'PHP', 'LAK', 'KHR', 'MMK', 'BND']],
	['Đông Á', ['JPY', 'KRW', 'CNY', 'HKD', 'TWD', 'MOP', 'MNT']],
	['Nam Á', ['INR', 'NPR', 'BDT', 'LKR', 'PKR', 'MVR']],
	['Trung Đông', ['AED', 'SAR', 'QAR', 'KWD', 'BHD', 'OMR', 'JOD', 'ILS', 'TRY', 'EGP', 'IQD', 'LBP']],
	['Trung Á & Kavkaz', ['KZT', 'UZS', 'GEL', 'AZN']],
	['Khác', ['USD', 'EUR', 'GBP', 'CHF', 'AUD', 'NZD', 'CAD']],
];
const BUILT_IN = new Set(CURRENCY_GROUPS.flatMap(([, list]) => list));
const CUSTOM = '__custom';
let currencyNames = null;
try {
	currencyNames = new Intl.DisplayNames(['vi'], { type: 'currency' });
} catch { /* trình duyệt cũ: chỉ hiện mã */ }

const app = document.getElementById('app');
let db = loadDb();
let draft = null; // dữ liệu form đang sửa (chuyến đi hoặc khoản chi)
let draftKey = '';

// ---------- dữ liệu ----------

function loadDb() {
	try {
		const d = JSON.parse(localStorage.getItem(KEY));
		if (d && Array.isArray(d.trips)) return d;
	} catch { /* hỏng thì làm mới */ }
	return { version: 1, trips: [] };
}

function saveDb() {
	localStorage.setItem(KEY, JSON.stringify(db));
}

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const findTrip = (id) => db.trips.find((t) => t.id === id);

function todayIso() {
	const d = new Date();
	d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
	return d.toISOString().slice(0, 10);
}

// ---------- định dạng ----------

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
	'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

function num(n, cur) {
	const d = currencyDecimals(cur);
	const min = d && !Number.isInteger(roundTo(n, d)) ? d : 0;
	return new Intl.NumberFormat('vi-VN', { minimumFractionDigits: min, maximumFractionDigits: d }).format(n);
}
const money = (n, cur) => `${num(n, cur)} ${cur}`;

/** Số đưa vào ô nhập: tiền có số lẻ luôn hiện đủ (12,50) để không nhầm "1.500" là 1,5. */
function inputNum(n, cur) {
	const d = currencyDecimals(cur);
	return new Intl.NumberFormat('vi-VN', { minimumFractionDigits: d, maximumFractionDigits: d }).format(n);
}
const rateText = (r) => String(r).replace('.', ',');

const shortDate = (iso) => iso.split('-').slice(1).reverse().join('/');

function dateLabel(iso) {
	const [y, m, d] = iso.split('-').map(Number);
	const wd = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'][new Date(y, m - 1, d).getDay()];
	return `${wd}, ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
}

function currencyLabel(code) {
	let name = '';
	try {
		name = currencyNames?.of(code) ?? '';
	} catch { /* mã lạ */ }
	return name && name !== code ? `${code} · ${name}` : code;
}

/** Danh sách chọn tiền: nhóm "Hay dùng" (tiền của chuyến đi) lên đầu, rồi theo vùng, tiền tự thêm, và "Khác…". */
function currencyOptions(selected, recent = []) {
	const opt = (c) => `<option value="${c}"${c === selected ? ' selected' : ''}>${esc(currencyLabel(c))}</option>`;
	const top = [...new Set([selected, ...recent])].filter(Boolean);
	const shown = new Set(top);
	let html = `<optgroup label="Hay dùng">${top.map(opt).join('')}</optgroup>`;
	for (const [label, list] of CURRENCY_GROUPS) {
		const rest = list.filter((c) => !shown.has(c));
		if (rest.length) html += `<optgroup label="${label}">${rest.map(opt).join('')}</optgroup>`;
	}
	const custom = (db.customCurrencies || []).filter((c) => !shown.has(c) && !BUILT_IN.has(c));
	if (custom.length) html += `<optgroup label="Tự thêm">${custom.map(opt).join('')}</optgroup>`;
	return `${html}<option value="${CUSTOM}">＋ Khác… (tự nhập mã tiền)</option>`;
}

/** Hỏi mã tiền tự nhập (3 chữ cái theo chuẩn ISO). Trả về mã hoặc null nếu hủy / sai. */
function askCustomCurrency() {
	const raw = prompt('Nhập mã tiền 3 chữ cái (VD: ZAR, BRL, RUB).\nTra mã: tìm "mã tiền tệ ISO <tên nước>".');
	if (raw == null) return null;
	const code = raw.trim().toUpperCase();
	if (!/^[A-Z]{3}$/.test(code)) {
		toast('Mã tiền phải gồm đúng 3 chữ cái.');
		return null;
	}
	const known = Intl.supportedValuesOf?.('currency');
	if (known && !known.includes(code) && !confirm(`Không thấy mã ${code} trong danh sách tiền tệ chuẩn. Vẫn dùng?`)) return null;
	if (!BUILT_IN.has(code)) {
		db.customCurrencies = [...new Set([...(db.customCurrencies || []), code])];
		saveDb();
	}
	toast(`Đã thêm ${currencyLabel(code)}.`);
	return code;
}

// ---------- điều hướng ----------

function go(hash) {
	const depth = (history.state?.depth ?? 0) + 1;
	history.pushState({ depth }, '', hash);
	render();
}

function replace(hash) {
	history.replaceState({ depth: history.state?.depth ?? 0 }, '', hash);
	render();
}

function back(parent) {
	if ((history.state?.depth ?? 0) > 0) history.back();
	else replace(parent);
}

window.addEventListener('popstate', render);
window.addEventListener('hashchange', render);

function route() {
	const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
	return parts;
}

// true khi vừa chuyển sang màn mới; false khi chỉ vẽ lại màn đang xem (bấm chia đều/riêng, chọn người...)
let freshScreen = true;
let lastHash = null;

function render() {
	freshScreen = location.hash !== lastHash;
	lastHash = location.hash;
	const y = window.scrollY;
	renderRoute();
	// vẽ lại cùng màn thì giữ nguyên vị trí cuộn, sang màn khác thì về đầu trang
	window.scrollTo(0, freshScreen ? 0 : y);
}

function renderRoute() {
	const p = route();
	if (p[0] === 'new') return renderTripForm(null);
	if (p[0] === 'trip' && findTrip(p[1])) {
		const trip = findTrip(p[1]);
		if (p[2] === 'edit') return renderTripForm(trip);
		if (p[2] === 'e') return renderExpenseForm(trip, p[3] === 'new' ? null : p[3]);
		if (p[2] === 'p') return renderPaymentForm(trip, p[3] === 'new' ? null : p[3]);
		return renderTrip(trip, p[2] === 'balance' ? 'balance' : 'list');
	}
	return renderHome();
}

// ---------- màn hình: danh sách chuyến đi ----------

function renderHome() {
	draft = null;
	const trips = [...db.trips].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
	const cards = trips.map((t) => {
		const total = t.expenses.reduce((a, e) => a + baseTotal(e, t.baseCurrency), 0);
		const dates = t.expenses.map((e) => e.date).sort();
		const range = dates.length
			? `${dateLabel(dates[0]).slice(4)}${dates.length > 1 && dates.at(-1) !== dates[0] ? ` – ${dateLabel(dates.at(-1)).slice(4)}` : ''}`
			: 'Chưa có khoản chi';
		return `<button class="card trip-card" data-go="#/trip/${t.id}">
			<span class="grow"><b>${esc(t.name)}</b><small>${t.members.length} người · ${esc(range)}</small></span>
			<span class="right"><b>${money(total, t.baseCurrency)}</b><small>${t.expenses.length} khoản</small></span>
		</button>`;
	}).join('');
	app.innerHTML = `
		<header class="bar"><h1>Chia tiền chuyến đi</h1></header>
		<section class="page">
			${cards || '<p class="empty">Chưa có chuyến đi nào.<br>Tạo chuyến đi, thêm người đi cùng rồi ghi từng khoản chi.</p>'}
			<details class="card backup">
				<summary>Sao lưu / chuyển sang máy khác</summary>
				<p class="hint">Dữ liệu chỉ nằm trong trình duyệt của máy này. Tải bản sao lưu để giữ an toàn hoặc mở trên máy khác.</p>
				<div class="row">
					<button class="btn" data-act="backup">Tải bản sao lưu</button>
					<label class="btn">Khôi phục từ file<input type="file" accept=".json,application/json" data-act="restore" hidden></label>
				</div>
			</details>
			<p class="version" id="version"></p>
		</section>
		<button class="fab" data-go="#/new">+ Chuyến đi mới</button>`;
	showVersion();
}

// ---------- màn hình: tạo / sửa chuyến đi ----------

function renderTripForm(trip) {
	const key = `trip:${trip?.id ?? 'new'}`;
	if (draftKey !== key || !draft) {
		draftKey = key;
		draft = trip
			? { name: trip.name, baseCurrency: trip.baseCurrency, members: trip.members.map((m) => ({ ...m })) }
			: { name: '', baseCurrency: 'VND', members: [{ id: newId(), name: '' }, { id: newId(), name: '' }] };
	}
	const used = new Set(trip ? trip.expenses.flatMap((e) => [e.payer, ...(e.participants || []),
		...Object.keys(e.exact || {})]) : []);
	const lockCurrency = trip && trip.expenses.length > 0;
	const rows = draft.members.map((m, i) => `
		<div class="member-row">
			<input type="text" value="${esc(m.name)}" placeholder="Tên người ${i + 1}" data-field="member" data-i="${i}" maxlength="30" autocomplete="off">
			<button class="icon-btn" data-act="del-member" data-i="${i}" ${used.has(m.id) || draft.members.length <= 1 ? 'disabled' : ''}
				aria-label="Bỏ người này" title="${used.has(m.id) ? 'Người này đã có trong khoản chi' : 'Bỏ'}">✕</button>
		</div>`).join('');
	app.innerHTML = `
		<header class="bar"><button class="icon-btn" data-act="back" data-parent="${trip ? `#/trip/${trip.id}` : '#/'}" aria-label="Quay lại">←</button>
			<h1>${trip ? 'Sửa chuyến đi' : 'Chuyến đi mới'}</h1></header>
		<section class="page form">
			<label class="field">Tên chuyến đi
				<input type="text" value="${esc(draft.name)}" placeholder="VD: Công tác Tokyo 12/2026" data-field="name" maxlength="60"></label>
			<label class="field">Tiền quy đổi chung
				<select data-field="baseCurrency" ${lockCurrency ? 'disabled' : ''}>${currencyOptions(draft.baseCurrency)}</select>
				<small class="hint">${lockCurrency ? 'Không đổi được khi đã có khoản chi.' : 'Mọi khoản chi được quy về tiền này để chia và xuất Excel.'}</small></label>
			<div class="field">Người đi cùng
				${rows}
				<button class="btn ghost" data-act="add-member">+ Thêm người</button>
				${used.size ? '<small class="hint">Người đã có trong khoản chi thì không bỏ được.</small>' : ''}
			</div>
			<p class="error" id="err"></p>
			<button class="btn primary big" data-act="save-trip" data-id="${trip?.id ?? ''}">${trip ? 'Lưu' : 'Tạo chuyến đi'}</button>
			${trip ? '<button class="btn danger" data-act="del-trip" data-id="' + trip.id + '">Xóa chuyến đi</button>' : ''}
		</section>`;
	if (!trip && freshScreen) app.querySelector('[data-field="name"]').focus();
}

function saveTrip(id) {
	const err = app.querySelector('#err');
	const name = draft.name.trim();
	const members = draft.members.map((m) => ({ id: m.id, name: m.name.trim() })).filter((m) => m.name);
	const trip = id ? findTrip(id) : null;
	const usedIds = new Set(trip ? trip.expenses.flatMap((e) => [e.payer, ...(e.participants || []),
		...Object.keys(e.exact || {})]) : []);
	const missing = trip?.members.find((m) => usedIds.has(m.id) && !members.some((x) => x.id === m.id));
	if (!name) return void (err.textContent = 'Nhập tên chuyến đi.');
	if (!members.length) return void (err.textContent = 'Thêm ít nhất một người.');
	if (missing) return void (err.textContent = `Không xóa được tên của ${missing.name} vì đã có trong khoản chi.`);
	const names = members.map((m) => m.name.toLowerCase());
	if (new Set(names).size !== names.length) return void (err.textContent = 'Có hai người trùng tên.');
	if (trip) {
		trip.name = name;
		trip.members = members;
		if (!trip.expenses.length) trip.baseCurrency = draft.baseCurrency;
		saveDb();
		draft = null;
		back(`#/trip/${trip.id}`);
	} else {
		const t = {
			id: newId(), name, baseCurrency: draft.baseCurrency, members, expenses: [], rates: {}, createdAt: Date.now(),
		};
		db.trips.push(t);
		saveDb();
		draft = null;
		replace(`#/trip/${t.id}`);
	}
}

// ---------- màn hình: chuyến đi ----------

function renderTrip(trip, tab) {
	draft = null;
	const base = trip.baseCurrency;
	const total = trip.expenses.reduce((a, e) => a + baseTotal(e, base), 0);
	const nameOf = new Map(trip.members.map((m) => [m.id, m.name]));
	let body = '';
	if (tab === 'list') {
		const marks = checkpoints(trip);
		// khoản chi và khoản chuyển tiền xếp chung theo ngày (mới nhất trên cùng), cùng ngày thì cái nhập sau lên trước
		const items = [
			...trip.expenses.map((e, i) => ({ date: e.date, order: e.createdAt ?? i, e })),
			...(trip.payments || []).map((p) => ({ date: p.date, order: p.createdAt ?? 0, p })),
		].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.order - a.order));
		const shownMarks = new Set();
		let lastDate = '';
		for (const it of items) {
			if (it.date !== lastDate) {
				lastDate = it.date;
				const dayTotal = trip.expenses.filter((x) => x.date === it.date).reduce((a, x) => a + baseTotal(x, base), 0);
				body += `<h3 class="day"><span>${dateLabel(it.date)}</span><span>${dayTotal ? money(dayTotal, base) : ''}</span></h3>`;
			}
			if (it.p) {
				const p = it.p;
				body += `<button class="card item payment" data-go="#/trip/${trip.id}/p/${p.id}">
					<span class="grow"><b>💸 ${esc(nameOf.get(p.from) ?? '?')} → ${esc(nameOf.get(p.to) ?? '?')}</b>
						<small>Chuyển tiền thanh toán</small>
						${p.note ? `<small class="note">📝 ${esc(p.note)}</small>` : ''}</span>
					<span class="right"><b>${money(p.amount, base)}</b></span>
				</button>`;
				continue;
			}
			const e = it.e;
			const mark = settledBy(e, marks);
			if (mark && !shownMarks.has(mark.at)) {
				shownMarks.add(mark.at);
				// khoản chi ghi bù sau khi chốt sổ (ngày cũ) vẫn có thể nằm dưới vạch nhưng không mờ: chỉ khoản mờ là đã thanh toán
			body += `<div class="settled-line"><span>✓ Chốt sổ ${shortDate(mark.date)} · khoản mờ = đã thanh toán</span></div>`;
			}
			const special = e.mode === 'exact' || (e.participants || []).length !== trip.members.length;
			body += `<button class="card item${mark ? ' settled' : ''}" data-go="#/trip/${trip.id}/e/${e.id}">
				<span class="grow"><b>${esc(e.desc)}</b>
					<small>${esc(nameOf.get(e.payer) ?? '?')} trả · <span class="${special ? 'tag' : ''}">${splitLabel(e, trip)}</span>${mark ? ` · <span class="done">✓ Đã TT ${shortDate(mark.date)}</span>` : ''}</small>
					${e.note ? `<small class="note">📝 ${esc(e.note)}</small>` : ''}</span>
				<span class="right"><b>${money(e.amount, e.currency)}</b>
					${e.currency !== base ? `<small>≈ ${money(baseTotal(e, base), base)}</small>` : ''}</span>
			</button>`;
		}
		if (!items.length) body = '<p class="empty">Chưa có khoản chi.<br>Bấm “+ Thêm chi tiêu” để ghi khoản đầu tiên.</p>';
	} else {
		const bal = balances(trip);
		const transfers = settle(bal, currencyDecimals(base));
		body += '<h3 class="section">Từng người</h3>';
		body += bal.map((b) => {
			const moved = [b.sent ? `Đã chuyển ${money(b.sent, base)}` : '', b.received ? `Đã nhận ${money(b.received, base)}` : '']
				.filter(Boolean).join(' · ');
			return `<div class="card bal">
				<span class="grow"><b>${esc(b.name)}</b><small>Đã trả ${money(b.paid, base)} · Phải chịu ${money(b.owed, base)}</small>
					${moved ? `<small>${moved}</small>` : ''}</span>
				<span class="right ${b.net > 0 ? 'pos' : b.net < 0 ? 'neg' : ''}"><b>${b.net > 0 ? '+' : ''}${money(b.net, base)}</b>
					<small>${b.net > 0 ? 'được nhận' : b.net < 0 ? 'phải trả' : 'xong'}</small></span>
			</div>`;
		}).join('');
		body += '<h3 class="section">Chuyển tiền để hết nợ</h3>';
		body += transfers.length
			? transfers.map((t) => `<div class="card transfer"><span class="grow"><b>${esc(nameOf.get(t.from))}</b> → <b>${esc(nameOf.get(t.to))}</b>
					<small>${money(t.amount, base)}</small></span>
				<button class="btn small" data-act="pay-one" data-from="${t.from}" data-to="${t.to}" data-amount="${t.amount}">✓ Đã chuyển</button></div>`).join('')
				+ (transfers.length > 1 ? '<button class="btn primary" data-act="pay-all">✓ Đã thanh toán hết</button>' : '')
				+ '<p class="hint">Bấm khi đã chuyển tiền thật. Khi mọi người hết nợ, app chốt sổ: các khoản chi trước đó được đánh dấu đã thanh toán, chi tiêu sau đó tính tiếp như bình thường.</p>'
			: '<p class="empty small">Không ai nợ ai.</p>';
		const pays = [...(trip.payments || [])].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.createdAt ?? 0) - (a.createdAt ?? 0)));
		if (pays.length) {
			body += '<h3 class="section">Các lần đã chuyển tiền</h3>';
			body += pays.map((p) => `<button class="card item payment" data-go="#/trip/${trip.id}/p/${p.id}">
				<span class="grow"><b>${esc(nameOf.get(p.from) ?? '?')} → ${esc(nameOf.get(p.to) ?? '?')}</b>
					<small>${shortDate(p.date)}${p.note ? ` · ${esc(p.note)}` : ''}</small></span>
				<span class="right"><b>${money(p.amount, base)}</b></span></button>`).join('');
		}
		body += `<button class="btn ghost" data-go="#/trip/${trip.id}/p/new">+ Ghi chuyển tiền khác (trả một phần, số lẻ…)</button>`;
		body += `<div class="export">
			<button class="btn primary" data-act="xlsx" data-id="${trip.id}">Tải file Excel</button>
			${canShareFiles() ? `<button class="btn" data-act="share-xlsx" data-id="${trip.id}">Gửi file Excel…</button>` : ''}
			<button class="btn" data-act="copy-summary" data-id="${trip.id}">Sao chép tóm tắt</button>
		</div>`;
	}
	app.innerHTML = `
		<header class="bar"><button class="icon-btn" data-act="back" data-parent="#/" aria-label="Quay lại">←</button>
			<h1>${esc(trip.name)}</h1>
			<button class="icon-btn" data-go="#/trip/${trip.id}/edit" aria-label="Sửa chuyến đi">✎</button></header>
		<div class="summary"><span>Tổng chi</span><b>${money(total, base)}</b>
			<span>${trip.members.map((m) => esc(m.name)).join(', ')}</span></div>
		<nav class="tabs">
			<button class="${tab === 'list' ? 'on' : ''}" data-replace="#/trip/${trip.id}">Chi tiêu</button>
			<button class="${tab === 'balance' ? 'on' : ''}" data-replace="#/trip/${trip.id}/balance">Số dư &amp; Xuất file</button>
		</nav>
		<section class="page">${body}</section>
		${tab === 'list' ? `<button class="fab" data-go="#/trip/${trip.id}/e/new">+ Thêm chi tiêu</button>` : ''}`;
}

// ---------- màn hình: thêm / sửa khoản chi ----------

function renderExpenseForm(trip, expenseId) {
	const key = `exp:${trip.id}:${expenseId ?? 'new'}`;
	const e = expenseId ? trip.expenses.find((x) => x.id === expenseId) : null;
	if (expenseId && !e) return replace(`#/trip/${trip.id}`);
	if (draftKey !== key || !draft) {
		draftKey = key;
		if (e) {
			draft = {
				desc: e.desc, amountText: inputNum(e.amount, e.currency), currency: e.currency,
				rateText: e.currency === trip.baseCurrency ? '' : rateText(e.rate), date: e.date, payer: e.payer,
				mode: e.mode, participants: [...(e.participants || [])], note: e.note ?? '',
				exactText: Object.fromEntries(Object.entries(e.exact || {}).map(([k, v]) => [k, inputNum(v, e.currency)])),
			};
			if (e.mode === 'exact' && !draft.participants.length) draft.participants = trip.members.map((m) => m.id);
		} else {
			const cur = trip.lastCurrency ?? trip.baseCurrency;
			draft = {
				desc: '', amountText: '', currency: cur,
				rateText: trip.rates?.[cur] ? rateText(trip.rates[cur]) : '',
				date: trip.lastDate ?? todayIso(),
				payer: trip.members.some((m) => m.id === trip.lastPayer) ? trip.lastPayer : trip.members[0].id,
				mode: 'equal', participants: trip.members.map((m) => m.id), exactText: {}, note: '',
			};
		}
	}
	const base = trip.baseCurrency;
	const usedCur = [...new Set(trip.expenses.map((x) => x.currency))];
	const settledMark = settledMarkOf(trip, e);
	const payers = trip.members.map((m) => `<label class="chip">
		<input type="radio" name="payer" value="${m.id}" data-field="payer" ${draft.payer === m.id ? 'checked' : ''}><span>${esc(m.name)}</span></label>`).join('');
	let split;
	if (draft.mode === 'equal') {
		const all = draft.participants.length === trip.members.length;
		split = `<div class="chips">${trip.members.map((m) => `<label class="chip check">
			<input type="checkbox" value="${m.id}" data-field="participant" ${draft.participants.includes(m.id) ? 'checked' : ''}><span>${esc(m.name)}</span></label>`).join('')}</div>
			<div class="row between"><small class="hint" id="split-preview"></small>
				${all ? '' : '<button class="link" data-act="all-in">Chọn tất cả</button>'}</div>`;
	} else {
		split = trip.members.map((m) => `<label class="exact-row"><span>${esc(m.name)}</span>
			<input type="text" inputmode="decimal" value="${esc(draft.exactText[m.id] ?? '')}" placeholder="0" data-field="exact" data-id="${m.id}" autocomplete="off">
			<span class="cur">${draft.currency}</span></label>`).join('')
			+ `<div class="row between"><small class="hint" id="split-preview"></small>
				<button class="link" data-act="fill-rest">Chia đều phần còn lại vào ô trống</button></div>`;
	}
	app.innerHTML = `
		<header class="bar"><button class="icon-btn" data-act="back" data-parent="#/trip/${trip.id}" aria-label="Quay lại">←</button>
			<h1>${e ? 'Sửa khoản chi' : 'Thêm chi tiêu'}</h1></header>
		<section class="page form">
			<label class="field">Khoản chi
				<input type="text" value="${esc(draft.desc)}" placeholder="VD: Ăn tối, taxi sân bay…" data-field="desc" maxlength="80" autocomplete="off"></label>
			<div class="field">Số tiền
				<div class="row">
					<input class="grow amount" type="text" inputmode="decimal" value="${esc(draft.amountText)}" placeholder="0" data-field="amount" autocomplete="off">
					<select data-field="currency" aria-label="Loại tiền">${currencyOptions(draft.currency, [base, ...usedCur])}</select>
				</div>
				${draft.currency !== base ? `<div class="row rate"><span>Tỉ giá: 1 ${draft.currency} =</span>
					<input class="grow" type="text" inputmode="decimal" value="${esc(draft.rateText)}" placeholder="0" data-field="rate" autocomplete="off">
					<span>${base}</span></div>` : ''}
				<small class="hint" id="rate-preview"></small>
			</div>
			<label class="field">Ngày<input type="date" value="${draft.date}" data-field="date"></label>
			<div class="field">Người trả<div class="chips">${payers}</div></div>
			<div class="field">Cách chia
				<div class="seg">
					<button class="${draft.mode === 'equal' ? 'on' : ''}" data-act="mode" data-mode="equal">Chia đều</button>
					<button class="${draft.mode === 'exact' ? 'on' : ''}" data-act="mode" data-mode="exact">Chia riêng từng người</button>
				</div>
				${split}
			</div>
			<label class="field">Ghi chú <small class="hint">(không bắt buộc)</small>
				<textarea rows="2" maxlength="300" placeholder="VD: Dũng về sớm nên không ăn; có hóa đơn đỏ…" data-field="note">${esc(draft.note)}</textarea></label>
			${settledMark ? `<p class="hint warn">Khoản này đã được thanh toán (chốt sổ ${shortDate(settledMark.date)}). Sửa số tiền hoặc cách chia sẽ làm phát sinh chênh lệch mới trong Số dư.</p>` : ''}
			<p class="error" id="err"></p>
			<button class="btn primary big" data-act="save-exp" data-id="${trip.id}">Lưu</button>
			${e ? `<button class="btn danger" data-act="del-exp" data-id="${trip.id}">Xóa khoản chi</button>` : ''}
		</section>`;
	updateExpensePreview(trip);
	if (!e && freshScreen) app.querySelector('[data-field="desc"]').focus();
}

function settledMarkOf(trip, e) {
	return e ? settledBy(e, checkpoints(trip)) : null;
}

function draftNumbers(trip) {
	const cdec = currencyDecimals(draft.currency);
	const amount = parseAmount(draft.amountText, cdec);
	const rate = draft.currency === trip.baseCurrency ? 1 : parseAmount(draft.rateText, currencyDecimals(trip.baseCurrency));
	return { amount, rate, cdec };
}

function updateExpensePreview(trip) {
	const base = trip.baseCurrency;
	const { amount, rate, cdec } = draftNumbers(trip);
	const ratePreview = app.querySelector('#rate-preview');
	if (ratePreview) {
		ratePreview.textContent = draft.currency !== base && amount > 0 && rate > 0
			? `= ${money(roundTo(amount * rate, currencyDecimals(base)), base)}` : '';
	}
	const sp = app.querySelector('#split-preview');
	if (!sp) return;
	if (draft.mode === 'equal') {
		const n = draft.participants.length;
		sp.textContent = n && amount > 0
			? `${n}/${trip.members.length} người · mỗi người ≈ ${money(roundTo(amount / n, cdec), draft.currency)}`
			: `${n}/${trip.members.length} người`;
		sp.classList.remove('bad');
	} else {
		const sum = trip.members.reduce((a, m) => a + (parseAmount(draft.exactText[m.id], cdec) || 0), 0);
		const left = roundTo((amount || 0) - sum, cdec);
		sp.textContent = left === 0
			? `Đã chia đủ ${money(sum, draft.currency)}`
			: left > 0 ? `Còn ${money(left, draft.currency)} chưa chia` : `Thừa ${money(-left, draft.currency)}`;
		sp.classList.toggle('bad', left !== 0);
	}
}

function fillRest(trip) {
	const { amount, cdec } = draftNumbers(trip);
	if (!(amount > 0)) return toast('Nhập số tiền trước.');
	const empty = trip.members.filter((m) => !(draft.exactText[m.id] ?? '').trim());
	const filled = trip.members.reduce((a, m) => a + (parseAmount(draft.exactText[m.id], cdec) || 0), 0);
	const rest = roundTo(amount - filled, cdec);
	if (!empty.length) return toast('Không còn ô trống. Xóa số ở ô muốn chia lại.');
	if (rest <= 0) return toast('Không còn tiền để chia.');
	const parts = allocate(rest, empty.map(() => 1), cdec);
	empty.forEach((m, i) => { draft.exactText[m.id] = inputNum(parts[i], draft.currency); });
	render();
}

function saveExpense(trip) {
	const err = app.querySelector('#err');
	const { amount, rate, cdec } = draftNumbers(trip);
	const old = draftKey.endsWith(':new') ? null : trip.expenses.find((x) => draftKey.endsWith(`:${x.id}`));
	const exp = {
		id: old?.id ?? newId(), date: draft.date, desc: draft.desc.trim(), amount: roundTo(amount, cdec),
		currency: draft.currency, rate: draft.currency === trip.baseCurrency ? 1 : rate, payer: draft.payer, mode: draft.mode,
		note: draft.note.trim(),
	};
	if (draft.mode === 'exact') {
		exp.exact = {};
		for (const m of trip.members) {
			const t = (draft.exactText[m.id] ?? '').trim();
			if (!t) continue;
			const v = parseAmount(t, cdec);
			if (Number.isNaN(v)) return void (err.textContent = `Số tiền của ${m.name} không hợp lệ.`);
			if (v > 0) exp.exact[m.id] = roundTo(v, cdec);
		}
		exp.participants = Object.keys(exp.exact);
	} else {
		exp.participants = trip.members.map((m) => m.id).filter((id) => draft.participants.includes(id));
	}
	const problem = Number.isNaN(amount) ? 'Số tiền không hợp lệ.' : validateExpense(exp, trip);
	if (problem) return void (err.textContent = problem);
	if (old) {
		delete old.exact;
		Object.assign(old, exp); // giữ createdAt cũ: quyết định khoản này nằm trước hay sau lần chốt sổ
	} else {
		exp.createdAt = Date.now();
		trip.expenses.push(exp);
	}
	if (exp.currency !== trip.baseCurrency) trip.rates = { ...trip.rates, [exp.currency]: exp.rate };
	trip.lastCurrency = exp.currency;
	trip.lastPayer = exp.payer;
	trip.lastDate = exp.date;
	saveDb();
	draft = null;
	toast(old ? 'Đã lưu.' : 'Đã thêm khoản chi.');
	back(`#/trip/${trip.id}`);
}

// ---------- chuyển tiền thanh toán ----------

/** Ghi các khoản chuyển tiền (cùng một thời điểm) rồi báo nếu vừa chốt sổ. */
function recordPayments(trip, list) {
	const at = Date.now();
	const before = checkpoints(trip).length;
	trip.payments = [...(trip.payments || []), ...list.map((x) => ({
		id: newId(), date: x.date ?? todayIso(), from: x.from, to: x.to, amount: x.amount, note: x.note ?? '', createdAt: at,
	}))];
	saveDb();
	toast(checkpoints(trip).length > before ? 'Đã chốt sổ: mọi người đã hết nợ.' : 'Đã ghi chuyển tiền.');
}

function renderPaymentForm(trip, paymentId) {
	const key = `pay:${trip.id}:${paymentId ?? 'new'}`;
	const p = paymentId ? (trip.payments || []).find((x) => x.id === paymentId) : null;
	if (paymentId && !p) return replace(`#/trip/${trip.id}/balance`);
	const base = trip.baseCurrency;
	if (draftKey !== key || !draft) {
		draftKey = key;
		draft = p
			? { from: p.from, to: p.to, amountText: inputNum(p.amount, base), date: p.date, note: p.note ?? '' }
			: { from: '', to: '', amountText: '', date: todayIso(), note: '' };
	}
	const chips = (field, sel) => trip.members.map((m) => `<label class="chip">
		<input type="radio" name="${field}" value="${m.id}" data-field="${field}" ${sel === m.id ? 'checked' : ''}><span>${esc(m.name)}</span></label>`).join('');
	app.innerHTML = `
		<header class="bar"><button class="icon-btn" data-act="back" data-parent="#/trip/${trip.id}/balance" aria-label="Quay lại">←</button>
			<h1>${p ? 'Sửa chuyển tiền' : 'Ghi chuyển tiền'}</h1></header>
		<section class="page form">
			<p class="hint">Ghi lại khi một người đã chuyển tiền cho người khác để trả nợ trong chuyến (trả hết hoặc một phần).</p>
			<div class="field">Người chuyển<div class="chips">${chips('pfrom', draft.from)}</div></div>
			<div class="field">Người nhận<div class="chips">${chips('pto', draft.to)}</div></div>
			<div class="field">Số tiền (${base})
				<input class="amount" type="text" inputmode="decimal" value="${esc(draft.amountText)}" placeholder="0" data-field="amount" autocomplete="off"></div>
			<label class="field">Ngày<input type="date" value="${draft.date}" data-field="date"></label>
			<label class="field">Ghi chú <small class="hint">(không bắt buộc)</small>
				<textarea rows="2" maxlength="300" placeholder="VD: chuyển khoản Vietcombank, trả tiền mặt…" data-field="note">${esc(draft.note)}</textarea></label>
			<p class="error" id="err"></p>
			<button class="btn primary big" data-act="save-pay">Lưu</button>
			${p ? '<button class="btn danger" data-act="del-pay">Xóa lần chuyển tiền</button>' : ''}
		</section>`;
}

function savePayment(trip) {
	const err = app.querySelector('#err');
	const amount = roundTo(parseAmount(draft.amountText, currencyDecimals(trip.baseCurrency)), currencyDecimals(trip.baseCurrency));
	const pay = { from: draft.from, to: draft.to, amount, date: draft.date, note: draft.note.trim() };
	const problem = Number.isNaN(amount) ? 'Số tiền không hợp lệ.' : validatePayment(pay, trip);
	if (problem) return void (err.textContent = problem);
	const old = draftKey.endsWith(':new') ? null : (trip.payments || []).find((x) => draftKey.endsWith(`:${x.id}`));
	if (old) {
		Object.assign(old, pay);
		saveDb();
		toast('Đã lưu.');
	} else {
		recordPayments(trip, [pay]);
	}
	draft = null;
	back(`#/trip/${trip.id}/balance`);
}

// ---------- xuất file ----------

const fileBase = (trip) => trip.name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'chuyen-di';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function canShareFiles() {
	try {
		return !!navigator.canShare?.({ files: [new File(['x'], 'x.xlsx', { type: XLSX_TYPE })] });
	} catch {
		return false;
	}
}

function downloadBlob(blob, filename) {
	const a = document.createElement('a');
	a.href = URL.createObjectURL(blob);
	a.download = filename;
	document.body.append(a);
	a.click();
	setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

function summaryText(trip) {
	const base = trip.baseCurrency;
	const bal = balances(trip);
	const nameOf = new Map(trip.members.map((m) => [m.id, m.name]));
	const total = trip.expenses.reduce((a, e) => a + baseTotal(e, base), 0);
	const lines = [`${trip.name}`, `Tổng chi: ${money(total, base)} (${trip.expenses.length} khoản)`, ''];
	for (const b of bal) {
		const state = b.net > 0 ? `được nhận ${money(b.net, base)}` : b.net < 0 ? `phải trả ${money(-b.net, base)}` : 'xong';
		const moved = `${b.sent ? `, đã chuyển ${money(b.sent, base)}` : ''}${b.received ? `, đã nhận ${money(b.received, base)}` : ''}`;
		lines.push(`• ${b.name}: đã trả ${money(b.paid, base)}, phải chịu ${money(b.owed, base)}${moved} → ${state}`);
	}
	const transfers = settle(bal, currencyDecimals(base));
	lines.push('', 'Chuyển tiền:');
	if (!transfers.length) lines.push('• Không ai nợ ai.');
	for (const t of transfers) lines.push(`• ${nameOf.get(t.from)} → ${nameOf.get(t.to)}: ${money(t.amount, base)}`);
	return lines.join('\n');
}

async function copyText(text) {
	try {
		await navigator.clipboard.writeText(text);
		toast('Đã sao chép. Dán vào nhóm chat.');
	} catch {
		if (navigator.share) navigator.share({ text }).catch(() => {});
		else prompt('Sao chép đoạn này:', text);
	}
}

function backupDb() {
	const blob = new Blob([JSON.stringify({ ...db, exportedAt: new Date().toISOString() }, null, 1)], { type: 'application/json' });
	downloadBlob(blob, `chia-tien-sao-luu-${todayIso()}.json`);
}

async function restoreDb(file) {
	try {
		const data = JSON.parse(await file.text());
		const trips = Array.isArray(data?.trips) ? data.trips : null;
		const ok = trips && trips.every((t) => t && t.id && t.name && Array.isArray(t.members) && Array.isArray(t.expenses));
		if (!ok) return toast('File không đúng định dạng sao lưu.');
		const dup = trips.filter((t) => findTrip(t.id)).length;
		const msg = `Khôi phục ${trips.length} chuyến đi?${dup ? `\n${dup} chuyến đã có ở máy này sẽ được thay bằng bản trong file.` : ''}`;
		if (!confirm(msg)) return;
		for (const t of trips) {
			const i = db.trips.findIndex((x) => x.id === t.id);
			if (i >= 0) db.trips[i] = t;
			else db.trips.push(t);
		}
		saveDb();
		toast('Đã khôi phục.');
		render();
	} catch {
		toast('Không đọc được file.');
	}
}

// ---------- sự kiện ----------

let toastTimer = 0;
function toast(msg) {
	const el = document.getElementById('toast');
	el.textContent = msg;
	el.hidden = false;
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
}

function currentTrip() {
	const p = route();
	return p[0] === 'trip' ? findTrip(p[1]) : null;
}

app.addEventListener('click', async (ev) => {
	const el = ev.target.closest('[data-go],[data-replace],[data-act]');
	if (!el || el.disabled) return;
	if (el.dataset.go) return go(el.dataset.go);
	if (el.dataset.replace) return replace(el.dataset.replace);
	const act = el.dataset.act;
	const trip = currentTrip();
	switch (act) {
	case 'back': draft = null; back(el.dataset.parent); break;
	case 'add-member':
		draft.members.push({ id: newId(), name: '' });
		render();
		app.querySelectorAll('[data-field="member"]').item(draft.members.length - 1)?.focus();
		break;
	case 'del-member': draft.members.splice(Number(el.dataset.i), 1); render(); break;
	case 'save-trip': saveTrip(el.dataset.id); break;
	case 'del-trip': {
		const t = findTrip(el.dataset.id);
		if (t && confirm(`Xóa chuyến "${t.name}" cùng ${t.expenses.length} khoản chi? Không hoàn tác được.`)) {
			db.trips = db.trips.filter((x) => x.id !== t.id);
			saveDb();
			draft = null;
			history.replaceState({ depth: 0 }, '', '#/');
			render();
		}
		break;
	}
	case 'mode':
		draft.mode = el.dataset.mode;
		render();
		break;
	case 'all-in': draft.participants = trip.members.map((m) => m.id); render(); break;
	case 'fill-rest': fillRest(trip); break;
	case 'save-exp': saveExpense(trip); break;
	case 'del-exp': {
		const id = draftKey.split(':')[2];
		if (confirm('Xóa khoản chi này?')) {
			trip.expenses = trip.expenses.filter((x) => x.id !== id);
			saveDb();
			draft = null;
			toast('Đã xóa.');
			back(`#/trip/${trip.id}`);
		}
		break;
	}
	case 'xlsx': {
		const t = findTrip(el.dataset.id);
		downloadBlob(new Blob([tripWorkbook(t)], { type: XLSX_TYPE }), `${fileBase(t)}.xlsx`);
		break;
	}
	case 'share-xlsx': {
		const t = findTrip(el.dataset.id);
		const file = new File([tripWorkbook(t)], `${fileBase(t)}.xlsx`, { type: XLSX_TYPE });
		navigator.share({ files: [file], title: t.name }).catch(() => {});
		break;
	}
	case 'pay-one': {
		const nameOf = (id) => trip.members.find((m) => m.id === id)?.name ?? '?';
		const amount = Number(el.dataset.amount);
		if (confirm(`Ghi nhận: ${nameOf(el.dataset.from)} đã chuyển cho ${nameOf(el.dataset.to)} ${money(amount, trip.baseCurrency)}?`)) {
			recordPayments(trip, [{ from: el.dataset.from, to: el.dataset.to, amount }]);
			render();
		}
		break;
	}
	case 'pay-all': {
		const transfers = settle(balances(trip), currencyDecimals(trip.baseCurrency));
		if (transfers.length && confirm(`Ghi nhận cả ${transfers.length} lần chuyển tiền và chốt sổ đến hôm nay?`)) {
			recordPayments(trip, transfers);
			render();
		}
		break;
	}
	case 'save-pay': savePayment(trip); break;
	case 'del-pay': {
		const id = draftKey.split(':')[2];
		if (confirm('Xóa lần chuyển tiền này? Số dư sẽ tính lại như chưa chuyển.')) {
			trip.payments = (trip.payments || []).filter((x) => x.id !== id);
			saveDb();
			draft = null;
			toast('Đã xóa.');
			back(`#/trip/${trip.id}/balance`);
		}
		break;
	}
	case 'copy-summary': copyText(summaryText(findTrip(el.dataset.id))); break;
	case 'backup': backupDb(); break;
	default: break;
	}
});

app.addEventListener('input', (ev) => {
	const el = ev.target;
	const f = el.dataset.field;
	if (!f || !draft) return;
	const trip = currentTrip();
	if (f === 'name') draft.name = el.value;
	else if (f === 'member') draft.members[Number(el.dataset.i)].name = el.value;
	else if (f === 'desc') draft.desc = el.value;
	else if (f === 'amount') draft.amountText = el.value;
	else if (f === 'rate') draft.rateText = el.value;
	else if (f === 'exact') draft.exactText[el.dataset.id] = el.value;
	else if (f === 'date') draft.date = el.value;
	else if (f === 'note') draft.note = el.value;
	if (trip && draftKey.startsWith('exp:')) updateExpensePreview(trip);
});

app.addEventListener('change', (ev) => {
	const el = ev.target;
	if (el.dataset.act === 'restore' && el.files?.[0]) return restoreDb(el.files[0]);
	const f = el.dataset.field;
	if (!f || !draft) return;
	const trip = currentTrip();
	let value = el.value;
	if ((f === 'baseCurrency' || f === 'currency') && value === CUSTOM) {
		value = askCustomCurrency();
		if (!value) return render(); // hủy: trả ô chọn về tiền cũ
	}
	if (f === 'baseCurrency') {
		draft.baseCurrency = value;
		render();
	}
	else if (f === 'date') draft.date = el.value;
	else if (f === 'payer') draft.payer = el.value;
	else if (f === 'pfrom') draft.from = el.value;
	else if (f === 'pto') draft.to = el.value;
	else if (f === 'participant') {
		const set = new Set(draft.participants);
		if (el.checked) set.add(el.value);
		else set.delete(el.value);
		draft.participants = trip.members.map((m) => m.id).filter((id) => set.has(id));
		render();
	} else if (f === 'currency') {
		draft.currency = value;
		draft.rateText = trip.rates?.[value] ? rateText(trip.rates[value]) : '';
		render();
		if (draft.currency !== trip.baseCurrency && !draft.rateText) app.querySelector('[data-field="rate"]')?.focus();
	}
});

// Enter trong ô nhập = bấm Lưu
app.addEventListener('keydown', (ev) => {
	if (ev.key !== 'Enter' || ev.target.tagName !== 'INPUT') return; // textarea: Enter xuống dòng
	const btn = app.querySelector('[data-act="save-exp"],[data-act="save-trip"],[data-act="save-pay"]');
	if (btn && ev.target.dataset.field !== 'member') {
		ev.preventDefault();
		btn.click();
	}
});

// ---------- khởi động ----------

if (!history.state) history.replaceState({ depth: 0 }, '', location.hash || '#/');
render();
navigator.storage?.persist?.().catch(() => {});
const secure = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
if ('serviceWorker' in navigator && secure) {
	const hadController = !!navigator.serviceWorker.controller;
	navigator.serviceWorker.register('sw.js').then((reg) => {
		// App cài trên Android thường chỉ "quay lại" chứ không mở mới, nên tự kiểm tra bản mới mỗi lần hiện lên.
		document.addEventListener('visibilitychange', () => {
			if (document.visibilityState === 'visible') reg.update().catch(() => {});
		});
	}).catch(() => {});
	// Bản mới đã cài xong: mời tải lại (không tự tải lại để khỏi mất khoản chi đang nhập dở).
	navigator.serviceWorker.addEventListener('controllerchange', () => {
		if (!hadController) return;
		const el = document.getElementById('update');
		el.hidden = false;
		el.onclick = () => location.reload();
	});
}

/** Hiện phiên bản đang chạy (tên cache của service worker) ở cuối màn hình chính. */
async function showVersion() {
	const el = document.getElementById('version');
	if (!el) return;
	try {
		const key = (await caches.keys()).find((k) => k.startsWith('trip-split-'));
		el.textContent = `Phiên bản ${key ? key.replace('trip-split-', '') : 'chưa cài offline'}`;
	} catch {
		el.textContent = '';
	}
}
