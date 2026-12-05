// Service Worker untuk PWA & Caching Responsif CBT
const CACHE_NAME = 'cbt-pwa-v4.53';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './css/tailwind-built.css',
  './css/styles.css',
  './js/default-questions.js',
  './js/default-teachers.js',
  './js/default-students.js',
  './js/supabase-config.js',
  './js/exam-engine.js',
  './js/admin.js',
  './js/app.js',
  './manifest.json',
  './icons/icon.svg',
  './assets/dev-emblem-mf.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(ASSETS_TO_CACHE).catch(err => console.log('Pre-caching assets:', err));
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  let reqUrl = null;
  try {
    reqUrl = new URL(event.request.url);
    if (reqUrl.origin !== self.location.origin) return;
    if (reqUrl.pathname.startsWith('/api/')) return;
    const acceptHdr = String(event.request.headers.get('accept') || '').toLowerCase();
    if (acceptHdr.includes('text/event-stream')) return;
  } catch (e) {
    return;
  }

  event.respondWith(
    fetch(event.request).catch(() =>
      caches.match(event.request, { ignoreSearch: true }).then((res) => {
        if (res) return res;
        if (event.request.mode === 'navigate') {
          return caches.match('./index.html', { ignoreSearch: true });
        }
        return Response.error();
      })
    )
  );
});
