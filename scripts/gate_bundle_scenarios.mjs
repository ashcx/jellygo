#!/usr/bin/env node
// Scenario gate for the tail-bundle service-worker warm:
//   A normal: cold visit caches every shipped base file via one bundle request;
//     a reload on the warm cache does not re-download the bundle.
//   B bundle 404: per-file WARM_SHELL fallback still completes the cache.
//   C corrupt bundle bytes: decompression error falls back to per-file warm.
import { spawn } from 'node:child_process';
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
const bundleRel = allFiles.find((f) => /^bundle-[0-9a-f]{8}\.tar\.gz$/.test(f));
if (!bundleRel) throw new Error('no bundle in dist; run npm run build first');
const expected = allFiles.filter((f) => f !== 'sw.js' && f !== bundleRel);
const mime = (ext) => ext === '.html' ? 'text/html' : ext === '.js' ? 'text/javascript' : ext === '.css' ? 'text/css' : ext === '.svg' ? 'image/svg+xml' : ext === '.json' ? 'application/json' : ext === '.webmanifest' ? 'application/manifest+json' : ext === '.webp' ? 'image/webp' : ext === '.opus' ? 'audio/ogg' : ext === '.woff2' ? 'font/woff2' : 'application/octet-stream';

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
  const hits = { bundle: 0, files: 0 };
  let server;
  if (mode === 'normal' || mode === '404' || mode === 'corrupt') {
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
      let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      if (rel === '') rel = 'index.html';
      if (rel === bundleRel) {
        hits.bundle++;
        if (mode === '404') { res.writeHead(404); res.end('nf'); return; }
        if (mode === 'corrupt') { res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' }); res.end(Buffer.from('not-a-gzip-bundle'.repeat(4000))); return; }
      } else if (rel.startsWith('assets/')) hits.files++;
      try {
        const buf = await fs.readFile(path.join(DIST, rel));
        res.writeHead(200, { 'content-type': mime(path.extname(rel)), 'cache-control': 'no-store' });
        res.end(buf);
      } catch { res.writeHead(404); res.end('nf'); }
    });
    await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  }
  const profile = `/tmp/opencode/jg_scenario_${name}_${process.pid}`;
  await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  const chrome = spawn('/usr/bin/google-chrome', ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', `--remote-debugging-port=${CDP}`, `--user-data-dir=${profile}`, `--window-size=1024,768`, `http://127.0.0.1:${PORT}/`], { detached: true, stdio: 'ignore' });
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
    await waitFor(client, 'Boolean(window.__jellygo && window.__jellygo.getSim())', 180000, 'boot');
    const inventoryExpr = `(async () => {
      const want = ${JSON.stringify(expected)};
      const names = await caches.keys();
      const have = new Set();
      for (const n of names) {
        const c = await caches.open(n);
        for (const req of await c.keys()) { const p = new URL(req.url).pathname.replace(/^\\//, ''); have.add(p === '' ? 'index.html' : p); }
      }
      const missing = want.filter((w) => ![...have].some((h) => h === w));
      return { caches: names, count: have.size, missingCount: missing.length, missingSample: missing.slice(0, 5) };
    })()`;
    let inv = null;
    const deadline = Date.now() + 600000;
    while (Date.now() < deadline) {
      inv = await client.eval(inventoryExpr);
      if (inv.missingCount === 0) break;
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
    if (mode === 'normal') {
      check(hits.bundle === 1, `${name}: bundle downloaded once on cold visit`, `hits=${hits.bundle}`);
      await sleep(5000); // let background audio prefetch / secondary preload finish
      const aborts = errors.filter((e) => /ERR_ABORTED/.test(e));
      const realErrors = errors.filter((e) => !/ERR_ABORTED/.test(e));
      if (aborts.length) console.log(`  (${name}: SW-intercepted fetch abort artifacts: ${aborts.length})`);
      check(realErrors.length === 0, `${name}: no failed requests/exceptions on cold load + warm`, realErrors.slice(0, 5).join('; '));
      errors.length = 0;
      await client.eval('window.__gateReload = 1; true').catch(() => {});
      await client.send('Page.reload', { ignoreCache: false }).catch(() => {});
      await waitFor(client, 'typeof window.__gateReload === "undefined" && Boolean(window.__jellygo && window.__jellygo.getSim())', 120000, 'reload');
      await sleep(5000);
      check(hits.bundle === 1, `${name}: reload on warm cache does not re-download bundle`, `hits=${hits.bundle}`);
      const postErrors = errors.filter((e) => !/ERR_ABORTED/.test(e));
      check(postErrors.length === 0, `${name}: no failed requests/exceptions after warm reload`, postErrors.slice(0, 5).join('; '));
    } else {
      check(hits.bundle === 1, `${name}: bundle attempted once`, `hits=${hits.bundle}`);
      check(hits.files > 100, `${name}: per-file fallback fetched individual assets`, `fileHits=${hits.files}`);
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

for (const [name, mode] of [['normal', 'normal'], ['bundle404', '404'], ['bundleCorrupt', 'corrupt']]) {
  try { await runScenario(name, mode); }
  catch (e) { check(false, `${name}: scenario error`, String(e).slice(0, 400)); }
}
console.log(failed === 0 ? 'SCENARIOS: ALL PASS' : `SCENARIOS: ${failed} FAILURE(S)`);
process.exit(failed === 0 ? 0 : 1);
