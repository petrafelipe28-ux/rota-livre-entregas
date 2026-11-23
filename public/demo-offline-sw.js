const cacheName = 'rota-livre-guarulhos-v1';
const pilot = '/demo?mapa=guarulhos';

self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || request.headers.has('range')) return;

  if (request.mode === 'navigate' && url.pathname === '/demo' && url.searchParams.get('mapa') === 'guarulhos') {
    event.respondWith((async () => {
      const saved = await caches.match(pilot, { cacheName });
      if (!saved) return fetch(request);
      try {
        return await fetch(request, { signal: AbortSignal.timeout(3500) });
      } catch {
        return saved;
      }
    })());
  } else if (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/guarulhos/fonts/')
    || url.pathname === '/grupo-petra.png' || url.pathname === '/grupo-petra-simbolo.png') {
    event.respondWith((async () => (await caches.match(request, { cacheName })) ?? fetch(request))());
  }
});
