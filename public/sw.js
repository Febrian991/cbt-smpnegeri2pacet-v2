// Service Worker untuk PWA & Caching Responsif + Mode Ujian Offline CBT
const CACHE_NAME = 'cbt-pwa-v4.60';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './css/tailwind-built.css?v=4.57',
  './css/styles.css?v=4.59',
  './js/supabase-umd-compat.js?v=4.58',
  './js/default-questions.js?v=3.51',
  './js/default-teachers.js?v=4.07',
  './js/default-students.js?v=4.60',
  './js/supabase-config.js?v=4.60',
  './js/exam-engine.js?v=4.58',
  './js/admin.js?v=4.59',
  './js/app.js?v=4.60',
  './manifest.json',
  './icons/icon.svg',
  './assets/dev-emblem-mf.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        ASSETS_TO_CACHE.map((assetUrl) =>
          fetch(new Request(assetUrl, { cache: 'no-cache' }))
            .then((res) => {
              if (res && res.ok) {
                return cache.put(assetUrl, res.clone());
              }
              return null;
            })
            .catch(() => null)
        )
      )
    )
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
          return null;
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
    fetch(event.request)
      .then((res) => {
        if (res && res.ok && (res.type === 'basic' || res.type === 'default')) {
          const resCopy = res.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, resCopy).catch(() => {});
          }).catch(() => {});
        }
        return res;
      })
      .catch(() =>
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
