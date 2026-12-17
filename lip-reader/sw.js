// Service worker: guarda la app y el detector de caras para usarla sin internet.

const VERSION = '1.0.0';
const APP_CACHE = `lector-app-${VERSION}`;
const CDN_CACHE = 'lector-cdn-1';

const APP_FILES = [
  './',
  'index.html',
  'style.css',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch.png',
  'js/app.js',
  'js/camera.js',
  'js/classifier.js',
  'js/features.js',
  'js/geometry.js',
  'js/live.js',
  'js/mouthview.js',
  'js/segmenter.js',
  'js/settings.js',
  'js/speech.js',
  'js/store.js',
  'js/subtitles.js',
  'js/tracker.js',
  'js/train.js',
  'js/ui.js',
  'js/video.js',
];

// Archivos de MediaPipe y del modelo: llevan la versión en la dirección y no cambian.
const CDN = [
  /^https:\/\/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@[\d.]+\//,
  /^https:\/\/storage\.googleapis\.com\/mediapipe-models\//,
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP_CACHE);
    await cache.addAll(APP_FILES);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('lector-app-') && name !== APP_CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

async function cacheFirst(request) {
  const cache = await caches.open(CDN_CACHE);
  const hit = await cache.match(request, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(request);
  if (res.status === 200 || res.type === 'opaque') await cache.put(request, res.clone());
  return res;
}

// Primero la red (para tener siempre la última versión) y, sin conexión, lo guardado.
async function networkFirst(request) {
  const cache = await caches.open(APP_CACHE);
  try {
    const res = await fetch(request);
    if (res.status === 200) await cache.put(request, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return hit;
    if (request.mode === 'navigate') {
      const index = await cache.match('index.html');
      if (index) return index;
    }
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  // Las peticiones parciales (videos) van directas a la red.
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = request.url;
  if (CDN.some((re) => re.test(url))) {
    event.respondWith(cacheFirst(request));
  } else if (new URL(url).origin === self.location.origin) {
    event.respondWith(networkFirst(request));
  }
});
