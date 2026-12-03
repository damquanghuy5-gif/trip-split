// Tạo file .xlsx không cần thư viện: vài file XML gói trong zip (không nén).
import {
	balances, baseTotal, checkpoints, currencyDecimals, expenseShares, roundTo, settle, settledBy, sortedExpenses, splitLabel,
} from './split.js';

// ---------- zip (stored) ----------

const CRC_TABLE = (() => {
	const t = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		t[n] = c >>> 0;
	}
	return t;
})();

function crc32(bytes) {
	let c = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function zip(files) {
	const enc = new TextEncoder();
	const chunks = [];
	const central = [];
	let offset = 0;
	for (const f of files) {
		const name = enc.encode(f.name);
		const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
		const crc = crc32(data);
		const local = new DataView(new ArrayBuffer(30));
		local.setUint32(0, 0x04034b50, true);
		local.setUint16(4, 20, true);
		local.setUint16(6, 0x0800, true); // tên file UTF-8
		local.setUint16(8, 0, true); // stored
		local.setUint16(10, 0, true);
		local.setUint16(12, 0x21, true); // 1980-01-01
		local.setUint32(14, crc, true);
		local.setUint32(18, data.length, true);
		local.setUint32(22, data.length, true);
		local.setUint16(26, name.length, true);
		local.setUint16(28, 0, true);
		chunks.push(new Uint8Array(local.buffer), name, data);

		const cd = new DataView(new ArrayBuffer(46));
		cd.setUint32(0, 0x02014b50, true);
		cd.setUint16(4, 20, true);
		cd.setUint16(6, 20, true);
		cd.setUint16(8, 0x0800, true);
		cd.setUint16(10, 0, true);
		cd.setUint16(12, 0, true);
		cd.setUint16(14, 0x21, true);
		cd.setUint32(16, crc, true);
		cd.setUint32(20, data.length, true);
		cd.setUint32(24, data.length, true);
		cd.setUint16(28, name.length, true);
		cd.setUint32(42, offset, true);
		central.push(new Uint8Array(cd.buffer), name);
		offset += 30 + name.length + data.length;
	}
	const cdSize = central.reduce((a, b) => a + b.length, 0);
	const end = new DataView(new ArrayBuffer(22));
	end.setUint32(0, 0x06054b50, true);
	end.setUint16(8, files.length, true);
	end.setUint16(10, files.length, true);
	end.setUint32(12, cdSize, true);
	end.setUint32(16, offset, true);
	const parts = [...chunks, ...central, new Uint8Array(end.buffer)];
	const out = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
	let p = 0;
	for (const part of parts) {
		out.set(part, p);
		p += part.length;
	}
	return out;
}

// ---------- sheet helpers ----------

const esc = (s) => String(s)
	.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
	// eslint-disable-next-line no-control-regex
	.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

function colName(i) {
	let s = '';
	for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
	return s;
}

// ---------- kiểu ô ----------
// Giao diện đơn giản: tiêu đề bảng nền xanh nhạt, chữ đậm cho dòng tổng, không kẻ viền.
// Chỉ căn lề: chữ trái, số phải, ngày / loại tiền giữa, mọi ô canh giữa theo chiều dọc.

const left = 'horizontal="left" vertical="center" indent="1"';
const right = 'horizontal="right" vertical="center" indent="1"';
const center = 'horizontal="center" vertical="center"';
const wrap = 'horizontal="left" vertical="center" wrapText="1" indent="1"';

// [numFmtId, fontId, fillId, alignment]
const XF_LIST = {
	plain: [0, 0, 0, ''],
	title: [0, 2, 0, 'vertical="center"'],
	text: [0, 0, 0, left],
	wrap: [0, 0, 0, wrap],
	center: [0, 0, 0, center],
	date: [164, 0, 0, center],
	int: [3, 0, 0, right],
	dec: [4, 0, 0, right],
	dec3: [165, 0, 0, right], // KWD, BHD, OMR, JOD có 3 số lẻ
	rate: [0, 0, 0, right],
	head: [0, 1, 2, 'horizontal="center" vertical="center" wrapText="1"'],
	bold: [0, 1, 0, left],
	boldInt: [3, 1, 0, right],
	boldDec: [4, 1, 0, right],
	boldDec3: [165, 1, 0, right],
};
// Bản nền xám cho khoản chi đã thanh toán (chốt sổ): tên kiểu + "G"
for (const k of ['text', 'wrap', 'center', 'date', 'int', 'dec', 'dec3', 'rate']) {
	const [num, font, , align] = XF_LIST[k];
	XF_LIST[`${k}G`] = [num, font, 3, align];
}
const S = Object.fromEntries(Object.keys(XF_LIST).map((k, i) => [k, i]));

const STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
	+ '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
	+ '<numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="#,##0.000"/></numFmts>'
	+ '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font>'
	+ '<font><b/><sz val="11"/><name val="Calibri"/></font>'
	+ '<font><b/><sz val="14"/><name val="Calibri"/></font></fonts>'
	+ '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
	+ '<fill><patternFill patternType="solid"><fgColor rgb="FFD9EAD3"/><bgColor indexed="64"/></patternFill></fill>'
	+ '<fill><patternFill patternType="solid"><fgColor rgb="FFE7E7E7"/><bgColor indexed="64"/></patternFill></fill></fills>'
	+ '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
	+ '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
	+ `<cellXfs count="${Object.keys(XF_LIST).length}">`
	+ Object.values(XF_LIST).map(([num, font, fill, align]) => `<xf numFmtId="${num}" fontId="${font}" fillId="${fill}" borderId="0" xfId="0"`
		+ ' applyNumberFormat="1" applyFont="1" applyFill="1" applyAlignment="1"'
		+ (align ? `><alignment ${align}/></xf>` : '/>')).join('')
	+ '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
	+ '</styleSheet>';

/** Ô: {v} số / chữ, {f, v} công thức kèm giá trị đã tính, {d: 'YYYY-MM-DD'} ngày; s = kiểu. */
function cellXml(ref, c) {
	if (c == null) return '';
	const s = c.s ?? S.plain;
	if (c.f != null) return `<c r="${ref}" s="${s}"><f>${esc(c.f)}</f><v>${c.v ?? 0}</v></c>`;
	if (c.d != null) {
		const [y, m, d] = c.d.split('-').map(Number);
		const serial = (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000;
		return `<c r="${ref}" s="${s}"><v>${serial}</v></c>`;
	}
	if (typeof c.v === 'number') return `<c r="${ref}" s="${s}"><v>${c.v}</v></c>`;
	if (c.v == null || c.v === '') return s ? `<c r="${ref}" s="${s}"/>` : ''; // ô trống có nền (dòng xám)
	return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(c.v)}</t></is></c>`;
}

/** rows: mảng các dòng (mảng ô). opt: widths, heights {chỉ số dòng: pt}, freezeRow, landscape. */
function sheetXml(rows, opt) {
	const { widths, heights = {}, freezeRow = 0, landscape = false } = opt;
	const view = freezeRow
		? `<sheetView workbookViewId="0"><pane ySplit="${freezeRow}" topLeftCell="A${freezeRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView>`
		: '<sheetView workbookViewId="0"/>';
	const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
	const body = rows.map((row, r) => {
		const cells = (row || []).map((c, i) => cellXml(`${colName(i)}${r + 1}`, c)).join('');
		const ht = heights[r] ? ` ht="${heights[r]}" customHeight="1"` : '';
		return `<row r="${r + 1}"${ht}>${cells}</row>`;
	}).join('');
	return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
		+ '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
		+ '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>'
		+ `<sheetViews>${view}</sheetViews><sheetFormatPr defaultRowHeight="15"/>`
		+ `<cols>${cols}</cols><sheetData>${body}</sheetData>`
		+ '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>'
		+ `<pageSetup paperSize="9" orientation="${landscape ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/>`
		+ '</worksheet>';
}

function workbookFiles(sheets) {
	const ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
		+ '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
		+ '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
		+ '<Default Extension="xml" ContentType="application/xml"/>'
		+ '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
		+ '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
		+ sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
		+ '</Types>';
	const rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
		+ '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
		+ '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
		+ '</Relationships>';
	const wb = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
		+ '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
		+ '<sheets>' + sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets>'
		+ '<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>';
	const wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
		+ '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
		+ sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
		+ `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
		+ '</Relationships>';
	return [
		{ name: '[Content_Types].xml', data: ct },
		{ name: '_rels/.rels', data: rootRels },
		{ name: 'xl/workbook.xml', data: wb },
		{ name: 'xl/_rels/workbook.xml.rels', data: wbRels },
		{ name: 'xl/styles.xml', data: STYLES },
		...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: s.xml })),
	];
}

// ---------- báo cáo chuyến đi ----------

const quoteStr = (s) => `"${String(s).replace(/"/g, '""')}"`;

/** Chiều cao dòng đủ cho chữ xuống dòng (Excel không tự giãn dòng khi mở file). */
function rowHeight(texts) {
	let lines = 1;
	for (const [text, width] of texts) {
		if (!text) continue;
		const n = String(text).split('\n').reduce((a, part) => a + Math.max(1, Math.ceil(part.length / (width * 1.05))), 0);
		lines = Math.max(lines, n);
	}
	return Math.max(20, lines * 15 + 5);
}

/** Tạo file Excel cho 1 chuyến đi. Trả về Uint8Array. */
export function tripWorkbook(trip) {
	const base = trip.baseCurrency;
	const bdec = currencyDecimals(base);
	const numName = (dec) => (dec === 0 ? 'int' : dec >= 3 ? 'dec3' : 'dec');
	const numS = (dec) => S[numName(dec)];
	const bNum = numS(bdec);
	const bBold = bdec === 0 ? S.boldInt : bdec >= 3 ? S.boldDec3 : S.boldDec;
	const members = trip.members;
	const expenses = sortedExpenses(trip);
	const nameOf = new Map(members.map((m) => [m.id, m.name]));

	// Cột: A Ngày, B Khoản chi, C Người trả, D Số tiền, E Tiền tệ, F Tỉ giá, G Quy đổi,
	// H.. mỗi người một cột, rồi Cách chia, Ghi chú (cuối)
	const FIRST_M = 7;
	const NOTE_COL = FIRST_M + members.length + 1;
	const widths = [12, 28, 14, 14, 9, 10, 16, ...members.map((m) => Math.max(14, m.name.length + 4)), 32, 36];

	const rows = [];
	const heights = {};
	rows.push([{ v: trip.name, s: S.title }]);
	heights[0] = 24;
	rows.push([]);
	const HEAD = rows.length; // dòng tiêu đề (0-based)
	rows.push([
		'Ngày', 'Khoản chi', 'Người trả', 'Số tiền', 'Tiền tệ', 'Tỉ giá', `Quy đổi (${base})`,
		...members.map((m) => m.name), 'Cách chia', 'Ghi chú',
	].map((v) => ({ v, s: S.head })));
	heights[HEAD] = 22;

	const marks = checkpoints(trip);
	const dmy = (iso) => iso.split('-').reverse().join('/');
	for (const e of expenses) {
		const shares = expenseShares(e, trip);
		const edec = currencyDecimals(e.currency);
		const mark = settledBy(e, marks);
		const g = mark ? 'G' : ''; // khoản đã thanh toán: nền xám
		const st = (name) => S[name + g];
		heights[rows.length] = rowHeight([[e.desc, widths[1]], [e.note, widths[NOTE_COL]]]);
		rows.push([
			{ d: e.date, s: st('date') },
			{ v: e.desc, s: st('wrap') },
			{ v: nameOf.get(e.payer) ?? '?', s: st('text') },
			{ v: roundTo(e.amount, edec), s: S[numName(edec) + g] },
			{ v: e.currency, s: st('center') },
			{ v: e.currency === base ? 1 : e.rate, s: st('rate') },
			{ v: baseTotal(e, base), s: S[numName(bdec) + g] },
			...members.map((m) => (shares.has(m.id) ? { v: shares.get(m.id), s: S[numName(bdec) + g] } : (g ? { s: st('text') } : null))),
			{ v: splitLabel(e, trip) + (mark ? ` · Đã TT ${dmy(mark.date)}` : ''), s: st('text') },
			{ v: e.note ?? '', s: st('wrap') },
		]);
	}
	const firstData = HEAD + 2; // số dòng Excel (1-based)
	const lastData = rows.length;
	const hasData = expenses.length > 0;
	const range = (col) => `${col}${firstData}:${col}${lastData}`;
	const bal = balances(trip);
	const balOf = new Map(bal.map((b) => [b.id, b]));
	const G = colName(6);
	const totalBase = roundTo(expenses.reduce((a, e) => a + baseTotal(e, base), 0), bdec);

	rows.push([]);
	const owedRow = rows.length + 1;
	heights[rows.length] = 20;
	rows.push([
		null, { v: 'Tổng phải chịu', s: S.bold }, null, null, null, null,
		hasData ? { f: `SUM(${range(G)})`, v: totalBase, s: bBold } : { v: 0, s: bBold },
		...members.map((m, i) => {
			const c = colName(FIRST_M + i);
			return hasData ? { f: `SUM(${range(c)})`, v: balOf.get(m.id).owed, s: bBold } : { v: 0, s: bBold };
		}),
	]);
	const paidRow = rows.length + 1;
	heights[rows.length] = 20;
	rows.push([
		null, { v: 'Đã trả', s: S.bold }, null, null, null, null, null,
		...members.map((m) => (hasData
			? { f: `SUMIF(${range('C')},${quoteStr(m.name)},${range(G)})`, v: balOf.get(m.id).paid, s: bBold }
			: { v: 0, s: bBold })),
	]);
	// Bảng "Các lần chuyển tiền" nằm dưới khối tổng; tính trước vị trí để dòng tổng tham chiếu được.
	const payments = [...(trip.payments || [])].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.createdAt ?? 0) - (b.createdAt ?? 0)));
	const hasPay = payments.length > 0;
	// sau dòng "Đã trả": [dòng chuyển/nhận], dòng còn lại, 2 dòng trống, tiêu đề, hàng tên cột
	const payFirst = rows.length + (hasPay ? 2 : 1) + 4 + 1; // số dòng Excel (1-based)
	const payLast = payFirst + payments.length - 1;
	const pr = (col) => `${col}${payFirst}:${col}${payLast}`;
	let movedRow = 0;
	if (hasPay) {
		movedRow = rows.length + 1;
		heights[rows.length] = 20;
		rows.push([
			null, { v: 'Đã chuyển (+) / đã nhận (−)', s: S.bold }, null, null, null, null, null,
			...members.map((m) => {
				const b = balOf.get(m.id);
				const q = quoteStr(m.name);
				return { f: `SUMIF(${pr('B')},${q},${pr('D')})-SUMIF(${pr('C')},${q},${pr('D')})`, v: roundTo(b.sent - b.received, bdec), s: bBold };
			}),
		]);
	}
	heights[rows.length] = 20;
	rows.push([
		null, { v: 'Còn lại (+ được nhận, − phải trả)', s: S.bold }, null, null, null, null, null,
		...members.map((m, i) => {
			const c = colName(FIRST_M + i);
			const f = `${c}${paidRow}-${c}${owedRow}${hasPay ? `+${c}${movedRow}` : ''}`;
			return { f, v: balOf.get(m.id).net, s: bBold };
		}),
	]);

	if (hasPay) {
		rows.push([], []);
		heights[rows.length] = 22;
		rows.push([{ v: 'Các lần chuyển tiền thanh toán', s: S.bold }]);
		heights[rows.length] = 22;
		rows.push(['Ngày', 'Người chuyển', 'Người nhận', `Số tiền (${base})`, 'Ghi chú'].map((v) => ({ v, s: S.head })));
		for (const p of payments) {
			heights[rows.length] = 20;
			rows.push([
				{ d: p.date, s: S.date },
				{ v: nameOf.get(p.from) ?? '?', s: S.text },
				{ v: nameOf.get(p.to) ?? '?', s: S.text },
				{ v: p.amount, s: bNum },
				{ v: p.note ?? '', s: S.text },
			]);
		}
	}

	const sheet1 = sheetXml(rows, { widths, heights, freezeRow: HEAD + 1, landscape: true });

	// Sheet 2: ai chuyển cho ai
	const transfers = settle(bal, bdec);
	const rows2 = [
		[{ v: 'Thanh toán', s: S.title }],
		[{ v: `Số lượt chuyển ít nhất để hết nợ (${base}).`, s: S.text }],
		[],
		['Người chuyển', 'Người nhận', `Số tiền (${base})`].map((v) => ({ v, s: S.head })),
		...transfers.map((t) => [
			{ v: nameOf.get(t.from), s: S.text }, { v: nameOf.get(t.to), s: S.text }, { v: t.amount, s: bNum },
		]),
	];
	if (!transfers.length) rows2.push([{ v: 'Không ai nợ ai.', s: S.text }]);
	rows2.push([]);
	rows2.push(['Người', 'Đã trả', 'Phải chịu', ...(hasPay ? ['Đã chuyển / nhận'] : []), 'Còn lại'].map((v) => ({ v, s: S.head })));
	for (const b of bal) {
		rows2.push([
			{ v: b.name, s: S.text }, { v: b.paid, s: bNum }, { v: b.owed, s: bNum },
			...(hasPay ? [{ v: roundTo(b.sent - b.received, bdec), s: bNum }] : []),
			{ v: b.net, s: bBold },
		]);
	}
	const h2 = Object.fromEntries(rows2.map((r, i) => [i, i === 0 ? 24 : 20]));
	const sheet2 = sheetXml(rows2, { widths: [20, 20, 18, 18, 18], heights: h2 });

	return zip(workbookFiles([
		{ name: 'Chi tiêu', xml: sheet1 },
		{ name: 'Thanh toán', xml: sheet2 },
	]));
}
