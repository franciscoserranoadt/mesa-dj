// Service worker: la app funciona sin conexión y los temas ya escuchados quedan guardados.
const APP = 'pulso-app-v11', TRACKS = 'pulso-tracks-v8';
const SHELL = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/config.js', 'js/keylock-worklet.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(APP).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => ![APP, TRACKS].includes(k)).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.pathname.endsWith('.mp3')) {
    e.respondWith(caches.open(TRACKS).then(async c => {
      const hit = await c.match(e.request); if (hit) return hit;
      const res = await fetch(e.request); if (res.ok) c.put(e.request, res.clone()); return res;
    }));
    return;
  }
  // red primero (para tener siempre la última versión), caché si no hay conexión
  e.respondWith(fetch(e.request).then(res => { if (res.ok && url.origin === location.origin) { const cp = res.clone(); caches.open(APP).then(c => c.put(e.request, cp)); } return res; })
    .catch(() => caches.match(e.request)));
});
