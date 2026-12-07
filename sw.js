/* Service worker : tout garder sur l'appareil pour l'usage hors ligne */
const VERSION = '0a2735bcc4';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'worker.js', 'glossary.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
const SHELL_CACHE = 'atpl-shell-' + VERSION, DATA_CACHE = 'atpl-data';
self.addEventListener('install', (e) => { e.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('atpl-shell-') && k !== SHELL_CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const p = url.pathname;
  if (/\/data\/(catalog\.bin|keyinfo\.json)$/.test(p)) { e.respondWith(networkFirst(e.request, url.origin + p)); return; }
  if (/\/(data|pdf|vendor)\//.test(p)) { e.respondWith(cacheFirst(e.request)); return; }
  e.respondWith(staleWhileRevalidate(e.request));
});
async function networkFirst(req, key) {
  const c = await caches.open(DATA_CACHE);
  try { const r = await fetch(req, { cache: 'no-store' }); if (r.ok) { await c.put(key, r.clone()); return r; } throw 0; }
  catch (_) { const m = await c.match(key); return m || new Response('offline', { status: 503 }); }
}
async function cacheFirst(req) {
  const c = await caches.open(DATA_CACHE);
  const m = await c.match(req); if (m) return m;
  const r = await fetch(req); if (r.ok) { c.put(req, r.clone()); pruneLater(req.url); } return r;
}
// supprime les anciennes versions d'un même fichier de données
async function pruneLater(u) {
  const base = u.split('?')[0]; const c = await caches.open(DATA_CACHE);
  for (const k of await c.keys()) if (k.url.split('?')[0] === base && k.url !== u) c.delete(k);
}
async function staleWhileRevalidate(req) {
  const c = await caches.open(SHELL_CACHE);
  const m = await c.match(req, { ignoreSearch: true });
  const net = fetch(req).then((r) => { if (r.ok) c.put(req, r.clone()); return r; }).catch(() => m);
  return m || net;
}
