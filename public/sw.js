const CACHE_NAME = 'jellygo-__BUILD_HASH__';
const BOOT_ASSETS = __BOOT_ASSETS__;
const SHELL_ASSETS = __SHELL_ASSETS__;
const BUNDLES = __BUNDLES__;
const ASSET_SIZES = __ASSET_SIZES__;
const BUNDLE_PATHS = Object.values(BUNDLES).map((b) => b.url.replace(/^\.\//, ''));

let cacheOpenPromise = null;
function getCache() {
  if (!cacheOpenPromise) {
    cacheOpenPromise = caches.open(CACHE_NAME).catch((err) => {
      cacheOpenPromise = null;
      throw err;
    });
  }
  return cacheOpenPromise;
}

const SCOPE_PATH = new URL('./', self.location.href).pathname.replace(/\/+$/, '') || '/';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.opus': 'audio/ogg',
};

function relPathFromPathname(pathname) {
  let clean = pathname.replace(/\/{2,}/g, '/');
  if (clean.length > 1) clean = clean.replace(/\/+$/, '');
  if (SCOPE_PATH !== '/' && (clean === SCOPE_PATH || clean.startsWith(SCOPE_PATH + '/'))) {
    const rest = clean.slice(SCOPE_PATH.length);
    return rest || '/';
  }
  return clean || '/';
}

function mimeForPath(pathname) {
  const m = pathname.match(/(\.[a-z0-9]+)$/i);
  if (m) {
    const ct = MIME_TYPES[m[1].toLowerCase()];
    if (ct) return ct;
  }
  const rel = relPathFromPathname(pathname);
  return rel === '/' || pathname.endsWith('/') ? 'text/html; charset=utf-8' : 'application/octet-stream';
}

function isStampedValid(res) {
  return Boolean(
    res &&
      res.status === 200 &&
      (res.type === 'basic' || res.type === 'default') &&
      res.headers.get('x-jg-validated') === '1',
  );
}

function buildValidatedResponse(buf, pathname, existingContentType) {
  const isGeneric =
    !existingContentType ||
    existingContentType.split(';')[0].trim().toLowerCase() === 'application/octet-stream';
  const ct = isGeneric ? mimeForPath(pathname) : existingContentType;
  const headers = new Headers({
    'Content-Type': ct,
    'Content-Length': String(buf.byteLength),
    'X-JG-Validated': '1',
  });
  if (/\.opus$/i.test(pathname)) headers.set('Accept-Ranges', 'bytes');
  return new Response(buf, { status: 200, headers });
}

async function sliceRangeResponse(cachedRes, rangeHeader, pathname) {
  const blob = await cachedRes.blob();
  const total = blob.size;
  const ct = cachedRes.headers.get('content-type') || mimeForPath(pathname);
  const m = /^bytes=(\d*)-(\d*)$/i.exec((rangeHeader || '').trim());
  if (!m || (!m[1] && !m[2])) {
    return new Response(blob, {
      status: 200,
      headers: {
        'Content-Type': ct,
        'Content-Length': String(total),
        'Accept-Ranges': 'bytes',
      },
    });
  }
  let start;
  let end;
  if (!m[1] && m[2]) {
    const suffix = Number(m[2]);
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= total) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${total}` },
    });
  }
  const sliced = blob.slice(start, end + 1, ct);
  return new Response(sliced, {
    status: 206,
    headers: {
      'Content-Type': ct,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': String(sliced.size),
      'Accept-Ranges': 'bytes',
    },
  });
}

async function precacheBestEffort(urls) {
  try {
    const cache = await getCache();
    for (const url of urls) {
      try {
        const res = await fetch(url);
        const pathname = new URL(url, self.location.href).pathname;
        const prepared = await validateAndPrepareResponse(res, pathname);
        if (prepared) {
          await cache.put(url, prepared);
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

async function validateAndPrepareResponse(res, pathname) {
  const decoded = decodePathname(pathname);
  if (decoded === null && /\.(js|css|opus|woff2)$/i.test(pathname)) return null;
  const rawPath = decoded ?? pathname;
  const relPath = relPathFromPathname(rawPath);
  if (!res || res.status !== 200 || (res.type !== 'basic' && res.type !== 'default')) return null;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const isHtmlAsset = relPath === '/' || rawPath.endsWith('/') || HTML_PATH_RE.test(relPath);
  if (!isHtmlAsset && ct.includes('text/html')) return null;
  let buf;
  try {
    buf = await res.arrayBuffer();
  } catch {
    return null;
  }
  if (!buf || buf.byteLength === 0) return null;
  const clHeader = res.headers.get('content-length');
  if (clHeader !== null) {
    const expected = Number(clHeader);
    if (Number.isFinite(expected) && expected > 0 && buf.byteLength < expected) {
      return null;
    }
  }
  if (isHtmlAsset || /\.(js|css|opus|woff2)$/i.test(relPath)) {
    const expectedSize =
      ASSET_SIZES[relPath] ??
      (isHtmlAsset ? ASSET_SIZES['/index.html'] : undefined) ??
      Object.entries(ASSET_SIZES).find(([key]) => relPath.toLowerCase().endsWith(key.toLowerCase()))?.[1];
    if (expectedSize !== undefined && buf.byteLength !== expectedSize) return null;
  }
  if (/\.json$/i.test(relPath)) {
    let parsed;
    try {
      parsed = JSON.parse(new TextDecoder().decode(buf));
    } catch {
      return null;
    }
    if (relPath.endsWith('/core-atlas.json')) {
      if (!parsed || !Array.isArray(parsed.pages) || parsed.pages.length === 0) return null;
      if (!parsed.frames || typeof parsed.frames !== 'object' || Array.isArray(parsed.frames) || Object.keys(parsed.frames).length === 0) return null;
      if (!parsed.pages.every((p) => p && typeof p === 'object' && typeof p.file === 'string' && p.file.length > 0)) return null;
      const frameFields = ['page', 'x', 'y', 'w', 'h', 'trimX', 'trimY', 'origW', 'origH'];
      for (const frame of Object.values(parsed.frames)) {
        if (!frame || typeof frame !== 'object') return null;
        if (!frameFields.every((k) => typeof frame[k] === 'number' && Number.isFinite(frame[k]))) return null;
      }
    }
  }
  if (/\.opus$/i.test(relPath)) {
    const bytes = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
    const isOggS = bytes.length === 4 && bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53;
    if (!isOggS) return null;
  }
  if (/\.avif$/i.test(relPath)) {
    if (buf.byteLength < 12) return null;
    const bytes = new Uint8Array(buf, 4, 4);
    const isFtyp = bytes[0] === 0x66 && bytes[1] === 0x74 && bytes[2] === 0x79 && bytes[3] === 0x70;
    if (!isFtyp) return null;
  }
  if (!isHtmlAsset) {
    const head = new TextDecoder().decode(buf.slice(0, 64)).trimStart().toLowerCase();
    if (head.startsWith('<!doctype') || head.startsWith('<html')) return null;
  }
  return buildValidatedResponse(buf, rawPath, res.headers.get('content-type'));
}

async function isValidCachedResponse(res, pathname) {
  if (isStampedValid(res)) return true;
  return Boolean(await validateAndPrepareResponse(res, pathname));
}

async function deleteOldCaches() {
  const keys = await caches.keys();
  await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
}

async function queueCachePut(cache, pending, url, blob, concurrency, onFailure) {
  const pathname = new URL(url).pathname;
  const headers = new Headers({
    'Content-Type': mimeForPath(pathname),
    'Content-Length': String(blob.size),
    'X-JG-Validated': '1',
  });
  if (/\.opus$/i.test(pathname)) headers.set('Accept-Ranges', 'bytes');
  const p = cache
    .put(url, new Response(blob, { status: 200, headers }))
    .catch(() => {
      onFailure();
    })
    .finally(() => {
      pending.delete(p);
    });
  pending.add(p);
  if (pending.size >= concurrency) await Promise.race(pending);
}

async function warmAssetList(urls) {
  if (!Array.isArray(urls) || urls.length === 0) return 0;
  const cache = await getCache();
  let failures = 0;
  let idx = 0;
  const concurrency = 4;
  const workers = Array.from({ length: Math.min(concurrency, urls.length) }, async () => {
    while (idx < urls.length) {
      const url = urls[idx++];
      try {
        const pathname = new URL(url, self.location.href).pathname;
        const matchOpts = url === './' ? { ignoreSearch: true, ignoreVary: true } : { ignoreVary: true };
        const hit = await cache.match(url, matchOpts);
        let hadCorruptHit = false;
        if (hit) {
          if (isStampedValid(hit)) continue;
          const upgraded = await validateAndPrepareResponse(hit.clone(), pathname);
          if (upgraded) {
            await cache.put(url, upgraded).catch(() => {});
            continue;
          }
          hadCorruptHit = true;
          await cache.delete(url, matchOpts).catch(() => {});
        }
        let res = await fetch(url, { cache: hadCorruptHit ? 'reload' : 'force-cache' });
        let prepared = await validateAndPrepareResponse(res, pathname);
        if (!prepared && !hadCorruptHit) {
          res = await fetch(url, { cache: 'reload' });
          prepared = await validateAndPrepareResponse(res, pathname);
        }
        if (prepared) {
          await cache.put(url, prepared);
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

async function missingAssets(cache, assetList = SHELL_ASSETS) {
  const keys = await cache.keys();
  const have = new Set(keys.map((req) => req.url));
  const missing = [];
  for (const url of assetList) {
    const full = absUrl(url);
    if (!have.has(full)) missing.push(url);
  }
  return missing;
}

async function missingShellAssets(cache) {
  return missingAssets(cache, SHELL_ASSETS);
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
    if (rem > 0) throw new Error('bundle truncated');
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

function openBundleTarStream(res) {
  const reader = res.body.getReader();
  const initialChunks = [];
  let initialLen = 0;

  return (async () => {
    while (initialLen < 263) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength) {
        initialChunks.push(value);
        initialLen += value.byteLength;
      }
    }
    const head = new Uint8Array(initialLen);
    let off = 0;
    for (const c of initialChunks) {
      head.set(c, off);
      off += c.byteLength;
    }

    const isGzip = head.byteLength >= 2 && head[0] === 0x1f && head[1] === 0x8b;
    const isTar =
      head.byteLength >= 262 &&
      head[257] === 0x75 &&
      head[258] === 0x73 &&
      head[259] === 0x74 &&
      head[260] === 0x61 &&
      head[261] === 0x72;

    if (!isGzip && !isTar) {
      try {
        await reader.cancel();
      } catch {}
      throw new Error('The compressed data was not valid: incorrect header check.');
    }

    let headSent = false;
    const rawStream = new ReadableStream({
      async pull(controller) {
        if (!headSent) {
          headSent = true;
          if (head.byteLength > 0) {
            controller.enqueue(head);
            return;
          }
        }
        const { value, done } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    });

    const tarStream = isGzip ? rawStream.pipeThrough(new DecompressionStream('gzip')) : rawStream;
    return tarStream.getReader();
  })();
}

function isValidBundlePart(rel, parts) {
  if (/\.opus$/i.test(rel)) {
    const head = new Uint8Array(4);
    let filled = 0;
    for (const p of parts) {
      for (let i = 0; i < p.byteLength && filled < 4; i++) {
        head[filled++] = p[i];
      }
      if (filled >= 4) break;
    }
    if (filled < 4 || head[0] !== 0x4f || head[1] !== 0x67 || head[2] !== 0x67 || head[3] !== 0x53) {
      return false;
    }
  }
  return true;
}

async function warmBundleTier(tierName) {
  const tier = BUNDLES[tierName];
  if (!tier) return { ok: false, failures: 1, tier: tierName };
  const cache = await getCache();
  if ((await missingAssets(cache, tier.assets)).length === 0) {
    if ((await missingShellAssets(cache)).length === 0) await deleteOldCaches();
    return { ok: true, failures: 0, mode: 'cache', tier: tierName, entries: 0 };
  }
  if (typeof DecompressionStream !== 'function') {
    return { ok: false, failures: 1, unsupported: true, tier: tierName };
  }
  const bundleRel = tier.url.replace(/^\.\//, '');
  const res = await fetch(absUrl(tier.url));
  if (!res.ok || !res.body) throw new Error(`bundle ${tierName} fetch failed ${res.status}`);
  const reader = await openBundleTarStream(res);
  const stream = new TarByteStream(reader);
  const expected = new Set(tier.assets.map((u) => absUrl(u)));
  const concurrency = (self.navigator && self.navigator.hardwareConcurrency && self.navigator.hardwareConcurrency <= 2) ? 2 : 4;
  const pending = new Set();
  let failures = 0;
  let putFailures = 0;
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
    const want = expected.has(targetUrl) && rel !== bundleRel;
    const parts = await stream.takeParts(size);
    const pad = (512 - (size % 512)) % 512;
    if (pad) await stream.takeParts(pad);
    if (!want) continue;
    if (parts.length === 0) parts.push(new Uint8Array(0));
    if (!isValidBundlePart(rel, parts)) {
      failures++;
      continue;
    }
    kept++;
    try {
      await queueCachePut(cache, pending, targetUrl, new Blob(parts), concurrency, () => {
        putFailures++;
      });
    } catch {
      failures++;
    }
  }
  await Promise.all(pending);
  failures += putFailures;
  const missing = await missingAssets(cache, tier.assets);
  if (missing.length) failures += missing.length;
  if (entries !== tier.count) failures++;
  const shellComplete = failures === 0 && (await missingShellAssets(cache)).length === 0;
  if (shellComplete) await deleteOldCaches();
  return { ok: failures === 0, failures, mode: 'bundle', tier: tierName, entries, kept, missing: missing.length };
}

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || (data.type !== 'WARM_BOOT' && data.type !== 'WARM_SHELL' && data.type !== 'WARM_BUNDLE')) return;
  const replyPort = event.ports && event.ports[0];
  event.waitUntil(
    (async () => {
      let result;
      try {
        const tierName = typeof data.tier === 'string' && BUNDLES[data.tier] ? data.tier : null;
        if (data.type === 'WARM_BUNDLE') {
          if (tierName) {
            result = await warmBundleTier(tierName);
          } else {
            let totalFailures = 0;
            for (const name of ['core', 'story', 'tail']) {
              const r = await warmBundleTier(name);
              totalFailures += r.failures || (r.ok ? 0 : 1);
            }
            result = { ok: totalFailures === 0, failures: totalFailures, mode: 'bundle' };
          }
        } else {
          const list = data.type === 'WARM_BOOT' ? BOOT_ASSETS : (tierName ? BUNDLES[tierName].assets : SHELL_ASSETS);
          const failures = await warmAssetList(list);
          if (data.type === 'WARM_SHELL' && failures === 0) {
            const cache = await getCache();
            if ((await missingShellAssets(cache)).length === 0) await deleteOldCaches();
          }
          result = { ok: failures === 0, failures, mode: 'files', tier: tierName ?? undefined };
        }
      } catch (err) {
        result = { ok: false, failures: 1, error: String(err && err.message || err), tier: data.tier };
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
  if (BUNDLE_PATHS.some((p) => url.pathname.endsWith('/' + p))) return;

  const rangeHeader = req.headers.get('range');
  event.respondWith(
    (async () => {
      const cache = await getCache();
      const matchOpts = req.mode === 'navigate' ? { ignoreSearch: true, ignoreVary: true } : { ignoreVary: true };
      const cached = await cache.match(req, matchOpts);
      let hadCorruptHit = false;
      if (cached) {
        if (isStampedValid(cached)) {
          return rangeHeader ? sliceRangeResponse(cached, rangeHeader, url.pathname) : cached;
        }
        const upgraded = await validateAndPrepareResponse(cached.clone(), url.pathname);
        if (upgraded) {
          const cacheKey = req.mode === 'navigate' ? absUrl('./') : req;
          await cache.put(cacheKey, upgraded.clone()).catch(() => {});
          return rangeHeader ? sliceRangeResponse(upgraded, rangeHeader, url.pathname) : upgraded;
        }
        hadCorruptHit = true;
        await cache.delete(req, matchOpts).catch(() => {});
      }
      try {
        const fetchTarget = rangeHeader ? req.url : req;
        let res = hadCorruptHit && req.mode !== 'navigate'
          ? await fetch(req.url, { cache: 'reload', credentials: 'same-origin' })
          : rangeHeader
            ? await fetch(fetchTarget, { credentials: 'same-origin' })
            : await fetch(req);
        let fallbackRes = res.clone();
        let prepared = await validateAndPrepareResponse(res, url.pathname);
        if (!prepared && req.mode === 'navigate') {
          res = await fetch(req.url, { cache: 'reload', credentials: 'same-origin' });
          fallbackRes = res.clone();
          prepared = await validateAndPrepareResponse(res, url.pathname);
        }
        if (prepared) {
          const cacheKey = req.mode === 'navigate' ? absUrl('./') : req.url.split('?')[0];
          await cache.put(cacheKey, prepared.clone()).catch(() => {});
          return rangeHeader ? sliceRangeResponse(prepared, rangeHeader, url.pathname) : prepared;
        }
        return fallbackRes;
      } catch (err) {
        const fallback = await cache.match('./', { ignoreSearch: true, ignoreVary: true });
        if (req.mode === 'navigate' && fallback) return fallback;
        throw err;
      }
    })(),
  );
});
