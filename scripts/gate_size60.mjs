#!/usr/bin/env node
// Size60 gate: verifies the optimized package against the frozen baseline.
//   node scripts/gate_size60.mjs           (sizes + log + browser offline test)
//   node scripts/gate_size60.mjs --sizes   (sizes + log only, no browser)
// Exit code 0 iff every hard gate passes (including the ≤40%-of-baseline
// encoded-size target). Browser test needs dist/ built (npm run build) and
// serves it with `vite preview` on JG_GATE_PORT (default 4199).
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync, brotliCompressSync, gunzipSync } from 'node:zlib';
import { hasD3d12Renderer, spawnGpuChrome } from './chrome_gpu.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const BASELINE = { files: 502, raw: 24847021, gzip: 13757518, brotli: 13229974 };
const TARGET_GZIP = Math.floor(BASELINE.gzip * 0.4);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures++;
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

async function sizeGate() {
  const files = (await walk(DIST)).sort();
  let raw = 0, gz = 0, br = 0;
  const byDir = new Map();
  for (const rel of files) {
    const buf = await fs.readFile(path.join(DIST, rel));
    raw += buf.length;
    gz += gzipSync(buf, { level: 9 }).length;
    // Informational brotli: skip already-compressed media/bundle; fast quality
    // on text. (gzip is the gate criterion.)
    const compressible = /\.(js|css|html|json|webmanifest|svg)$/i.test(rel);
    br += compressible ? brotliCompressSync(buf, { params: { [0]: 6 } }).length : buf.length;
    const top = rel.split('/').slice(0, 2).join('/');
    const d = byDir.get(top) ?? { raw: 0, gz: 0, n: 0 };
    d.raw += buf.length; d.gz += gzipSync(buf, { level: 9 }).length; d.n++;
    byDir.set(top, d);
  }
  console.log(`dist (served files, incl. bundle): ${files.length} files raw=${raw} gzip=${gz} brotli=${br}`);
  console.log(`baseline: ${BASELINE.files} files raw=${BASELINE.raw} gzip=${BASELINE.gzip} brotli=${BASELINE.brotli}`);

  // Effective wire = boot assets gzipped individually + the single tail bundle
  // (already gzip-streamed; do not recompress it). The per-file copies of tail
  // assets remain served as on-demand/cache-miss fallbacks but are not fetched
  // on a normal first visit.
  const swText = await fs.readFile(path.join(DIST, 'sw.js'), 'utf8');
  const bootAssets = JSON.parse(swText.match(/const BOOT_ASSETS = (\[.*?\]);/s)[1]);
  const bundleFiles = files.filter((f) => /^bundle-[0-9a-f]{8}\.tar\.gz$/.test(f));
  check(bundleFiles.length === 1, 'exactly one tail bundle present', bundleFiles.join(','));
  const bundleRel = bundleFiles[0];
  const bundleBuf = bundleRel ? await fs.readFile(path.join(DIST, bundleRel)) : Buffer.alloc(0);
  const bootRels = bootAssets.filter((u) => u !== './' && u !== './manifest.webmanifest').map((u) => u.replace(/^\.\//, ''));
  // './' maps to index.html, which is in the tail bundle (navigation loads it).
  const bootRelSet = new Set(bootRels);
  let bootGz = 0, bootRaw = 0;
  for (const rel of bootRels) {
    const buf = await fs.readFile(path.join(DIST, rel));
    bootRaw += buf.length;
    bootGz += gzipSync(buf, { level: 9 }).length;
  }
  // index.html and manifest are served as part of boot too.
  for (const rel of ['index.html', 'manifest.webmanifest']) {
    const buf = await fs.readFile(path.join(DIST, rel));
    bootRaw += buf.length;
    bootGz += gzipSync(buf, { level: 9 }).length;
  }
  const effectiveWire = bootGz + bundleBuf.length;
  const pct = (100 * (1 - effectiveWire / BASELINE.gzip)).toFixed(1);
  console.log(`effective wire (boot gzip ${bootGz} + bundle ${bundleBuf.length}) = ${effectiveWire} B`);
  console.log(`effective reduction: ${pct}%  (target >=60%, i.e. <= ${TARGET_GZIP} B)`);

  // Validate bundle contents cover the exact non-boot tail.
  if (bundleRel) {
    try {
      const tar = gunzipSync(bundleBuf);
      const names = [];
      let off = 0;
      while (off + 512 <= tar.length) {
        const header = tar.subarray(off, off + 512);
        if (header.every((b) => b === 0)) break;
        let end = 0;
        while (end < 100 && header[end] !== 0) end++;
        const name = header.subarray(0, end).toString('utf8');
        let sizeStr = '';
        for (let i = 124; i < 136; i++) { if (header[i] === 0) break; sizeStr += String.fromCharCode(header[i]); }
        const size = parseInt(sizeStr.trim() || '0', 8);
        names.push(name);
        off += 512 + size + ((512 - (size % 512)) % 512);
      }
      const expectedTail = files
        .filter((f) => f !== 'sw.js' && !/^bundle-[0-9a-f]{8}\.tar\.gz$/.test(f) && !bootRelSet.has(f))
        .sort();
      const nameSet = new Set(names);
      const missing = expectedTail.filter((f) => !nameSet.has(f));
      const extra = names.filter((n) => !expectedTail.includes(n));
      check(names.length === expectedTail.length && missing.length === 0 && extra.length === 0,
        'bundle covers exact tail file set', `entries=${names.length} expected=${expectedTail.length} missing=${missing.length} extra=${extra.length}`);
      console.log(`  bundle: ${names.length} entries, raw tar=${tar.length} B, streamed gzip=${bundleBuf.length} B, first=${names.slice(0, 3).join(', ')}`);
    } catch (e) {
      check(false, 'bundle integrity', String(e).slice(0, 200));
    }
  }
  for (const [k, v] of [...byDir.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    console.log(`  ${k}: n=${v.n} raw=${v.raw} gzip=${v.gz}`);
  }
  check(effectiveWire <= TARGET_GZIP, 'encoded size <= 40% of baseline gzip', `${effectiveWire} <= ${TARGET_GZIP}`);
  return { files, raw, gz, br, bundleRel, effectiveWire };
}

async function logGate() {
  const log = JSON.parse(await fs.readFile(path.join(ROOT, 'scripts/size60/optimize-log.json'), 'utf8'));
  const sha = (buf) => createHash('sha256').update(buf).digest('hex');
  let worst = [];
  for (const [rel, e] of Object.entries(log.images ?? {})) {
    const p = path.join(DIST, rel);
    const psnr = e.psnr ?? Infinity; // null in log JSON = identical (infinite PSNR)
    let ok = psnr > 42 && e.ssim >= 0.98;
    try { ok = ok && sha(await fs.readFile(p)) === e.sha256; } catch { ok = false; }
    if (!ok) check(false, `image ${rel}`, `psnr=${e.psnr} ssim=${e.ssim}`);
    else worst.push([e.psnr, rel]);
  }
  worst.sort((a, b) => a[0] - b[0]);
  console.log(`image log: ${Object.keys(log.images ?? {}).length} assets verified; worst PSNRs: ${worst.slice(0, 5).map(([p, r]) => `${r.split('/').pop()}=${p.toFixed(2)}`).join(', ')}`);
  let bad = 0;
  for (const [rel, e] of Object.entries(log.svgo ?? {})) {
    try {
      const p = path.join(DIST, rel.replace(/^assets\//, 'assets/'));
      if (sha(await fs.readFile(p)) !== e.sha256 || !(e.psnr_vs_original === null || e.psnr_vs_original >= 43)) bad++;
    } catch { bad++; }
  }
  check(bad === 0, `svgo log (${Object.keys(log.svgo ?? {}).length} files) hashes + render PSNR>=43`, `${bad} bad`);
  let abad = 0;
  for (const [name, e] of Object.entries(log.audio ?? {})) {
    try {
      const p = path.join(DIST, `assets/sounds/${name}.opus`);
      if (sha(await fs.readFile(p)) !== e.sha256) abad++;
    } catch { abad++; }
  }
  check(abad === 0, `audio log (${Object.keys(log.audio ?? {}).length} files) hashes`, `${abad} bad`);
  check((log.warnings ?? []).length === 0, 'optimize warnings empty', `${(log.warnings ?? []).length} warnings`);
  for (const w of log.warnings ?? []) console.log(`  WARN ${w}`);
}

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
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params);
      }
    });
  }
  on(m, fn) { (this.listeners.get(m) ?? this.listeners.set(m, []).get(m)).push(fn); }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expr) {
    const res = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(`Eval: ${JSON.stringify(res.exceptionDetails).slice(0, 300)}`);
    return res.result?.value;
  }
  close() { this.ws.close(); }
}

async function waitFor(client, expr, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try { last = await client.eval(expr); if (last) return last; } catch { /* reload states */ }
    await sleep(500);
  }
  throw new Error(`timeout waiting for ${label}: ${JSON.stringify(last)}`);
}

async function browserGate(distFiles) {
  const port = Number(process.env.JG_GATE_PORT || 4199);
  const cdpPort = Number(process.env.JG_GATE_CDP || 9239);
  const preview = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], { cwd: ROOT, stdio: 'ignore' });
  const profile = `/tmp/opencode/jg_gate_${cdpPort}_${process.pid}`;
  let chrome, client;
  const failed = [];
  try {
    const origin = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(origin)).ok) break; } catch { /* retry */ }
      await sleep(250);
    }
    await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
    chrome = await spawnGpuChrome('/usr/bin/google-chrome', ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage',
      `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`, '--window-size=1280,800', `${origin}/`],
      { detached: true, stdio: 'ignore' });
    let wsUrl = null;
    for (let i = 0; i < 80 && !wsUrl; i++) {
      try { const l = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json(); wsUrl = l.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl; } catch { /* retry */ }
      if (!wsUrl) await sleep(250);
    }
    if (!wsUrl) throw new Error('no CDP target');
    client = new CDPClient(wsUrl); await client.connect();
    await client.send('Page.enable'); await client.send('Runtime.enable'); await client.send('Network.enable');
    client.on('Network.loadingFailed', (p) => failed.push(`FAILED ${p.errorText}`));
    client.on('Network.responseReceived', (p) => { if (p.response.status >= 400) failed.push(`${p.response.status} ${p.response.url}`); });
    client.on('Runtime.exceptionThrown', (p) => failed.push(`EXC ${p.exceptionDetails?.text ?? ''}`));

    await waitFor(client, 'Boolean(window.__jellygo && window.__jellygo.getSim())', 120000, 'cold boot');
    console.log('cold boot ok; waiting for cache inventory to cover all shipped files…');

    const expected = distFiles.filter((f) => f !== 'sw.js' && !/^bundle-[0-9a-f]{8}\.tar\.gz$/.test(f));
    const inventoryExpr = `(async () => {
      const want = ${JSON.stringify(expected)};
      const names = await caches.keys();
      const have = new Set();
      for (const n of names) {
        const c = await caches.open(n);
        for (const req of await c.keys()) { const p = new URL(req.url).pathname.replace(/^\\//, ''); have.add(p === '' ? 'index.html' : p); }
      }
      const missing = want.filter((w) => ![...have].some((h) => h === w || h.endsWith('/' + w) || h === './' + w));
      return { caches: names, count: have.size, missing: missing.slice(0, 20), missingCount: missing.length };
    })()`;
    let inv = null;
    const deadline = Date.now() + 600000;
    while (Date.now() < deadline) {
      inv = await client.eval(inventoryExpr);
      if (inv.missingCount === 0) break;
      await sleep(5000);
    }
    check(inv && inv.missingCount === 0, 'cache inventory covers every shipped file (offline-complete)',
      inv ? `missing=${inv.missingCount} ${JSON.stringify(inv.missing.slice(0, 5))}` : 'no inventory');
    check(failed.length === 0, 'no failed requests/exceptions during cold load + warm', failed.slice(0, 5).join('; '));

    // Offline: block network at CDP level, reload, play sampled levels.
    failed.length = 0;
    await client.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await client.eval('window.__gateMark = 1');
    await client.send('Page.reload', { ignoreCache: false });
    // __gateMark proves we are on the post-reload document, not the old page.
    await waitFor(client, `typeof window.__gateMark === 'undefined' && Boolean(window.__jellygo && window.__jellygo.getSim())`, 120000, 'offline boot');
    const levels = ['l1', 'l9', 'l45'];
    for (const id of levels) {
      try {
        await client.eval(`window.__jellygo.loadLevel(${JSON.stringify(id)})`);
        await waitFor(client, `window.__jellygo.getSim()?.level?.id === ${JSON.stringify(id)}`, 60000, `offline loadLevel ${id}`);
        console.log(`offline level ${id} loaded`);
      } catch (e) {
        check(false, `offline loadLevel ${id}`, String(e).slice(0, 400));
      }
    }
    const audioNames = distFiles.filter((f) => /^assets\/sounds\/[^/]+\.opus$/.test(f)).map((f) => f.split('/').pop());
    const decode = await client.eval(`(async () => {
      const ctx = new AudioContext();
      let ok = 0, bad = 0;
      const badNames = [];
      for (const n of ${JSON.stringify(audioNames)}) {
        try {
          const buf = await (await fetch('./assets/sounds/' + n)).arrayBuffer();
          await ctx.decodeAudioData(buf);
          ok++;
        } catch { bad++; badNames.push(n); }
      }
      return { attempted: ${audioNames.length}, ok, bad, badNames };
    })()`);
    console.log(`audio decode (fetched this session): ${JSON.stringify(decode)}`);
    check(decode && decode.bad === 0 && decode.attempted === audioNames.length && audioNames.length === 47, 'offline audio decode (all 47 .opus via decodeAudioData)', JSON.stringify(decode));
    check(failed.length === 0, 'no failed requests/exceptions while offline', failed.slice(0, 5).join('; '));

    const perf = await client.eval(`(() => { window.__jellygo.resetPerfStats(); return true; })()`);
    void perf;
    await sleep(5000);
    const stats = await client.eval('window.__jellygo.getPerfStats()');
    console.log(`perf stats after loadLevel+5s: ${JSON.stringify(stats)}`);
    check(hasD3d12Renderer(stats?.glRenderer), 'D3D12 GPU renderer (no SwiftShader)', String(stats?.glRenderer));
  } finally {
    client?.close();
    if (chrome?.pid) { try { process.kill(-chrome.pid, 'SIGKILL'); } catch { /* gone */ } }
    preview.kill('SIGKILL');
    await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

const sizesOnly = process.argv.includes('--sizes');
const { files } = await sizeGate();
await logGate();
if (!sizesOnly) {
  try { await browserGate(files); }
  catch (e) { check(false, 'browser gate', String(e?.stack ?? e).slice(0, 1200)); }
}
console.log(failures === 0 ? 'GATE: ALL PASS' : `GATE: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
