// Cache toàn bộ app để mở được khi không có mạng. Sửa file nào thì tăng VERSION
// (app hiện số này ở mục "Sao lưu" trên màn hình chính).
const VERSION = 'v8';
const CACHE = `trip-split-${VERSION}`;
const FILES = [
	'./', './index.html', './style.css', './app.js', './split.js', './xlsx.js',
	'./manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
	// cache: 'reload' = luôn tải từ máy chủ. GitHub Pages cho trình duyệt giữ file 10 phút; không có cờ này
	// bản mới có thể bị nạp nhầm file cũ còn trong bộ nhớ đệm của trình duyệt.
	e.waitUntil(caches.open(CACHE)
		.then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
		.then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
	e.waitUntil(caches.keys()
		.then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
		.then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
	if (e.request.method !== 'GET') return;
	e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)));
});
