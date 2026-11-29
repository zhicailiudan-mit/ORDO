const CACHE_PREFIX = 'ordo-shell-';
const SHELL_CACHE = `${CACHE_PREFIX}v17`;
const SHELL_ASSETS = new Set([
  '/',
  '/index.html',
  '/app.css',
  '/app.js',
  '/api.js',
  '/auth-ui.js',
  '/markdown.js',
  '/model-picker.js',
  '/render.js',
  '/workbench.js',
  '/exam-sheet.js',
  '/turn-details.js',
  '/detail-ui.js',
  '/input-panel.js',
  '/change-record.js',
  '/learning-route.js',
  '/agency.css',
  '/manifest.webmanifest',
  '/icon.svg',
  '/icon-180.png',
  '/icon-192.png',
  '/icon-512.png',
]);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll([...SHELL_ASSETS]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== SHELL_CACHE).map((k) => caches.delete(k)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Strictly never intercept or cache API calls, SSE streams, or tokenized URLs.
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.search) return;
  if (!SHELL_ASSETS.has(url.pathname)) return;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(request)),
  );
});
