// Offline support: network-first for every same-origin GET, falling back to the cache when offline.
// Successful responses are cached as they pass, so an update on the server is used as soon as it is
// reachable and the cache only matters offline.
const CACHE = 'atlas-v1';
// version.json (build stamp) is deliberately not in SHELL: like everything else it is network-first and only
// cached as it passes, so online the footer always names the build actually served.
// Seeded at install so the first visit already works offline (the page loads these before the worker
// controls it). Paths are relative to this file, so the site works under any sub-path.
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'labels.js', 'quiz.js', 'store.js', 'describe.js', 'manifest.json', 'manifest.webmanifest',
  'icon.svg', 'vendor/three.module.min.js', 'vendor/jsm/controls/OrbitControls.js', 'vendor/jsm/loaders/GLTFLoader.js',
  'vendor/jsm/loaders/DRACOLoader.js', 'vendor/jsm/utils/BufferGeometryUtils.js',
  'vendor/draco/draco_wasm_wrapper.js', 'vendor/draco/draco_decoder.wasm', 'vendor/draco/draco_decoder.js'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL);
    const manifest = await (await fetch('manifest.json')).json();   // default systems' models
    await cache.addAll(manifest.systems.filter((s) => s.default).map((s) => s.file));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') {
        const copy = res.clone();
        e.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)));
      }
      return res;
    } catch (err) {
      const hit = await caches.match(req) || (req.mode === 'navigate' && await caches.match('./'));
      if (hit) return hit;
      // build stamp never seen online by this worker: "no stamp" rather than a failed request
      if (new URL(req.url).pathname.endsWith('/version.json')) return new Response('null', { headers: { 'Content-Type': 'application/json' } });
      throw err;
    }
  })());
});
