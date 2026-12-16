const CACHE_NAME = 'jellygo-__BUILD_HASH__';
const BOOT_ASSETS = __BOOT_ASSETS__;
const SHELL_ASSETS = __SHELL_ASSETS__;
const BUNDLE_URL = __BUNDLE_URL__;
const TAIL_COUNT = __TAIL_COUNT__;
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
  // Old caches are deleted only after this cache's warmup completes (see the
  // message handler), so an update never leaves a half-warmed cache as the
  // only offline copy.
  event.waitUntil(self.clients.claim());
});

const HTML_PATH_RE = /(?:^|\/)(?:index\.html?)?$/i;

function absUrl(url) {
  return new URL(url, self.location.href).href;
}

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
  if (/\.opus$/i.test(pathname)) {
    const bytes = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
    const isOggS = bytes.length === 4 && bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53;
    if (!isOggS) return false;
  }
  if (!isHtmlAsset) {
    const head = new TextDecoder().decode(buf.slice(0, 64)).trimStart().toLowerCase();
    if (head.startsWith('<!doctype') || head.startsWith('<html')) return false;
  }
  return true;
}

async function deleteOldCaches() {
  const keys = await caches.keys();
  await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
}

async function queueCachePut(cache, pending, url, blob, concurrency) {
  const p = cache.put(url, new Response(blob)).catch(() => false).then((r) => {
    pending.delete(p);
    return r !== false;
  });
  pending.add(p);
  if (pending.size >= concurrency) await Promise.race(pending);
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
        let res = await fetch(url, { cache: hadCorruptHit ? 'reload' : 'force-cache' });
        let valid = await isValidCachedResponse(res.clone(), pathname);
        if (!valid && !hadCorruptHit) {
          res = await fetch(url, { cache: 'reload' });
          valid = await isValidCachedResponse(res.clone(), pathname);
        }
        if (valid) {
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

async function missingShellAssets(cache) {
  const keys = await cache.keys();
  const have = new Set(keys.map((req) => req.url));
  const missing = [];
  for (const url of SHELL_ASSETS) {
    const full = absUrl(url);
    if (!have.has(full)) missing.push(url);
  }
  return missing;
}

// Streaming tar parser over a decompressed byte stream. Keeps memory bounded to
// one entry plus the bounded set of in-flight cache.put() promises.
class TarByteStream {
  constructor(reader) {
    this.reader = reader;
    this.parts = [];
    this.length = 0;
    this.done = false;
  }
  async pull() {
    if (this.done) return false;
    const { value, done } = await this.reader.read();
    if (done) {
      this.done = true;
      return false;
    }
    if (value && value.byteLength) {
      this.parts.push(value);
      this.length += value.byteLength;
    }
    return true;
  }
  async ensure(n) {
    while (this.length < n && !this.done) await this.pull();
    return this.length >= n;
  }
  async readBytes(n) {
    if (!(await this.ensure(n))) return null;
    const out = new Uint8Array(n);
    let off = 0;
    while (off < n) {
      const p = this.parts[0];
      const take = Math.min(p.byteLength, n - off);
      out.set(p.subarray(0, take), off);
      off += take;
      if (take === p.byteLength) this.parts.shift();
      else this.parts[0] = p.subarray(take);
      this.length -= take;
    }
    return out;
  }
  async takeParts(n) {
    const parts = [];
    let rem = n;
    while (rem > 0) {
      if (this.length === 0 && !(await this.pull())) break;
      const p = this.parts[0];
      const take = Math.min(p.byteLength, rem);
      parts.push(take === p.byteLength ? p : p.subarray(0, take));
      if (take === p.byteLength) this.parts.shift();
      else this.parts[0] = p.subarray(take);
      this.length -= take;
      rem -= take;
    }
    return parts;
  }
}

function tarOctal(bytes, start, len) {
  let s = '';
  for (let i = start; i < start + len; i++) {
    const c = bytes[i];
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  s = s.trim();
  if (!s) return 0;
  const n = parseInt(s, 8);
  return Number.isFinite(n) ? n : NaN;
}

function tarName(bytes) {
  let end = 0;
  while (end < 100 && bytes[end] !== 0) end++;
  let s = '';
  for (let i = 0; i < end; i++) s += String.fromCharCode(bytes[i]);
  return s;
}

async function warmBundle() {
  const cache = await caches.open(CACHE_NAME);
  if ((await missingShellAssets(cache)).length === 0) {
    return { ok: true, failures: 0, mode: 'cache', entries: 0 };
  }
  if (typeof DecompressionStream !== 'function') {
    return { ok: false, failures: 1, unsupported: true };
  }
  const res = await fetch(absUrl(BUNDLE_URL));
  if (!res.ok || !res.body) throw new Error(`bundle fetch failed ${res.status}`);
  const reader = res.body.pipeThrough(new DecompressionStream('gzip')).getReader();
  const stream = new TarByteStream(reader);
  const expected = new Set(SHELL_ASSETS.map((u) => absUrl(u)));
  const concurrency = (self.navigator && self.navigator.hardwareConcurrency && self.navigator.hardwareConcurrency <= 2) ? 2 : 4;
  const pending = new Set();
  let failures = 0;
  let entries = 0;
  let kept = 0;
  while (true) {
    const header = await stream.readBytes(512);
    if (!header) throw new Error('bundle truncated');
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) { allZero = false; break; }
    }
    if (allZero) break;
    const name = tarName(header);
    const size = tarOctal(header, 124, 12);
    if (!Number.isFinite(size) || size < 0) throw new Error('bad tar size');
    entries++;
    const rel = name.replace(/^\.\//, '');
    const targetUrl = absUrl(`./${rel}`);
    const want = expected.has(targetUrl) && rel !== BUNDLE_URL.replace(/^\.\//, '');
    const parts = await stream.takeParts(size);
    const pad = (512 - (size % 512)) % 512;
    if (pad) await stream.takeParts(pad);
    if (!want) continue;
    if (parts.length === 0) parts.push(new Uint8Array(0));
    kept++;
    try {
      const ok = await queueCachePut(cache, pending, targetUrl, new Blob(parts), concurrency);
      if (!ok) failures++;
    } catch {
      failures++;
    }
  }
  await Promise.all(pending);
  const missing = await missingShellAssets(cache);
  if (missing.length) failures += missing.length;
  if (entries !== TAIL_COUNT) failures++;
  return { ok: failures === 0, failures, mode: 'bundle', entries, kept, missing: missing.length };
}

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || (data.type !== 'WARM_BOOT' && data.type !== 'WARM_SHELL' && data.type !== 'WARM_BUNDLE')) return;
  const replyPort = event.ports && event.ports[0];
  event.waitUntil(
    (async () => {
      let result;
      try {
        if (data.type === 'WARM_BUNDLE') {
          result = await warmBundle();
          if (result.ok) await deleteOldCaches();
        } else {
          const list = data.type === 'WARM_BOOT' ? BOOT_ASSETS : SHELL_ASSETS;
          const failures = await warmAssetList(list);
          if (data.type === 'WARM_SHELL' && failures === 0) await deleteOldCaches();
          result = { ok: failures === 0, failures, mode: 'files' };
        }
      } catch (err) {
        result = { ok: false, failures: 1, error: String(err && err.message || err) };
      }
      try {
        replyPort?.postMessage({ ...result, type: data.type });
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
  if (url.pathname.endsWith('/' + BUNDLE_URL.replace(/^\.\//, ''))) return;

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
