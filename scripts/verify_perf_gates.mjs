#!/usr/bin/env node
// Multi-run Chrome CDP performance & regression gate suite.
// Usage: node scripts/verify_perf_gates.mjs [--runs=3]
import { assertGpuRenderer, spawnGpuChrome } from './chrome_gpu.mjs';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const PORT = Number(process.env.JG_PERF_PORT || 4588);
const CDP = Number(process.env.JG_PERF_CDP || 9388);
const runsArg = process.argv.find((a) => a.startsWith('--runs='));
const RUNS = Math.max(1, Number.parseInt(runsArg ? runsArg.slice(7) : '3', 10) || 3);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
const BUNDLE_RE = /^bundle-(?:core|story|tail)-[0-9a-f]{8}\.tar\.gz$/;
const bundleFiles = new Set(allFiles.filter((f) => BUNDLE_RE.test(f)));
if (bundleFiles.size !== 3) throw new Error(`expected 3 tiered bundles in dist, got ${bundleFiles.size}; run npm run build first`);
const expected = allFiles.filter((f) => f !== 'sw.js' && !bundleFiles.has(f));

const MIME_MAP = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.avif': 'image/avif',
  '.webp': 'image/webp',
  '.opus': 'audio/ogg',
  '.woff2': 'font/woff2',
};

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }
  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params);
      }
    });
    const rejectAll = (reason) => {
      for (const p of this.pending.values()) p.reject(new Error(reason));
      this.pending.clear();
    };
    this.ws.addEventListener('close', () => rejectAll('CDP closed'));
    this.ws.addEventListener('error', () => rejectAll('CDP error'));
  }
  on(method, fn) {
    const list = this.listeners.get(method) ?? [];
    list.push(fn);
    this.listeners.set(method, list);
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
    }
    return r.result?.value;
  }
  close() {
    this.ws.close();
  }
}

async function waitFor(client, expr, timeout, label) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await client.eval(expr);
      if (last) return last;
    } catch {
      // retry while page transitions
    }
    await sleep(200);
  }
  throw new Error(`timeout waiting for ${label}: last=${JSON.stringify(last)}`);
}

const PROBE_INIT_SCRIPT = `(() => {
  if (window.__jgPerf) return;
  const glState = {
    clears: 0,
    drawElements: 0,
    drawElementsIndices: 0,
    drawArrays: 0,
    drawElementsInstanced: 0,
    stencilFunc: 0,
    colorMask: 0,
    bindTexture: 0,
  };
  const texState = {
    created: 0,
    deleted: 0,
    live: new Set(),
    sizes: new WeakMap(),
    list: new Set(),
    vramBytes: 0,
  };
  const audioState = {
    decodeCalls: 0,
    decodedPcmBytes: 0,
  };
  const patchedGl = new WeakSet();
  const recomputeVram = () => {
    let total = 0;
    for (const t of texState.live) total += texState.sizes.get(t) || 0;
    texState.vramBytes = total;
  };
  const patchGl = (gl) => {
    if (!gl || patchedGl.has(gl)) return;
    patchedGl.add(gl);
    let activeUnit = 0;
    const boundByUnit = new Map();
    const wrap = (name, fn) => {
      const orig = gl[name];
      if (typeof orig !== 'function') return;
      gl[name] = function (...args) {
        fn.apply(this, args);
        return orig.apply(this, args);
      };
    };
    wrap('clear', () => { glState.clears++; });
    wrap('drawElements', (_m, count) => {
      glState.drawElements++;
      glState.drawElementsIndices += Number(count) || 0;
    });
    wrap('drawArrays', () => { glState.drawArrays++; });
    wrap('drawElementsInstanced', () => { glState.drawElementsInstanced++; });
    wrap('stencilFunc', () => { glState.stencilFunc++; });
    wrap('colorMask', () => { glState.colorMask++; });
    wrap('activeTexture', (unit) => { activeUnit = unit; });
    wrap('bindTexture', (target, tex) => {
      glState.bindTexture++;
      if (target === gl.TEXTURE_2D) boundByUnit.set(activeUnit, tex);
    });
    wrap('texImage2D', (...args) => {
      const target = args[0];
      const level = args[1];
      if (target !== gl.TEXTURE_2D || level !== 0) return;
      const tex = boundByUnit.get(activeUnit);
      if (!tex) return;
      let w = 0;
      let h = 0;
      if (args.length >= 9) {
        w = Number(args[3]) || 0;
        h = Number(args[4]) || 0;
      } else if (args.length >= 6 && args[5]) {
        const s = args[5];
        w = Number(s.naturalWidth || s.videoWidth || s.width || 0);
        h = Number(s.naturalHeight || s.videoHeight || s.height || 0);
      }
      if (w > 0 && h > 0) {
        texState.sizes.set(tex, w * h * 4);
        recomputeVram();
      }
    });
    wrap('texStorage2D', (target, _levels, _fmt, w, h) => {
      if (target !== gl.TEXTURE_2D) return;
      const tex = boundByUnit.get(activeUnit);
      if (!tex) return;
      if (w > 0 && h > 0) {
        texState.sizes.set(tex, w * h * 4);
        recomputeVram();
      }
    });
    const origCreateTex = gl.createTexture.bind(gl);
    gl.createTexture = function (...args) {
      const tex = origCreateTex(...args);
      if (tex) {
        texState.created++;
        texState.live.add(tex);
      }
      return tex;
    };
    const origDeleteTex = gl.deleteTexture.bind(gl);
    gl.deleteTexture = function (tex, ...args) {
      if (tex && texState.live.delete(tex)) {
        texState.deleted++;
        texState.sizes.delete(tex);
        recomputeVram();
      }
      return origDeleteTex(tex, ...args);
    };
  };
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...args) {
    const ctx = origGetContext.call(this, type, ...args);
    if (ctx && (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl')) {
      patchGl(ctx);
    }
    return ctx;
  };
  for (const Ctor of [window.AudioContext, window.webkitAudioContext]) {
    if (!Ctor || !Ctor.prototype || Ctor.prototype.__jgDecodePatched) continue;
    Ctor.prototype.__jgDecodePatched = true;
    const origDecode = Ctor.prototype.decodeAudioData;
    Ctor.prototype.decodeAudioData = function (buf, onOk, onErr) {
      const record = (decoded) => {
        if (decoded && decoded.length && decoded.numberOfChannels) {
          audioState.decodeCalls++;
          audioState.decodedPcmBytes += decoded.length * decoded.numberOfChannels * 4;
        }
      };
      if (typeof onOk === 'function') {
        return origDecode.call(this, buf, (d) => { record(d); onOk(d); }, onErr);
      }
      return origDecode.call(this, buf).then((d) => { record(d); return d; });
    };
  }
  window.__jgPerf = {
    gl: glState,
    audio: audioState,
    resetGlWindow: () => {
      glState.clears = 0;
      glState.drawElements = 0;
      glState.drawElementsIndices = 0;
      glState.drawArrays = 0;
      glState.drawElementsInstanced = 0;
      glState.stencilFunc = 0;
      glState.colorMask = 0;
      glState.bindTexture = 0;
    },
    getTexStats: () => ({
      created: texState.created,
      deleted: texState.deleted,
      live: texState.live.size,
      vramBytes: texState.vramBytes,
      estVramMB: Number((texState.vramBytes / (1024 * 1024)).toFixed(2)),
    }),
  };
})();`;

const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const COMPRESSIBLE_EXT = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest']);

async function runOne(runIdx) {
  const counts = { serverBytes: 0, rawServerBytes: 0, bundleHits: 0, fileHits: 0, nonSwHits: 0 };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
    let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    if (rel === '') rel = 'index.html';
    if (rel !== 'sw.js') counts.nonSwHits++;
    if (bundleFiles.has(rel)) counts.bundleHits++;
    else if (rel.startsWith('assets/')) counts.fileHits++;
    try {
      const ext = path.extname(rel).toLowerCase();
      const rawBuf = await fs.readFile(path.join(DIST, rel));
      const useGzip = COMPRESSIBLE_EXT.has(ext) && String(req.headers['accept-encoding'] || '').includes('gzip');
      const payload = useGzip ? gzipSync(rawBuf, { level: 6 }) : rawBuf;
      counts.rawServerBytes += rawBuf.byteLength;
      counts.serverBytes += payload.byteLength;
      const headers = {
        'content-type': MIME_MAP[ext] || 'application/octet-stream',
        'cache-control': rel === 'sw.js' ? 'no-store' : 'public, max-age=300',
      };
      if (useGzip) headers['content-encoding'] = 'gzip';
      res.writeHead(200, headers);
      res.end(payload);
    } catch {
      res.writeHead(404);
      res.end('nf');
    }
  });
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

  const profile = `/tmp/opencode/jg_perf_r${runIdx}_${process.pid}`;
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
      'about:blank',
    ],
    { detached: true, stdio: 'ignore' },
  );

  let client;
  let blockedClient;
  try {
    let wsUrl = null;
    for (let i = 0; i < 100 && !wsUrl; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
        wsUrl = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl;
      } catch {
        // retry
      }
      if (!wsUrl) await sleep(200);
    }
    if (!wsUrl) throw new Error('no CDP target');
    client = new CDPClient(wsUrl);
    await client.connect();
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('Network.enable');
    await client.send('Performance.enable');
    const pageErrors = [];
    client.on('Runtime.exceptionThrown', (p) => pageErrors.push(p.exceptionDetails?.text || 'exception'));

    await client.send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE_INIT_SCRIPT });
    await client.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 40,
      downloadThroughput: 209715,
      uploadThroughput: 96000,
    });

    const baseUrl = `http://127.0.0.1:${PORT}/`;
    await client.send('Page.navigate', { url: baseUrl });
    await waitFor(client, 'Boolean(window.__jellygo && window.__jellygo.getSim())', 180000, 'cold boot');
    assertGpuRenderer(
      await client.eval('window.__jellygo.getPerfStats().glRenderer'),
      'verify_perf_gates WebGL renderer',
    );

    const inventoryExpr = `(async () => {
      const want = ${JSON.stringify(expected)};
      const names = await caches.keys();
      const have = new Set();
      for (const n of names) {
        const c = await caches.open(n);
        for (const req of await c.keys()) {
          const p = new URL(req.url).pathname.replace(/^\\//, '');
          have.add(p === '' ? 'index.html' : p);
        }
      }
      const missing = want.filter((w) => ![...have].some((h) => h === w));
      return { caches: names, count: have.size, missingCount: missing.length };
    })()`;
    let inv = null;
    const invDeadline = Date.now() + 600000;
    while (Date.now() < invDeadline) {
      inv = await client.eval(inventoryExpr);
      if (inv.missingCount === 0 && inv.caches.length === 1) break;
      await sleep(2000);
    }
    await waitFor(client, 'Boolean(navigator.serviceWorker && navigator.serviceWorker.controller)', 30000, 'sw controller');
    await sleep(3000);
    const coldServerBytes = counts.serverBytes;
    const coldRawServerBytes = counts.rawServerBytes;
    const coldBundleHits = counts.bundleHits;
    const coldFileHits = counts.fileHits;

    await client.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });

    const nonSwBeforeReload = counts.nonSwHits;
    await client.eval('window.__gateReload = 1; true');
    await client.send('Page.reload', { ignoreCache: false });
    await waitFor(
      client,
      'typeof window.__gateReload === "undefined" && Boolean(window.__jellygo && window.__jellygo.getSim())',
      60000,
      'warm reload',
    );
    await sleep(3000);
    const reloadNonSwHits = counts.nonSwHits - nonSwBeforeReload;

    // Gate 2: SW cache-hit medians across 5 reads per asset
    const cacheReadTargets = [
      './assets/sounds/music1.opus',
      './assets/atlas/core-atlas-0.webp',
      './assets/ui/story_4.webp',
      './assets/backgrounds/bg_559.avif',
    ];
    const cacheHitResults = await client.eval(`(async () => {
      const out = {};
      for (const url of ${JSON.stringify(cacheReadTargets)}) {
        const hdrs = [];
        const bodies = [];
        for (let i = 0; i < 5; i++) {
          const t0 = performance.now();
          const r = await fetch(url);
          const t1 = performance.now();
          await r.arrayBuffer();
          const t2 = performance.now();
          hdrs.push(t1 - t0);
          bodies.push(t2 - t0);
        }
        out[url] = { hdrs, bodies };
      }
      return out;
    })()`);
    const cacheMedians = Object.fromEntries(
      Object.entries(cacheHitResults).map(([u, v]) => [
        path.basename(u),
        { headersMs: Number(median(v.hdrs).toFixed(2)), bodyMs: Number(median(v.bodies).toFixed(2)) },
      ]),
    );
    const maxCacheHeadersMedianMs = Math.max(...Object.values(cacheMedians).map((v) => v.headersMs));

    // Gate 3: Title idle 2s -> click unlock -> hover sweep
    await waitFor(
      client,
      'window.__jellygo.getFlowState().screen === "title" && Boolean(window.__jellygo.getRenderer()?.buildingViews?.size > 0)',
      10000,
      'title settled',
    );
    await sleep(400);
    await client.eval('window.__jgPerf.resetGlWindow(); true');
    await sleep(2000);
    const titleIdleGl = await client.eval('({...window.__jgPerf.gl})');
    const idleClears = titleIdleGl.clears;
    const idleDraws = titleIdleGl.drawElements + titleIdleGl.drawArrays + titleIdleGl.drawElementsInstanced;

    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 12, y: 12, button: 'left', clickCount: 1 });
    await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 12, y: 12, button: 'left', clickCount: 1 });
    let titleAudio = await client.eval('window.__jellygo.getAudio()');
    const audioUnlockDeadline = Date.now() + 1600;
    while (Date.now() < audioUnlockDeadline && (titleAudio.musicVolume ?? 0) <= 0.32) {
      await sleep(100);
      titleAudio = await client.eval('window.__jellygo.getAudio()');
    }
    for (let x = 200; x <= 750; x += 110) {
      await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: 360 });
      await sleep(40);
    }
    const afterHoverAudio = await client.eval('window.__jellygo.getAudio()');
    const buildingOverOnTitle = afterHoverAudio.playCounts?.building_over ?? 0;

    // Gate 4: l44 batching
    await client.eval('window.__jellygo.loadLevel("l44")');
    await sleep(400);
    await client.eval('window.__jgPerf.resetGlWindow(); true');
    const l44Deadline = Date.now() + 2500;
    let l44Gl = null;
    while (Date.now() < l44Deadline) {
      await sleep(300);
      l44Gl = await client.eval('({...window.__jgPerf.gl})');
      if (l44Gl.clears >= 10) break;
    }
    const l44Draws = l44Gl.drawElements + l44Gl.drawArrays + l44Gl.drawElementsInstanced;
    const l44DrawsPerClear = l44Gl.clears > 0 ? Number((l44Draws / l44Gl.clears).toFixed(2)) : Infinity;
    const l44StencilPerClear = l44Gl.clears > 0 ? Number((l44Gl.stencilFunc / l44Gl.clears).toFixed(2)) : Infinity;
    const l44IndicesPerClear = l44Gl.clears > 0 ? Math.round(l44Gl.drawElementsIndices / l44Gl.clears) : 0;

    // Gate 5: 15-level traversal VRAM & texture GC
    const traverseIds = ['l1', 'l4', 'l7', 'l10', 'l13', 'l16', 'l19', 'l22', 'l25', 'l28', 'l31', 'l34', 'l37', 'l40', 'l45'];
    for (const lid of traverseIds) {
      await client.eval(`window.__jellygo.loadLevel(${JSON.stringify(lid)})`);
      await sleep(250);
    }
    const texAfter15 = await client.eval('window.__jgPerf.getTexStats()');

    // Gate 6: l1 tutorial 30-frame DOM & style recalc
    await client.eval('window.__jellygo.loadLevel("l1")');
    await sleep(600);
    const getMetricsMap = async () => {
      const { metrics } = await client.send('Performance.getMetrics');
      const m = {};
      for (const item of metrics) m[item.name] = item.value;
      return m;
    };
    const mBefore = await getMetricsMap();
    await client.eval(`new Promise((r) => {
      let n = 0;
      const tick = () => { if (++n >= 30) r(true); else requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    })`);
    const mAfter = await getMetricsMap();
    const recalcDelta = (mAfter.RecalcStyleCount ?? 0) - (mBefore.RecalcStyleCount ?? 0);
    const layoutDelta = (mAfter.LayoutCount ?? 0) - (mBefore.LayoutCount ?? 0);
    const nodesDelta = (mAfter.Nodes ?? 0) - (mBefore.Nodes ?? 0);
    const nodesEnd = mAfter.Nodes ?? 0;
    const docElements = await client.eval('document.querySelectorAll("*").length');

    let reducedRecalcDelta = -1;
    await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    try {
      await sleep(100);
      const rmBefore = await getMetricsMap();
      await client.eval(`new Promise((r) => {
        let n = 0;
        const tick = () => { if (++n >= 30) r(true); else requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
      })`);
      const rmAfter = await getMetricsMap();
      reducedRecalcDelta = (rmAfter.RecalcStyleCount ?? 0) - (rmBefore.RecalcStyleCount ?? 0);
    } finally {
      await client.send('Emulation.setEmulatedMedia', { features: [] });
    }

    // Gate 7: Audio decoded PCM memory budget
    const sfxDeadline = Date.now() + 5000;
    let audioStats = await client.eval('window.__jellygo.getAudio()');
    while (Date.now() < sfxDeadline && audioStats.loadedSounds < 41) {
      await sleep(100);
      audioStats = await client.eval('window.__jellygo.getAudio()');
    }
    const pcmBytes = await client.eval('window.__jgPerf.audio.decodedPcmBytes');
    const decodedPcmMB = Number((pcmBytes / (1024 * 1024)).toFixed(2));

    // Gate 8: l76 1x native + 4x CPU throttle tick latency during active combat
    await client.eval('window.__jellygo.loadLevel("l76")');
    await sleep(1200);
    await client.eval('window.__jellygo.resetPerfStats(); true');
    let l76Perf1x = null;
    const perf1xDeadline = Date.now() + 7500;
    while (Date.now() < perf1xDeadline) {
      await sleep(250);
      l76Perf1x = await client.eval('window.__jellygo.getPerfStats()');
      if (l76Perf1x.samples >= 35) break;
    }
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await client.eval('window.__jellygo.resetPerfStats(); true');
    let l76Perf = null;
    try {
      const perfDeadline = Date.now() + 4500;
      while (Date.now() < perfDeadline) {
        await sleep(500);
        l76Perf = await client.eval('window.__jellygo.getPerfStats()');
        if (l76Perf.samples >= 20) break;
      }
    } finally {
      await client.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    }

    // Gate 9: Blocked navigator.serviceWorker.register resilience
    const { targetId } = await client.send('Target.createTarget', { url: 'about:blank' });
    let blockedBootMs = Infinity;
    let blockedErrors = 0;
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
      const tWs = list.find((t) => t.id === targetId)?.webSocketDebuggerUrl;
      if (!tWs) throw new Error('missing target wsUrl');
      blockedClient = new CDPClient(tWs);
      await blockedClient.connect();
      await blockedClient.send('Page.enable');
      await blockedClient.send('Runtime.enable');
      blockedClient.on('Runtime.exceptionThrown', () => { blockedErrors++; });
      await blockedClient.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
          if (navigator.serviceWorker) {
            navigator.serviceWorker.register = () => Promise.reject(new DOMException('blocked', 'SecurityError'));
          }
        })();`,
      });
      const t0 = Date.now();
      await blockedClient.send('Page.navigate', { url: baseUrl });
      await waitFor(blockedClient, 'Boolean(window.__jellygo && window.__jellygo.getSim())', 12000, 'sw-blocked boot');
      blockedBootMs = Date.now() - t0;
    } finally {
      blockedClient?.close();
      await client.send('Target.closeTarget', { targetId }).catch(() => {});
    }

    return {
      run: runIdx,
      coldServerBytes,
      coldServerMB: Number((coldServerBytes / (1024 * 1024)).toFixed(2)),
      coldRawMB: Number((coldRawServerBytes / (1024 * 1024)).toFixed(2)),
      coldBundleHits,
      coldFileHits,
      missingCount: inv.missingCount,
      reloadNonSwHits,
      cacheMedians,
      maxCacheHeadersMedianMs,
      idleClears,
      idleDraws,
      buildingOverOnTitle,
      musicDucked: titleAudio.musicDucked,
      musicVolume: titleAudio.musicVolume,
      l44Clears: l44Gl.clears,
      l44DrawsPerClear,
      l44StencilPerClear,
      l44IndicesPerClear,
      texCreated: texAfter15.created,
      texDeleted: texAfter15.deleted,
      texLive: texAfter15.live,
      estVramMB: texAfter15.estVramMB,
      recalcDelta,
      reducedRecalcDelta,
      layoutDelta,
      nodesDelta,
      nodesEnd,
      docElements,
      decodedPcmMB,
      loadedSounds: audioStats.loadedSounds,
      rawLoaded: audioStats.rawLoaded,
      musicBufferTrack: audioStats.musicBufferTrack,
      l76_1xSamples: l76Perf1x.samples,
      l76_1xAvgJsMs: l76Perf1x.avgJsMs,
      l76_1xP95JsMs: l76Perf1x.p95JsMs,
      l76Samples: l76Perf.samples,
      l76AvgJsMs: l76Perf.avgJsMs,
      l76P95JsMs: l76Perf.p95JsMs,
      l76MaxJsMs: l76Perf.maxJsMs,
      glRenderer: l76Perf.glRenderer,
      blockedBootMs,
      blockedErrors,
      pageErrors: pageErrors.length,
    };
  } finally {
    client?.close();
    if (chrome?.pid) {
      try {
        process.kill(-chrome.pid, 'SIGKILL');
      } catch {
        // ignore
      }
    }
    server.close();
    await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
    await sleep(400);
  }
}

const results = [];
for (let r = 1; r <= RUNS; r++) {
  const row = await runOne(r);
  results.push(row);
  console.log(`Run ${r}/${RUNS}:`, JSON.stringify(row));
}

const stat = (getter) => {
  const vals = results.map(getter);
  const med = Number(median(vals).toFixed(2));
  const min = Number(Math.min(...vals).toFixed(2));
  const max = Number(Math.max(...vals).toFixed(2));
  return { vals, med, min, max };
};

let failed = 0;
const gate = (ok, name, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  (${detail})`);
  if (!ok) failed++;
};

const sColdMB = stat((r) => r.coldServerMB);
const sColdRawMB = stat((r) => r.coldRawMB);
const sColdFiles = stat((r) => r.coldFileHits);
const sReloadHits = stat((r) => r.reloadNonSwHits);
const sCacheHdr = stat((r) => r.maxCacheHeadersMedianMs);
const sIdleClears = stat((r) => r.idleClears);
const sIdleDraws = stat((r) => r.idleDraws);
const sTitleHover = stat((r) => r.buildingOverOnTitle);
const sMusicVol = stat((r) => r.musicVolume ?? 0);
const sL44Draws = stat((r) => r.l44DrawsPerClear);
const sL44Stencil = stat((r) => r.l44StencilPerClear);
const sL44Indices = stat((r) => r.l44IndicesPerClear);
const sTexDeleted = stat((r) => r.texDeleted);
const sTexLive = stat((r) => r.texLive);
const sVramMB = stat((r) => r.estVramMB);
const sRecalc = stat((r) => r.recalcDelta);
const sReducedRecalc = stat((r) => r.reducedRecalcDelta);
const sLayout = stat((r) => r.layoutDelta);
const sNodesDelta = stat((r) => r.nodesDelta);
const sDocEls = stat((r) => r.docElements);
const sPcmMB = stat((r) => r.decodedPcmMB);
const sL76_1xAvg = stat((r) => r.l76_1xAvgJsMs);
const sL76_1xP95 = stat((r) => r.l76_1xP95JsMs);
const sL76P95 = stat((r) => r.l76P95JsMs);
const sL76Avg = stat((r) => r.l76AvgJsMs);
const sL76Max = stat((r) => r.l76MaxJsMs);
const sBlockedMs = stat((r) => r.blockedBootMs);

console.log(`\nEnvironment limiters: headless Chrome Linux, GL=${results[0]?.glRenderer}, loopback 127.0.0.1:${PORT} (gzip+max-age=300 matching GitHub Pages), Fast-4G CDP emulation (40ms, 209715 B/s), 1x & 4x CPU throttle with MAX_SIM_STEPS=4 on l76, RGBA8 4 B/px texture VRAM upper-bound, runs=${RUNS}`);

gate(
  results.every((r) => r.coldServerBytes < 8.5 * 1024 * 1024 && r.coldBundleHits === 3 && r.coldFileHits <= 35 && r.missingCount === 0 && r.reloadNonSwHits === 0),
  '1. Cold Fast-4G tiered gzip budget (<8.5MB), 3 bundles, <=35 file hits & 0 reload HTTP',
  `wire med=${sColdMB.med}MB [${sColdMB.min}-${sColdMB.max}] (raw med=${sColdRawMB.med}MB), coldFiles med=${sColdFiles.med} [${sColdFiles.min}-${sColdFiles.max}], reloadHits med=${sReloadHits.med} [${sReloadHits.min}-${sReloadHits.max}]`,
);
gate(
  sCacheHdr.med < 6.0,
  '2. SW cache-hit headers median < 6 ms',
  `maxPerFileMed=${sCacheHdr.med}ms [${sCacheHdr.min}-${sCacheHdr.max}] last=${JSON.stringify(results[results.length - 1].cacheMedians)}`,
);
gate(
  results.every((r) => r.idleClears === 0 && r.idleDraws === 0 && r.buildingOverOnTitle === 0 && r.musicDucked === false && (r.musicVolume ?? 0) > 0.3),
  '3. Title idle zero draws, hover silent, music unducked > 0.30',
  `clears=${sIdleClears.vals.join('/')} draws=${sIdleDraws.vals.join('/')} hover=${sTitleHover.vals.join('/')} vol med=${sMusicVol.med} [${sMusicVol.min}-${sMusicVol.max}]`,
);
gate(
  results.every((r) => r.l44Clears > 0 && r.l44StencilPerClear === 0 && r.l44DrawsPerClear <= 25 && r.l44IndicesPerClear >= 600),
  '4. l44 batching (stencil=0, draws<=25, indices>=600)',
  `draws/clear med=${sL44Draws.med} [${sL44Draws.min}-${sL44Draws.max}], stencil/clear med=${sL44Stencil.med}, indices/clear med=${sL44Indices.med}`,
);
gate(
  results.every((r) => r.texDeleted > 0 && r.texLive <= 100 && r.estVramMB <= 80),
  '5. 15-level VRAM & texture GC (deleted>0, live<=100, <=80MB)',
  `deleted med=${sTexDeleted.med} [${sTexDeleted.min}-${sTexDeleted.max}], live med=${sTexLive.med} [${sTexLive.min}-${sTexLive.max}], estMB med=${sVramMB.med} [${sVramMB.min}-${sVramMB.max}]`,
);
gate(
  results.every((r) => r.reducedRecalcDelta <= 4 && r.layoutDelta <= 4 && r.nodesDelta <= 50 && r.docElements < 300),
  '6. l1 30-frame tutorial DOM stability (layout<=4, dNodes<=50, docEls<300, reduced-motion recalc<=4)',
  `layout=${sLayout.vals.join('/')} dNodes=${sNodesDelta.vals.join('/')} docEls med=${sDocEls.med} reducedRecalc=${sReducedRecalc.vals.join('/')} activeRecalc=${sRecalc.vals.join('/')}`,
);
gate(
  results.every((r) => r.decodedPcmMB < 18 && r.loadedSounds === 41 && r.rawLoaded === 0 && r.musicBufferTrack === null),
  '7. Audio decoded PCM < 18 MB & streaming music',
  `pcm med=${sPcmMB.med}MB [${sPcmMB.min}-${sPcmMB.max}], sounds=${results.map((r) => r.loadedSounds).join('/')}`,
);
gate(
  sL76_1xP95.med < 5.0 && sL76Avg.med < 6.5 && sL76P95.med < 30.0 && results.every((r) => r.l76_1xSamples >= 10 && r.l76Samples >= 10),
  '8. l76 active combat (1x p95<5ms; 4x avg<6.5ms, p95<30ms)',
  `1x avg med=${sL76_1xAvg.med}ms p95 med=${sL76_1xP95.med}ms; 4x avg med=${sL76Avg.med}ms [${sL76Avg.min}-${sL76Avg.max}], p95 med=${sL76P95.med}ms [${sL76P95.min}-${sL76P95.max}], max=[${sL76Max.min}-${sL76Max.max}]`,
);
gate(
  results.every((r) => r.blockedBootMs < 10000 && r.blockedErrors === 0 && r.pageErrors === 0),
  '9. Blocked SW register resilience (<10s, 0 uncaught errors)',
  `bootMs med=${sBlockedMs.med} [${sBlockedMs.min}-${sBlockedMs.max}]`,
);

console.log(failed === 0 ? 'PERF GATES: ALL PASS' : `PERF GATES: ${failed} FAILURE(S)`);
process.exit(failed === 0 ? 0 : 1);
