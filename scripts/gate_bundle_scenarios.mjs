#!/usr/bin/env node
// Scenario gate for the tail-bundle service-worker warm:
//   A normal: cold visit caches every shipped base file via one bundle request;
//     a reload on the warm cache does not re-download the bundle.
//   B bundle 404: per-file WARM_SHELL fallback still completes the cache.
//   C corrupt bundle bytes: decompression error falls back to per-file warm.
import { assertGpuRenderer, spawnGpuChrome } from './chrome_gpu.mjs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const PORT = Number(process.env.JG_SCENARIO_PORT || 4567);
const CDP = Number(process.env.JG_SCENARIO_CDP || 9367);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
  if (!ok) failed++;
};

async function walk(dir, base = dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p, base)));
    else out.push(path.relative(base, p));
  }
  return out;
}

const allFiles = (await walk(DIST)).sort();
const BUNDLE_RE = /^bundle-(core|story|tail)-[0-9a-f]{8}\.tar\.gz$/;
const bundleByRel = new Map();
for (const f of allFiles) {
  const m = f.match(BUNDLE_RE);
  if (m) bundleByRel.set(f, m[1]);
}
if (!['core', 'story', 'tail'].every((t) => [...bundleByRel.values()].includes(t))) {
  throw new Error(`missing tiered bundles in dist (${[...bundleByRel.keys()].join(',')}); run npm run build first`);
}
const expected = allFiles.filter((f) => f !== 'sw.js' && !bundleByRel.has(f));
const mime = (ext) => ext === '.html' ? 'text/html' : ext === '.js' ? 'text/javascript' : ext === '.css' ? 'text/css' : ext === '.svg' ? 'image/svg+xml' : ext === '.json' ? 'application/json' : ext === '.webmanifest' ? 'application/manifest+json' : ext === '.avif' ? 'image/avif' : ext === '.webp' ? 'image/webp' : ext === '.opus' ? 'audio/ogg' : ext === '.woff2' ? 'font/woff2' : 'application/octet-stream';

class CDPClient {
  constructor(wsUrl) { this.ws = new WebSocket(wsUrl); this.nextId = 1; this.pending = new Map(); this.listeners = new Map(); }
  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (p) { this.pending.delete(msg.id); msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result); }
      } else if (msg.method) for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params);
    });
  }
  on(m, fn) { (this.listeners.get(m) ?? this.listeners.set(m, []).get(m)).push(fn); }
  send(method, params = {}) { const id = this.nextId++; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  async eval(expr) { const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500)); return r.result?.value; }
  close() { this.ws.close(); }
}

async function waitFor(client, expr, timeout, label) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await client.eval(expr); if (last) return last; } catch { /* retry */ }
    await sleep(500);
  }
  throw new Error(`timeout ${label}: ${JSON.stringify(last)}`);
}

async function runScenario(name, mode) {
  const mountPrefix = mode === 'subpath' ? '/jellygo' : '';
  const baseUrl = `http://127.0.0.1:${PORT}${mountPrefix}/`;
  const needsSeed = mode === 'subpath' || mode === 'returning' || mode === 'partialTail404';
  const hits = { bundles: { core: 0, story: 0, tail: 0 }, bundleOrder: [], files: 0, distinctFiles: new Set(), nonSw: 0 };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
    if (needsSeed && url.pathname === '/__seed') {
      res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
      const seedScript =
        mode === 'subpath'
          ? `caches.open("jellygo-old00000").then(c=>c.put("/jellygo/stale",new Response("old"))).then(()=>{window.__seeded=true;});`
          : mode === 'returning'
            ? `localStorage.setItem("jellygo_save_v2",JSON.stringify({version:2,storySeen:true}));window.__seeded=true;`
            : `localStorage.clear();caches.open("jellygo-old00000").then(c=>c.put("/stale",new Response("old"))).then(()=>{window.__seeded=true;});`;
      res.end(`<!doctype html><script>${seedScript}</script>`);
      return;
    }
    if (mountPrefix && !url.pathname.startsWith(mountPrefix + '/')) {
      res.writeHead(404);
      res.end('nf');
      return;
    }
    const trimmed = mountPrefix ? url.pathname.slice(mountPrefix.length) : url.pathname;
    let rel = decodeURIComponent(trimmed).replace(/^\/+/, '');
    if (rel === '') rel = 'index.html';
    if (rel !== 'sw.js') hits.nonSw++;
    const tier = bundleByRel.get(rel);
    if (tier) {
      hits.bundles[tier]++;
      hits.bundleOrder.push(tier);
      if (mode === 'partialTail404' && tier === 'tail') {
        res.writeHead(404);
        res.end('nf');
        return;
      }
      if (mode === 'corrupt') {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
        res.end(Buffer.from('not-a-gzip-bundle'.repeat(4000)));
        return;
      }
      if (mode === 'gzipEncoding') {
        try {
          const buf = await fs.readFile(path.join(DIST, rel));
          res.writeHead(200, { 'content-type': 'application/x-tar', 'content-encoding': 'gzip', 'cache-control': 'no-store' });
          res.end(buf);
          return;
        } catch {
          res.writeHead(404);
          res.end('nf');
          return;
        }
      }
    } else if (rel.startsWith('assets/')) {
      hits.files++;
      hits.distinctFiles.add(rel);
    }
    try {
      const buf = await fs.readFile(path.join(DIST, rel));
      res.writeHead(200, { 'content-type': mime(path.extname(rel)), 'cache-control': 'no-store' });
      res.end(buf);
    } catch {
      res.writeHead(404);
      res.end('nf');
    }
  });
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const initialUrl = needsSeed ? `http://127.0.0.1:${PORT}/__seed` : baseUrl;
  const profile = `/tmp/opencode/jg_scenario_${name}_${process.pid}`;
  await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  const chrome = await spawnGpuChrome(
    '/usr/bin/google-chrome',
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      `--remote-debugging-port=${CDP}`,
      `--user-data-dir=${profile}`,
      '--window-size=1024,768',
      initialUrl,
    ],
    { detached: true, stdio: 'ignore' },
  );
  let client;
  try {
    let wsUrl = null;
    for (let i = 0; i < 100 && !wsUrl; i++) {
      try { const l = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json(); wsUrl = l.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl; } catch { /* retry */ }
      if (!wsUrl) await sleep(250);
    }
    if (!wsUrl) throw new Error('no CDP target');
    client = new CDPClient(wsUrl); await client.connect();
    await client.send('Runtime.enable'); await client.send('Network.enable'); await client.send('Page.enable');
    const errors = [];
    const reqUrl = new Map();
    client.on('Network.requestWillBeSent', (p) => reqUrl.set(p.requestId, p.request.url));
    client.on('Network.loadingFailed', (p) => errors.push(`${p.errorText} ${reqUrl.get(p.requestId) ?? ''}`));
    client.on('Runtime.exceptionThrown', (p) => errors.push(`exc ${p.exceptionDetails?.text ?? ''}`));
    if (needsSeed) {
      await waitFor(client, 'window.__seeded === true', 30000, 'seed');
      await client.send('Page.navigate', { url: baseUrl });
    }
    await waitFor(client, 'Boolean(window.__jellygo && window.__jellygo.getSim())', 180000, 'boot');
    assertGpuRenderer(
      await client.eval('window.__jellygo.getPerfStats().glRenderer'),
      'gate_bundle_scenarios WebGL renderer',
    );
    const inventoryExpr = `(async () => {
      const want = ${JSON.stringify(expected)};
      const prefix = ${JSON.stringify(mountPrefix)};
      const names = await caches.keys();
      const have = new Set();
      for (const n of names) {
        const c = await caches.open(n);
        for (const req of await c.keys()) {
          let p = new URL(req.url).pathname;
          if (prefix && p.startsWith(prefix)) p = p.slice(prefix.length);
          p = p.replace(/^\\//, '');
          have.add(p === '' ? 'index.html' : p);
        }
      }
      const missing = want.filter((w) => ![...have].some((h) => h === w));
      return { caches: names, count: have.size, missingCount: missing.length, missingSample: missing.slice(0, 5) };
    })()`;
    let inv = null;
    const deadline = Date.now() + 600000;
    while (Date.now() < deadline) {
      inv = await client.eval(inventoryExpr);
      if (inv.missingCount === 0 && inv.caches.length === 1) break;
      await sleep(3000);
    }
    check(inv && inv.missingCount === 0, `${name}: cache completes offline package`, inv ? `entries=${inv.count} missing=${inv.missingCount} ${JSON.stringify(inv.missingSample)}` : 'no inventory');
    check(inv && inv.caches.length === 1, `${name}: exactly one cache (old deleted)`, inv ? inv.caches.join(',') : '');
    const atlasOk = await client.eval(`(async () => {
      try {
        const j = await fetch('./assets/atlas/core-atlas.json');
        const w = await fetch('./assets/atlas/core-atlas-0.webp');
        const jb = await j.json();
        const wb = await w.blob();
        return { jsonOk: j.ok && Array.isArray(jb.pages) && jb.pages.length > 0, webpOk: w.ok && wb.size > 1000, webpBytes: wb.size };
      } catch (e) { return { error: String(e) }; }
    })()`);
    check(atlasOk && atlasOk.jsonOk && atlasOk.webpOk, `${name}: atlas assets fetch successfully from cache`, JSON.stringify(atlasOk));
    const totalBundleHits = hits.bundles.core + hits.bundles.story + hits.bundles.tail;
    if (mode === 'normal' || mode === 'returning' || mode === 'subpath' || mode === 'gzipEncoding') {
      const wantOrder = mode === 'returning' ? 'core,tail,story' : 'core,story,tail';
      check(
        hits.bundles.core === 1 && hits.bundles.story === 1 && hits.bundles.tail === 1,
        `${name}: all 3 tiered bundles downloaded once on cold visit`,
        JSON.stringify(hits.bundles),
      );
      check(
        hits.bundleOrder.join(',') === wantOrder,
        `${name}: cohort bundle order matches ${wantOrder}`,
        hits.bundleOrder.join(','),
      );
      check(hits.distinctFiles.size <= 35 && hits.files <= 60, `${name}: cold boot asset requests stay within tiered budget (distinct<=35, no-store total<=60)`, `distinct=${hits.distinctFiles.size} fileHits=${hits.files}`);
      await waitFor(client, 'Boolean(navigator.serviceWorker && navigator.serviceWorker.controller)', 30000, 'sw-controller');
      await sleep(5000);
      const aborts = errors.filter((e) => /ERR_ABORTED/.test(e));
      const realErrors = errors.filter((e) => !/ERR_ABORTED/.test(e));
      if (aborts.length) console.log(`  (${name}: SW-intercepted fetch abort artifacts: ${aborts.length})`);
      check(realErrors.length === 0, `${name}: no failed requests/exceptions on cold load + warm`, realErrors.slice(0, 5).join('; '));
      if (mode === 'normal') {
        await client.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
        try {
          const offSvg = await client.eval(`(async () => {
            const r = await fetch('./assets/ui/story_0.svg');
            const ct = (r.headers.get('content-type') || '').toLowerCase();
            const text = await r.text();
            const img = await new Promise((resolve) => {
              const el = new Image();
              el.onload = () => resolve({ nw: el.naturalWidth, nh: el.naturalHeight });
              el.onerror = () => resolve({ nw: 0, nh: 0 });
              el.src = './assets/ui/story_0.svg';
            });
            const rw = await fetch('./assets/ui/story_4.webp');
            const wct = (rw.headers.get('content-type') || '').toLowerCase();
            const wimg = await new Promise((resolve) => {
              const el = new Image();
              el.onload = () => resolve({ nw: el.naturalWidth, nh: el.naturalHeight });
              el.onerror = () => resolve({ nw: 0, nh: 0 });
              el.src = './assets/ui/story_4.webp';
            });
            return { status: r.status, ok: r.ok, ct, len: text.length, ...img, wOk: rw.ok, wct, wnw: wimg.nw, wnh: wimg.nh };
          })()`);
          check(offSvg && offSvg.ok && offSvg.ct.includes('image/svg+xml') && offSvg.nw > 0 && offSvg.nh > 0 && offSvg.wOk && offSvg.wct.includes('image/webp') && offSvg.wnw > 0, `${name}: offline SVG & WebP story serve & render`, JSON.stringify(offSvg));
          const offRange = await client.eval(`(async () => {
            const r = await fetch('./assets/sounds/music1.opus', { headers: { Range: 'bytes=0-63' } });
            const buf = new Uint8Array(await r.arrayBuffer());
            const head = String.fromCharCode(...buf.slice(0, 4));
            return { status: r.status, cr: r.headers.get('content-range') || '', len: buf.byteLength, head };
          })()`);
          check(offRange && offRange.status === 206 && offRange.cr.startsWith('bytes 0-63/') && offRange.len === 64 && offRange.head === 'OggS', `${name}: offline Range 206 serves OggS slice`, JSON.stringify(offRange));
          const offAvif = await client.eval(`(async () => {
            const r = await fetch('./assets/backgrounds/bg_559.avif');
            const ct = (r.headers.get('content-type') || '').toLowerCase();
            const b = await r.blob();
            const bmp = await createImageBitmap(b);
            const w = bmp.width, h = bmp.height;
            bmp.close();
            return { status: r.status, ok: r.ok, ct, bytes: b.size, w, h };
          })()`);
          check(offAvif && offAvif.ok && offAvif.ct.includes('image/avif') && offAvif.w === 1600 && offAvif.h === 1200, `${name}: offline AVIF serves & decodes 1600x1200`, JSON.stringify(offAvif));
          const offPreview = await client.eval(`(async () => {
            const r = await fetch('./assets/previews/l1.avif');
            const ct = (r.headers.get('content-type') || '').toLowerCase();
            const b = await r.blob();
            const bmp = await createImageBitmap(b);
            const w = bmp.width, h = bmp.height;
            bmp.close();
            return { status: r.status, ok: r.ok, ct, bytes: b.size, w, h };
          })()`);
          check(offPreview && offPreview.ok && offPreview.ct.includes('image/avif') && offPreview.w === 560 && offPreview.h === 420, `${name}: offline preview AVIF serves & decodes 560x420`, JSON.stringify(offPreview));
        } finally {
          await client.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
        }
      }
      errors.length = 0;
      const nonSwBeforeReload = hits.nonSw;
      await client.eval('window.__gateReload = 1; true').catch(() => {});
      await client.send('Page.reload', { ignoreCache: false }).catch(() => {});
      await waitFor(client, 'typeof window.__gateReload === "undefined" && Boolean(window.__jellygo && window.__jellygo.getSim())', 120000, 'reload');
      await sleep(5000);
      const reloadNonSw = hits.nonSw - nonSwBeforeReload;
      check(
        hits.bundles.core === 1 && hits.bundles.story === 1 && hits.bundles.tail === 1,
        `${name}: reload on warm cache does not re-download any bundle`,
        JSON.stringify(hits.bundles),
      );
      check(reloadNonSw === 0, `${name}: reload on warm cache makes zero non-SW HTTP requests`, `reloadNonSw=${reloadNonSw}`);
      const postErrors = errors.filter((e) => !/ERR_ABORTED/.test(e));
      check(postErrors.length === 0, `${name}: no failed requests/exceptions after warm reload`, postErrors.slice(0, 5).join('; '));
    } else if (mode === 'partialTail404') {
      check(
        hits.bundles.core === 1 && hits.bundles.story === 1 && hits.bundles.tail === 1,
        `${name}: core + story cached via bundle, tail attempted once`,
        JSON.stringify(hits.bundles),
      );
      check(
        hits.files >= 150 && hits.files < 240,
        `${name}: per-file fallback fetched only tail subset without re-fetching core+story`,
        `fileHits=${hits.files}`,
      );
    } else {
      check(totalBundleHits === 3, `${name}: all 3 corrupt bundles attempted once`, JSON.stringify(hits.bundles));
      check(hits.files > 200, `${name}: per-file fallback fetched individual assets`, `fileHits=${hits.files}`);
      console.log(`  (${name}: network events during fallback: ${errors.length ? errors.slice(0, 5).join('; ') : 'none'})`);
    }
  } finally {
    client?.close();
    if (chrome?.pid) { try { process.kill(-chrome.pid, 'SIGKILL'); } catch {} }
    server?.close();
    await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
    await sleep(500);
  }
}

for (const [name, mode] of [
  ['normal', 'normal'],
  ['returning', 'returning'],
  ['subpath', 'subpath'],
  ['gzipEncoding', 'gzipEncoding'],
  ['partialTail404', 'partialTail404'],
  ['bundleCorrupt', 'corrupt'],
]) {
  try { await runScenario(name, mode); }
  catch (e) { check(false, `${name}: scenario error`, String(e).slice(0, 400)); }
}
console.log(failed === 0 ? 'SCENARIOS: ALL PASS' : `SCENARIOS: ${failed} FAILURE(S)`);
process.exit(failed === 0 ? 0 : 1);
