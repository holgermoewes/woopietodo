// WoopieTodo: hält die App-Dateien bereit, damit sie im Funkloch (z. B. im Supermarkt)
// weiter funktioniert. Immer zuerst das Netz; nur ohne Verbindung die gespeicherte Fassung.
// Daten (/api/…) werden nie hier gespeichert, die verwaltet die App selbst.
const CACHE = 'woopietodo-0.7.0';
const SHELL = ['/', '/app.js', '/icons.js', '/sky.js', '/style.css', '/icon.svg', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    for (const url of SHELL) {
      try {
        const res = await fetch(url, { credentials: 'same-origin', cache: 'no-cache' });
        if (res.ok && !res.redirected) await cache.put(url, res);
      } catch { /* später beim normalen Laden */ }
    }
  })());
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/login') || url.pathname === '/sw.js') return;
  event.respondWith((async () => {
    try {
      // Bei schwachem Netz nicht ewig warten, wenn eine gespeicherte Fassung da ist.
      const cachedFirst = req.mode === 'navigate' ? await caches.match('/') : await caches.match(req, { ignoreSearch: true });
      const res = await (cachedFirst
        ? Promise.race([fetch(req), new Promise((_, reject) => setTimeout(() => reject(new Error('langsam')), 5000))])
        : fetch(req));
      if (res.ok && !res.redirected && res.type === 'basic') {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(url.pathname === '/index.html' ? '/' : req, copy));
      }
      return res;
    } catch {
      const cached = await caches.match(req, { ignoreSearch: true })
        || (req.mode === 'navigate' ? await caches.match('/') : undefined);
      return cached || Response.error();
    }
  })());
});
