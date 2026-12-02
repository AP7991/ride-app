// Service worker: network-first so new code on GitHub is picked up immediately,
// with a cached copy as a fallback when the phone is offline.
const CACHE = 'chubra-shell';
const SHELL = [
  './', 'index.html', 'privacy.html', 'css/styles.css', 'manifest.webmanifest',
  'js/app.js', 'js/config.js', 'js/util.js', 'js/pricing.js', 'js/map.js', 'js/update.js',
  'js/data.js', 'js/backend-demo.js', 'js/backend-firebase.js',
  'vendor/firebase.js', 'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css',
  'vendor/maplibre/maplibre-gl.js', 'vendor/maplibre/maplibre-gl.css', 'vendor/maplibre/leaflet-maplibre-gl.js',
  'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // maps, search, Firebase: straight to network
  if (url.pathname.endsWith('/version.json')) return; // always live
  e.respondWith(
    fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || (req.mode === 'navigate' ? caches.match('index.html') : Response.error()))),
  );
});
