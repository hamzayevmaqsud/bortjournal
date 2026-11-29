// Офлайн-оболочка: страница — сначала из сети, без сети — из кэша; сборка (/assets/) — из кэша навсегда,
// у её файлов в имени хэш. Данные (/api/) не кэшируются никогда — компьютер и телефон смотрят в одну базу.
const SHELL = 'bj-shell-v3';
// имена файлов сборки (/assets/…), на которые ссылается текст: index.html и куски JS (отложенные экраны — внутри JS)
const assetNames = text => new Set([...text.matchAll(/(?:assets\/|\.\/)([\w.-]+\.(?:js|css|woff2))/g)].map(m => m[1]));
// текущая сборка: index.html и всё, что он грузит сразу, — в кэш при установке, чтобы без сети работал уже первый визит
const install = async () => {
  const c = await caches.open(SHELL);
  await c.addAll(['/manifest.webmanifest', '/icon-192.png']);
  const page = await fetch('/', { cache: 'no-cache' });
  if (!page.ok) return;
  const html = await page.clone().text();
  await c.put('/', page);
  const first = [...assetNames(html)];
  await c.addAll(first.map(n => `/assets/${n}`)).catch(() => {});
  // отложенные экраны (вход, статистика…) — их имена внутри стартового JS; без них без сети открылся бы пустой экран
  const more = new Set();
  for (const n of first) if (n.endsWith('.js')) { const r = await c.match(`/assets/${n}`); if (r) for (const x of assetNames(await r.text())) if (!first.includes(x)) more.add(x); }
  await c.addAll([...more].map(n => `/assets/${n}`)).catch(() => {});
};
// после обновления — убираем из кэша файлы прошлых сборок: оставляем только то, на что ссылаются index.html и его JS
const prune = async () => {
  const c = await caches.open(SHELL), page = await c.match('/');
  if (!page) return;
  const keep = assetNames(await page.text());
  for (const n of [...keep]) if (!n.endsWith('.woff2')) { const r = await c.match(`/assets/${n}`); if (r) for (const x of assetNames(await r.text())) keep.add(x); }
  for (const req of await c.keys()) { const p = new URL(req.url).pathname; if (p.startsWith('/assets/') && !keep.has(p.slice(8))) await c.delete(req); }
};
self.addEventListener('install', e => { e.waitUntil(install()); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== SHELL).map(k => caches.delete(k)))).then(prune).catch(() => {}).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate') {
    // свежая страница приложения — в кэш (не /privacy.html и не 404); если сборка сменилась без нового sw.js, старые файлы тоже убираем
    const shell = !/\.\w+$/.test(u.pathname);
    e.respondWith(fetch(e.request).then(r => { if (r.ok && shell) { const copy = r.clone(); e.waitUntil(caches.open(SHELL).then(c => c.put('/', copy)).then(prune).catch(() => {})); } return r; }).catch(() => caches.match('/')));
    return;
  }
  if (u.pathname.startsWith('/assets/')) e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => { if (r.ok) { const copy = r.clone(); caches.open(SHELL).then(c => c.put(e.request, copy)); } return r; })));
});

/* напоминания: сервер присылает { title, body, url, tag } */
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { m = { title: 'Lumi', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(m.title || 'Lumi', {
    body: m.body || '', tag: m.tag || undefined, icon: '/icon-192.png', badge: '/icon-192.png',
    data: { url: typeof m.url === 'string' && m.url.startsWith('/') ? m.url : '/' }
  }));
});
// нажатие: открытое окно переходит в нужный раздел, иначе открываем новое
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const w = list.find(c => new URL(c.url).origin === location.origin);
    if (w) { w.postMessage({ nav: new URL(url, location.origin).hash.slice(1) }); return w.focus(); }
    return self.clients.openWindow(url);
  }));
});
