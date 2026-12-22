// Galla service worker: the app opens and bills without internet. All shop data lives in IndexedDB
// (see src/lib/store.ts); this only keeps the app's own files.
// The build number changes the cache name, so a new version replaces the old files.
const CACHE = 'galla-v1-__BUILD__';
const SHELL = ['/', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(SHELL).catch(() => undefined);
    // Also keep every app file (PDF, Excel, barcode reader), so they work offline from the first day.
    try {
      const files = await (await fetch('/precache.json', { cache: 'no-store' })).json();
      for (const f of files) await c.add(f).catch(() => undefined);
    } catch { /* fetched again on first use */ }
  })());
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
  // App files have their hash in the name: cache first (the barcode reader's wasm too).
  if (url.pathname.startsWith('/assets/')) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    })));
    return;
  }
  // The page: network first so updates show at once, the saved copy without internet (3 s at most on a bad line).
  e.respondWith((async () => {
    const key = req.mode === 'navigate' ? '/' : req;
    try {
      const res = await Promise.race([
        fetch(req),
        new Promise((_, bad) => setTimeout(() => bad(new Error('slow')), 3000)),
      ]);
      if (res.ok && (req.mode === 'navigate' || SHELL.includes(url.pathname))) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(key, copy));
      }
      return res;
    } catch {
      return (await caches.match(key)) || (await caches.match('/')) || fetch(req);
    }
  })());
});
