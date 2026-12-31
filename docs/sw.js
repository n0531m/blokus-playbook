// Offline-first Service Worker for Blokus AR Coach PWA
const CACHE_NAME = 'blokus-ar-v17';
const PRECACHE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './js/app.js',
  './js/ar_renderer.js',
  './js/board_tracker.js',
  './js/cloud_auth.js',
  './js/coach_client.js',
  './js/coach_core.js',
  './js/coach_worker.js',
  './js/color_scan.js',
  './js/dialogs.js',
  './js/game_tracker.js',
  './js/geometry.js',
  './js/i18n.js',
  './js/piece_scanner.js',
  './js/vision.js',
  './wasm/blokus_coach.mjs',
  './wasm/blokus_coach.wasm',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-512-maskable.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  // Network-first for HTML/JS/CSS/WASM so updates arrive promptly; fallback to cache offline
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request))
  );
});
