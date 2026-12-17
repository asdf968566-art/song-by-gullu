// MediOrder service worker: opens without internet (last pages and the medicine list) and shows notifications.
const CACHE = 'mediorder-v1';
const SHELL = ['/', '/manifest.webmanifest', '/icon-192.png', '/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => undefined));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // App files have their hash in the name: cache first.
  if (url.pathname.startsWith('/assets/')) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    })));
    return;
  }
  // Pages: network first so updates show at once, the saved copy without internet.
  e.respondWith(fetch(req).then((res) => {
    if (res.ok && (req.mode === 'navigate' || SHELL.includes(url.pathname))) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req.mode === 'navigate' ? '/' : req, copy));
    }
    return res;
  }).catch(() => caches.match(req.mode === 'navigate' ? '/' : req).then((hit) => hit || caches.match('/'))));
});

self.addEventListener('push', (e) => {
  let msg = { title: 'MediOrder', body: '', link: '' };
  try { msg = { ...msg, ...e.data.json() }; } catch { /* plain push */ }
  e.waitUntil(self.registration.showNotification(msg.title, {
    body: msg.body,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { link: msg.link || '#/' },
    tag: msg.link || undefined,
    renotify: !!msg.link,
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const link = (e.notification.data && e.notification.data.link) || '#/';
  const target = new URL('/' + (link.startsWith('#') ? link : '#' + link), location.origin).href;
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      if (new URL(c.url).origin === location.origin) {
        await c.focus();
        c.postMessage({ type: 'open', link });
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
