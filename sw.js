const CACHE_NAME = 'horas-extras-v0.15-beta';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css',
  './js/config.js',
  './js/app.js',
  './js/db.js',
  './js/analytics.js',
  './js/charts.js',
  './js/llm.js',
  './assets/icon.svg',
  './assets/icon-192.png',
  './assets/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        APP_SHELL_ASSETS.map((asset) =>
          fetch(new Request(asset, { cache: 'no-cache' })).then((res) =>
            res.ok ? cache.put(asset, res) : undefined
          )
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((oldKey) => caches.delete(oldKey))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Nunca interceptar llamadas a la API de Gemini ni peticiones que no sean GET
  if (
    request.method !== 'GET' ||
    url.hostname === 'generativelanguage.googleapis.com'
  ) {
    return;
  }

  // Estrategia Network-first para archivos locales (facilita actualizaciones rápidas en pruebas)
  // con fallback a caché cuando el móvil está sin cobertura.
  if (url.origin === self.location.origin) {
    const fetchPromise =
      request.mode === 'navigate'
        ? fetch(request.url, {
            cache: 'no-cache',
            credentials: 'same-origin',
            redirect: 'follow'
          })
        : fetch(request, { cache: 'no-cache' });

    event.respondWith(
      fetchPromise
        .then((networkResponse) => {
          if (networkResponse && networkResponse.ok) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          if (request.mode === 'navigate' && networkResponse && networkResponse.redirected) {
            return new Response(networkResponse.body, {
              status: networkResponse.status,
              statusText: networkResponse.statusText,
              headers: networkResponse.headers
            });
          }
          return networkResponse;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  // Para librerías CDN externas (ej. Chart.js): Cache-first con actualización en segundo plano
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});
