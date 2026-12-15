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
  // Old caches are deleted only after this cache's warmup completes (see the
  // message handler), so an update never leaves a half-warmed cache as the
  // only offline copy.
  event.waitUntil(self.clients.claim());
});

const HTML_PATH_RE = /(?:^|\/)(?:index\.html?)?$/i;

async function isValidCachedResponse(res, pathname) {
  if (!res || res.status !== 200 || res.type !== 'basic') return false;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const isHtmlAsset = pathname === '/' || pathname.endsWith('/') || HTML_PATH_RE.test(pathname);
  if (!isHtmlAsset && ct.includes('text/html')) return false;
  let buf;
  try {
    buf = await res.arrayBuffer();
  } catch {
    return false;
  }
  if (!buf || buf.byteLength === 0) return false;
  const clHeader = res.headers.get('content-length');
  if (clHeader !== null) {
    const expected = Number(clHeader);
    if (Number.isFinite(expected) && expected > 0 && buf.byteLength < expected) {
      return false;
    }
  }
  if (/\.json$/i.test(pathname)) {
    let parsed;
    try {
      parsed = JSON.parse(new TextDecoder().decode(buf));
    } catch {
      return false;
    }
    if (pathname.endsWith('/core-atlas.json')) {
      if (!parsed || !Array.isArray(parsed.pages) || parsed.pages.length === 0) return false;
      if (!parsed.frames || typeof parsed.frames !== 'object' || Array.isArray(parsed.frames) || Object.keys(parsed.frames).length === 0) return false;
      if (!parsed.pages.every((p) => p && typeof p === 'object' && typeof p.file === 'string' && p.file.length > 0)) return false;
      const frameFields = ['page', 'x', 'y', 'w', 'h', 'trimX', 'trimY', 'origW', 'origH'];
      for (const frame of Object.values(parsed.frames)) {
        if (!frame || typeof frame !== 'object') return false;
        if (!frameFields.every((k) => typeof frame[k] === 'number' && Number.isFinite(frame[k]))) return false;
      }
    }
  }
  if (/\.m4a$/i.test(pathname)) {
    const bytes = new Uint8Array(buf, 4, Math.min(4, Math.max(0, buf.byteLength - 4)));
    const isFtyp = bytes.length === 4 && bytes[0] === 0x66 && bytes[1] === 0x74 && bytes[2] === 0x79 && bytes[3] === 0x70;
    if (!isFtyp) return false;
  }
  if (!isHtmlAsset) {
    const head = new TextDecoder().decode(buf.slice(0, 64)).trimStart().toLowerCase();
    if (head.startsWith('<!doctype') || head.startsWith('<html')) return false;
  }
  return true;
}

async function warmAssetList(urls) {
  if (!Array.isArray(urls) || urls.length === 0) return 0;
  const cache = await caches.open(CACHE_NAME);
  let failures = 0;
  let idx = 0;
  const concurrency = 2;
  const workers = Array.from({ length: Math.min(concurrency, urls.length) }, async () => {
    while (idx < urls.length) {
      const url = urls[idx++];
      try {
        const pathname = new URL(url, self.location.href).pathname;
        const matchOpts = url === './' ? { ignoreSearch: true, ignoreVary: true } : { ignoreVary: true };
        const hit = await cache.match(url, matchOpts);
        let hadCorruptHit = false;
        if (hit) {
          if (await isValidCachedResponse(hit.clone(), pathname)) continue;
          hadCorruptHit = true;
          await cache.delete(url, matchOpts).catch(() => {});
        }
        const res = await fetch(url, { cache: hadCorruptHit ? 'reload' : 'force-cache' });
        if (await isValidCachedResponse(res.clone(), pathname)) {
          await cache.put(url, res.clone());
        } else {
          failures++;
        }
      } catch {
        failures++;
      }
    }
  });
  await Promise.all(workers);
  return failures;
}

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || (data.type !== 'WARM_BOOT' && data.type !== 'WARM_SHELL')) return;
  const list = data.type === 'WARM_BOOT' ? BOOT_ASSETS : SHELL_ASSETS;
  const replyPort = event.ports && event.ports[0];
  event.waitUntil(
    (async () => {
      const failures = await warmAssetList(list);
      if (failures === 0) {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
      }
      try {
        replyPort?.postMessage({ ok: failures === 0, failures, type: data.type });
      } catch {
        // Ignore closed channel
      }
    })(),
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
      const matchOpts = req.mode === 'navigate' ? { ignoreSearch: true, ignoreVary: true } : { ignoreVary: true };
      const cached = await cache.match(req, matchOpts);
      let hadCorruptHit = false;
      if (cached) {
        if (await isValidCachedResponse(cached.clone(), url.pathname)) {
          return cached;
        }
        hadCorruptHit = true;
        await cache.delete(req, matchOpts).catch(() => {});
      }
      try {
        const res = hadCorruptHit && req.mode !== 'navigate'
          ? await fetch(req.url, { cache: 'reload', credentials: 'same-origin' })
          : await fetch(req);
        if (await isValidCachedResponse(res.clone(), url.pathname)) {
          await cache.put(req, res.clone()).catch(() => {});
        }
        return res;
      } catch (err) {
        const fallback = await cache.match('./', { ignoreSearch: true, ignoreVary: true });
        if (req.mode === 'navigate' && fallback) return fallback;
        throw err;
      }
    })(),
  );
});
