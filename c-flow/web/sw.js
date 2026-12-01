// Increment the version when releasing any change to precached files.
const PREFIX = 'modo-onibus:' + self.registration.scope + ':';
const CACHE = PREFIX + 'v4';
const FILES = [
  './index.html',
  './manifest.json',
  './banco_estudos.json',
  './assets/app.css',
  './assets/tailwind.css',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/icon-maskable-512.png',
  './js/app.js',
  './js/model.js',
  './js/storage.js',
  './js/export.js',
  './js/view.js',
  './js/dashboard.js',
  './js/catalog.js'
].map(path => new URL(path, self.registration.scope).href);
const entry = FILES[0];
const known = new Set(FILES);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // A new version becomes available only after every dependency has been cached.
    await cache.addAll(FILES.map(url => new Request(url, { cache: 'reload' })));
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.href.startsWith(self.registration.scope)) return;
  const navigation = request.mode === 'navigate' && (url.pathname === new URL(entry).pathname
    || url.pathname === new URL(self.registration.scope).pathname);
  if (!navigation && !known.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    return await cache.match(navigation ? entry : request) || fetch(request);
  })());
});
