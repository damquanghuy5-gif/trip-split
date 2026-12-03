// Vẽ icon app (nền xanh, dấu chia màu trắng) ra icons/icon-192.png và icon-512.png.
// Chạy: node tools/make-icons.mjs
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const crcTable = Array.from({ length: 256 }, (_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c >>> 0;
});
const crc = (buf) => {
	let c = 0xffffffff;
	for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length);
	const td = Buffer.concat([Buffer.from(type), data]);
	const c = Buffer.alloc(4);
	c.writeUInt32BE(crc(td));
	return Buffer.concat([len, td, c]);
}

function icon(size) {
	const bg = [15, 118, 110];
	const fg = [255, 255, 255];
	const raw = Buffer.alloc(size * (size * 3 + 1));
	const s = size / 512;
	const cx = size / 2;
	// Dấu chia nằm trong vùng an toàn của icon maskable (bán kính ~40%)
	const inside = (x, y) => {
		const barW = 150 * s;
		const barH = 20 * s;
		if (Math.abs(x - cx) <= barW && Math.abs(y - cx) <= barH) return true;
		const r = 30 * s;
		const off = 88 * s;
		return Math.hypot(x - cx, y - (cx - off)) <= r || Math.hypot(x - cx, y - (cx + off)) <= r;
	};
	for (let y = 0; y < size; y++) {
		const row = y * (size * 3 + 1);
		raw[row] = 0;
		for (let x = 0; x < size; x++) {
			// khử răng cưa 4x4
			let hit = 0;
			for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) hit += inside(x + (sx + 0.5) / 4, y + (sy + 0.5) / 4);
			const a = hit / 16;
			for (let k = 0; k < 3; k++) raw[row + 1 + x * 3 + k] = Math.round(bg[k] * (1 - a) + fg[k] * a);
		}
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(size, 0);
	ihdr.writeUInt32BE(size, 4);
	ihdr[8] = 8;
	ihdr[9] = 2; // RGB
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk('IHDR', ihdr),
		chunk('IDAT', deflateSync(raw)),
		chunk('IEND', Buffer.alloc(0)),
	]);
}

for (const size of [192, 512]) writeFileSync(new URL(`../icons/icon-${size}.png`, import.meta.url), icon(size));
console.log('ok');
