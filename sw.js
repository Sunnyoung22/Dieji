/* 蝶迹 service worker
   Network-first for same-origin GET requests, with an offline fallback from
   the app-shell cache. Online users always receive the latest deployment. */
const CACHE_VERSION = 'dieji-app-v2.1.0';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/styles.css',
  './assets/lab.css',
  './assets/regimen.css',
  './assets/wellbeing.css',
  './assets/care.css',
  './assets/pages-sync.css',
  './assets/pages-sync.js',
  './assets/first-sync.js',
  './assets/sync-merge.js',
  './assets/journey.js',
  './assets/data.js',
  './assets/charts.js',
  './assets/app.js',
  './assets/favicon.svg',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/icon-maskable-512.png',
  './assets/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('dieji-app-v') && key !== CACHE_VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const resource = APP_SHELL.map(path => new URL(path, self.registration.scope).href)
    .find(path => path === url.origin + url.pathname);
  if (!resource) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          if (!url.search) caches.open(CACHE_VERSION).then((cache) => cache.put(resource, copy));
        }
        return response;
      })
      .catch(async () => {
        const cache = await caches.open(CACHE_VERSION);
        const cached = await cache.match(resource);
        if (cached) return cached;
        if (request.mode === 'navigate') {
          return (await cache.match('./index.html')) || Response.error();
        }
        return Response.error();
      })
  );
});
