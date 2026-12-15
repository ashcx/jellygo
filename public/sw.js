const CACHE_NAME = 'jellygo-__BUILD_HASH__';
const BOOT_ASSETS = __BOOT_ASSETS__;
const SHELL_ASSETS = __SHELL_ASSETS__;

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(['./', './manifest.webmanifest']).catch(() => {})),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function warmAssetList(urls) {
  if (!Array.isArray(urls) || urls.length === 0) return;
  const cache = await caches.open(CACHE_NAME);
  let idx = 0;
  const concurrency = 2;
  const workers = Array.from({ length: Math.min(concurrency, urls.length) }, async () => {
    while (idx < urls.length) {
      const url = urls[idx++];
      try {
        const hit = await cache.match(url, url === './' ? { ignoreSearch: true } : undefined);
        if (hit) continue;
        const res = await fetch(url, { cache: 'force-cache' });
        if (res.ok && res.type === 'basic') {
          await cache.put(url, res.clone());
        }
      } catch {
        // Skip failed background item cleanly
      }
    }
  });
  await Promise.all(workers);
}

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || (data.type !== 'WARM_BOOT' && data.type !== 'WARM_SHELL')) return;
  const list = data.type === 'WARM_BOOT' ? BOOT_ASSETS : SHELL_ASSETS;
  const replyPort = event.ports && event.ports[0];
  event.waitUntil(
    warmAssetList(list).finally(() => {
      try {
        replyPort?.postMessage({ ok: true, type: data.type });
      } catch {
        // Ignore closed channel
      }
    }),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const matchOpts = req.mode === 'navigate' ? { ignoreSearch: true } : undefined;
      const cached = await cache.match(req, matchOpts);
      if (cached) return cached;
      try {
        const res = await fetch(req);
        if (res.ok && res.type === 'basic') {
          await cache.put(req, res.clone()).catch(() => {});
        }
        return res;
      } catch (err) {
        const fallback = await cache.match('./');
        if (req.mode === 'navigate' && fallback) return fallback;
        throw err;
      }
    })(),
  );
});
