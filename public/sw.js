const CACHE_NAME = 'jellygo-__BUILD_HASH__';
const BOOT_ASSETS = __BOOT_ASSETS__;
const SHELL_ASSETS = __SHELL_ASSETS__;
const ASSET_SIZES = __ASSET_SIZES__;

async function precacheBestEffort(urls) {
  try {
    const cache = await caches.open(CACHE_NAME);
    for (const url of urls) {
      try {
        const res = await fetch(url);
        const pathname = new URL(url, self.location.href).pathname;
        if (await isValidCachedResponse(res.clone(), pathname)) {
          await cache.put(url, res.clone());
        }
      } catch {}
    }
  } catch {}
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(precacheBestEffort(['./', './manifest.webmanifest']));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const HTML_PATH_RE = /(?:^|\/)(?:index\.html?)?$/i;

function decodePathname(pathname) {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

async function isValidCachedResponse(res, pathname) {
  const decoded = decodePathname(pathname);
  if (decoded === null && /\.(js|mp3|css)$/i.test(pathname)) return false;
  pathname = decoded ?? pathname;
  pathname = pathname.replace(/\/{2,}/g, '/');
  if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '');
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
  if (isHtmlAsset || /\.(js|mp3|css)$/i.test(pathname)) {
    const expectedSize =
      ASSET_SIZES[pathname] ??
      (isHtmlAsset ? ASSET_SIZES['/index.html'] : undefined) ??
      Object.entries(ASSET_SIZES).find(([key]) => pathname.toLowerCase().endsWith(key.toLowerCase()))?.[1];
    if (expectedSize !== undefined && buf.byteLength !== expectedSize) return false;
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
  if (/\.mp3$/i.test(pathname)) {
    const bytes = new Uint8Array(buf, 0, Math.min(3, buf.byteLength));
    const isId3 = bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
    const isFrameSync = bytes[0] === 0xff && bytes.length > 1 && (bytes[1] & 0xe0) === 0xe0;
    if (!isId3 && !isFrameSync) return false;
  }
  if (!isHtmlAsset) {
    const head = new TextDecoder().decode(buf.slice(0, 64)).trimStart().toLowerCase();
    if (head.startsWith('<!doctype') || head.startsWith('<html')) return false;
  }
  return true;
}

async function warmAssetList(urls) {
  if (!Array.isArray(urls) || urls.length === 0) return;
  const cache = await caches.open(CACHE_NAME);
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
        let res = await fetch(url, { cache: hadCorruptHit ? 'reload' : 'force-cache' });
        let valid = await isValidCachedResponse(res.clone(), pathname);
        if (!valid && !hadCorruptHit) {
          res = await fetch(url, { cache: 'reload' });
          valid = await isValidCachedResponse(res.clone(), pathname);
        }
        if (valid) {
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
        let res = hadCorruptHit && req.mode !== 'navigate'
          ? await fetch(req.url, { cache: 'reload', credentials: 'same-origin' })
          : await fetch(req);
        let valid = await isValidCachedResponse(res.clone(), url.pathname);
        if (!valid && req.mode === 'navigate') {
          res = await fetch(req.url, { cache: 'reload', credentials: 'same-origin' });
          valid = await isValidCachedResponse(res.clone(), url.pathname);
        }
        if (valid) {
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
