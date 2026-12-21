// 앱 화면 파일만 저장해 두고(데이터는 저장하지 않음), 항상 최신 파일을 먼저 받아 옵니다.
const CACHE = 'unionlog-2026.12.21.16';
const SHELL = [
  './', 'index.html', 'styles.css', 'app.js', 'export.js', 'relay.js', 'firebase-config.js', 'mail-config.js', 'manifest.json',
  'vendor/firebase.js', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-180.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Firebase, Google 로그인 등 다른 주소로 가는 요청은 건드리지 않습니다.
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || caches.match('index.html')))
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ('focus' in c) { c.navigate && c.navigate('./#/overview'); return c.focus(); }
      }
      return self.clients.openWindow('./#/overview');
    })
  );
});
