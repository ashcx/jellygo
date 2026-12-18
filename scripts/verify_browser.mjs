import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { assertGpuRenderer, spawnGpuChrome } from './chrome_gpu.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE_DIR = process.env.JG_EVIDENCE_DIR
  ? path.resolve(process.env.JG_EVIDENCE_DIR)
  : path.join(os.tmpdir(), 'jellygo-browser-evidence');
const SHOT_DIR = EVIDENCE_DIR;
const PREVIEW_PORT = Number(process.env.JG_PREVIEW_PORT || 4188);
const CDP_PORT = Number(process.env.JG_CDP_PORT || 9229);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForEval(client, expr, pred, { timeoutMs = 6000, intervalMs = 120, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastVal = null;
  while (Date.now() < deadline) {
    lastVal = await client.eval(expr);
    if (pred(lastVal)) return lastVal;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(lastVal)}`);
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      // retry
    }
    await sleep(200);
  }
  throw new Error(`Timeout waiting for ${url}`);
}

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
        const list = this.listeners.get(msg.method) || [];
        for (const fn of list) fn(msg.params);
      }
    });
    const rejectAll = (reason) => {
      for (const p of this.pending.values()) p.reject(new Error(reason));
      this.pending.clear();
    };
    this.ws.addEventListener('close', () => rejectAll('CDP WebSocket closed'));
    this.ws.addEventListener('error', () => rejectAll('CDP WebSocket error'));
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expr) {
    const res = await this.send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval exception: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  async setViewport(width, height, isMobile = false) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: isMobile ? 2 : 1,
      mobile: isMobile,
    });
    await this.send('Emulation.setTouchEmulationEnabled', {
      enabled: isMobile,
      maxTouchPoints: isMobile ? 5 : 1,
    });
    await this.eval('window.dispatchEvent(new Event("resize"))');
    await sleep(200);
  }

  async screenshot(filePath) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, Buffer.from(data, 'base64'));
  }

  close() {
    this.ws.close();
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function main() {
  const SWEEP = process.argv.includes('--sweep');
  const preview = spawn(
    path.join(ROOT, 'node_modules/.bin/vite'),
    ['preview', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort'],
    {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  preview.stderr.on('data', (d) => console.error('[vite stderr]', String(d).trim()));

  let chrome;
  const chromeProfile = `/tmp/jg_chrome_verify_${CDP_PORT}_${process.pid}`;
  await fs.rm(chromeProfile, { recursive: true, force: true }).catch(() => {});

  let client;
  try {
    await waitForHttp(`http://127.0.0.1:${PREVIEW_PORT}/`);
    chrome = await spawnGpuChrome(
      '/usr/bin/google-chrome',
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${chromeProfile}`,
        `http://127.0.0.1:${PREVIEW_PORT}/`,
      ],
      { detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    chrome.stderr.on('data', (d) => {
      const s = String(d).trim();
      if (s && !s.includes('DevTools listening')) console.error('[chrome]', s);
    });
    let pageTarget = null;
    for (let i = 0; i < 60 && !pageTarget; i++) {
      const targetsRes = await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/list`);
      const targets = await targetsRes.json();
      pageTarget = targets.find((t) => t.type === 'page' && t.url.includes(`:${PREVIEW_PORT}`)) || null;
      if (!pageTarget) await sleep(250);
    }
    if (!pageTarget) throw new Error('No Chrome page target found');

    const errors = [];
    const failedUrls = [];

    async function attachClient() {
      client = new CDPClient(pageTarget.webSocketDebuggerUrl);
      await client.connect();
      await client.send('Page.enable');
      await client.send('Runtime.enable');
      await client.send('Network.enable');
      client.on('Runtime.exceptionThrown', (p) => {
        errors.push(`Exception: ${p.exceptionDetails?.text || JSON.stringify(p)}`);
      });
      client.on('Runtime.consoleAPICalled', (p) => {
        if (p.type === 'error') {
          errors.push(`Console error: ${p.args.map((a) => a.value ?? a.description).join(' ')}`);
        }
      });
      client.on('Network.responseReceived', (p) => {
        if (p.response.status >= 400) {
          failedUrls.push(`${p.response.status} ${p.response.url}`);
        }
      });
      await client.eval('document.readyState');
    }

    async function refetchTarget() {
      const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      pageTarget = targets.find((t) => t.type === 'page' && t.url.includes(`:${PREVIEW_PORT}`)) || pageTarget;
    }

    let attached = false;
    for (let attempt = 0; attempt < 40 && !attached; attempt++) {
      try {
        client?.close();
        await attachClient();
        attached = true;
      } catch (e) {
        if (attempt === 39) console.log(`[cdp-attach] giving up: ${e.message}`);
        await sleep(500);
        await refetchTarget();
      }
    }
    if (!attached) throw new Error('CDP attach failed after retries');

    async function pollBooted(requireFresh = false) {
      let failures = 0;
      for (let i = 0; i < 80; i++) {
        let ready = false;
        try {
          ready = await client.eval(
            requireFresh
              ? 'Boolean(window.__jellygo && window.__jellygo.getSim() && !window.__jgPreReload)'
              : 'Boolean(window.__jellygo && window.__jellygo.getSim())',
          );
          failures = 0;
        } catch {
          failures += 1;
          if (failures >= 4) {
            failures = 0;
            try {
              client?.close();
              await refetchTarget();
              await attachClient();
            } catch {}
          }
        }
        if (ready) return true;
        await sleep(250);
      }
      return false;
    }

    if (!(await pollBooted())) {
      await client.eval('window.__jgPreReload = true').catch(() => {});
      let reloaded = false;
      for (let attempt = 0; attempt < 12 && !reloaded; attempt++) {
        try {
          await client.send('Page.reload', { ignoreCache: true });
          reloaded = true;
        } catch (e) {
          console.log(`[cdp-reload] attempt ${attempt} failed: ${e.message}`);
          client?.close();
          await sleep(500);
          try {
            await refetchTarget();
            await attachClient();
          } catch {}
        }
      }
      if (!reloaded) throw new Error('CDP reload failed after retries');
      await sleep(200);
      try {
        await client.screenshot(path.join(EVIDENCE_DIR, 'boot-loading.png'));
      } catch {}
      await pollBooted(true);
    }
    assert(await client.eval('Boolean(window.__jellygo && window.__jellygo.getSim())'), '__jellygo did not boot');
    const glRenderer = assertGpuRenderer(
      await client.eval('window.__jellygo.getPerfStats().glRenderer'),
      'verify_browser WebGL renderer',
    );
    console.log('✓ D3D12 GPU renderer:', glRenderer);

    if (SWEEP) {
      await client.send('Emulation.setDeviceMetricsOverride', { width: 852, height: 393, deviceScaleFactor: 1, mobile: true });
      await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await client.eval('window.dispatchEvent(new Event("resize"))');
      const ids = [...Array.from({ length: 75 }, (_, i) => `l${i + 1}`), 'story'];
      const levelDefs = JSON.parse(await fs.readFile(path.join(ROOT, 'src/data/levels.json'), 'utf8'));
      const layoutSignatures = new Set(ids.map((id) => {
        const def = levelDefs.find((l) => l.id === id);
        assert(def, `Sweep level def missing: ${id}`);
        const layout = def.buildings.map((b) => [b.id, b.type, b.level, b.x, b.y].join(',')).join(';');
        return createHash('sha256').update(`${id}:${layout}`).digest('hex');
      }));
      assert(layoutSignatures.size === 76, `Sweep layout signatures not unique across 76: ${layoutSignatures.size}`);
      const sweepDir = path.join(ROOT, 'dist', 'sweep');
      await fs.mkdir(sweepDir, { recursive: true });
      const results = [];
      const sweepErrorsStart = errors.length;
      const sweepFailedStart = failedUrls.length;
      const sweepStart = Date.now();
      for (const id of ids) {
        const errBefore = errors.length;
        const failBefore = failedUrls.length;
        const t0 = Date.now();
        await client.eval(`window.__jellygo.loadLevel(${JSON.stringify(id)})`);
        await sleep(300);
        const st = await client.eval(`(() => { const s = window.__jellygo.getSim(); return { id: s.level.id, status: s.status, buildings: s.buildings.length }; })()`);
        assert(st.id === id, `Sweep ${id} loaded wrong level ${st.id}`);
        assert(st.status === 'playing' && st.buildings > 0, `Sweep ${id} sim not running: ${JSON.stringify(st)}`);
        const shotPath = path.join(sweepDir, `${id}.png`);
        await client.screenshot(shotPath);
        const frameId = await client.eval(`window.__jellygo.getSim().level.id`);
        assert(frameId === id, `Sweep ${id} frame sim id mismatch: ${frameId}`);
        const eDelta = errors.length - errBefore;
        const fDelta = failedUrls.length - failBefore;
        results.push({ id, ms: Date.now() - t0, errors: eDelta, failed: fDelta });
        assert(eDelta === 0 && fDelta === 0, `Sweep ${id} errors=${eDelta} failed=${fDelta}: ${errors.slice(errBefore).join(' | ')} ${failedUrls.slice(failBefore).join(' | ')}`);
        if (results.length % 19 === 0) console.log(`... sweep ${results.length}/76 (${Math.round((Date.now() - sweepStart) / 1000)}s)`);
      }
      const okCount = results.filter((r) => r.errors === 0 && r.failed === 0).length;
      assert(results.length === 76 && okCount === 76, `Sweep coverage ${okCount}/76`);
      assert(layoutSignatures.size === 76, `Sweep layout signatures not unique across 76: ${layoutSignatures.size}`);
      const cols = 4;
      const thumbW = 213;
      const thumbH = 98;
      const labelH = 18;
      const rows = Math.ceil(ids.length / cols);
      const html = `<!doctype html><link rel="icon" href="data:,"><style>body{margin:0;background:#111;display:grid;grid-template-columns:repeat(${cols},${thumbW}px)}figure{margin:0}img{width:${thumbW}px;height:${thumbH}px;object-fit:cover;display:block}figcaption{height:${labelH}px;color:#fff;font:12px sans-serif;text-align:center;background:#222;line-height:${labelH}px}</style>` +
        ids.map((id) => `<figure><img src="./sweep/${id}.png"><figcaption>${id}</figcaption></figure>`).join('');
      const sheetPath = path.join(ROOT, 'dist', 'contact-sheet.html');
      await fs.writeFile(sheetPath, html);
      await client.send('Emulation.setDeviceMetricsOverride', { width: cols * thumbW, height: rows * (thumbH + labelH), deviceScaleFactor: 1, mobile: false });
      await client.send('Page.navigate', { url: `http://127.0.0.1:${PREVIEW_PORT}/contact-sheet.html` });
      await sleep(2000);
      await client.screenshot(path.join(SHOT_DIR, 'sweep-contact-sheet.png'));
      await fs.rm(sweepDir, { recursive: true, force: true });
      await fs.rm(sheetPath, { force: true });
      assert(errors.length === sweepErrorsStart && failedUrls.length === sweepFailedStart,
        `Sweep total errors=${errors.length - sweepErrorsStart} failed=${failedUrls.length - sweepFailedStart} across entire sweep: ${errors.slice(sweepErrorsStart).join(' | ')} ${failedUrls.slice(sweepFailedStart).join(' | ')}`);
      const elapsedS = Math.round((Date.now() - sweepStart) / 1000);
      console.log(`SWEEP ${okCount}/76 levels loaded at 852x393, 0 console errors and 0 failed requests across entire sweep, ${layoutSignatures.size} unique layout signatures, ${elapsedS}s total`);
      console.log('ALL SWEEP CHECKS PASSED.');
      return;
    }

    // 1. iPad Level 1 (1024x768)
    await client.setViewport(1024, 768, true);
    await client.eval('window.__jellygo.loadLevel("l1")');
    await sleep(350);
    await client.screenshot(path.join(SHOT_DIR, 'verify_ipad_l1.png'));

    // Real pointer drag blue -> red on L1 (0ms 50% send) + quick follow-up tap for 100%
    const l1Pts = await client.eval(`(() => {
      const sim = window.__jellygo.getSim();
      const r = window.__jellygo.getRenderer();
      const b = sim.buildings.find(x => x.owner === 'blue');
      const red = sim.buildings.find(x => x.owner === 'red');
      return {
        bId: b.id, bN: b.n,
        bp: r.worldToScreen(b.x, b.y),
        rp: r.worldToScreen(red.x, red.y),
      };
    })()`);

    const { afterDrag, afterDump } = await client.eval(`(() => {
      const c = document.querySelector('#app canvas');
      const s = window.__jellygo.getSim();
      const d = (type, p, id=1) => c.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch',
        clientX: p.x, clientY: p.y, button: 0, buttons: type === 'pointerup' ? 0 : 1
      }));
      d('pointerdown', ${JSON.stringify(l1Pts.bp)}, 1);
      d('pointermove', ${JSON.stringify(l1Pts.rp)}, 1);
      d('pointerup', ${JSON.stringify(l1Pts.rp)}, 1);
      const b = s.buildingMap.get(${JSON.stringify(l1Pts.bId)});
      const snap1 = { units: s.units.length, unitN: s.units[0]?.n ?? 0, bN: b.n };

      d('pointerdown', ${JSON.stringify(l1Pts.rp)}, 2);
      d('pointerup', ${JSON.stringify(l1Pts.rp)}, 2);
      const snap2 = { units: s.units.length, unitN: s.units[0]?.n ?? 0, bN: b.n };
      return { afterDrag: snap1, afterDump: snap2 };
    })()`);
    assert(afterDrag.units === 1 && afterDrag.unitN === 10 && afterDrag.bN === 10, `L1 50% drag failed: ${JSON.stringify(afterDrag)}`);
    assert(afterDump.bN === 0 && afterDump.unitN === 20, `L1 rapid 100% follow-up failed: ${JSON.stringify(afterDump)}`);
    console.log('✓ L1 drag 50% + follow-up 100% dump verified:', afterDrag, '->', afterDump);

    // 2. iPad Level 9 (1024x768) — Select All excludes Fort/Lab, A->B->C->B reinforce, empty-space keep, Lab charge/fire
    await client.eval('window.__jellygo.loadLevel("l9")');
    await sleep(300);

    // Test Spacebar (Select All) excludes forts/labs!
    await client.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'Space', key: ' ', windowsVirtualKeyCode: 32 });
    const selAfterSpace = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const ids = window.__jellygo.getInput().selectedIds;
      return ids.map(id => s.buildingMap.get(id).type);
    })()`);
    assert(selAfterSpace.length > 0 && selAfterSpace.every((t) => t === 'barracks' || t === 'house'), `Space selected non-producers: ${JSON.stringify(selAfterSpace)}`);
    console.log('✓ L9 Space Select All verified (only barracks/house):', selAfterSpace);

    // Clear selection, convert/use blue buildings for A->B->C->B chain-drag test
    await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      window.__jellygo.getInput().clearSelection();
      // Ensure we have >= 3 blue buildings with troops for A->B->C->B test
      const blues = s.buildings.filter(b => b.owner === 'blue');
      for (const b of blues) b.n = 20;
    })()`);

    const chainPts = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const r = window.__jellygo.getRenderer();
      const blues = s.buildings.filter(b => b.owner === 'blue' && b.type === 'barracks');
      // If L9 starts with 1 barracks + fort + lab, capture 2 adjacent neutral/friendly for clean 3-barracks test
      if (blues.length < 3) {
        const extra = s.buildings.filter(b => b.owner !== 'blue' && b.type !== 'boss').slice(0, 3 - blues.length);
        for (const e of extra) { e.owner = 'blue'; e.type = 'barracks'; e.n = 20; }
      }
      const b3 = s.buildings.filter(b => b.owner === 'blue' && b.type === 'barracks').slice(0, 3);
      return {
        ids: b3.map(x => x.id),
        pts: b3.map(x => r.worldToScreen(x.x, x.y)),
        empty: r.worldToScreen(400, 40),
      };
    })()`);

    // A -> B -> C -> back to B -> release on B
    await client.eval(`(() => {
      const c = document.querySelector('#app canvas');
      const [pA, pB, pC] = ${JSON.stringify(chainPts.pts)};
      const d = (type, p) => c.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 3, pointerType: 'touch',
        clientX: p.x, clientY: p.y, button: 0, buttons: type === 'pointerup' ? 0 : 1
      }));
      d('pointerdown', pA);
      d('pointermove', pB);
      d('pointermove', pC);
      d('pointermove', pB);
      d('pointerup', pB);
    })()`);
    const chainRes = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const [idA, idB, idC] = ${JSON.stringify(chainPts.ids)};
      return {
        uTargets: s.units.map(u => ({ src: u.sourceId, tgt: u.targetId, n: u.n })),
        nA: s.buildingMap.get(idA).n,
        nB: s.buildingMap.get(idB).n,
        nC: s.buildingMap.get(idC).n,
      };
    })()`);
    const fromA = chainRes.uTargets.some((u) => u.src === chainPts.ids[0] && u.tgt === chainPts.ids[1]);
    const fromC = chainRes.uTargets.some((u) => u.src === chainPts.ids[2] && u.tgt === chainPts.ids[1]);
    const fromB = chainRes.uTargets.some((u) => u.src === chainPts.ids[1]);
    assert(fromA && fromC && !fromB && chainRes.nB === 20, `A->B->C->B failed: ${JSON.stringify(chainRes)}`);
    console.log('✓ A -> B -> C -> B reinforce verified (A & C sent to B, B untouched):', chainRes);

    // Empty-space release after chaining A -> B keeps {A, B} selected
    await client.eval(`(() => {
      const c = document.querySelector('#app canvas');
      const [pA, pB] = ${JSON.stringify(chainPts.pts)};
      const emp = ${JSON.stringify(chainPts.empty)};
      const d = (type, p) => c.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 4, pointerType: 'touch',
        clientX: p.x, clientY: p.y, button: 0, buttons: type === 'pointerup' ? 0 : 1
      }));
      d('pointerdown', pA);
      d('pointermove', pB);
      d('pointermove', emp);
      d('pointerup', emp);
    })()`);
    const keptSel = await client.eval('window.__jellygo.getInput().selectedIds');
    assert(keptSel.length === 2 && keptSel.includes(chainPts.ids[0]) && keptSel.includes(chainPts.ids[1]), `Empty release did not keep {A,B}: ${JSON.stringify(keptSel)}`);
    console.log('✓ Empty-space release keeps {A, B} selected:', keptSel);

    // Reload clean L9, charge Lab + open radial menu on Lab, capture screenshot
    await client.eval('window.__jellygo.loadLevel("l9")');
    await sleep(250);
    await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const lab = s.buildings.find(b => b.owner === 'blue' && b.type === 'lab');
      lab.n = 60;
      s.startLabWeapon(lab, 'freeze');
      window.__jellygo.stepSim(15.2); // fully loaded & glowing!
      const r = window.__jellygo.getRenderer();
      const pt = r.worldToScreen(lab.x, lab.y);
      const c = document.querySelector('#app canvas');
      c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 5, pointerType: 'touch', clientX: pt.x, clientY: pt.y, button: 0, buttons: 1 }));
      c.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 5, pointerType: 'touch', clientX: pt.x, clientY: pt.y, button: 0, buttons: 0 }));
    })()`);
    await sleep(250);
    const l9Diag = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const inp = window.__jellygo.getInput();
      const lab = s.buildings.find(b => b.id === 'l9_b8');
      return {
        status: s.status,
        labOwner: lab?.owner, labN: lab?.n, labState: lab?.labState,
        selectedIds: inp.selectedIds, radialTargetId: inp.radialTargetId,
        radialCount: document.querySelectorAll('.jg-radial-btn').length,
      };
    })()`);
    console.log('L9 radial diag:', l9Diag);
    assert(l9Diag.labState === 'loaded', `Lab did not load after 15.2s: ${JSON.stringify(l9Diag)}`);
    assert(l9Diag.radialCount >= 1, `Radial menu did not open (${JSON.stringify(l9Diag)})`);
    await client.screenshot(path.join(SHOT_DIR, 'verify_ipad_l9_radial.png'));
    console.log('✓ L9 Lab loaded & Radial Menu open verified:', l9Diag);

    // Fire Freeze weapon from loaded Lab onto an enemy building
    const freezeRes = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const lab = s.buildings.find(b => b.owner === 'blue' && b.type === 'lab');
      const foe = s.buildings.find(b => b.owner === 'red');
      const spent = s.sendTroops(lab, foe, 1);
      return { spent, foeOwner: foe.owner, foeFrozen: foe.frozen, labState: lab.labState };
    })()`);
    assert(freezeRes.spent === 25 && freezeRes.foeOwner === 'neutral' && freezeRes.foeFrozen === true && freezeRes.labState === 'idle', `Lab Freeze failed: ${JSON.stringify(freezeRes)}`);
    console.log('✓ Lab Freeze fired & froze enemy:', freezeRes);

    // 3. Test L10 House transformation
    await client.eval('window.__jellygo.loadLevel("l10")');
    await sleep(200);
    const txRes = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const h = s.buildings.find(b => b.owner === 'blue' && b.type === 'house');
      const ok = s.transformBuilding(h, 'barracks');
      return { ok, newType: h.type, newN: h.n };
    })()`);
    assert(txRes.ok && txRes.newType === 'barracks' && txRes.newN === 5, `L10 transform failed: ${JSON.stringify(txRes)}`);
    console.log('✓ L10 House transform verified:', txRes);

    // 4. Test L8, L45 Laptop (1440x810), and L75 Phone Landscape (852x393)
    await client.eval('window.__jellygo.loadLevel("l8")');
    await sleep(200);

    await client.setViewport(1440, 810, false);
    await client.eval('window.__jellygo.loadLevel("l45")');
    await sleep(300);
    await client.eval('window.__jellygo.stepSim(6.5)');
    const l45Units = await client.eval('window.__jellygo.getSim().units.length');
    await sleep(200);
    await client.screenshot(path.join(SHOT_DIR, 'verify_laptop_l45_boss.png'));
    console.log('✓ L45 Boss Laptop (1440x810) active units after 6.5s:', l45Units);

    await client.setViewport(852, 393, true);
    await client.eval('window.__jellygo.loadLevel("l75")');
    await sleep(300);
    await client.eval('window.__jellygo.stepSim(6.5)');
    const l75Units = await client.eval('window.__jellygo.getSim().units.length');
    await sleep(200);
    await client.screenshot(path.join(SHOT_DIR, 'verify_phone_l75_boss.png'));
    console.log('✓ L75 Boss Phone Landscape (852x393) active units after 6.5s:', l75Units);

    // 5. Verify Items 2-9 Feedback Fixes & Capture Polish Verification Screenshots
    // 5a. Item 3 (Icon SVG colors: Infect=green, Capture=red) + Item 10 (PWA manifest, icon, sw)
    const assetChecks = await client.eval(`(async () => {
      const infectSvg = await (await fetch('./assets/sprites/icon_infect.svg')).text();
      const captureSvg = await (await fetch('./assets/sprites/icon_capture.svg')).text();
      const manifestRes = await fetch('./manifest.webmanifest');
      const manifest = await manifestRes.json();
      const iconRes = await fetch('./assets/icons/icon-192.png');
      const swRes = await fetch('./sw.js');
      return {
        infectHasGreen: /#(00bf16|56f062|008305|00d9|0ecb|11ff|33ff)/i.test(infectSvg),
        infectHasRed: /#(d40000|f05656|bf0000)/i.test(infectSvg),
        captureHasRed: /#(d40000|f05656|bf0000|830000|a00000)/i.test(captureSvg),
        captureHasGreen: /#(00bf16|56f062|008305)/i.test(captureSvg),
        manifestOk: manifestRes.ok && manifest.short_name === 'Jelly Go!' && manifest.icons.length >= 2,
        iconOk: iconRes.ok,
        swOk: swRes.ok,
      };
    })()`);
    assert(assetChecks.infectHasGreen && !assetChecks.infectHasRed, `Infect icon wrong colors: ${JSON.stringify(assetChecks)}`);
    assert(assetChecks.captureHasRed && !assetChecks.captureHasGreen, `Capture icon wrong colors: ${JSON.stringify(assetChecks)}`);
    assert(assetChecks.manifestOk && assetChecks.iconOk && assetChecks.swOk, `PWA assets check failed: ${JSON.stringify(assetChecks)}`);
    console.log('✓ Lab SVG colors & PWA assets verified:', assetChecks);

    // 5b. Items 5 & 6 (Simplified HUD, consistent top-right circles, greater edge margins)
    await client.setViewport(852, 393, true);
    await client.eval('window.__jellygo.loadLevel("l16")');
    await sleep(300);
    const hudCheck = await client.eval(`(() => {
      const removed = {
        sendPill: document.querySelector('.jg-send-pill'),
        rightClear: document.querySelector('.jg-right-clear'),
        sfxBtn: document.querySelector('.jg-sfx-btn'),
        musicBtn: document.querySelector('.jg-music-btn'),
      };
      const topCircles = [...document.querySelectorAll('.jg-top-circle')].map((el) => {
        const r = el.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), rightDist: Math.round(window.innerWidth - r.right) };
      });
      const lvlRect = document.querySelector('.jg-level-pill').getBoundingClientRect();
      return {
        hasRemoved: Object.values(removed).some(Boolean),
        topCircles,
        lvlLeft: Math.round(lvlRect.left),
        lvlTop: Math.round(lvlRect.top),
      };
    })()`);
    assert(!hudCheck.hasRemoved, `Removed HUD buttons still present: ${JSON.stringify(hudCheck)}`);
    assert(hudCheck.topCircles.length === 3, `Expected 3 top-right circles: ${JSON.stringify(hudCheck)}`);
    for (const c of hudCheck.topCircles) {
      assert(c.w === c.h && c.w >= 40, `Inconsistent top circle size: ${JSON.stringify(c)}`);
      assert(c.top >= 14 && c.rightDist >= 14, `Insufficient top-right margin: ${JSON.stringify(c)}`);
    }
    assert(hudCheck.lvlLeft >= 14 && hudCheck.lvlTop >= 14, `Insufficient top-left margin: ${JSON.stringify(hudCheck)}`);
    console.log('✓ Clean HUD & consistent button geometry verified:', hudCheck);

    // 5c. Item 2 (Phone Radial Spacing on L9 Lab L2: Freeze + Infect green + Capture red) + Screenshot 1
    await client.eval('window.__jellygo.loadLevel("l9")');
    await sleep(250);
    await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const lab = s.buildings.find(b => b.owner === 'blue' && b.type === 'lab');
      lab.level = 2; // unlock Freeze + Infect + Capture (3 buttons with all 3 weapon colors)
      lab.n = 80;
      window.__jellygo.stepSim(0.05);
      const r = window.__jellygo.getRenderer();
      const pt = r.worldToScreen(lab.x, lab.y);
      const c = document.querySelector('#app canvas');
      c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 10, pointerType: 'touch', clientX: pt.x, clientY: pt.y, button: 0, buttons: 1 }));
      c.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 10, pointerType: 'touch', clientX: pt.x, clientY: pt.y, button: 0, buttons: 0 }));
    })()`);
    await sleep(250);
    const phoneRadial = await client.eval(`(() => {
      const rects = [...document.querySelectorAll('.jg-radial-btn')].map(el => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, title: el.title };
      });
      let minGap = Infinity;
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          const d = Math.hypot(rects[i].x - rects[j].x, rects[i].y - rects[j].y) - (rects[i].w + rects[j].w) / 2;
          if (d < minGap) minGap = d;
        }
      }
      return { count: rects.length, minSize: Math.min(...rects.map(r => r.w)), minGap: Math.round(minGap * 10) / 10, titles: rects.map(r => r.title) };
    })()`);
    assert(phoneRadial.count === 3 && phoneRadial.minSize >= 50 && phoneRadial.minGap >= 14, `Phone radial spacing too tight: ${JSON.stringify(phoneRadial)}`);
    console.log('✓ Phone L9 Lab radial spacing verified:', phoneRadial);
    await client.screenshot(path.join(EVIDENCE_DIR, 'polish_1_phone_lab_radial.png'));

    // Also verify Radial Spacing on iPad (1024x768)
    await client.setViewport(1024, 768, true);
    await sleep(250);
    const ipadRadial = await client.eval(`(() => {
      const rects = [...document.querySelectorAll('.jg-radial-btn')].map(el => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width };
      });
      let minGap = Infinity;
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          const d = Math.hypot(rects[i].x - rects[j].x, rects[i].y - rects[j].y) - (rects[i].w + rects[j].w) / 2;
          if (d < minGap) minGap = d;
        }
      }
      return { count: rects.length, minSize: Math.min(...rects.map(r => r.w)), minGap: Math.round(minGap * 10) / 10 };
    })()`);
    assert(ipadRadial.count === 3 && ipadRadial.minSize >= 58 && ipadRadial.minGap >= 14, `iPad radial spacing too tight: ${JSON.stringify(ipadRadial)}`);
    console.log('✓ iPad L9 Lab radial spacing verified:', ipadRadial);

    // 5d. Item 3 (Phone L16 Lab Charging Bar + Loaded Glow) + Screenshot 2
    await client.setViewport(852, 393, true);
    await client.eval('window.__jellygo.loadLevel("l16")');
    await sleep(250);
    const labChargeRes = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const topLab = s.buildings.find(b => b.type === 'lab');
      const blueBar = s.buildings.find(b => b.id === 'l16_b3');
      blueBar.type = 'lab'; blueBar.level = 2; blueBar.owner = 'blue'; blueBar.capacity = 40; blueBar.n = 75;
      topLab.owner = 'blue'; topLab.level = 2; topLab.capacity = 40; topLab.n = 75;
      const ok1 = s.startLabWeapon(topLab, 'infect');
      window.__jellygo.stepSim(15.2); // topLab loaded green (still >= 50 troops!)
      blueBar.n = 75;
      const ok2 = s.startLabWeapon(blueBar, 'capture');
      window.__jellygo.stepSim(6.5); // blueBar mid-charging red (~43% filled, n >= 60)
      const r = window.__jellygo.getRenderer();
      const topView = r.buildingViews.get(topLab.id);
      const barView = r.buildingViews.get(blueBar.id);
      return {
        ok1, ok2,
        topState: topLab.labState,
        barState: blueBar.labState,
        barFrac: Math.round((blueBar.labChargeElapsed / blueBar.labChargeDuration) * 100) / 100,
        topGlowVis: topView.labGlowSprite.visible && topView.labCoreGlowSprite.visible,
        barVis: barView.labBarContainer.visible,
      };
    })()`);
    assert(labChargeRes.ok1 && labChargeRes.ok2 && labChargeRes.topState === 'loaded' && labChargeRes.barState === 'charging' && labChargeRes.topGlowVis && labChargeRes.barVis, `Lab charge/glow check failed: ${JSON.stringify(labChargeRes)}`);
    console.log('✓ Lab glossy charging bar & loaded glow verified:', labChargeRes);
    await sleep(250);
    await client.screenshot(path.join(EVIDENCE_DIR, 'polish_2_phone_lab_charge_glow.png'));

    // 5e. Item 4 (Grey/Neutral Fort Actively Shoots Missiles & Absorbs Shock on L15) + Screenshot 3
    await client.eval('window.__jellygo.loadLevel("l15")');
    await sleep(250);
    const neutralFortRes = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const nf = s.buildings.find(b => b.owner === 'neutral' && b.type === 'fort');
      const blue = s.buildings.find(b => b.owner === 'blue');
      const def = s.getEffectiveDefense(nf);
      const startN = nf.n;
      blue.n = 40;
      s.sendTroops(blue, nf, 0.5); // sends 20 jellies into neutral L4 Fort
      let sawNeutralMissile = false;
      for (let i = 0; i < 240; i++) {
        window.__jellygo.stepSim(1 / 30);
        if (s.missiles.some(m => m.owner === 'neutral')) {
          sawNeutralMissile = true;
          // step 0.25s more so missile is visibly clear of building rim for screenshot
          window.__jellygo.stepSim(0.25);
          break;
        }
      }
      const missilesAtShot = s.missiles.map(m => m.owner);
      // Finish unit travel to verify shock absorption when survivors hit
      for (let i = 0; i < 240; i++) {
        if (s.units.every(u => u.owner !== 'blue')) break;
        window.__jellygo.stepSim(1 / 30);
      }
      return { sawNeutralMissile, missilesAtShot, nfOwner: nf.owner, startN, def, endN: nf.n };
    })()`);
    assert(neutralFortRes.sawNeutralMissile && neutralFortRes.nfOwner === 'neutral' && neutralFortRes.endN >= neutralFortRes.startN - Math.floor(20 / neutralFortRes.def), `Neutral Fort check failed: ${JSON.stringify(neutralFortRes)}`);
    console.log('✓ Neutral (Grey) Fort shooting & shock absorption verified:', neutralFortRes);

    // Capture screenshot at exact moment a grey Fort missile is flying across L15
    await client.eval('window.__jellygo.loadLevel("l15")');
    await sleep(200);
    await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const nf = s.buildings.find(b => b.owner === 'neutral' && b.type === 'fort');
      const blue = s.buildings.find(b => b.owner === 'blue');
      blue.n = 40;
      s.sendTroops(blue, nf, 0.5);
      for (let i = 0; i < 180; i++) {
        window.__jellygo.stepSim(1 / 30);
        if (s.missiles.some(m => m.owner === 'neutral')) {
          window.__jellygo.stepSim(0.25);
          break;
        }
      }
    })()`);
    await sleep(200);
    await client.screenshot(path.join(EVIDENCE_DIR, 'polish_3_phone_neutral_fort.png'));

    // 5f. Item 8 (Building Font Size Scaled with b.scale on L19) + Screenshot 4
    await client.eval('window.__jellygo.loadLevel("l19")');
    await sleep(300);
    const scaleRes = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const r = window.__jellygo.getRenderer();
      const sample = s.buildings.find(b => Math.abs(b.baseScale - 0.85) < 0.02) || s.buildings[0];
      const view = r.buildingViews.get(sample.id);
      return { baseScale: sample.baseScale, bScale: sample.scale, textScale: Number(view.countText.scale.x.toFixed(3)) };
    })()`);
    assert(Math.abs(scaleRes.textScale - scaleRes.bScale) < 0.01, `Building text scale mismatch: ${JSON.stringify(scaleRes)}`);
    console.log('✓ Scaled building troop numbers verified (L19 scale=0.85):', scaleRes);
    await client.screenshot(path.join(EVIDENCE_DIR, 'polish_4_phone_l19_scaled_text.png'));

    // 5g. Item 9 (Power-Up Floating Above Building, Circular Countdown Ring & Per-Building Badges on L20) + Screenshots 5 & 6
    await client.eval('window.__jellygo.loadLevel("l20")');
    await sleep(250);
    const bonusFloatRes = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      for (let i = 0; i < 700; i++) {
        window.__jellygo.stepSim(0.1);
        if (s.bonus && (s.bonus.state === 'waiting_capture' || s.bonus.state === 'active')) break;
      }
      const b = s.bonus;
      const host = s.buildingMap.get(b.targetBuildingId);
      return { stat: b.stat, state: b.state, y: b.y, targetY: b.targetY, hostY: host.y, clearance: Math.round(host.y - b.targetY), activeOwner: b.activeOwner, hostOwner: host.owner };
    })()`);
    assert(bonusFloatRes.clearance >= 40 && (bonusFloatRes.state === 'waiting_capture' || bonusFloatRes.activeOwner === bonusFloatRes.hostOwner), `Power-up too close to/overlapping number or did not land: ${JSON.stringify(bonusFloatRes)}`);
    console.log('✓ Power-up floats cleanly above building:', bonusFloatRes);
    await sleep(200);
    await client.screenshot(path.join(EVIDENCE_DIR, 'polish_5_phone_l20_bonus_float.png'));

    const bonusActiveRes = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const r = window.__jellygo.getRenderer();
      const host = s.buildingMap.get(s.bonus.targetBuildingId);
      const blue = s.buildings.find(b => b.owner === 'blue');
      blue.n = 120;
      s.sendTroops(blue, host, 1);
      for (let i = 0; i < 40; i++) {
        window.__jellygo.stepSim(0.25);
        if (s.bonus.state === 'active') break;
      }
      const cdEl = document.querySelector('.jg-bonus-countdown');
      const arc = document.querySelector('.jg-cd-arc');
      const offset0 = parseFloat(arc.style.strokeDashoffset || '0');
      window.__jellygo.stepSim(5.0);
      const offset1 = parseFloat(arc.style.strokeDashoffset || '0');
      const owner = s.bonus.activeOwner;
      const ownerBadges = s.buildings.filter(b => b.owner === owner).map(b => r.buildingViews.get(b.id).bonusBadgeSprite.visible);
      return {
        bonusState: s.bonus.state,
        activeOwner: owner,
        cdVisible: !cdEl.classList.contains('hidden'),
        offset0: Math.round(offset0 * 10) / 10,
        offset1: Math.round(offset1 * 10) / 10,
        allBadged: ownerBadges.length > 0 && ownerBadges.every(Boolean),
      };
    })()`);
    assert(bonusActiveRes.cdVisible && bonusActiveRes.offset1 > bonusActiveRes.offset0 && bonusActiveRes.allBadged, `Active power-up UI failed: ${JSON.stringify(bonusActiveRes)}`);
    console.log('✓ Circular countdown draining ring + per-building badges verified:', bonusActiveRes);
    await sleep(200);
    await client.screenshot(path.join(EVIDENCE_DIR, 'polish_6_phone_l20_bonus_active.png'));

    // 5h. Item 6 (Pause / Settings Modal with SFX & Music toggles) + Screenshot 7
    const pauseToggleRes = await client.eval(`(() => {
      document.querySelector('.jg-pause-btn').click();
      document.querySelector('[data-act="toggle-options"]')?.click();
      const sfxLabel = () => document.querySelector('[data-act="toggle-sfx"] .jg-audio-label').textContent.trim();
      const musicLabel = () => document.querySelector('[data-act="toggle-music"] .jg-audio-label').textContent.trim();
      const before = { sfx: sfxLabel(), music: musicLabel() };
      document.querySelector('[data-act="toggle-sfx"]').click();
      const midSfx = sfxLabel();
      document.querySelector('[data-act="toggle-sfx"]').click();
      return { before, midSfx, afterSfx: sfxLabel() };
    })()`);
    assert(pauseToggleRes.before.sfx === 'on' && pauseToggleRes.midSfx === 'off' && pauseToggleRes.afterSfx === 'on', `Pause audio toggle failed: ${JSON.stringify(pauseToggleRes)}`);
    console.log('✓ Pause/Settings SFX & Music toggles verified:', pauseToggleRes);
    await sleep(200);
    await client.screenshot(path.join(EVIDENCE_DIR, 'polish_7_phone_pause_settings.png'));

    // 5i. iPad Gameplay View + Screenshot 8
    await client.setViewport(1024, 768, true);
    await client.eval('window.__jellygo.loadLevel("l16")');
    await sleep(250);
    await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const lab = s.buildings.find(b => b.type === 'lab');
      lab.owner = 'blue'; lab.level = 2; lab.n = 60;
      s.startLabWeapon(lab, 'capture');
      window.__jellygo.stepSim(15.2);
    })()`);
    await sleep(250);
    await client.screenshot(path.join(EVIDENCE_DIR, 'polish_8_ipad_gameplay.png'));

    // 5j. Item 10 (Portrait Orientation Guard on Phone 393x852) + Screenshot 9
    await client.setViewport(393, 852, true);
    await sleep(250);
    const portraitVisible = await client.eval('getComputedStyle(document.querySelector(".jg-portrait-guard")).display !== "none"');
    assert(portraitVisible, 'Portrait orientation guard did not display at 393x852 mobile portrait');
    console.log('✓ Phone Portrait Orientation Guard verified');
    await client.screenshot(path.join(EVIDENCE_DIR, 'polish_9_phone_portrait_guard.png'));

    await client.setViewport(1024, 768, false);
    await client.eval('window.__jellygo.loadLevel("l9")');
    await sleep(300);
    const aimPts = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const r = window.__jellygo.getRenderer();
      const blue = s.buildings.find(b => b.owner === 'blue' && b.type === 'barracks') || s.buildings.find(b => b.owner === 'blue');
      const foe = s.buildings.find(b => b.owner !== 'blue' && b.type !== 'boss');
      return {
        blueId: blue.id,
        bluePt: r.worldToScreen(blue.x, blue.y),
        foePt: r.worldToScreen(foe.x, foe.y),
        emptyPt: r.worldToScreen(400, 40),
      };
    })()`);
    await client.eval(`(() => {
      const c = document.querySelector('#app canvas');
      const d = (type, p, pointerType) => c.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 21, pointerType,
        clientX: p.x, clientY: p.y, button: 0, buttons: type === 'pointerup' ? 0 : 1
      }));
      d('pointerdown', ${JSON.stringify(aimPts.bluePt)}, 'mouse');
      d('pointerup', ${JSON.stringify(aimPts.bluePt)}, 'mouse');
    })()`);
    const mouseSel = await waitForEval(
      client,
      'window.__jellygo.getInput().selectedIds',
      (s) => Array.isArray(s) && s.length === 1 && s[0] === aimPts.blueId,
      { label: 'S2-T1 mouse click-select' },
    );
    assert(mouseSel.length === 1 && mouseSel[0] === aimPts.blueId, `S2-T1 mouse click-select failed: ${JSON.stringify(mouseSel)}`);
    await client.eval(`window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 21, pointerType: 'mouse', clientX: ${aimPts.foePt.x}, clientY: ${aimPts.foePt.y} }))`);
    let aimHover = { lines: 0, halo: false, hovered: null };
    for (let i = 0; i < 35; i++) {
      await sleep(150);
      aimHover = await client.eval(`(() => {
        const r = window.__jellygo.getRenderer();
        return { lines: r.aimDebug.lines, halo: r.aimDebug.halo, hovered: window.__jellygo.getInput().getPreviewState().hoveredTarget?.id ?? null };
      })()`);
      if (aimHover.lines >= 1 && aimHover.halo === true) break;
    }
    assert(aimHover.lines >= 1 && aimHover.halo === true, `S2-T1 mouse aim line + halo over hovered enemy missing: ${JSON.stringify(aimHover)}`);
    console.log('✓ S2-T1 mouse aim line + halo over hovered enemy:', aimHover);
    await client.screenshot(path.join(SHOT_DIR, 'aim-lines-desktop.png'));
    await client.eval(`window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 21, pointerType: 'mouse', clientX: ${aimPts.emptyPt.x}, clientY: ${aimPts.emptyPt.y} }))`);
    let aimEmpty = { lines: 0, halo: true };
    for (let i = 0; i < 35; i++) {
      await sleep(150);
      aimEmpty = await client.eval('window.__jellygo.getRenderer().aimDebug');
      if (aimEmpty.lines >= 1 && aimEmpty.halo === false) break;
    }
    assert(aimEmpty.lines >= 1 && aimEmpty.halo === false, `S2-T1 mouse aim line over empty space missing: ${JSON.stringify(aimEmpty)}`);
    console.log('✓ S2-T1 mouse aim line follows cursor over empty space:', aimEmpty);
    await client.eval('window.__jellygo.getInput().clearSelection()');
    await client.eval(`(() => {
      const c = document.querySelector('#app canvas');
      const d = (type, p) => c.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 22, pointerType: 'touch',
        clientX: p.x, clientY: p.y, button: 0, buttons: type === 'pointerup' ? 0 : 1
      }));
      d('pointerdown', ${JSON.stringify(aimPts.bluePt)});
      d('pointerup', ${JSON.stringify(aimPts.bluePt)});
    })()`);
    const touchSel = await waitForEval(
      client,
      'window.__jellygo.getInput().selectedIds',
      (s) => Array.isArray(s) && s.length === 1 && s[0] === aimPts.blueId,
      { label: 'S2-T1 touch tap-select' },
    );
    assert(touchSel.length === 1 && touchSel[0] === aimPts.blueId, `S2-T1 touch tap-select failed: ${JSON.stringify(touchSel)}`);
    await client.eval(`window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 22, pointerType: 'touch', clientX: ${aimPts.foePt.x}, clientY: ${aimPts.foePt.y} }))`);
    let aimTouch = { lines: 1, halo: false };
    for (let i = 0; i < 35; i++) {
      await sleep(150);
      aimTouch = await client.eval('window.__jellygo.getRenderer().aimDebug');
      if (aimTouch.lines === 0) break;
    }
    assert(aimTouch.lines === 0, `S2-T1 touch tap-select must render no persistent aim line: ${JSON.stringify(aimTouch)}`);
    console.log('✓ S2-T1 touch tap-select renders no aim line:', aimTouch);

    await client.setViewport(1024, 768, false);
    await client.eval('window.__jellygo.loadLevel("l9")');
    await sleep(300);
    const t2 = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const r = window.__jellygo.getRenderer();
      const inp = window.__jellygo.getInput();
      const blue = s.buildings.find(b => b.owner === 'blue' && b.type === 'barracks') || s.buildings.find(b => b.owner === 'blue');
      const foe = s.buildings.find(b => b.owner !== 'blue' && b.type !== 'boss');
      const c = document.querySelector('#app canvas');
      const tap = (p, pointerType, id) => {
        c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: id, pointerType, clientX: p.x, clientY: p.y, button: 0, buttons: 1 }));
        c.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: id, pointerType, clientX: p.x, clientY: p.y, button: 0, buttons: 0 }));
      };
      tap(r.worldToScreen(blue.x, blue.y), 'mouse', 31);
      const selectedBefore = [...inp.selectedIds];
      blue.owner = 'red';
      window.__jellygo.stepSim(1 / 60);
      const afterPrune = { selectedIds: [...inp.selectedIds], radialTargetId: inp.radialTargetId };
      const ringVisible = r.buildingViews.get(blue.id).selectRingSprite.visible;
      const unitsBeforeTap = s.units.filter(u => u.sourceId === blue.id).length;
      tap(r.worldToScreen(foe.x, foe.y), 'mouse', 32);
      const unitsAfterTap = s.units.filter(u => u.sourceId === blue.id).length;
      blue.owner = 'blue';
      blue.n = 0;
      tap(r.worldToScreen(blue.x, blue.y), 'mouse', 33);
      const errBefore = window.__jellygo.getAudio().errorPlays;
      tap(r.worldToScreen(foe.x, foe.y), 'mouse', 34);
      const errAfter = window.__jellygo.getAudio().errorPlays;
      return { blueId: blue.id, selectedBefore, afterPrune, ringVisible, unitsBeforeTap, unitsAfterTap, errBefore, errAfter };
    })()`);
    assert(t2.selectedBefore.length === 1 && t2.selectedBefore[0] === t2.blueId, `S2-T2 setup select failed: ${JSON.stringify(t2)}`);
    assert(t2.afterPrune.selectedIds.length === 0 && t2.afterPrune.radialTargetId === null, `S2-T2 captured selection not pruned: ${JSON.stringify(t2.afterPrune)}`);
    assert(t2.ringVisible === false, `S2-T2 selection ring still visible on captured building`);
    assert(t2.unitsAfterTap === t2.unitsBeforeTap, `S2-T2 tap after prune sent troops: ${JSON.stringify(t2)}`);
    assert(t2.errAfter === t2.errBefore + 1, `S2-T2 invalid dispatch error plays=${t2.errBefore}->${t2.errAfter} expected +1`);
    console.log('✓ S2-T2 stale selection pruned on capture; invalid dispatch plays one error:', t2);

    await client.setViewport(1024, 768, false);
    await client.eval('window.__jellygo.loadLevel("l9")');
    await sleep(300);
    const key = async (k, code, vk) => {
      await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk });
      await sleep(120);
    };
    const modalState = () => client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const inp = window.__jellygo.getInput();
      const blue = s.buildings.find(b => b.owner === 'blue' && b.type === 'barracks') || s.buildings.find(b => b.owner === 'blue');
      return {
        backdropHidden: document.querySelector('.jg-modal-backdrop').classList.contains('hidden'),
        speedText: document.querySelector('.jg-speed-btn').textContent.trim(),
        blueId: blue.id, blueLevel: blue.level, blueN: blue.n,
        selectedIds: [...inp.selectedIds],
        sameSim: window.__simBefore === s,
      };
    })()`);
    const pollModal = async (pred, label) => {
      let cur = await modalState();
      const deadline = Date.now() + 5000;
      while (!pred(cur) && Date.now() < deadline) {
        await sleep(100);
        cur = await modalState();
      }
      return cur;
    };
    await client.eval(`(() => {
      window.__simBefore = window.__jellygo.getSim();
      document.querySelector('.jg-level-pill').click();
    })()`);
    let st = await pollModal((s) => s.backdropHidden === false, 'levels open');
    assert(st.backdropHidden === false, `S2-T3 levels modal did not open: ${JSON.stringify(st)}`);
    await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const blue = s.buildings.find(b => b.owner === 'blue' && b.type === 'barracks') || s.buildings.find(b => b.owner === 'blue');
      blue.n = 200;
      window.__jellygo.getInput().selectedIds = [blue.id];
      window.__jellygo.getInput().clearSelection();
      window.__jellygo.getInput().selectedIds = [blue.id];
    })()`);
    const errBeforeModalU = await client.eval(`window.__jellygo.getAudio().errorPlays`);
    await key('r', 'KeyR', 82);
    await key(' ', 'Space', 32);
    await key('u', 'KeyU', 85);
    await key('f', 'KeyF', 70);
    st = await modalState();
    const errAfterModalU = await client.eval(`window.__jellygo.getAudio().errorPlays`);
    assert(st.sameSim === true, `S2-T3 R restarted behind levels modal: ${JSON.stringify(st)}`);
    assert(st.selectedIds.length === 1, `S2-T3 Space changed selection behind levels modal: ${JSON.stringify(st)}`);
    assert(errAfterModalU === errBeforeModalU, `S2-T3 U leaked behind levels modal (error plays ${errBeforeModalU}->${errAfterModalU})`);
    assert(st.speedText === '1×', `S2-T3 F changed speed behind levels modal: ${JSON.stringify(st)}`);
    console.log('✓ S2-T3 R/Space/U/F ignored behind levels modal:', st);
    await key('Escape', 'Escape', 27);
    st = await pollModal((s) => s.backdropHidden === true, 'levels close');
    assert(st.backdropHidden === true, `S2-T3 Escape did not close levels modal: ${JSON.stringify(st)}`);
    await key('u', 'KeyU', 85);
    const errAfterEscapeU = await waitForEval(
      client,
      'window.__jellygo.getAudio().errorPlays',
      (n) => n === errAfterModalU + 1,
      { timeoutMs: 3000, label: 'S2-T3 U after Escape' },
    ).catch(async () => client.eval('window.__jellygo.getAudio().errorPlays'));
    assert(errAfterEscapeU === errAfterModalU + 1, `S2-T3 U after Escape should reach upgrade handler (max-level building errors): ${errAfterModalU}->${errAfterEscapeU}`);
    await key('f', 'KeyF', 70);
    st = await pollModal((s) => s.speedText === '2×', 'speed toggle 2x');
    assert(st.speedText === '2×', `S2-T3 F after Escape should toggle speed: ${JSON.stringify(st)}`);
    await key('f', 'KeyF', 70);
    await client.eval('window.__jellygo.loadLevel("l9")');
    await waitForEval(
      client,
      `window.__jellygo.getSim()?.level?.id`,
      (id) => id === 'l9',
      { timeoutMs: 5000, label: 'S2-T3 l9 load' },
    );
    await client.eval('window.__simBefore = window.__jellygo.getSim()');
    await key('p', 'KeyP', 80);
    st = await pollModal((s) => s.backdropHidden === false, 'pause open');
    assert(st.backdropHidden === false, `S2-T3 pause modal did not open on P: ${JSON.stringify(st)}`);
    await key('r', 'KeyR', 82);
    await key('f', 'KeyF', 70);
    st = await modalState();
    assert(st.sameSim === true && st.speedText === '1×', `S2-T3 hotkeys leaked behind pause modal: ${JSON.stringify(st)}`);
    await key('Escape', 'Escape', 27);
    st = await pollModal((s) => s.backdropHidden === true, 'pause close');
    assert(st.backdropHidden === true, `S2-T3 Escape did not resume from pause modal: ${JSON.stringify(st)}`);
    console.log('✓ S2-T3 pause modal guards hotkeys; Escape resumes:', st);
    await client.eval(`(() => {
      window.__simBefore = window.__jellygo.getSim();
      const s = window.__jellygo.getSim();
      s.status = 'victory';
      window.__jellygo.stepSim(1 / 60);
    })()`);
    st = await pollModal((s) => s.backdropHidden === false, 'victory open');
    assert(st.backdropHidden === false, `S2-T3 victory modal did not open: ${JSON.stringify(st)}`);
    await key('r', 'KeyR', 82);
    await key(' ', 'Space', 32);
    await key('f', 'KeyF', 70);
    await key('Escape', 'Escape', 27);
    st = await modalState();
    assert(st.sameSim === true && st.speedText === '1×', `S2-T3 hotkeys leaked behind victory modal: ${JSON.stringify(st)}`);
    assert(st.backdropHidden === false, `S2-T3 Escape must not dismiss victory modal: ${JSON.stringify(st)}`);
    console.log('✓ S2-T3 victory modal guards hotkeys; Escape is a no-op there:', st);
    await client.eval('window.__jellygo.loadLevel("l9")');
    await waitForEval(client, `window.__jellygo.getSim()?.level?.id`, (id) => id === 'l9', { timeoutMs: 5000, label: 'S2-T3 l9 reset' });

    const restartFlow = async (label, openViaKey) => {
      await client.eval('window.__simBefore = window.__jellygo.getSim()');
      const openConfirm = async () => {
        if (openViaKey) {
          await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'r', code: 'KeyR', windowsVirtualKeyCode: 82 });
        } else {
          await client.eval(`document.querySelector('.jg-restart-btn').click()`);
        }
        await waitForEval(
          client,
          `!document.querySelector('.jg-restart-pop').classList.contains('hidden')`,
          Boolean,
          { timeoutMs: 3000, label: `S2-T4 ${label} restart pop open` },
        );
      };
      const popState = () => client.eval(`(() => {
        const s = window.__jellygo.getSim();
        const pop = document.querySelector('.jg-restart-pop');
        const popRect = pop.getBoundingClientRect();
        const powerRect = document.querySelector('.jg-bottom-bar').getBoundingClientRect();
        return {
          visible: !pop.classList.contains('hidden'),
          elapsed: s.elapsedTime,
          sameSim: window.__simBefore === s,
          popBottom: Math.round(popRect.bottom),
          powerTop: Math.round(powerRect.top),
        };
      })()`);
      await openConfirm();
      let ps = await popState();
      assert(ps.visible && ps.sameSim, `S2-T4 ${label}: confirm did not open via ${openViaKey ? 'R key' : 'button'}: ${JSON.stringify(ps)}`);
      const elapsedAtOpen = ps.elapsed;
      await sleep(350);
      ps = await popState();
      assert(ps.visible && Math.abs(ps.elapsed - elapsedAtOpen) < 0.001, `S2-T4 ${label}: sim not paused while confirm open: ${JSON.stringify(ps)} elapsedAtOpen=${elapsedAtOpen}`);
      await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      ps = await waitForEval(
        client,
        `(() => {
          const s = window.__jellygo.getSim();
          const pop = document.querySelector('.jg-restart-pop');
          const popRect = pop.getBoundingClientRect();
          const powerRect = document.querySelector('.jg-bottom-bar').getBoundingClientRect();
          return {
            visible: !pop.classList.contains('hidden'),
            elapsed: s.elapsedTime,
            sameSim: window.__simBefore === s,
            popBottom: Math.round(popRect.bottom),
            powerTop: Math.round(powerRect.top),
          };
        })()`,
        (p) => !p.visible,
        { timeoutMs: 3000, label: `S2-T4 ${label} Escape dismiss confirm` },
      );
      assert(!ps.visible, `S2-T4 ${label}: Escape did not dismiss confirm: ${JSON.stringify(ps)}`);
      const elapsedAfterEscape = ps.elapsed;
      let resumed = false;
      for (let i = 0; i < 16 && !resumed; i++) {
        await sleep(200);
        ps = await popState();
        resumed = ps.elapsed > elapsedAfterEscape;
      }
      assert(resumed, `S2-T4 ${label}: sim did not resume after Escape: ${JSON.stringify(ps)}`);
      await openConfirm();
      ps = await popState();
      assert(ps.visible, `S2-T4 ${label}: confirm did not reopen: ${JSON.stringify(ps)}`);
      const elapsedAtNo = ps.elapsed;
      ps = await client.eval(`(() => {
        document.querySelector('.jg-rp-no').click();
        const s = window.__jellygo.getSim();
        const pop = document.querySelector('.jg-restart-pop');
        const popRect = pop.getBoundingClientRect();
        const powerRect = document.querySelector('.jg-bottom-bar').getBoundingClientRect();
        return {
          visible: !pop.classList.contains('hidden'),
          elapsed: s.elapsedTime,
          sameSim: window.__simBefore === s,
          popBottom: Math.round(popRect.bottom),
          powerTop: Math.round(powerRect.top),
        };
      })()`);
      assert(!ps.visible && ps.sameSim && Math.abs(ps.elapsed - elapsedAtNo) < 0.001, `S2-T4 ${label}: No must dismiss without restarting or advancing time: ${JSON.stringify(ps)} elapsedAtNo=${elapsedAtNo}`);
      await openConfirm();
      ps = await popState();
      assert(ps.visible, `S2-T4 ${label}: confirm did not open for Yes: ${JSON.stringify(ps)}`);
      if (label === 'desktop') {
        assert(ps.popBottom < ps.powerTop, `S2-T4 ${label}: popover overlaps power bar: ${JSON.stringify(ps)}`);
        await client.screenshot(path.join(SHOT_DIR, 'restart-confirm.png'));
      }
      await client.eval(`document.querySelector('.jg-rp-yes').click()`);
      ps = await waitForEval(
        client,
        `(() => {
          const s = window.__jellygo.getSim();
          const pop = document.querySelector('.jg-restart-pop');
          const popRect = pop.getBoundingClientRect();
          const powerRect = document.querySelector('.jg-bottom-bar').getBoundingClientRect();
          return {
            visible: !pop.classList.contains('hidden'),
            elapsed: s.elapsedTime,
            sameSim: window.__simBefore === s,
            popBottom: Math.round(popRect.bottom),
            powerTop: Math.round(powerRect.top),
          };
        })()`,
        (p) => !p.visible && p.sameSim === false && p.elapsed < 2,
        { timeoutMs: 5000, label: `S2-T4 ${label} Yes reload` },
      );
      assert(!ps.visible && ps.sameSim === false && ps.elapsed < 2, `S2-T4 ${label}: Yes must reload the level fresh: ${JSON.stringify(ps)}`);
      console.log(`✓ S2-T4 restart confirm flow (${label}, entered via ${openViaKey ? 'R' : 'button'}): Escape/No cancel with sim paused, Yes reloads fresh`);
    };
    await client.setViewport(1024, 768, false);
    await client.eval('window.__jellygo.loadLevel("l16")');
    await sleep(300);
    await restartFlow('desktop', true);
    await client.setViewport(852, 393, true);
    await client.eval('window.__jellygo.loadLevel("l16")');
    await sleep(300);
    await restartFlow('phone', false);

    await client.setViewport(1024, 768, false);
    await client.eval('window.__jellygo.loadLevel("l9")');
    await sleep(300);
    const fix1 = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const r = window.__jellygo.getRenderer();
      const inp = window.__jellygo.getInput();
      const blue = s.buildings.find(b => b.owner === 'blue' && b.type === 'barracks') || s.buildings.find(b => b.owner === 'blue');
      const foe = s.buildings.find(b => b.owner !== 'blue' && b.type !== 'boss');
      blue.n = 100;
      const c = document.querySelector('#app canvas');
      const pe = (type, p, id, buttons) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: 'mouse', clientX: p.x, clientY: p.y, button: 0, buttons });
      const bluePt = r.worldToScreen(blue.x, blue.y);
      c.dispatchEvent(pe('pointerdown', bluePt, 41, 1));
      c.dispatchEvent(pe('pointerup', bluePt, 41, 0));
      const sel = [...inp.selectedIds];
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', bubbles: true }));
      const pop = document.querySelector('.jg-restart-pop');
      const popVisibleAtOpen = !pop.classList.contains('hidden');
      const nBefore = blue.n;
      const unitsBefore = s.units.length;
      const foePt = r.worldToScreen(foe.x, foe.y);
      c.dispatchEvent(pe('pointerdown', foePt, 42, 1));
      c.dispatchEvent(pe('pointerup', foePt, 42, 0));
      return {
        blueId: blue.id, sel, popVisibleAtOpen,
        popVisibleAfter: !pop.classList.contains('hidden'),
        nBefore, nAfter: blue.n, unitsBefore, unitsAfter: s.units.length,
      };
    })()`);
    assert(fix1.sel.length === 1 && fix1.sel[0] === fix1.blueId && fix1.popVisibleAtOpen, `FIX1 setup (select + R confirm) failed: ${JSON.stringify(fix1)}`);
    assert(fix1.popVisibleAfter === false, `FIX1 outside pointerdown did not dismiss confirm: ${JSON.stringify(fix1)}`);
    assert(fix1.nAfter === fix1.nBefore && fix1.unitsAfter === fix1.unitsBefore, `FIX1 dismiss click dispatched troops behind open confirm: ${JSON.stringify(fix1)}`);
    console.log('✓ FIX1 restart-confirm dismiss click dispatches no troops:', fix1);

    await client.eval('window.__jellygo.loadLevel("l9")');
    await sleep(300);
    const fix2 = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const r = window.__jellygo.getRenderer();
      const inp = window.__jellygo.getInput();
      const blue = s.buildings.find(b => b.owner === 'blue' && b.type === 'barracks') || s.buildings.find(b => b.owner === 'blue');
      const foe = s.buildings.find(b => b.owner !== 'blue' && b.type !== 'boss');
      blue.n = 100;
      const c = document.querySelector('#app canvas');
      const bluePt = r.worldToScreen(blue.x, blue.y);
      const foePt = r.worldToScreen(foe.x, foe.y);
      c.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 43, pointerType: 'mouse', clientX: bluePt.x, clientY: bluePt.y, button: 0, buttons: 1 }));
      const chainBefore = [...inp.getPreviewState().chainIds];
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 43, pointerType: 'mouse', clientX: foePt.x, clientY: foePt.y }));
      blue.owner = 'red';
      inp.pruneStaleSelection([]);
      const chainAfter = [...inp.getPreviewState().chainIds];
      const unitsBeforeRelease = s.units.filter(u => u.sourceId === blue.id).length;
      c.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 43, pointerType: 'mouse', clientX: foePt.x, clientY: foePt.y, button: 0, buttons: 0 }));
      return {
        blueId: blue.id, chainBefore, chainAfter, unitsBeforeRelease,
        unitsAfterRelease: s.units.filter(u => u.sourceId === blue.id).length,
      };
    })()`);
    assert(fix2.chainBefore.includes(fix2.blueId), `FIX2 chain drag did not start on blue: ${JSON.stringify(fix2)}`);
    assert(!fix2.chainAfter.includes(fix2.blueId), `FIX2 captured chain source not pruned from preview chainIds: ${JSON.stringify(fix2)}`);
    assert(fix2.unitsAfterRelease === fix2.unitsBeforeRelease, `FIX2 release over enemy sent troops from captured chain source: ${JSON.stringify(fix2)}`);
    console.log('✓ FIX2 chain-drag source pruned on mid-drag capture; release sends nothing from it:', fix2);

    await client.eval('window.__jellygo.loadLevel("l9")');
    await sleep(300);
    const fix3 = await client.eval(`(() => {
      const kd = (key, code, repeat) => window.dispatchEvent(new KeyboardEvent('keydown', { key, code, repeat, bubbles: true }));
      const speedBefore = document.querySelector('.jg-speed-btn').textContent.trim();
      for (let i = 0; i < 5; i++) kd('f', 'KeyF', true);
      const speedAfterRepeats = document.querySelector('.jg-speed-btn').textContent.trim();
      const backdrop = document.querySelector('.jg-modal-backdrop');
      kd('Escape', 'Escape', false);
      const backdropAfterEscape = !backdrop.classList.contains('hidden');
      for (let i = 0; i < 3; i++) kd('Escape', 'Escape', true);
      const backdropAfterRepeats = !backdrop.classList.contains('hidden');
      kd('Escape', 'Escape', false);
      return {
        speedBefore, speedAfterRepeats, backdropAfterEscape, backdropAfterRepeats,
        backdropAfterFinalEscape: !backdrop.classList.contains('hidden'),
      };
    })()`);
    assert(fix3.speedAfterRepeats === fix3.speedBefore, `FIX3 repeat F changed speed: ${JSON.stringify(fix3)}`);
    assert(fix3.backdropAfterEscape === true && fix3.backdropAfterRepeats === true, `FIX3 repeat Escape toggled pause more than once: ${JSON.stringify(fix3)}`);
    assert(fix3.backdropAfterFinalEscape === false, `FIX3 real Escape after repeats did not resume: ${JSON.stringify(fix3)}`);
    console.log('✓ FIX3 key repeat ignored for F speed and Escape pause:', fix3);

    await client.eval('window.__jellygo.loadLevel("l9")');
    await sleep(300);
    const fix4open = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      document.querySelector('.jg-level-pill').click();
      return {
        elapsedAtOpen: s.elapsedTime,
        backdropHidden: document.querySelector('.jg-modal-backdrop').classList.contains('hidden'),
      };
    })()`);
    assert(fix4open.backdropHidden === false, `FIX4 levels modal did not open: ${JSON.stringify(fix4open)}`);
    await sleep(600);
    const elapsedWhileOpen = await client.eval(`window.__jellygo.getSim().elapsedTime`);
    assert(elapsedWhileOpen === fix4open.elapsedAtOpen, `FIX4 sim advanced behind levels modal: ${fix4open.elapsedAtOpen} -> ${elapsedWhileOpen}`);
    await client.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }))`);
    let fix4resumed = false;
    let elapsedAfterClose = elapsedWhileOpen;
    for (let i = 0; i < 16 && !fix4resumed; i++) {
      await sleep(200);
      elapsedAfterClose = await client.eval(`window.__jellygo.getSim().elapsedTime`);
      fix4resumed = elapsedAfterClose > elapsedWhileOpen;
    }
    assert(fix4resumed, `FIX4 sim did not resume after levels modal closed: ${fix4open.elapsedAtOpen} -> ${elapsedAfterClose}`);
    console.log('✓ FIX4 sim held behind levels modal and resumes on close:', { elapsedAtOpen: fix4open.elapsedAtOpen, elapsedWhileOpen, elapsedAfterClose });

    await client.setViewport(1024, 768, false);
    await client.eval('window.__jellygo.loadLevel("l2")');
    await waitForEval(client, `window.__jellygo.getSim()?.level?.id`, (id) => id === 'l2', { timeoutMs: 5000, label: 'S2-T5 l2 load' });
    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 512, y: 384, button: 'left', clickCount: 1 });
    await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 512, y: 384, button: 'left', clickCount: 1 });
    const pollAudio = async (pred, label) => {
      let audioState = null;
      for (let i = 0; i < 60; i++) {
        await sleep(200);
        audioState = await client.eval('window.__jellygo.getAudio()');
        if (pred(audioState)) return audioState;
      }
      throw new Error(`S2-T5 ${label} not reached: ${JSON.stringify(audioState)}`);
    };
    let au = await pollAudio((a) => a.musicTrack === '2' && a.musicVolume > 0.3, 'l2 music2 fade-in');
    console.log('✓ S2-T5 l2 plays music2 at base volume:', au.musicTrack, au.musicVolume?.toFixed(3));
    for (const [lvl, track] of [['l1', '1'], ['l3', '3'], ['l4', '1']]) {
      await client.eval(`window.__jellygo.loadLevel("${lvl}")`);
      au = await pollAudio((a) => a.musicTrack === track, `${lvl} track ${track}`);
      console.log(`✓ S2-T5 ${lvl} music track ${track}`);
    }
    await client.eval('window.__jellygo.loadLevel("l2")');
    await sleep(300);
    au = await pollAudio((a) => a.musicTrack === '2' && a.musicVolume > 0.3, 'l2 music2 again');
    await client.eval(`document.querySelector('.jg-pause-btn').click()`);
    au = await pollAudio((a) => a.musicDucked && a.musicVolume > 0.12 && a.musicVolume < 0.24, 'pause duck to half');
    console.log('✓ S2-T5 pause ducks music to 0.5x:', au.musicVolume?.toFixed(3));
    await client.eval(`document.querySelector('[data-act="resume"]').click()`);
    au = await pollAudio((a) => !a.musicDucked && a.musicVolume > 0.3, 'resume unduck');
    console.log('✓ S2-T5 resume restores music volume:', au.musicVolume?.toFixed(3));
    await client.eval(`window.__jellygo.getSim().events.push({ type: 'victory' })`);
    let fadeUnderway = false;
    for (let i = 0; i < 80 && !fadeUnderway; i++) {
      await sleep(100);
      au = await client.eval('window.__jellygo.getAudio()');
      fadeUnderway = au.musicPlaying === true && au.musicVolume !== null && au.musicVolume < 0.3;
    }
    assert(fadeUnderway, `S2-T5 victory fade should be underway: ${JSON.stringify(au)}`);
    au = await pollAudio((a) => !a.musicPlaying, 'victory fade stops music');
    console.log('✓ S2-T5 victory fades music out over 0.7s and stops:', JSON.stringify(au));
    await client.eval('window.__jellygo.loadLevel("l2")');
    await sleep(300);
    au = await pollAudio((a) => a.musicTrack === '2' && a.musicPlaying, 'l2 music restarted after victory');
    await client.eval(`window.__jellygo.getSim().events.push({ type: 'defeat' })`);
    au = await pollAudio((a) => !a.musicPlaying, 'defeat stops music immediately');
    console.log('✓ S2-T5 defeat stops music immediately:', JSON.stringify(au));

    await client.setViewport(1024, 768, false);
    await client.eval('window.__jellygo.loadLevel("l9")');
    await sleep(300);
    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 512, y: 384, button: 'left', clickCount: 1 });
    await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 512, y: 384, button: 'left', clickCount: 1 });
    await sleep(200);
    const hoverCounts = () => client.eval(`(() => {
      const p = window.__jellygo.getAudio().playCounts;
      return { btnOver: p.btn_over ?? 0, buildingOver: p.building_over ?? 0 };
    })()`);
    const hc0 = await hoverCounts();
    await client.eval(`document.querySelector('.jg-speed-btn').dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))`);
    await sleep(150);
    const hc1 = await hoverCounts();
    assert(hc1.btnOver === hc0.btnOver + 1, `S2-T6 btn_over on HUD hover missing: ${JSON.stringify(hc0)} -> ${JSON.stringify(hc1)}`);
    console.log('✓ S2-T6 btn_over plays on HUD button hover');
    const foePt = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const r = window.__jellygo.getRenderer();
      const foe = s.buildings.find(b => b.owner === 'red');
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 51, pointerType: 'mouse', clientX: r.worldToScreen(400, 40).x, clientY: r.worldToScreen(400, 40).y }));
      return r.worldToScreen(foe.x, foe.y);
    })()`);
    await sleep(200);
    const hc2 = await hoverCounts();
    await client.eval(`window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 51, pointerType: 'mouse', clientX: ${foePt.x}, clientY: ${foePt.y} }))`);
    await sleep(200);
    const hc3 = await hoverCounts();
    assert(hc3.buildingOver === hc2.buildingOver + 1, `S2-T6 building_over on mouse hover missing: ${JSON.stringify(hc2)} -> ${JSON.stringify(hc3)}`);
    console.log('✓ S2-T6 building_over plays on mouse building hover');
    const labSetup = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const lab = s.buildings.find(b => b.owner === 'blue' && b.type === 'lab');
      lab.level = 2;
      lab.n = 100;
      const ok = s.startLabWeapon(lab, 'freeze');
      return { ok, labId: lab.id, labState: lab.labState };
    })()`);
    assert(labSetup.ok && labSetup.labState === 'charging', `S2-T6 lab charge setup failed: ${JSON.stringify(labSetup)}`);
    au = await pollAudio((a) => a.charging === true && a.chargingSource !== null, 'charging loop started');
    const startsAtCharge = au.chargingStarts;
    console.log(`✓ S2-T6 charging loop running (starts=${startsAtCharge})`);
    await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const lab = s.buildingMap.get(${JSON.stringify(labSetup.labId)});
      lab.n = 100;
      s.unloadLabWeapon(lab);
      s.startLabWeapon(lab, 'infect');
    })()`);
    au = await pollAudio((a) => a.charging === true, 'charging continues after weapon switch');
    assert(au.chargingStarts === startsAtCharge, `S2-T6 weapon switch restarted loop: starts ${startsAtCharge} -> ${au.chargingStarts}`);
    console.log('✓ S2-T6 weapon switch keeps exactly one charging source');
    await client.eval(`document.querySelector('.jg-pause-btn').click()`);
    au = await pollAudio((a) => a.charging === false && a.chargingSource === null, 'charging stops on pause');
    console.log('✓ S2-T6 pause stops charging loop');
    await client.eval(`document.querySelector('[data-act="resume"]').click()`);
    au = await pollAudio((a) => a.charging === true, 'charging resumes after unpause');
    console.log('✓ S2-T6 resume restarts charging loop (still charging):', au.chargingStarts);
    const startsBeforeCycles = au.chargingStarts;
    for (let i = 0; i < 20; i++) {
      const weapon = ['freeze', 'infect', 'capture'][i % 3];
      await client.eval(`(() => {
        const s = window.__jellygo.getSim();
        const lab = s.buildingMap.get(${JSON.stringify(labSetup.labId)});
        lab.n = 100;
        s.unloadLabWeapon(lab);
        s.startLabWeapon(lab, '${weapon}');
      })()`);
      await sleep(60);
      const cyc = await client.eval('window.__jellygo.getAudio()');
      assert(cyc.charging === true, `S2-T6 rapid cycle ${i} lost charging loop: ${JSON.stringify(cyc.chargingStarts)}`);
    }
    au = await client.eval('window.__jellygo.getAudio()');
    assert(au.chargingStarts === startsBeforeCycles, `S2-T6 rapid cycles restarted loop: ${startsBeforeCycles} -> ${au.chargingStarts}`);
    console.log('✓ S2-T6 20 rapid unload/start cycles keep a single charging source (no restarts)');
    await client.eval(`window.__jellygo.stepSim(16)`);
    const loadedState = await client.eval(`window.__jellygo.getSim().buildingMap.get(${JSON.stringify(labSetup.labId)}).labState`);
    assert(loadedState === 'loaded', `S2-T6 lab should be loaded after charge completes: ${loadedState}`);
    au = await pollAudio((a) => a.charging === false && a.chargingSource === null, 'charging stops when loaded');
    console.log('✓ S2-T6 loop stops when weapon finishes charging (loaded)');
    const fireRes = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const lab = s.buildingMap.get(${JSON.stringify(labSetup.labId)});
      const foe = s.buildings.find(b => b.owner === 'red');
      const spent = s.sendTroops(lab, foe, 1);
      return { spent, labState: lab.labState };
    })()`);
    assert(fireRes.spent > 0 && fireRes.labState === 'idle', `S2-T6 lab fire failed: ${JSON.stringify(fireRes)}`);
    au = await pollAudio((a) => a.charging === false && a.chargingSource === null, 'chargingSource null after fire');
    assert(au.chargingSource === null, `S2-T6 chargingSource not null after fire`);
    console.log('✓ S2-T6 fire leaves zero charging sources');
    await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const lab = s.buildingMap.get(${JSON.stringify(labSetup.labId)});
      lab.n = 100;
      s.startLabWeapon(lab, 'freeze');
    })()`);
    await pollAudio((a) => a.charging === true, 'charging restarted for level-change check');
    await client.eval('window.__jellygo.loadLevel("l16")');
    await sleep(300);
    au = await pollAudio((a) => a.charging === false && a.chargingSource === null, 'charging cleared on level change');
    console.log('✓ S2-T6 level change clears charging loop:', JSON.stringify(au.chargingStarts));

    await client.setViewport(1024, 768, false);
    await client.eval('window.__jellygo.loadLevel("l16")');
    await sleep(350);
    const zOrder = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const r = window.__jellygo.getRenderer();
      const fort = s.buildings.find(b => b.type === 'fort');
      const view = fort ? r.buildingViews.get(fort.id) : null;
      const kids = r.worldContainer.children;
      return {
        found: Boolean(fort),
        parentIsFortLayer: Boolean(view && view.fortRangeSprite.parent === r.fortRangeLayer),
        fortIdx: kids.indexOf(r.fortRangeLayer),
        buildingsIdx: kids.indexOf(r.buildingsLayer),
        rangeWidth: view ? view.fortRangeSprite.width : 0,
      };
    })()`);
    assert(zOrder.found && zOrder.parentIsFortLayer && zOrder.fortIdx >= 0 && zOrder.fortIdx < zOrder.buildingsIdx, `S2-T7 fort range layer not behind buildings: ${JSON.stringify(zOrder)}`);
    console.log('✓ S2-T7 fortRangeLayer sits behind buildingsLayer on l16:', zOrder);
    await client.screenshot(path.join(SHOT_DIR, 'fort-zorder.png'));
    await client.eval('window.__jellygo.loadLevel("l10")');
    await sleep(300);
    const grow = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const r = window.__jellygo.getRenderer();
      const refFort = s.buildings.find(b => b.type === 'fort');
      const refW = r.buildingViews.get(refFort.id).fortRangeSprite.width;
      const h = s.buildings.find(b => b.owner === 'blue' && b.type === 'house');
      h.n = 100;
      const ok = s.transformBuilding(h, 'fort');
      window.__jellygo.stepSim(0.05);
      const w0 = r.buildingViews.get(h.id).fortRangeSprite.width;
      window.__jellygo.stepSim(3.4);
      const w1 = r.buildingViews.get(h.id).fortRangeSprite.width;
      return { ok, refW: Math.round(refW), w0: Math.round(w0), w1: Math.round(w1) };
    })()`);
    assert(grow.ok && grow.w0 < grow.refW * 0.75 && grow.w1 > grow.refW * 0.85, `S2-T7 elastic fort grow failed: ${JSON.stringify(grow)}`);
    console.log('✓ S2-T7 newly transformed fort grows elastically to full range:', grow);
    await client.eval('window.__jellygo.loadLevel("l9")');
    await sleep(300);
    const decayFx = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const r = window.__jellygo.getRenderer();
      const b = s.buildings.find(x => x.owner === 'blue' && x.type === 'barracks');
      b.infected = true;
      b.n = 12;
      window.__jellygo.stepSim(1.6);
      return { gravityParticles: r.fxParticles.filter(p => p.gravity === 100).length };
    })()`);
    assert(decayFx.gravityParticles >= 1, `S2-T7 decay gravity droplets missing: ${JSON.stringify(decayFx)}`);
    console.log('✓ S2-T7 decay events spawn gravity droplets:', decayFx);
    const beamRun = async (weapon) => client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const r = window.__jellygo.getRenderer();
      const lab = s.buildings.find(b => b.owner === 'blue' && b.type === 'lab');
      lab.level = 2;
      lab.n = 100;
      const started = s.startLabWeapon(lab, '${weapon}');
      window.__jellygo.stepSim(15.2);
      const foe = s.buildings.find(b => b.owner === 'red' && b.type !== 'boss') || s.buildings.find(b => b.owner !== 'blue' && b.type !== 'boss' && b.id !== lab.id);
      const spent = s.sendTroops(lab, foe, 1);
      window.__jellygo.stepSim(0.05);
      return { started, spent, labState: lab.labState, beams: r.fxRings.filter(k => k.kind === 'beam').map(k => k.weapon) };
    })()`);
    const freezeBeam = await beamRun('freeze');
    assert(freezeBeam.started && freezeBeam.spent > 0 && freezeBeam.beams.includes('freeze'), `S2-T7 freeze beam missing: ${JSON.stringify(freezeBeam)}`);
    await sleep(120);
    await client.screenshot(path.join(SHOT_DIR, 'fx-beams.png'));
    console.log('✓ S2-T7 freeze lab beam distinct (shards):', freezeBeam.beams);
    const infectBeam = await beamRun('infect');
    assert(infectBeam.started && infectBeam.spent > 0 && infectBeam.beams.includes('infect'), `S2-T7 infect beam missing: ${JSON.stringify(infectBeam)}`);
    console.log('✓ S2-T7 infect lab beam distinct (ooze):', infectBeam.beams);
    const missileAssets = await client.eval(`(async () => {
      const body = await (await fetch('./assets/sprites/missile_body.svg')).text();
      const gloss = await (await fetch('./assets/sprites/missile_gloss.svg')).text();
      return { bodyHasTint: body.includes('#b70000'), glossHasTint: gloss.includes('#b70000'), glossHasGradient: gloss.includes('gradient1') };
    })()`);
    assert(missileAssets.bodyHasTint && !missileAssets.glossHasTint && missileAssets.glossHasGradient, `S2-T7 missile split assets wrong: ${JSON.stringify(missileAssets)}`);
    await client.eval('window.__jellygo.loadLevel("l15")');
    await sleep(300);
    const glossRes = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const r = window.__jellygo.getRenderer();
      const fort = s.buildings.find(b => b.type === 'fort');
      fort.owner = 'black';
      const blue = s.buildings.find(b => b.owner === 'blue');
      blue.n = 40;
      s.sendTroops(blue, fort, 0.5);
      let missile = null;
      for (let i = 0; i < 240 && !missile; i++) {
        window.__jellygo.stepSim(1 / 30);
        missile = s.missiles.find(m => m.owner === 'black') || null;
      }
      if (missile) window.__jellygo.stepSim(0.2);
      const mv = missile ? r.missileViews.get(missile.id) : null;
      return {
        saw: Boolean(missile),
        children: mv ? mv.root.children.length : 0,
        bodyVisible: mv ? mv.body.visible : false,
        glossVisible: mv ? mv.gloss.visible : false,
      };
    })()`);
    assert(glossRes.saw && glossRes.children === 2 && glossRes.bodyVisible && glossRes.glossVisible, `S2-T7 black fort missile body+gloss missing: ${JSON.stringify(glossRes)}`);
    console.log('✓ S2-T7 black fort missile renders body+gloss:', glossRes);
    await sleep(150);
    await client.screenshot(path.join(SHOT_DIR, 'missile-gloss-black.png'));

    async function reloadAndWait() {
      await client.eval('window.__jgPreReload = true').catch(() => {});
      await client.send('Page.reload', { ignoreCache: true });
      await sleep(200);
      for (let i = 0; i < 140; i++) {
        let ready = false;
        try {
          ready = await client.eval('Boolean(window.__jellygo && window.__jellygo.getSim() && !document.getElementById("jg-boot-loading") && !window.__jgPreReload)');
        } catch {}
        if (ready) break;
        await sleep(250);
      }
      assert(await client.eval('Boolean(window.__jellygo && window.__jellygo.getSave && !document.getElementById("jg-boot-loading") && !window.__jgPreReload)'), 'S4 reload: __jellygo.getSave missing or boot overlay stuck');
    }

    async function unlockAndWaitAudio() {
      await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 8, y: 8, button: 'left', clickCount: 1 });
      await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 8, y: 8, button: 'left', clickCount: 1 });
      for (let i = 0; i < 40; i++) {
        const loaded = await client.eval('window.__jellygo.getAudio().loadedSounds');
        if (loaded >= 41) break;
        await sleep(50);
      }
    }

    await client.setViewport(1024, 768, false);
    await client.eval(`(() => {
      localStorage.clear();
      localStorage.setItem('jellygo_stars_v1', JSON.stringify({ l1: 3, l9: 2 }));
      localStorage.setItem('jg_sfx', '0');
    })()`);
    await reloadAndWait();
    const s4mig = await client.eval(`(() => {
      const s = window.__jellygo.getSave().state;
      return {
        bestStars: s.bestStars,
        topScores: s.topScores,
        sandboxUnlock: s.sandboxUnlock,
        sfxEnabled: window.__jellygo.getAudio().sfxEnabled,
        legacyStars: localStorage.getItem('jellygo_stars_v1'),
        legacySfx: localStorage.getItem('jg_sfx'),
      };
    })()`);
    assert(
      s4mig.bestStars.l1 === 3 && s4mig.bestStars.l9 === 2 &&
      Object.keys(s4mig.topScores).length === 0 &&
      s4mig.sandboxUnlock === false && s4mig.sfxEnabled === false &&
      s4mig.legacyStars === JSON.stringify({ l1: 3, l9: 2 }) && s4mig.legacySfx === '0',
      `S4-T1 migration wrong: ${JSON.stringify(s4mig)}`);
    await client.eval(`window.__jellygo.setPlayerHat('king')`);
    const s4written = await client.eval(`JSON.parse(localStorage.getItem('jellygo_save_v2'))`);
    assert(s4written.version === 2 && s4written.bestStars.l1 === 3 && s4written.hat === 'king' && s4written.sandboxUnlock === false,
      `S4-T1 v2 write wrong: ${JSON.stringify(s4written)}`);
    await reloadAndWait();
    await client.eval(`window.__jellygo.loadLevel('l16')`);
    await sleep(150);
    const s4hat = await client.eval(`(() => {
      const sim = window.__jellygo.getSim();
      const blues = sim.buildings.filter((b) => b.owner === 'blue');
      return {
        hat: window.__jellygo.getSave().state.hat,
        blueHats: [...new Set(blues.map((b) => b.hat))],
      };
    })()`);
    assert(s4hat.hat === 'king' && s4hat.blueHats.length === 1 && s4hat.blueHats[0] === 'king',
      `S4-T1 hat lost on reload: ${JSON.stringify(s4hat)}`);
    console.log('✓ S4-T1 migration, v2 write, hat reload persistence verified:', s4mig, s4hat);
    await client.eval(`localStorage.setItem('jellygo_save_v2', '{broken')`);
    await reloadAndWait();
    const s4corrupt = await client.eval(`(() => {
      const s = window.__jellygo.getSave().state;
      return { sandboxUnlock: s.sandboxUnlock, hat: s.hat, bestStars: s.bestStars, errors: window.__jellygo.getSave().errorCount };
    })()`);
    assert(s4corrupt.sandboxUnlock === false && s4corrupt.hat === '' && s4corrupt.bestStars.l1 === 3 && s4corrupt.errors >= 1,
      `S4-T1 corrupt boot wrong: ${JSON.stringify(s4corrupt)}`);
    console.log('✓ S4-T1 corrupt save boots to defaults with counted error:', s4corrupt);
    await client.eval(`(() => { localStorage.clear(); })()`);
    await reloadAndWait();
    await unlockAndWaitAudio();

    await client.eval(`(() => {
      const save = window.__jellygo.getSave();
      save.state.lifetime.jellies_produced = 29999;
      save.save();
      window.__jellygo.loadLevel('l9');
    })()`);
    await sleep(150);
    await client.eval(`(() => {
      const sim = window.__jellygo.getSim();
      sim.levelStats.jellies_produced += 1;
      window.__jellygo.stepSim(1 / 60);
    })()`);
    const s4ach = await client.eval(`(() => {
      const save = window.__jellygo.getSave();
      const toast = document.querySelector('.jg-ach-toast');
      return {
        lifetime: save.state.lifetime.jellies_produced,
        achievements: [...save.state.achievements],
        persisted: JSON.parse(localStorage.getItem('jellygo_save_v2')).achievements.includes('Commander'),
        toastHidden: toast.classList.contains('hidden'),
        toastName: toast.querySelector('.jg-ach-name').textContent,
        achPlays: window.__jellygo.getAudio().playCounts['achievement'] ?? 0,
      };
    })()`);
    assert(
      s4ach.lifetime === 30000 && s4ach.achievements.join(',') === 'Commander' && s4ach.persisted &&
      !s4ach.toastHidden && s4ach.toastName === 'Commander' && s4ach.achPlays >= 1,
      `S4-T3 Commander boundary/toast wrong: ${JSON.stringify(s4ach)}`);
    await client.eval(`(() => {
      window.__jellygo.getSim().levelStats.jellies_produced += 1;
      window.__jellygo.stepSim(1 / 60);
    })()`);
    const s4recross = await client.eval(`(() => ({
      count: window.__jellygo.getSave().state.achievements.filter((a) => a === 'Commander').length,
      achPlays: window.__jellygo.getAudio().playCounts['achievement'] ?? 0,
    }))()`);
    assert(s4recross.count === 1 && s4recross.achPlays === s4ach.achPlays,
      `S4-T3 re-cross re-toasted: ${JSON.stringify(s4recross)}`);
    console.log('✓ S4-T3 Commander unlocks once at 30000 with toast + persistence:', s4ach);
    await reloadAndWait();
    await unlockAndWaitAudio();
    const s4achReload = await client.eval(`window.__jellygo.getSave().state.achievements.includes('Commander')`);
    assert(s4achReload, 'S4-T3 Commander not persisted across reload');
    await client.eval(`window.__jellygo.loadLevel('l10')`);
    await sleep(120);
    await client.eval(`(() => {
      const sim = window.__jellygo.getSim();
      for (const b of sim.buildings) b.owner = 'blue';
      sim.units.length = 0;
      window.__jellygo.stepSim(0.2);
    })()`);
    const s4student = await client.eval(`(() => {
      const save = window.__jellygo.getSave();
      const toast = document.querySelector('.jg-ach-toast');
      return {
        status: window.__jellygo.getSim().status,
        student: save.state.achievements.includes('Student'),
        newHats: save.state.newHats,
        toastName: toast.querySelector('.jg-ach-name').textContent,
        toastHidden: toast.classList.contains('hidden'),
      };
    })()`);
    assert(s4student.status === 'victory' && s4student.student && s4student.newHats && !s4student.toastHidden && s4student.toastName === 'Student',
      `S4-T3 l10 Student wrong: ${JSON.stringify(s4student)}`);
    const s4fade = await client.eval(`(() => {
      const toast = document.querySelector('.jg-ach-toast');
      const r = toast.getBoundingClientRect();
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
      const near = toast.style.opacity;
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: r.left + r.width / 2 + 400, clientY: r.top }));
      return { near, far: toast.style.opacity };
    })()`);
    assert(s4fade.near === '0.1' && s4fade.far !== '0.1', `S4-T3 toast mouse fade wrong: ${JSON.stringify(s4fade)}`);
    console.log('✓ S4-T3 l10 victory unlocks Student (toast mouse-fade alpha 0.1 within 100px):', s4student, s4fade);
    await client.setViewport(852, 393, true);
    await client.eval(`window.__jellygo.loadLevel('l9')`);
    await sleep(150);
    await client.eval(`document.querySelector('.jg-pause-btn').click()`);
    await sleep(120);
    await client.eval(`document.querySelector('[data-act="achievements"]').click()`);
    await sleep(150);
    const s4gallery1 = await client.eval(`(() => {
      const cards = [...document.querySelectorAll('.jg-ach-card')];
      return {
        count: cards.length,
        names: cards.map((c) => c.dataset.ach).join(','),
        student: cards.find((c) => c.dataset.ach === 'Student')?.className ?? '',
        factory: cards.find((c) => c.dataset.ach === 'Factory')?.className ?? '',
      };
    })()`);
    assert(
      s4gallery1.count === 9 && s4gallery1.names.includes('Lucky') &&
      s4gallery1.student.includes('unlocked') && s4gallery1.factory.includes('locked'),
      `S4-T3 gallery page1 wrong: ${JSON.stringify(s4gallery1)}`);
    await client.eval(`document.querySelector('[data-act="ach-next"]').click()`);
    await sleep(150);
    const s4gallery2 = await client.eval(`(() => {
      const cards = [...document.querySelectorAll('.jg-ach-card')];
      return {
        count: cards.length,
        names: cards.map((c) => c.dataset.ach).join(','),
        commander: cards.find((c) => c.dataset.ach === 'Commander')?.className ?? '',
        builder: cards.find((c) => c.dataset.ach === 'Builder')?.className ?? '',
        commanderReq: cards.find((c) => c.dataset.ach === 'Commander')?.querySelector('.jg-ach-req').textContent ?? '',
        scrollPlays: (window.__jellygo.getAudio().playCounts['scroll_right'] ?? 0) > 0,
      };
    })()`);
    assert(
      s4gallery2.count === 9 && s4gallery2.names.includes('Hero') && s4gallery2.scrollPlays &&
      s4gallery2.commander.includes('unlocked') && s4gallery2.builder.includes('locked') &&
      s4gallery2.commanderReq.includes('30,000'),
      `S4-T3 gallery page2 wrong: ${JSON.stringify(s4gallery2)}`);
    await client.screenshot(path.join(SHOT_DIR, 'achievements.png'));
    console.log('✓ S4-T3 gallery 2 pages (9+9) unlocked vs greyed + scroll sound:', s4gallery1, s4gallery2);
    await client.eval(`document.querySelector('[data-act="ach-close"]').click()`);
    await sleep(120);
    const s4backToPause = await client.eval(`Boolean(document.querySelector('[data-act="toggle-options"]'))`);
    assert(s4backToPause, 'S4-T3 gallery close did not return to pause modal');
    await client.eval(`document.querySelector('[data-act="resume"]').click()`);
    await sleep(120);

    await client.setViewport(1024, 768, false);
    await client.eval(`(() => { localStorage.clear(); })()`);
    await reloadAndWait();
    await unlockAndWaitAudio();
    await client.eval(`window.__jellygo.loadLevel('l1')`);
    await sleep(120);
    await client.eval(`(() => {
      const sim = window.__jellygo.getSim();
      for (const b of sim.buildings) b.owner = 'blue';
      sim.units.length = 0;
      window.__jellygo.stepSim(0.2);
    })()`);
    for (let w = 0; w < 80 && !await client.eval(`!document.querySelector('.jg-modal-backdrop').classList.contains('hidden') && Boolean(document.querySelector('[data-act="hats"]'))`); w++) { await client.eval(`window.__jellygo.stepSim(1 / 60)`); await sleep(100); }
    await client.eval(`document.querySelector('[data-act="hats"]').click()`);
    await sleep(150);
    const s4hatsLockedPre = await client.eval(`window.__jellygo.getAudio().playCounts['button_error'] ?? 0`);
    await client.eval(`(() => {
      for (let i = 0; i < 30 && (document.querySelector('.jg-hats-title')?.textContent ?? '') !== 'King'; i++) {
        document.querySelector('[data-act="hats-next"]')?.click();
      }
    })()`);
    await sleep(150);
    await client.eval(`document.querySelector('[data-act="hats-select"]')?.click()`);
    await sleep(150);
    const s4hatsLocked = await client.eval(`(() => ({
      sandbox: window.__jellygo.getSave().state.sandboxUnlock,
      title: document.querySelector('.jg-hats-title')?.textContent ?? '',
      req: document.querySelector('.jg-hats-caption .jg-hat-req')?.textContent ?? '',
      polaroidCls: document.querySelector('.jg-hats-polaroid')?.className ?? '',
      savedHat: window.__jellygo.getSave().state.hat,
      errPlays: window.__jellygo.getAudio().playCounts['button_error'] ?? 0,
    }))()`);
    assert(
      s4hatsLocked.sandbox === false && s4hatsLocked.title === 'King' && s4hatsLocked.polaroidCls.includes('locked') &&
      s4hatsLocked.req.includes('King') && s4hatsLocked.req.includes('Beat Level 45') &&
      s4hatsLocked.savedHat === '' && s4hatsLocked.errPlays === s4hatsLockedPre + 1,
      `S4-T4 fresh locked hat wrong: ${JSON.stringify(s4hatsLocked)} pre=${s4hatsLockedPre}`);
    await client.eval(`(() => {
      for (let i = 0; i < 30 && (document.querySelector('.jg-hats-title')?.textContent ?? '') !== 'Horns'; i++) {
        document.querySelector('[data-act="hats-next"]')?.click();
      }
    })()`);
    await sleep(120);
    const s4hornsReq = await client.eval(`document.querySelector('.jg-hats-caption .jg-hat-req')?.textContent ?? ''`);
    assert(s4hornsReq === 'Standard hat.', `S4-T4 standard hat text wrong: ${s4hornsReq}`);
    console.log('✓ S4-T4 fresh boot: king locked & blocked, standard hat unlocked:', s4hatsLocked);
    await client.screenshot(path.join(SHOT_DIR, 'hats-locked-unlocked.png'));
    await client.eval(`document.querySelector('[data-act="hats-close"]').click()`);
    await sleep(150);
    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/?level=l1&unlockAll=1`);
    await sleep(200);
    await client.eval(`(() => {
      const sim = window.__jellygo.getSim();
      for (const b of sim.buildings) b.owner = 'blue';
      sim.units.length = 0;
      window.__jellygo.stepSim(0.2);
    })()`);
    for (let w = 0; w < 80 && !await client.eval(`!document.querySelector('.jg-modal-backdrop').classList.contains('hidden') && Boolean(document.querySelector('[data-act="hats"]'))`); w++) { await client.eval(`window.__jellygo.stepSim(1 / 60)`); await sleep(100); }
    await client.eval(`document.querySelector('[data-act="hats"]').click()`);
    await sleep(150);
    await client.eval(`(() => {
      for (let i = 0; i < 30 && (document.querySelector('.jg-hats-title')?.textContent ?? '') !== 'King'; i++) {
        document.querySelector('[data-act="hats-next"]')?.click();
      }
    })()`);
    await sleep(120);
    const s4unlockAllKing = await client.eval(`(() => ({
      sandboxActive: window.__jellygo.getSave().isSandboxActive(),
      sandboxStored: window.__jellygo.getSave().state.sandboxUnlock,
      persistedSandbox: JSON.parse(localStorage.getItem('jellygo_save_v2') || '{}').sandboxUnlock ?? false,
      polaroidCls: document.querySelector('.jg-hats-polaroid')?.className ?? '',
    }))()`);
    assert(
      s4unlockAllKing.sandboxActive === true &&
      s4unlockAllKing.sandboxStored === false &&
      s4unlockAllKing.persistedSandbox === false &&
      !s4unlockAllKing.polaroidCls.includes('locked'),
      `S4-T4 ?unlockAll=1 must be session-only unlock without persisting: ${JSON.stringify(s4unlockAllKing)}`);
    await client.eval(`document.querySelector('[data-act="hats-select"]').click()`);
    await sleep(150);
    await client.eval(`window.__jellygo.loadLevel('l16')`);
    await sleep(150);
    const s4kingEquipped = await client.eval(`(() => {
      const sim = window.__jellygo.getSim();
      return {
        savedHat: window.__jellygo.getSave().state.hat,
        blueHats: [...new Set(sim.buildings.filter((b) => b.owner === 'blue').map((b) => b.hat))],
      };
    })()`);
    assert(s4kingEquipped.savedHat === 'king' && s4kingEquipped.blueHats.join(',') === 'king',
      `S4-T4 ?unlockAll=1 king not selectable: ${JSON.stringify(s4kingEquipped)}`);
    console.log('✓ S4-T4 ?unlockAll=1 unlocks king & equips on l16:', s4kingEquipped);
    await client.eval(`localStorage.clear()`);
    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/?level=l1`);
    await sleep(150);
    await client.eval(`(() => {
      const save = window.__jellygo.getSave();
      save.unlockAchievement('Student', { mappedHat: true });
      const sim = window.__jellygo.getSim();
      for (const b of sim.buildings) b.owner = 'blue';
      sim.units.length = 0;
      window.__jellygo.stepSim(0.2);
    })()`);
    for (let w = 0; w < 80 && !await client.eval(`!document.querySelector('.jg-modal-backdrop').classList.contains('hidden') && Boolean(document.querySelector('[data-act="hats"]'))`); w++) { await client.eval(`window.__jellygo.stepSim(1 / 60)`); await sleep(100); }
    const s4badge = await client.eval(`Boolean(document.querySelector('[data-act="hats"] .jg-v-new-badge'))`);
    assert(s4badge, 'S4-T4 victory hats button missing New-Hats badge after Student unlock');
    await client.eval(`document.querySelector('[data-act="hats"]').click()`);
    await sleep(150);
    await client.eval(`(() => {
      while ((document.querySelector('.jg-hats-title')?.textContent ?? '') !== 'Grad') {
        document.querySelector('[data-act="hats-next"]').click();
      }
    })()`);
    await sleep(120);
    const s4badgeCleared = await client.eval(`(() => ({
      newHats: window.__jellygo.getSave().state.newHats,
      persisted: JSON.parse(localStorage.getItem('jellygo_save_v2')).newHats,
      studentReq: document.querySelector('.jg-hats-caption .jg-hat-req').textContent,
    }))()`);
    assert(s4badgeCleared.newHats === false && s4badgeCleared.persisted === false &&
      s4badgeCleared.studentReq === "The achievement 'Student' is unlocked.",
      `S4-T4 badge not cleared+persisted on hats open: ${JSON.stringify(s4badgeCleared)}`);
    console.log('✓ S4-T4 New-Hats badge on victory hats button, cleared+persisted after opening hats:', s4badgeCleared);
    await client.setViewport(852, 393, true);
    await sleep(150);
    const s4hatsDensity = await client.eval(`(() => {
      const card = document.querySelector('.jg-hat-card');
      const req = document.querySelector('.jg-hats-caption .jg-hat-req');
      return {
        cardW: card ? Math.round(card.getBoundingClientRect().width) : 0,
        reqFontSize: req ? Number.parseFloat(getComputedStyle(req).fontSize) : 0,
      };
    })()`);
    assert(s4hatsDensity.cardW >= 24 && s4hatsDensity.reqFontSize >= 10,
      `S4-fix compact hats density wrong: ${JSON.stringify(s4hatsDensity)}`);
    console.log('✓ S4-fix compact hats carousel at 852x393:', s4hatsDensity);
    await client.screenshot(path.join(SHOT_DIR, 'hats-locked-unlocked-phone.png'));
    await client.eval(`document.querySelector('[data-act="hats-close"]').click()`);
    await sleep(120);

    await client.setViewport(1024, 768, false);
    await client.eval(`localStorage.clear()`);
    await reloadAndWait();
    await unlockAndWaitAudio();
    await client.eval(`(() => {
      const save = window.__jellygo.getSave();
      save.state.topScores = { l1: 125 };
      save.state.bestStars = { l1: 2 };
      save.setSandboxUnlock(false);
      window.__jellygo.loadLevel('l1');
    })()`);
    await sleep(120);
    await client.eval(`document.querySelector('.jg-level-pill').click()`);
    await sleep(150);
    const s4lsLocked = await client.eval(`(() => {
      const card = (id) => document.querySelector('.jg-lvl-card[data-lid="' + id + '"]');
      return {
        l1: card('l1')?.className ?? '',
        l2: card('l2')?.className ?? '',
        l3: card('l3')?.className ?? '',
        total: document.querySelector('.jg-total-score').textContent,
        errBefore: window.__jellygo.getAudio().playCounts['button_error'] ?? 0,
      };
    })()`);
    assert(!s4lsLocked.l1.includes('locked') && !s4lsLocked.l2.includes('locked') && s4lsLocked.l3.includes('locked'),
      `S4-T5 sandbox-off progression wrong: ${JSON.stringify(s4lsLocked)}`);
    await client.eval(`document.querySelector('.jg-lvl-card[data-lid="l3"]').click()`);
    await sleep(120);
    const s4lsLockedClick = await client.eval(`(() => ({
      stillOpen: Boolean(document.querySelector('.jg-lvl-card[data-lid="l3"]')),
      errAfter: window.__jellygo.getAudio().playCounts['button_error'] ?? 0,
      level: window.__jellygo.getSim().level.id,
    }))()`);
    assert(s4lsLockedClick.stillOpen && s4lsLockedClick.level === 'l1' && s4lsLockedClick.errAfter === s4lsLocked.errBefore + 1,
      `S4-T5 locked click wrong: ${JSON.stringify(s4lsLockedClick)}`);
    console.log('✓ S4-T5 sandbox OFF: l1 beaten -> l2 open, l3 locked + error sound:', s4lsLocked, s4lsLockedClick);
    await client.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'Escape', key: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(120);
    await client.eval(`(() => {
      const save = window.__jellygo.getSave();
      save.state.topScores = { l1: 125, l2: 56 };
      save.state.bestStars = { l1: 3, l2: 1 };
      save.setSandboxUnlock(true);
      save.save();
    })()`);
    await client.eval(`document.querySelector('.jg-level-pill').click()`);
    await sleep(150);
    const s4lsTotal = await client.eval(`document.querySelector('.jg-total-score').textContent`);
    assert(s4lsTotal.includes('181'), `S4-T5 total score wrong: ${s4lsTotal}`);
    await client.eval(`document.querySelector('[data-act="ls-page"][data-page="4"]').click()`);
    await sleep(150);
    const s4lsPage5 = await client.eval(`(() => {
      const card = (id) => document.querySelector('.jg-lvl-card[data-lid="' + id + '"]');
      const l75 = card('l75');
      l75.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
      const previewImg = document.querySelector('.jg-ls-preview-img');
      return {
        l75Class: l75.className,
        count: document.querySelectorAll('.jg-lvl-card').length,
        previewLabel: document.querySelector('.jg-ls-preview-label').textContent,
        previewSrc: previewImg ? previewImg.getAttribute('src') : '',
      };
    })()`);
    assert(s4lsPage5.count === 15 && !s4lsPage5.l75Class.includes('locked') && s4lsPage5.previewLabel.includes('Level 75') && s4lsPage5.previewSrc.includes('l75.avif'),
      `S4-T5 sandbox-on l75/preview wrong: ${JSON.stringify(s4lsPage5)}`);
    console.log('✓ S4-T5 sandbox ON: all 75 enabled, total 181, l75 shows real AVIF preview:', s4lsPage5);
    await client.screenshot(path.join(SHOT_DIR, 'levelselect.png'));
    await client.setViewport(852, 393, true);
    await sleep(200);
    await client.screenshot(path.join(SHOT_DIR, 'levelselect-phone.png'));
    await client.eval(`document.querySelector('[data-act="ls-prev"]').click()`);
    await sleep(150);
    const s4lsPage4 = await client.eval(`Boolean(document.querySelector('.jg-lvl-card[data-lid="l60"]')) && !document.querySelector('.jg-lvl-card[data-lid="l75"]')`);
    assert(s4lsPage4, 'S4-T5 prev arrow did not move to page 4 (l60, no l75)');
    await client.eval(`document.querySelector('[data-act="ls-hats"]').click()`);
    await sleep(150);
    const s4lsHatsBadgeReturn = await client.eval(`Boolean(document.querySelector('.jg-hats-modal .jg-hats-polaroid'))`);
    assert(s4lsHatsBadgeReturn, 'S4-T5 level-select hats button did not open hats modal');
    await client.eval(`document.querySelector('[data-act="hats-close"]').click()`);
    await sleep(150);
    const s4lsBack = await client.eval(`Boolean(document.querySelector('.jg-levels-modal'))`);
    assert(s4lsBack, 'S4-T5 hats close did not return to level select');
    console.log('✓ S4-T5 pagination arrows + hats-from-level-select returns to level select');

    await client.setViewport(852, 393, true);
    await client.eval(`localStorage.clear()`);
    await reloadAndWait();
    await client.setViewport(852, 393, true);
    await client.eval(`window.__jellygo.loadLevel('l11')`);
    await sleep(150);
    await client.eval(`document.querySelector('.jg-pause-btn').click()`);
    await sleep(150);
    const s4skipBtn = await client.eval(`document.querySelector('[data-act="skip-level"]')?.textContent ?? ''`);
    assert(s4skipBtn.includes('5'), `S4-T6 pause skip button/tokens wrong: ${s4skipBtn}`);
    await client.eval(`document.querySelector('[data-act="skip-level"]').click()`);
    await sleep(250);
    const s4skipped = await client.eval(`(() => {
      const save = window.__jellygo.getSave();
      return {
        level: window.__jellygo.getSim().level.id,
        skipped: [...save.state.skipped],
        topScores: { ...save.state.topScores },
      };
    })()`);
    assert(s4skipped.level === 'l12' && s4skipped.skipped.join(',') === 'l11' && !('l11' in s4skipped.topScores),
      `S4-T6 skip l11 wrong: ${JSON.stringify(s4skipped)}`);
    console.log('✓ S4-T6 skip l11 from pause: tokens 5->4, advances to l12, no score recorded:', s4skipped);
    await client.eval(`window.__jellygo.loadLevel('l11')`);
    await sleep(150);
    await client.eval(`(() => {
      const sim = window.__jellygo.getSim();
      for (const b of sim.buildings) b.owner = 'blue';
      sim.units.length = 0;
      window.__jellygo.stepSim(0.2);
    })()`);
    await sleep(150);
    const s4refund = await client.eval(`(() => {
      const save = window.__jellygo.getSave();
      return {
        skipped: [...save.state.skipped],
        stars: save.state.bestStars.l11 ?? 0,
        hasTop: 'l11' in save.state.topScores,
      };
    })()`);
    assert(s4refund.skipped.length === 0 && s4refund.stars > 0 && s4refund.hasTop,
      `S4-T6 refund on later victory wrong: ${JSON.stringify(s4refund)}`);
    console.log('✓ S4-T6 l11 beaten later: token refunds to 5, stars+score recorded:', s4refund);
    await client.eval(`window.__jellygo.loadLevel('l45')`);
    await sleep(150);
    await client.eval(`document.querySelector('.jg-pause-btn').click()`);
    await sleep(150);
    const s4l45Skip = await client.eval(`Boolean(document.querySelector('[data-act="skip-level"]'))`);
    assert(!s4l45Skip, 'S4-T6 l45 must not offer skip');
    await client.eval(`document.querySelector('[data-act="resume"]').click()`);
    await sleep(150);
    for (let w = 0; w < 20 && !await client.eval(`document.querySelector('.jg-modal-backdrop').classList.contains('hidden')`); w++) await sleep(50);
    await client.eval(`(() => {
      const sv = window.__jellygo.getSave();
      const ki = sv.state.achievements.indexOf('King');
      if (ki !== -1) sv.state.achievements.splice(ki, 1);
      const sim = window.__jellygo.getSim();
      for (const b of sim.buildings) b.owner = 'blue';
      sim.units.length = 0;
      window.__jellygo.stepSim(0.2);
    })()`);
    for (let w = 0; w < 40 && !await client.eval(`!document.querySelector('.jg-modal-backdrop').classList.contains('hidden') && Boolean(document.querySelector('.jg-victory-card'))`); w++) { await client.eval(`window.__jellygo.stepSim(1 / 60)`); await sleep(100); }
    await client.eval(`document.querySelector('[data-act="next"]')?.click()`);
    await sleep(450);
    await client.eval(`document.querySelector('.jg-ending-stage')?.click()`);
    await sleep(100);
    const earlyStatsVisible = await client.eval(`Boolean(document.querySelector('.jg-end-stats-wrap.visible'))`);
    assert(!earlyStatsVisible, 'S4-T6 ending splash click gate <1000ms must ignore early click');
    await sleep(650);
    await client.eval(`document.querySelector('.jg-ending-stage')?.click()`);
    await waitForEval(
      client,
      `Boolean(document.querySelector('.jg-end-stats-wrap.visible'))`,
      Boolean,
      { timeoutMs: 4000, label: 'S4-T6 ending stats visible after 1000ms gate' },
    );
    const s4ending = await client.eval(`(() => {
      const modal = document.querySelector('.jg-ending-modal');
      const vals = [...(modal?.querySelectorAll('.jg-end-val') ?? [])];
      const totalEl = modal?.querySelector('.jg-end-total-score');
      const save = window.__jellygo.getSave();
      return {
        present: Boolean(modal),
        valCount: vals.length,
        hasTotalScore: Boolean(totalEl && Number(totalEl.textContent) >= 0),
        king: save.state.achievements.includes('King'),
      };
    })()`);
    assert(s4ending.present && s4ending.king && s4ending.valCount === 16 && s4ending.hasTotalScore,
      `S4-T6 first l45 victory ending wrong: ${JSON.stringify(s4ending)}`);
    console.log('✓ S4-T6 first l45 victory routes Victory -> Ending splash -> 16-stat Total information (King unlocked)');
    await client.screenshot(path.join(SHOT_DIR, 'ending.png'));
    await client.eval(`document.querySelector('[data-act="ending-close"]').click()`);
    await sleep(200);
    const s4endingAch = await client.eval(`Boolean(document.querySelector('.jg-ach-modal'))`);
    assert(s4endingAch, 'S4-T6 ending close did not open Achievements');
    await client.eval(`document.querySelector('[data-act="ach-close"]').click()`);
    await sleep(200);
    const s4endingClose = await client.eval(`Boolean(document.querySelector('.jg-levels-modal'))`);
    assert(s4endingClose, 'S4-T6 achievements close did not open level select');
    await client.eval(`window.__jellygo.loadLevel('l45')`);
    await sleep(150);
    await client.eval(`(() => {
      const sim = window.__jellygo.getSim();
      for (const b of sim.buildings) b.owner = 'blue';
      sim.units.length = 0;
      window.__jellygo.stepSim(0.2);
    })()`);
    for (let w = 0; w < 80 && !await client.eval(`!document.querySelector('.jg-modal-backdrop').classList.contains('hidden') && Boolean(document.querySelector('.jg-victory-card'))`); w++) { await client.eval(`window.__jellygo.stepSim(1 / 60)`); await sleep(100); }
    const s4secondBeat = await client.eval(`(() => ({
      victory: !document.querySelector('.jg-modal-backdrop').classList.contains('hidden') && Boolean(document.querySelector('.jg-victory-card')),
      nextTitle: document.querySelector('[data-act="next"]')?.getAttribute('title') ?? '',
    }))()`);
    assert(s4secondBeat.victory && s4secondBeat.nextTitle === 'Play Next (46)', `S4-T6 l45 replay should skip finale to Play Next (46): ${JSON.stringify(s4secondBeat)}`);
    console.log('✓ S4-T6 l45 replay skips finale to Play Next (46):', s4secondBeat);

    async function navigateAndWait(url) {
      await client.send('Page.navigate', { url });
      await sleep(300);
      for (let i = 0; i < 60; i++) {
        try {
          if (await client.eval('Boolean(window.__jellygo && window.__jellygo.getSim() && !document.getElementById("jg-boot-loading"))')) break;
        } catch {}
        await sleep(250);
      }
      assert(await client.eval('Boolean(window.__jellygo && window.__jellygo.getSim() && !document.getElementById("jg-boot-loading"))'), `S4-fix navigate ${url} did not boot`);
    }

    await client.eval(`localStorage.clear()`);
    await reloadAndWait();
    await client.eval(`window.__jellygo.loadLevel('story')`);
    await sleep(200);
    const storyLifetimeBefore = await client.eval(`JSON.stringify(window.__jellygo.getSave().state.lifetime)`);
    await client.eval(`window.__jellygo.stepSim(60)`);
    const storyAfter = await client.eval(`(() => {
      const s = window.__jellygo.getSave().state;
      return {
        lifetime: JSON.stringify(s.lifetime),
        storyTop: 'story' in s.topScores,
        storyBest: 'story' in s.bestStars,
        achievements: s.achievements.length,
        level: window.__jellygo.getSim().level.id,
      };
    })()`);
    assert(storyAfter.level === 'story' && storyAfter.lifetime === storyLifetimeBefore && !storyAfter.storyTop && !storyAfter.storyBest,
      `S4-fix story demo polluted save: ${JSON.stringify(storyAfter)} before=${storyLifetimeBefore}`);
    console.log('✓ S4-fix story demo 60s leaves lifetime unchanged, no story victory recorded:', storyAfter);

    await client.eval(`(() => {
      const save = window.__jellygo.getSave();
      save.state.topScores = { l1: 125 };
      save.state.bestStars = { l1: 3 };
      save.state.skipped = [];
      save.setSandboxUnlock(false);
    })()`);
    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/?level=l75`);
    const bootGatedLevel = await client.eval(`window.__jellygo.getSim().level.id`);
    assert(bootGatedLevel === 'l2', `S4-fix sandbox-off ?level=l75 must land on first uncompleted l2, got ${bootGatedLevel}`);
    await client.eval(`window.__jellygo.getSave().setSandboxUnlock(true)`);
    await reloadAndWait();
    const bootOpenLevel = await client.eval(`window.__jellygo.getSim().level.id`);
    assert(bootOpenLevel === 'l75', `S4-fix sandbox-on ?level=l75 must load l75, got ${bootOpenLevel}`);
    console.log('✓ S4-fix boot deep link: sandbox off ?level=l75 -> l2, sandbox on -> l75:', { bootGatedLevel, bootOpenLevel });
    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/`);

    await client.eval(`(() => {
      const save = window.__jellygo.getSave();
      save.state.topScores = {};
      save.state.bestStars = {};
      save.state.skipped = [];
      save.save();
      return window.__jellygo.loadLevel('l1');
    })()`);
    await sleep(250);
    await client.eval(`document.querySelector('.jg-pause-btn').click()`);
    await sleep(150);
    await client.eval(`(() => {
      const btn = document.querySelector('[data-act="skip-level"]');
      btn.click();
      btn.click();
      btn.click();
    })()`);
    await sleep(600);
    const raceSkip = await client.eval(`(() => {
      const save = window.__jellygo.getSave();
      return { level: window.__jellygo.getSim().level.id, skipped: [...save.state.skipped] };
    })()`);
    assert(raceSkip.level === 'l2' && raceSkip.skipped.join(',') === 'l1',
      `S4-fix pipelined triple skip must burn exactly 1 token and advance one level: ${JSON.stringify(raceSkip)}`);
    console.log('✓ S4-fix pipelined triple skip: exactly 1 token burned, one level advanced:', raceSkip);

    const pauseVisible = `(() => {
      const backdrop = document.querySelector('.jg-modal-backdrop');
      return Boolean(backdrop && !backdrop.classList.contains('hidden') && document.querySelector('.jg-pause-card'));
    })()`;
    const pauseDuringLoad = await client.eval(`(() => {
      void window.__jellygo.loadLevel('l4');
      document.querySelector('.jg-pause-btn').click();
      return ${pauseVisible};
    })()`);
    await sleep(600);
    const pauseAfterLoad = await client.eval(`(() => ({
      level: window.__jellygo.getSim().level.id,
      pauseOpen: ${pauseVisible},
    }))()`);
    assert(pauseDuringLoad === false && pauseAfterLoad.level === 'l4' && pauseAfterLoad.pauseOpen === false,
      `S4-fix pause click during load must be ignored: during=${pauseDuringLoad} after=${JSON.stringify(pauseAfterLoad)}`);
    await client.eval(`document.querySelector('.jg-pause-btn').click()`);
    await sleep(200);
    const genuinePauseOpen = await client.eval(pauseVisible);
    await client.eval(`document.querySelector('.jg-pause-btn').click()`);
    await sleep(200);
    const genuinePauseClosed = await client.eval(pauseVisible);
    assert(genuinePauseOpen === true && genuinePauseClosed === false,
      `S4-fix genuine pause toggles inverted after during-load click: open=${genuinePauseOpen} closed=${genuinePauseClosed}`);
    console.log('✓ S4-fix pause click during load ignored, next genuine toggles open then close:', { pauseDuringLoad, pauseAfterLoad, genuinePauseOpen, genuinePauseClosed });


    const tutState = async () => {
      await client.eval(`window.__jellygo.stepSim(0.05)`);
      return client.eval(`window.__jellygo.getTutorial().debugState()`);
    };
    const tutPoints = (expr) => client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const r = window.__jellygo.getRenderer();
      const pt = (b) => ({ id: b.id, p: r.worldToScreen(b.x, b.y) });
      return (${expr});
    })()`);
    const clickWhenReady = async (selector) => {
      for (let i = 0; i < 25; i++) {
        const ok = await client.eval(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
        if (ok) {
          await client.eval(`document.querySelector(${JSON.stringify(selector)})?.click()`);
          return true;
        }
        await sleep(200);
      }
      return false;
    };
    const tutPointer = (actions) => client.eval(`(() => {
      const c = document.querySelector('#app canvas');
      const d = (type, p, id = 1, shift = false) => c.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: id, pointerType: 'mouse', shiftKey: shift,
        clientX: p.x, clientY: p.y, button: 0, buttons: type === 'pointerup' ? 0 : 1
      }));
      for (const a of ${JSON.stringify(actions)}) d(a.type, a.p, a.id ?? 1, a.shift ?? false);
      return true;
    })()`);

    await client.setViewport(1280, 720, false);
    await client.eval(`localStorage.clear()`);
    await client.eval(`window.__jellygo.loadLevel('l1')`);
    await sleep(300);
    await tutPointer([{ type: 'pointermove', p: { x: 10, y: 10 }, id: 1 }]);
    await sleep(200);
    const l1Tut0 = await tutState();
    assert(l1Tut0.active && l1Tut0.stepId === 'select-building' && l1Tut0.bubbleText === 'select your building'
      && l1Tut0.stripText.includes('Send jellies from your building') && l1Tut0.lock.active && l1Tut0.lock.buildingId === l1Tut0.highlightId,
      `S5-T2 l1 initial tutorial state wrong: ${JSON.stringify(l1Tut0)}`);
    const l1Hat0 = await client.eval(`window.__jellygo.getSim().buildings.filter(b => b.owner === 'blue').map(b => b.hat)`);
    assert(l1Hat0.every((h) => h === ''), `S5-T2 l1 blue hats not suppressed: ${JSON.stringify(l1Hat0)}`);
    await client.screenshot(path.join(SHOT_DIR, 'tutorial-l1.png'));
    const l1Eq = await tutPoints(`(() => {
      const blue = s.buildings.find(b => b.owner === 'blue');
      const red = s.buildings.find(b => b.owner === 'red');
      return { blue: pt(blue), red: pt(red) };
    })()`);
    await tutPointer([
      { type: 'pointerdown', p: { x: 60, y: 60 }, id: 11 },
      { type: 'pointermove', p: { x: 240, y: 180 }, id: 11 },
      { type: 'pointerup', p: { x: 240, y: 180 }, id: 11 },
    ]);
    await sleep(250);
    const l1SelAfterMarquee = await client.eval(`window.__jellygo.getInput().selectedIds`);
    assert(l1SelAfterMarquee.length === 0, `S5-T2 l1 lock failed to block marquee: ${JSON.stringify(l1SelAfterMarquee)}`);
    await tutPointer([
      { type: 'pointerdown', p: l1Eq.blue.p, id: 12 },
      { type: 'pointerup', p: l1Eq.blue.p, id: 12 },
    ]);
    await sleep(300);
    const l1Tut1 = await tutState();
    assert(l1Tut1.stepId === 'send-to-enemy' && l1Tut1.bubbleText === 'click to capture',
      `S5-T2 l1 tap-select did not advance: ${JSON.stringify(l1Tut1)}`);
    await tutPointer([
      { type: 'pointerdown', p: l1Eq.blue.p, id: 13 },
      { type: 'pointermove', p: l1Eq.red.p, id: 13 },
      { type: 'pointerup', p: l1Eq.red.p, id: 13 },
    ]);
    await sleep(300);
    const l1Tut2 = await tutState();
    assert(l1Tut2.finished && !l1Tut2.active, `S5-T2 l1 tutorial did not finish on send: ${JSON.stringify(l1Tut2)}`);
    console.log('✓ S5-T2 l1 tutorial select/lock/send flow verified');

    await client.eval(`window.__jellygo.loadLevel('l1')`);
    await sleep(350);
    await client.eval(`document.querySelector('.jg-tutorial-skip')?.click()`);
    await sleep(250);
    const l1SkipState = await tutState();
    assert(l1SkipState.skipped && !l1SkipState.lock.active, `S5-T2 l1 skip did not release lock: ${JSON.stringify(l1SkipState)}`);
    const l1Eq2 = await tutPoints(`(() => {
      const blue = s.buildings.find(b => b.owner === 'blue');
      const q = r.worldToScreen(blue.x, blue.y);
      return { x0: q.x - 90, y0: q.y - 90, x1: q.x + 90, y1: q.y + 90 };
    })()`);
    await tutPointer([
      { type: 'pointerdown', p: { x: l1Eq2.x0, y: l1Eq2.y0 }, id: 14 },
      { type: 'pointermove', p: { x: l1Eq2.x1, y: l1Eq2.y1 }, id: 14 },
      { type: 'pointerup', p: { x: l1Eq2.x1, y: l1Eq2.y1 }, id: 14 },
    ]);
    await sleep(250);
    const l1SelAfterSkip = await client.eval(`window.__jellygo.getInput().selectedIds`);
    assert(l1SelAfterSkip.length === 1, `S5-T2 l1 marquee still blocked after skip: ${JSON.stringify(l1SelAfterSkip)}`);
    console.log('✓ S5-T2 l1 skip releases tutorial lock immediately');

    await client.eval(`window.__jellygo.setPlayerHat('king')`);
    await client.eval(`window.__jellygo.loadLevel('l16')`);
    await sleep(300);
    const l16Hats = await client.eval(`window.__jellygo.getSim().buildings.filter(b => b.owner === 'blue').map(b => b.hat)`);
    assert(l16Hats.some((h) => h === 'king'), `S5-T2 l16 blue hats missing player hat: ${JSON.stringify(l16Hats)}`);
    console.log('✓ S5-T2 hat suppression is tutorial-only (l16 keeps king)');

    await client.eval(`window.__jellygo.loadLevel('l2')`);
    await sleep(450);
    const l2Tut0 = await tutState();
    assert(l2Tut0.stepId === 'neutral-building', `S5-T2 l2 initial step should be neutral-building: ${JSON.stringify(l2Tut0)}`);
    const l2Eq = await tutPoints(`(() => {
      const blue = s.buildings.find(b => b.owner === 'blue');
      const neu = s.buildings.find(b => b.owner === 'neutral');
      const red = s.buildings.find(b => b.owner === 'red');
      return { blue: pt(blue), neu: pt(neu), red: pt(red) };
    })()`);
    await tutPointer([
      { type: 'pointerdown', p: l2Eq.blue.p, id: 21 },
      { type: 'pointermove', p: l2Eq.neu.p, id: 21 },
      { type: 'pointerup', p: l2Eq.neu.p, id: 21 },
    ]);
    await sleep(200);
    await tutPointer([
      { type: 'pointerdown', p: l2Eq.neu.p, id: 22 },
      { type: 'pointerup', p: l2Eq.neu.p, id: 22 },
    ]);
    let sawProduceStep = false;
    for (let i = 0; i < 8; i++) {
      const poll = await tutState();
      if (poll.stepId === 'buildings-produce') sawProduceStep = true;
      if (poll.stepId === 'select-all') break;
      await client.eval(`window.__jellygo.stepSim(3)`);
      await sleep(200);
    }
    const l2Tut1 = await tutState();
    assert(l2Tut1.stepId === 'select-all' && l2Tut1.stripText.includes('SPACE'),
      `S5-T2 l2 capture did not advance to select-all (sawProduce=${sawProduceStep}): ${JSON.stringify(l2Tut1)}`);
    await client.eval(`document.querySelector('.jg-all-btn')?.click()`);
    await client.eval(`window.__jellygo.stepSim(0.05)`);
    await sleep(350);
    const l2Tut2 = await tutState();
    assert(l2Tut2.stepId === 'send-all', `S5-T2 l2 ALL did not advance to send-all: ${JSON.stringify(l2Tut2)}`);
    const l2Eq2 = await tutPoints(`(() => {
      const blue = s.buildings.find(b => b.owner === 'blue');
      const red = s.buildings.find(b => b.owner === 'red');
      return { blue: pt(blue), red: pt(red) };
    })()`);
    await tutPointer([
      { type: 'pointerdown', p: l2Eq2.blue.p, id: 23 },
      { type: 'pointermove', p: l2Eq2.red.p, id: 23 },
      { type: 'pointerup', p: l2Eq2.red.p, id: 23 },
      { type: 'pointerdown', p: l2Eq2.red.p, id: 24 },
      { type: 'pointerup', p: l2Eq2.red.p, id: 24 },
    ]);
    await sleep(300);
    const l2Tut3 = await tutState();
    assert(l2Tut3.finished, `S5-T2 l2 full send did not finish tutorial: ${JSON.stringify(l2Tut3)}`);
    console.log('✓ S5-T2 l2 capture-neutral -> select-all -> send-all flow verified');

    await client.eval(`window.__jellygo.loadLevel('l3')`);
    await sleep(350);
    const l3Tut0 = await tutState();
    assert(l3Tut0.stepId === 'upgrade-info' && l3Tut0.bubbleText.includes('upgrade this building for 5 jellies'),
      `S5-T2 l3 initial step wrong: ${JSON.stringify(l3Tut0)}`);
    await client.eval(`window.__jellygo.stepSim(14)`);
    await sleep(300);
    const l3Tut1 = await tutState();
    assert(l3Tut1.stepId === 'click-to-upgrade' && l3Tut1.stripFrame === 0 && l3Tut1.stripText.includes('faster it produces'),
      `S5-T2 l3 did not keep stripFrame=0 on click-to-upgrade: ${JSON.stringify(l3Tut1)}`);
    const l3Eq = await tutPoints(`(() => {
      const blue = s.buildings.find(b => b.owner === 'blue');
      return { blue: pt(blue) };
    })()`);
    await tutPointer([
      { type: 'pointerdown', p: l3Eq.blue.p, id: 31 },
      { type: 'pointerup', p: l3Eq.blue.p, id: 31 },
    ]);
    await sleep(300);
    assert(await clickWhenReady('.jg-radial-btn[title^="Upgrade"]'), 'S5-T2 l3 upgrade radial button never appeared');
    await sleep(350);
    const l3Tut2 = await tutState();
    assert(l3Tut2.stepId === 'production' && l3Tut2.stripFrame === 1 && l3Tut2.stripText.includes('maximum capacity'),
      `S5-T2 l3 upgrade did not advance to production: ${JSON.stringify(l3Tut2)}`);
    console.log('✓ S5-T2 l3 upgrade-glow flow advances through production step');

    await client.eval(`window.__jellygo.loadLevel('l8')`);
    await sleep(400);
    const l8Tut0 = await tutState();
    assert(l8Tut0.stepId === 'superweapons-info' && l8Tut0.bubbleText.includes('superweapons'),
      `S5-T2 l8 initial step wrong: ${JSON.stringify(l8Tut0)}`);
    const l8Eq = await tutPoints(`(() => {
      const lab = s.buildings.find(b => b.owner === 'blue' && b.type === 'lab');
      const fort = s.buildings.find(b => b.owner === 'red' && b.type === 'fort');
      return { lab: pt(lab), fort: pt(fort) };
    })()`);
    await tutPointer([
      { type: 'pointerdown', p: l8Eq.lab.p, id: 41 },
      { type: 'pointerup', p: l8Eq.lab.p, id: 41 },
    ]);
    await sleep(300);
    const l8Tut1 = await tutState();
    assert(l8Tut1.stepId === 'start-charging', `S5-T2 l8 lab select did not advance: ${JSON.stringify(l8Tut1)}`);
    assert(await clickWhenReady('.jg-radial-btn[title^="Freeze"]'), 'S5-T2 l8 freeze radial button never appeared');
    await sleep(250);
    await client.eval(`window.__jellygo.stepSim(16)`);
    await sleep(350);
    const l8Tut2 = await tutState();
    assert(l8Tut2.stepId === 'weapon-ready' || l8Tut2.stepId === 'charging',
      `S5-T2 l8 charging did not progress: ${JSON.stringify(l8Tut2)}`);
    await tutPointer([
      { type: 'pointerdown', p: l8Eq.lab.p, id: 42 },
      { type: 'pointerup', p: l8Eq.lab.p, id: 42 },
    ]);
    await sleep(300);
    const l8Tut3 = await tutState();
    assert(l8Tut3.stepId === 'freeze-fort' && l8Tut3.bubbleText.includes('freeze'),
      `S5-T2 l8 loaded lab select did not reach freeze step: ${JSON.stringify(l8Tut3)}`);
    await client.screenshot(path.join(SHOT_DIR, 'tutorial-l8.png'));
    await tutPointer([
      { type: 'pointerdown', p: l8Eq.fort.p, id: 43 },
      { type: 'pointerup', p: l8Eq.fort.p, id: 43 },
    ]);
    await sleep(350);
    const l8Tut4 = await tutState();
    const l8Foe = await client.eval(`(() => {
      const f = window.__jellygo.getSim().buildings.find(b => b.type === 'fort' && b.frozen);
      return f ? { owner: f.owner, frozen: f.frozen } : null;
    })()`);
    assert(l8Tut4.stepId === 'second-fort-info' && l8Tut4.bubbleText.includes('second building') && l8Foe && l8Foe.owner === 'neutral' && l8Foe.frozen,
      `S5-T2 l8 freeze did not advance to second-fort-info: ${JSON.stringify(l8Tut4)} foe=${JSON.stringify(l8Foe)}`);
    const l8Foe2 = await tutPoints(`(() => {
      const f = s.buildings.find(b => b.owner === 'red' && b.type === 'fort');
      return { fort2: pt(f) };
    })()`);
    await tutPointer([
      { type: 'pointerdown', p: l8Eq.lab.p, id: 44 },
      { type: 'pointerup', p: l8Eq.lab.p, id: 44 },
    ]);
    await sleep(300);
    assert(await clickWhenReady('.jg-radial-btn[title^="Freeze"]'), 'S5-T2 l8 2nd freeze radial button never appeared');
    await sleep(250);
    await client.eval(`window.__jellygo.stepSim(16)`);
    await sleep(350);
    await tutPointer([
      { type: 'pointerdown', p: l8Eq.lab.p, id: 45 },
      { type: 'pointerup', p: l8Eq.lab.p, id: 45 },
    ]);
    await sleep(300);
    await tutPointer([
      { type: 'pointerdown', p: l8Foe2.fort2.p, id: 46 },
      { type: 'pointerup', p: l8Foe2.fort2.p, id: 46 },
    ]);
    await sleep(350);
    const l8Tut5 = await tutState();
    assert(l8Tut5.finished, `S5-T2 l8 2nd freeze did not finish tutorial: ${JSON.stringify(l8Tut5)}`);
    console.log('✓ S5-T2 l8 2-fort lab freeze flow verified');

    await client.eval(`window.__jellygo.loadLevel('l10')`);
    await sleep(400);
    const l10Tut0 = await tutState();
    assert(l10Tut0.stepId === 'transform-lab', `S5-T2 l10 initial step wrong: ${JSON.stringify(l10Tut0)}`);
    const l10Houses = await tutPoints(`(() => {
      return s.buildings.filter(b => b.owner === 'blue').map(b => pt(b));
    })()`);
    const convertTitles = ['Convert to Lab', 'Convert to Fort', 'Convert to Barracks'];
    const convertNextSteps = ['transform-fort', 'transform-barracks', 'fill-hint'];
    for (let i = 0; i < 3; i++) {
      for (let attempt = 0; attempt < 3; attempt++) {
        await tutPointer([
          { type: 'pointerdown', p: l10Houses[i].p, id: 51 + i },
          { type: 'pointerup', p: l10Houses[i].p, id: 51 + i },
        ]);
        await sleep(300);
        await clickWhenReady(`.jg-radial-btn[title^="${convertTitles[i]}"]`);
        await sleep(300);
        const attemptState = await tutState();
        if (attemptState.stepId === convertNextSteps[i]) break;
      }
    }
    const l10Tut1 = await tutState();
    assert(l10Tut1.stepId === 'fill-hint' && l10Tut1.bubbleText.includes('need to be supported'),
      `S5-T2 l10 transforms did not reach fill hint: ${JSON.stringify(l10Tut1)}`);
    await client.screenshot(path.join(SHOT_DIR, 'tutorial-l10.png'));
    const l10Eq = await tutPoints(`(() => {
      const barracks = s.buildings.find(b => b.owner === 'blue' && b.type === 'barracks');
      const fort = s.buildings.find(b => b.owner === 'blue' && b.type === 'fort');
      const lab = s.buildings.find(b => b.owner === 'blue' && b.type === 'lab');
      return { barracks: pt(barracks), fort: pt(fort), lab: pt(lab) };
    })()`);
    await client.eval(`window.__jellygo.getInput().sendFraction = 1`);
    for (let round = 0; round < 8; round++) {
      const support = await client.eval(`(() => {
        const s = window.__jellygo.getSim();
        const g = (t) => s.buildings.find(b => b.owner === 'blue' && b.type === t);
        return { barracksN: g('barracks')?.n ?? 0, fortN: g('fort')?.n ?? 0, labN: g('lab')?.n ?? 0 };
      })()`);
      if (support.fortN <= 0 && support.barracksN > 0) {
        await tutPointer([
          { type: 'pointerdown', p: l10Eq.barracks.p, id: 61 + round },
          { type: 'pointermove', p: l10Eq.fort.p, id: 61 + round },
          { type: 'pointerup', p: l10Eq.fort.p, id: 61 + round },
        ]);
      } else if (support.labN <= 0 && support.barracksN > 0) {
        await tutPointer([
          { type: 'pointerdown', p: l10Eq.barracks.p, id: 71 + round },
          { type: 'pointermove', p: l10Eq.lab.p, id: 71 + round },
          { type: 'pointerup', p: l10Eq.lab.p, id: 71 + round },
        ]);
      }
      await client.eval(`window.__jellygo.stepSim(3)`);
      await sleep(200);
      const poll = await tutState();
      if (poll.stepId === 'enemy-chance') break;
    }
    await client.eval(`window.__jellygo.getInput().sendFraction = 0.5`);
    await sleep(350);
    const l10Tut2 = await tutState();
    assert(l10Tut2.stepId === 'enemy-chance', `S5-T2 l10 support sends did not finish fill step: ${JSON.stringify(l10Tut2)}`);
    console.log('✓ S5-T2 l10 three transforms + fill hint verified');

    await client.setViewport(852, 393, true);
    await client.eval(`window.__jellygo.loadLevel('l1')`);
    await sleep(450);
    await client.screenshot(path.join(SHOT_DIR, 'tutorial-l1-phone.png'));
    const l1Phone = await tutState();
    assert(l1Phone.active && l1Phone.stepId === 'select-building', `S5-T2 l1 phone tutorial inactive: ${JSON.stringify(l1Phone)}`);
    await client.eval(`window.__jellygo.loadLevel('l10')`);
    await sleep(450);
    await client.screenshot(path.join(SHOT_DIR, 'tutorial-l10-phone.png'));
    console.log('✓ S5-T2 phone-landscape tutorial captures taken (l1, l10)');

    const flowState = () => client.eval(`window.__jellygo.getFlowState()`);
    const waitForFlow = async (expr, label, timeoutMs = 30000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        try {
          if (await client.eval(expr)) return;
        } catch {}
        await sleep(250);
      }
      throw new Error(`S5 flow wait timed out: ${label}`);
    };

    await client.setViewport(1280, 720, false);
    await client.eval(`localStorage.clear()`);
    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/`);
    await sleep(500);
    const titleBoot = await client.eval(`(() => ({
      flow: window.__jellygo.getFlowState(),
      titleVisible: !document.querySelector('.jg-title-screen').classList.contains('hidden'),
      playLabel: document.querySelector('.jg-title-play')?.getAttribute('aria-label'),
      playImg: document.querySelector('.jg-title-play img')?.getAttribute('src') ?? '',
      elapsed: window.__jellygo.getSim().elapsedTime,
    }))()`);
    assert(titleBoot.flow.screen === 'title' && titleBoot.titleVisible && titleBoot.playLabel === 'Start' && titleBoot.playImg.includes('btn_menu_start.svg'),
      `S5-T3 title did not show on fresh boot: ${JSON.stringify(titleBoot)}`);
    await sleep(650);
    const titleElapsed2 = await client.eval(`window.__jellygo.getSim().elapsedTime`);
    assert(titleElapsed2 === titleBoot.elapsed, `S5-T3 sim not paused behind title: ${titleBoot.elapsed} -> ${titleElapsed2}`);
    await client.screenshot(path.join(SHOT_DIR, 'title.png'));
    await client.eval(`document.querySelector('.jg-title-credits-btn')?.click()`);
    await sleep(250);
    const creditsState = await client.eval(`(() => ({
      visible: !document.querySelector('.jg-credits-panel').classList.contains('hidden'),
      text: document.querySelector('.jg-credits-panel')?.textContent,
      href: document.querySelector('.jg-credits-link')?.getAttribute('href'),
    }))()`);
    assert(
      creditsState.visible &&
        creditsState.text.includes('Ash') &&
        creditsState.text.includes('Ported over to PixiJS by Ash') &&
        creditsState.href === 'https://github.com/ashcx' &&
        !/avox/i.test(creditsState.text),
      `S5-T3 credits panel wrong: ${JSON.stringify(creditsState)}`,
    );
    await client.screenshot(path.join(SHOT_DIR, 'title-credits.png'));
    await client.eval(`document.querySelector('.jg-credits-close')?.click()`);
    await sleep(200);
    const creditsClosed = await client.eval(`document.querySelector('.jg-credits-panel').classList.contains('hidden')`);
    assert(creditsClosed, 'S5-T3 credits close failed');
    const sfxBefore = await client.eval(`window.__jellygo.getAudio().sfxEnabled`);
    await client.eval(`document.querySelector('.jg-title-audio[data-k="sfx"]')?.click()`);
    await sleep(200);
    const sfxAfter = await client.eval(`window.__jellygo.getAudio().sfxEnabled`);
    assert(sfxAfter === !sfxBefore, `S5-T3 title SFX toggle failed: ${sfxBefore} -> ${sfxAfter}`);
    await client.eval(`document.querySelector('.jg-title-audio[data-k="sfx"]')?.click()`);
    await client.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await sleep(250);
    const afterTitleEscape = await client.eval(`window.__jellygo.getFlowState().screen`);
    assert(afterTitleEscape === 'title', `S5-T5 Escape on title changed screen: ${afterTitleEscape}`);
    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/?level=l16&unlockAll=1`);
    await sleep(400);
    const deepLink = await client.eval(`(() => ({
      flow: window.__jellygo.getFlowState(),
      titleHidden: document.querySelector('.jg-title-screen').classList.contains('hidden'),
      level: window.__jellygo.getSim().level.id,
    }))()`);
    assert(deepLink.flow.screen === 'game' && deepLink.titleHidden && deepLink.level === 'l16',
      `S5-T3 ?level=l16 did not bypass title: ${JSON.stringify(deepLink)}`);
    console.log('✓ S5-T3 title/credits/audio/hats + deep-link bypass verified');

    await client.setViewport(852, 393, true);
    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/`);
    await sleep(450);
    await client.screenshot(path.join(SHOT_DIR, 'title-phone.png'));
    await client.setViewport(1280, 720, false);

    await client.eval(`localStorage.clear()`);
    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/`);
    await sleep(450);
    const lifetimeBefore = await client.eval(`JSON.stringify(window.__jellygo.getSave().state.lifetime)`);
    await client.eval(`document.querySelector('.jg-title-play')?.click()`);
    await sleep(600);
    const storyEarly = await flowState();
    assert(storyEarly.screen === 'story' && storyEarly.storyPhase === 'cards' && storyEarly.storySeen === true,
      `S5-T4 story did not start on fresh Play: ${JSON.stringify(storyEarly)}`);
    const storyCardVisible = await client.eval(`!document.querySelector('.jg-story-screen').classList.contains('hidden') && !document.querySelector('.jg-story-card').classList.contains('hidden')`);
    assert(storyCardVisible, 'S5-T4 before-cards not visible');
    await tutPointer([
      { type: 'pointerdown', p: { x: 640, y: 360 }, id: 71 },
      { type: 'pointermove', p: { x: 300, y: 300 }, id: 71 },
      { type: 'pointerup', p: { x: 300, y: 300 }, id: 71 },
    ]);
    await sleep(200);
    const storySpamSel = await client.eval(`window.__jellygo.getInput().selectedIds`);
    assert(storySpamSel.length === 0, `S5-T4 pointer spam during cards dispatched selection: ${JSON.stringify(storySpamSel)}`);
    await client.eval(`document.querySelector('.jg-story-skip')?.click()`);
    await sleep(450);
    const storySkipped = await client.eval(`(() => ({
      flow: window.__jellygo.getFlowState(),
      levelsOpen: Boolean(document.querySelector('.jg-lvl-card[data-lid="l1"]')),
      storyHidden: document.querySelector('.jg-story-screen').classList.contains('hidden'),
      seen: window.__jellygo.getSave().state.storySeen,
      lifetime: JSON.stringify(window.__jellygo.getSave().state.lifetime),
    }))()`);
    assert(storySkipped.flow.screen === 'levels' && storySkipped.levelsOpen && storySkipped.storyHidden && storySkipped.seen,
      `S5-T4 skip did not land on level select: ${JSON.stringify(storySkipped)}`);
    assert(storySkipped.lifetime === lifetimeBefore, `S5-T4 story polluted lifetime: ${lifetimeBefore} -> ${storySkipped.lifetime}`);
    await client.eval(`document.querySelector('.jg-lvl-card[data-lid="l1"]')?.click()`);
    await sleep(450);
    const firstRunGame = await client.eval(`(() => ({
      flow: window.__jellygo.getFlowState(),
      level: window.__jellygo.getSim().level.id,
      tut: window.__jellygo.getTutorial().debugState(),
    }))()`);
    assert(firstRunGame.flow.screen === 'game' && firstRunGame.level === 'l1' && firstRunGame.tut.active && firstRunGame.tut.stepId === 'select-building',
      `S5-T5 first-run title->story->levels->l1 tutorial broken: ${JSON.stringify(firstRunGame)}`);
    await client.eval(`document.querySelector('.jg-level-pill')?.click()`);
    await sleep(300);
    const pillLevelsOpen = await client.eval(`Boolean(document.querySelector('.jg-lvl-card[data-lid="l1"]'))`);
    assert(pillLevelsOpen, 'S5-T5 in-game level pill did not open levels');
    await client.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'Escape', key: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(300);
    const pillElapsed0 = await client.eval(`window.__jellygo.getSim().elapsedTime`);
    let pillElapsed1 = pillElapsed0;
    for (let i = 0; i < 20 && pillElapsed1 <= pillElapsed0; i++) {
      await sleep(300);
      pillElapsed1 = await client.eval(`window.__jellygo.getSim().elapsedTime`);
    }
    const pillAfter = await client.eval(`(() => ({
      flow: window.__jellygo.getFlowState(),
      titleHidden: document.querySelector('.jg-title-screen').classList.contains('hidden'),
      elapsed: window.__jellygo.getSim().elapsedTime,
    }))()`);
    assert(pillAfter.flow.screen === 'game' && pillAfter.titleHidden && pillAfter.elapsed > pillElapsed0,
      `S5-T5 pill close did not resume gameplay: ${JSON.stringify(pillAfter)}`);
    await client.eval(`document.querySelector('.jg-level-pill')?.click()`);
    await sleep(250);
    await client.eval(`document.querySelector('.jg-levels-modal .jg-ls-menu-btn')?.click()`);
    await sleep(250);
    const pillMenuToTitle = await flowState();
    assert(pillMenuToTitle.screen === 'title', `S5-T5 Menu from in-game levels did not return to title: ${JSON.stringify(pillMenuToTitle)}`);
    await client.eval(`document.querySelector('.jg-title-play')?.click()`);
    await sleep(300);
    await client.eval(`document.querySelector('.jg-lvl-card[data-lid="l1"]')?.click()`);
    await sleep(400);
    const pillMenuRelaunch = await flowState();
    assert(pillMenuRelaunch.screen === 'game', `S5-T5 Menu->Title->Play->l1 did not relaunch gameplay: ${JSON.stringify(pillMenuRelaunch)}`);
    console.log('✓ S5-T4 skip-early + S5-T5 first-run flow and pill resume verified');

    await client.eval(`localStorage.clear()`);
    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/`);
    await sleep(450);
    await client.eval(`document.querySelector('.jg-title-play')?.click()`);
    await waitForFlow(`window.__jellygo.getFlowState().storyPhase === 'demo'`, 'story demo phase', 30000);
    await tutPointer([
      { type: 'pointerdown', p: { x: 300, y: 300 }, id: 81 },
      { type: 'pointermove', p: { x: 900, y: 500 }, id: 81 },
      { type: 'pointerup', p: { x: 900, y: 500 }, id: 81 },
    ]);
    await sleep(300);
    const demoSpam = await client.eval(`(() => ({
      sel: window.__jellygo.getInput().selectedIds,
      demo: window.__jellygo.getSim().storyDemo,
    }))()`);
    assert(demoSpam.sel.length === 0 && demoSpam.demo === true, `S5-T4 demo input gate leaked: ${JSON.stringify(demoSpam)}`);
    await client.screenshot(path.join(SHOT_DIR, 'story-demo.png'));
    await client.eval(`window.__jellygo.stepSim(13)`);
    await sleep(400);
    const demoAfter = await flowState();
    assert(demoAfter.storyPhase === 'after' && demoAfter.elapsed >= 12.3,
      `S5-T4 demo did not finish at >=12.3s sim: ${JSON.stringify(demoAfter)}`);
    await sleep(3200);
    const demoDone = await flowState();
    assert(demoDone.screen === 'levels', `S5-T4 full run did not land on levels: ${JSON.stringify(demoDone)}`);
    await client.eval(`document.querySelector('.jg-levels-modal .jg-close-btn')?.click()`);
    await sleep(350);
    const backTitleFlow = await flowState();
    assert(backTitleFlow.screen === 'title', `S5-T5 levels-from-title close did not return to title: ${JSON.stringify(backTitleFlow)}`);
    await client.eval(`document.querySelector('.jg-title-play')?.click()`);
    await sleep(450);
    const secondPlay = await flowState();
    assert(secondPlay.screen === 'levels' && secondPlay.storyPhase === 'none',
      `S5-T4 second Play replayed story: ${JSON.stringify(secondPlay)}`);
    console.log('✓ S5-T4 full demo (>=12s), skip paths, no-replay verified');

    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/?level=story&unlockAll=1`);
    await sleep(450);
    const manualStory = await client.eval(`(() => ({
      flow: window.__jellygo.getFlowState(),
      level: window.__jellygo.getSim().level.id,
      demo: window.__jellygo.getSim().storyDemo,
      status: window.__jellygo.getSim().status,
    }))()`);
    assert(manualStory.flow.screen === 'game' && manualStory.level === 'story' && manualStory.demo === false && manualStory.status === 'playing',
      `S5-T4 ?level=story manual play broken: ${JSON.stringify(manualStory)}`);
    console.log('✓ S5-T4 ?level=story manual play preserved (storyDemo only from flow)');

    const realMouseAt = async (type, x, y, extra = {}) => {
      await client.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });
    };
    const realClickAt = async (x, y) => {
      await realMouseAt('mousePressed', x, y);
      await sleep(60);
      await realMouseAt('mouseReleased', x, y);
      await sleep(150);
    };
    const centreOf = async (selector) => client.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    const realClickCentre = async (selector) => {
      const pt = await centreOf(selector);
      await realClickAt(pt.x, pt.y);
      return pt;
    };

    await client.setViewport(1280, 720, false);
    await client.eval(`window.__jellygo.loadLevel('l10')`);
    await sleep(450);
    const l10Lock0 = await tutState();
    assert(l10Lock0.stepId === 'transform-lab' && l10Lock0.lock.active,
      `S5-fix l10 lock regression setup wrong: ${JSON.stringify(l10Lock0)}`);
    const l10LockPts = await tutPoints(`(() => {
      const blues = s.buildings.filter(b => b.owner === 'blue');
      const foe = s.buildings.find(b => b.owner === 'red');
      return { hl: pt(blues[0]), other: pt(blues[1]), foe: pt(foe) };
    })()`);
    await client.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'Space', key: ' ', windowsVirtualKeyCode: 32 });
    await sleep(250);
    const l10SelSpace = await client.eval(`window.__jellygo.getInput().selectedIds`);
    assert(l10SelSpace.length === 0, `S5-fix l10 Space selected under lock: ${JSON.stringify(l10SelSpace)}`);
    await realClickCentre('.jg-all-btn');
    await sleep(200);
    const l10SelAll = await client.eval(`window.__jellygo.getInput().selectedIds`);
    assert(l10SelAll.length === 0, `S5-fix l10 ALL selected under lock: ${JSON.stringify(l10SelAll)}`);
    await realMouseAt('mousePressed', l10LockPts.hl.p.x, l10LockPts.hl.p.y);
    await sleep(120);
    await realMouseAt('mouseMoved', l10LockPts.other.p.x, l10LockPts.other.p.y, { buttons: 1 });
    await sleep(250);
    const l10ChainDuringDrag = await client.eval(`window.__jellygo.getInput().getPreviewState().chainIds`);
    assert(l10ChainDuringDrag.length === 1 && l10ChainDuringDrag[0] === l10LockPts.hl.id,
      `S5-fix l10 chain collected extra buildings under lock: ${JSON.stringify(l10ChainDuringDrag)}`);
    await realMouseAt('mouseMoved', l10LockPts.hl.p.x, l10LockPts.hl.p.y, { buttons: 1 });
    await sleep(120);
    await realMouseAt('mouseReleased', l10LockPts.hl.p.x, l10LockPts.hl.p.y);
    await sleep(350);
    const l10SelHl = await client.eval(`window.__jellygo.getInput().selectedIds`);
    assert(l10SelHl.length === 1 && l10SelHl[0] === l10LockPts.hl.id,
      `S5-fix l10 tap-select of highlighted failed: ${JSON.stringify(l10SelHl)}`);
    const l10ConvertTitles = await client.eval(`[...document.querySelectorAll('.jg-radial-btn')].map(b => b.title)`);
    assert(l10ConvertTitles.length === 1 && l10ConvertTitles[0].startsWith('Convert to Lab'),
      `S5-fix l10 radial wrong-type converts present: ${JSON.stringify(l10ConvertTitles)}`);
    const l10UnitsBefore = await client.eval(`window.__jellygo.getSim().units.filter(u => u.sourceId === ${JSON.stringify(l10LockPts.hl.id)}).length`);
    await realClickAt(l10LockPts.foe.p.x, l10LockPts.foe.p.y);
    await sleep(300);
    const l10TapTarget = await client.eval(`(() => ({
      sel: [...window.__jellygo.getInput().selectedIds],
      unitsFromHl: window.__jellygo.getSim().units.filter(u => u.sourceId === ${JSON.stringify(l10LockPts.hl.id)}).length,
    }))()`);
    assert(l10TapTarget.unitsFromHl === l10UnitsBefore && l10TapTarget.sel.length === 1 && l10TapTarget.sel[0] === l10LockPts.hl.id,
      `S5-fix l10 tap-target dispatched under lock: ${JSON.stringify(l10TapTarget)} before=${l10UnitsBefore}`);
    console.log('✓ S5-fix l10 real-pointer lock: Space/ALL select nothing, chain stays on highlighted, radial offers only Lab, tap-target sends nothing');

    await client.eval(`window.__jellygo.loadLevel('l1')`);
    await sleep(450);
    const l1TutVisibleBefore = await client.eval(`(() => ({
      strip: !document.querySelector('.jg-tutorial-strip').classList.contains('hidden'),
      bubble: !document.querySelector('.jg-tutorial-bubble').classList.contains('hidden'),
      highlight: !document.querySelector('.jg-tutorial-highlight').classList.contains('hidden'),
      skip: !document.querySelector('.jg-tutorial-skip').classList.contains('hidden'),
    }))()`);
    assert(l1TutVisibleBefore.strip && l1TutVisibleBefore.skip,
      `S5-fix l1 victory regression setup failed (tutorial not visible): ${JSON.stringify(l1TutVisibleBefore)}`);
    await client.eval(`(() => {
      window.__jellygo.getSim().status = 'victory';
      window.__jellygo.stepSim(1 / 60);
    })()`);
    for (let w = 0; w < 80 && !await client.eval(`!document.querySelector('.jg-modal-backdrop').classList.contains('hidden') && Boolean(document.querySelector('.jg-victory-card'))`); w++) { await client.eval(`window.__jellygo.stepSim(1 / 60)`); await sleep(100); }
    const l1EndOverlays = await client.eval(`(() => ({
      victoryCard: !document.querySelector('.jg-modal-backdrop').classList.contains('hidden') && Boolean(document.querySelector('.jg-victory-card')),
      strip: document.querySelector('.jg-tutorial-strip').classList.contains('hidden'),
      bubble: document.querySelector('.jg-tutorial-bubble').classList.contains('hidden'),
      highlight: document.querySelector('.jg-tutorial-highlight').classList.contains('hidden'),
      skip: document.querySelector('.jg-tutorial-skip').classList.contains('hidden'),
    }))()`);
    assert(l1EndOverlays.victoryCard && l1EndOverlays.strip && l1EndOverlays.bubble && l1EndOverlays.highlight && l1EndOverlays.skip,
      `S5-fix tutorial overlays visible over victory modal: ${JSON.stringify(l1EndOverlays)}`);
    console.log('✓ S5-fix forced l1 victory hides all tutorial overlays over the modal:', l1EndOverlays);

    await client.eval(`localStorage.clear()`);
    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/`);
    await sleep(500);
    const paintedPt = async (fx, fy) => client.eval(`(() => {
      const r = document.querySelector('.jg-title-frame').getBoundingClientRect();
      const x = r.left + r.width * ${fx};
      const y = r.top + r.height * ${fy};
      const hit = document.elementFromPoint(x, y);
      return { x, y, hitPlay: Boolean(hit && hit.closest && hit.closest('.jg-title-play')) };
    })()`);
    const moreGamesPt = await paintedPt(0.421, 0.826);
    await realClickAt(moreGamesPt.x, moreGamesPt.y);
    await sleep(300);
    const moreGamesState = await client.eval(`(() => ({
      flow: window.__jellygo.getFlowState().screen,
      creditsHidden: document.querySelector('.jg-credits-panel').classList.contains('hidden'),
      titleVisible: !document.querySelector('.jg-title-screen').classList.contains('hidden'),
    }))()`);
    assert(moreGamesState.flow === 'title' && moreGamesState.creditsHidden && moreGamesState.titleVisible,
      `S5-fix painted More games triggered a hotspot: ${JSON.stringify(moreGamesState)}`);
    const startPt = await paintedPt(0.175, 0.893);
    assert(startPt.hitPlay, `S5-fix painted START centre does not hit the Play hotspot: ${JSON.stringify(startPt)}`);
    await realClickAt(startPt.x, startPt.y);
    await waitForFlow(`window.__jellygo.getFlowState().screen === 'story'`, 'painted START click starts story flow', 15000);
    const startFlow = await client.eval(`window.__jellygo.getFlowState()`);
    assert(startFlow.screen === 'story' && startFlow.storyPhase === 'cards',
      `S5-fix painted START click did not start flow: ${JSON.stringify(startFlow)}`);
    console.log('✓ S5-fix real-pointer title: painted More games inert, painted START centre starts story flow');

    await client.eval(`localStorage.clear()`);
    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/`);
    await sleep(500);
    await client.eval(`window.__jellygo.setPlayerHat('king')`);
    await client.eval(`document.querySelector('.jg-title-play')?.click()`);
    await waitForFlow(`window.__jellygo.getFlowState().screen === 'story'`, 'S5-fix story screen before skip', 30000);
    await waitForEval(
      client,
      `(() => { const el = document.querySelector('.jg-story-skip'); if (!el) return false; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden'; })()`,
      (v) => v,
      { timeoutMs: 30000, label: 'S5-fix story skip visible' },
    );
    await client.eval(`document.querySelector('.jg-story-skip')?.click()`);
    await waitForFlow(`window.__jellygo.getFlowState().screen === 'levels'`, 'S5-fix levels after story skip', 30000);
    const hitReady = (sel) =>
      `(() => { const el = document.querySelector('${sel}'); if (!el) return false; const r = el.getBoundingClientRect(); if (r.width === 0 || r.height === 0) return false; const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return Boolean(t && t.closest && t.closest('${sel}')); })()`;
    await waitForEval(client, hitReady('[data-act="ls-hats"]'), (v) => v, {
      timeoutMs: 30000,
      label: 'S5-fix ls-hats button hittable',
    });
    await realClickCentre('[data-act="ls-hats"]');
    await sleep(400);
    await waitForEval(client, hitReady('[data-act="hats-select"]'), (v) => v, {
      timeoutMs: 30000,
      label: 'S5-fix hats-select button hittable',
    });
    await realClickCentre('[data-act="hats-select"]');
    await sleep(200);
    await waitForEval(client, hitReady('[data-act="hats-close"]'), (v) => v, {
      timeoutMs: 30000,
      label: 'S5-fix hats-close button hittable',
    });
    await realClickCentre('[data-act="hats-close"]');
    await sleep(300);
    const hatsPicked = await client.eval(`(() => ({
      hat: window.__jellygo.getSave().state.hat,
      flow: window.__jellygo.getFlowState().screen,
      levelsOpen: Boolean(document.querySelector('.jg-levels-modal')),
    }))()`);
    assert(hatsPicked.flow === 'levels' && hatsPicked.levelsOpen,
      `S5-fix Hats from LevelScreen failed: ${JSON.stringify(hatsPicked)}`);
    console.log('✓ S5-fix real-pointer Hats filmstrip from LevelScreen verified:', hatsPicked);

    await client.setViewport(1280, 720, false);
    await client.eval(`window.__jellygo.loadLevel('l16')`);
    await sleep(500);
    const t1setup = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const src = s.buildings.find((b) => b.owner === 'blue' && b.type !== 'boss') ?? s.buildings.find((b) => b.owner === 'blue');
      const tgt = s.buildings.find((b) => b.owner !== 'blue' && b.owner !== 'neutral') ?? s.buildings.find((b) => b.id !== src.id);
      src.n = Math.max(src.n, 40);
      const before = new Set(s.units.map((u) => u.id));
      const sent = s.sendTroops(src, tgt, 0.5);
      const u = s.units.find((x) => !before.has(x.id) && x.sourceId === src.id);
      if (u) { u.n = 300; tgt.n = 1; }
      return { srcId: src.id, tgtId: tgt.id, sent, unitId: u?.id ?? null, phase: u?.phase ?? null, n: u?.n ?? null, srcX: src.x, srcY: src.y };
    })()`);
    assert(t1setup.unitId !== null && t1setup.sent > 0, `S6-T1 dispatch setup failed: ${JSON.stringify(t1setup)}`);
    const t1samples = [];
    let t1LaunchShot = false;
    let t1MoveShot = false;
    for (let t1i = 0; t1i < 900; t1i++) {
      await client.eval(`window.__jellygo.stepSim(1 / 30)`);
      const st = await client.eval(`window.__jellygo.getRenderer().getUnitDressingState().find((u) => u.id === ${t1setup.unitId}) ?? null`);
      if (!st) { if (t1samples.length === 0) continue; break; }
      t1samples.push(st);
      if (!t1LaunchShot && st.phase === 'launching') {
        await client.screenshot(path.join(SHOT_DIR, 'unit-flight.png'));
        t1LaunchShot = true;
      }
      if (!t1MoveShot && st.phase === 'moving' && Math.hypot(st.x - t1setup.srcX, st.y - t1setup.srcY) > 150) {
        await client.screenshot(path.join(SHOT_DIR, 't1-midflight.png'));
        t1MoveShot = true;
      }
      if ((st.phase === 'bursting' || st.phase === 'dead') && t1samples.some((s) => s.phase === 'arriving')) break;
    }
    const t1phases = new Set(t1samples.map((s) => s.phase));
    assert(t1phases.has('launching') && t1phases.has('moving') && t1phases.has('arriving'),
      `S6-T1 phases not all observed: ${[...t1phases].join(',')} samples=${t1samples.length}`);
    assert(t1samples.filter((s) => s.phase === 'launching' || s.phase === 'arriving').every((s) => s.bubbleVisible),
      'S6-T1 bubble missing in launch/arrive phase');
    assert(t1samples.filter((s) => s.phase === 'moving' || s.phase === 'bursting').every((s) => !s.bubbleVisible),
      'S6-T1 bubble visible outside launch/arrive phases');
    const t1ratios = t1samples.filter((s) => s.phase === 'moving').map((s) => s.scaleX / s.scaleY);
    assert(t1ratios.length > 2 && Math.max(...t1ratios) - Math.min(...t1ratios) > 0.08,
      `S6-T1 squash variation too small: ${JSON.stringify(t1ratios.slice(0, 8))}`);
    const t1SquashKeys = [[0, 1, 1], [1, 1, 1], [10, 0.913, 1.087], [39, 1.087, 0.913], [78, 1, 1]];
    const t1SquashExpected = (framePos) => {
      const f = ((framePos % 78) + 78) % 78;
      for (let i = 1; i < t1SquashKeys.length; i++) {
        const [f1, x1, y1] = t1SquashKeys[i - 1];
        const [f2, x2, y2] = t1SquashKeys[i];
        if (f <= f2) { const t = (f - f1) / (f2 - f1); return [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t]; }
      }
      return [1, 1];
    };
    const t1Moving = t1samples.filter((s) => s.phase === 'moving' && s.movingFrames !== null);
    for (const target of [0, 10, 39, 77]) {
      const near = t1Moving.reduce((best, s) => (!best || Math.abs(s.movingFrames - target) < Math.abs(best.movingFrames - target) ? s : best), null);
      assert(near && Math.abs(near.movingFrames - target) <= 2,
        `S6-T1 no moving sample near frame ${target}: ${near?.movingFrames}`);
      const [ex, ey] = t1SquashExpected(near.movingFrames);
      assert(Math.abs(near.squashX - ex) <= 0.015 && Math.abs(near.squashY - ey) <= 0.015,
        `S6-T1 squash at frame ${target} (${near.movingFrames}) ${(near.squashX).toFixed(3)},${(near.squashY).toFixed(3)} != expected ${ex.toFixed(3)},${ey.toFixed(3)}`);
    }
    const t1FirstMovingIdx = t1samples.findIndex((s) => s.phase === 'moving');
    const t1LastLaunch = t1samples[t1FirstMovingIdx - 1];
    const t1FirstMoving = t1samples[t1FirstMovingIdx];
    assert(t1LastLaunch && t1LastLaunch.phase === 'launching' &&
      Math.abs(t1FirstMoving.scaleX / t1FirstMoving.scaleY - t1LastLaunch.scaleX / t1LastLaunch.scaleY) <= 0.05 &&
      Math.abs(t1FirstMoving.squashX - 1) <= 0.05 && Math.abs(t1FirstMoving.squashY - 1) <= 0.05,
      `S6-T1 launch->moving squash jump too large: launch=${JSON.stringify(t1LastLaunch)} moving=${JSON.stringify(t1FirstMoving)}`);
    assert(t1samples.filter((s) => s.phase !== 'launching').every((s) => s.shownCount === s.n),
      'S6-T1 settled count text differs from sim n');
    const t1launch = t1samples.filter((s) => s.phase === 'launching');
    assert(t1launch.length > 0 && t1launch[0].shownCount < t1launch[0].n &&
      t1launch.every((s) => s.shownCount >= 1 && s.shownCount <= s.n),
      `S6-T1 launch count tween wrong: ${JSON.stringify(t1launch.slice(0, 4))}`);
    console.log('✓ S6-T1 bubble in launch/arrive only, squash varies in flight, count tweens then exact:', {
      phases: [...t1phases], samples: t1samples.length, ratioSpread: Number((Math.max(...t1ratios) - Math.min(...t1ratios)).toFixed(3)), firstLaunchShown: t1launch[0].shownCount, n: t1launch[0].n,
    });

    await client.setViewport(1280, 720, false);
    await client.eval(`window.__jellygo.loadLevel('l9')`);
    const t2cheer1 = await client.eval(`window.__jellygo.getRenderer().getBuildingCueState().filter((c) => c.owner === 'blue' && c.rejoicing)`);
    assert(t2cheer1.length >= 1 && t2cheer1.length <= 4, `S6-T2 l9 start cheer count wrong: ${t2cheer1.length}`);
    await client.eval(`window.__jellygo.stepSim(1.5)`);
    const t2cheer2 = await client.eval(`window.__jellygo.getRenderer().getBuildingCueState().filter((c) => c.owner === 'blue' && c.rejoicing)`);
    assert(t2cheer2.length === 0, `S6-T2 l9 cheer persisted: ${JSON.stringify(t2cheer2)}`);
    console.log('✓ S6-T2 l9 player buildings rejoice once at level start:', t2cheer1.map((c) => c.id));

    await client.setViewport(852, 393, true);
    await client.eval(`window.__jellygo.loadLevel('l11')`);
    const t2sleepAtLoad = await client.eval(`window.__jellygo.getRenderer().getBuildingCueState().filter((c) => c.sleep)`);
    assert(t2sleepAtLoad.length >= 1, 'S6-T2 l11 neutrals not asleep from level load');
    await client.eval(`window.__jellygo.stepSim(6.5)`);
    await sleep(300);
    const t2sleep = await client.eval(`window.__jellygo.getRenderer().getBuildingCueState().filter((c) => c.sleep)`);
    assert(t2sleep.length >= 1, 'S6-T2 l11 no sleeping neutrals after 6.5s');
    await client.screenshot(path.join(SHOT_DIR, 'building-states.png'));
    const t2cap = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const cues = window.__jellygo.getRenderer().getBuildingCueState();
      const sleeping = cues.find((c) => c.sleep);
      const tgt = s.buildingMap.get(sleeping.id);
      const src = s.buildings.filter((b) => b.owner === 'blue').sort((a, b) => Math.hypot(a.x - tgt.x, a.y - tgt.y) - Math.hypot(b.x - tgt.x, b.y - tgt.y))[0];
      src.n = Math.max(src.n, 60);
      const before = new Set(s.units.map((u) => u.id));
      s.sendTroops(src, tgt, 0.9);
      const u = s.units.find((x) => !before.has(x.id) && x.sourceId === src.id);
      if (u) u.n = 300;
      tgt.n = 1;
      return { tgtId: tgt.id, srcId: src.id };
    })()`);
    let t2captured = false;
    for (let t2i = 0; t2i < 600; t2i++) {
      await client.eval(`window.__jellygo.stepSim(0.1)`);
      const st = await client.eval(`(() => { const s = window.__jellygo.getSim(); const c = window.__jellygo.getRenderer().getBuildingCueState().find((x) => x.id === ${JSON.stringify(t2cap.tgtId)}); return { owner: s.buildingMap.get(${JSON.stringify(t2cap.tgtId)}).owner, sleep: c?.sleep ?? null }; })()`);
      if (st.owner !== 'neutral') { assert(st.sleep === false, 'S6-T2 l11 sleep cue stayed after capture'); t2captured = true; break; }
    }
    assert(t2captured, 'S6-T2 l11 sleeping neutral never captured');
    console.log('✓ S6-T2 l11 Zzz on idle neutrals at phone size, clears on capture:', { sleeping: t2sleep.map((c) => c.id), captured: t2cap.tgtId });

    await client.setViewport(1280, 720, false);
    await client.eval(`window.__jellygo.loadLevel('l15')`);
    await sleep(300);
    const t2helpSetup = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const tgt = s.buildings.find((b) => b.owner === 'blue') ?? s.buildings[0];
      const src = s.buildings.filter((b) => b.owner !== 'blue' && b.owner !== 'neutral').sort((a, b) => Math.hypot(a.x - tgt.x, a.y - tgt.y) - Math.hypot(b.x - tgt.x, b.y - tgt.y))[0];
      tgt.n = 5;
      src.n = Math.max(src.n, 80);
      const before = new Set(s.units.map((u) => u.id));
      s.sendTroops(src, tgt, 1);
      const u = s.units.find((x) => !before.has(x.id) && x.sourceId === src.id);
      if (u) u.n = 300;
      return { tgtId: tgt.id, srcId: src.id, unitId: u?.id ?? null };
    })()`);
    assert(t2helpSetup.unitId !== null, `S6-T2 l15 help setup failed: ${JSON.stringify(t2helpSetup)}`);
    let t2helpSeen = false;
    let t2helpShot = false;
    let t2resolved = false;
    for (let t2i = 0; t2i < 900; t2i++) {
      await client.eval(`window.__jellygo.stepSim(0.1)`);
      const st = await client.eval(`(() => {
        const s = window.__jellygo.getSim();
        const c = window.__jellygo.getRenderer().getBuildingCueState().find((x) => x.id === ${JSON.stringify(t2helpSetup.tgtId)});
        return { help: c?.help ?? null, alive: s.units.some((u) => u.id === ${t2helpSetup.unitId}) };
      })()`);
      if (st.help && !t2helpShot) { await client.screenshot(path.join(SHOT_DIR, 't2-help.png')); t2helpShot = true; }
      if (st.help) t2helpSeen = true;
      if (t2helpSeen && !st.alive) {
        const after = await client.eval(`window.__jellygo.getRenderer().getBuildingCueState().find((x) => x.id === ${JSON.stringify(t2helpSetup.tgtId)})`);
        assert(after && after.help === false, 'S6-T2 l15 help cue stayed after resolution');
        t2resolved = true;
        break;
      }
      if (!st.alive && !t2helpSeen) break;
    }
    assert(t2helpSeen, 'S6-T2 l15 help cue never showed for >90% inbound wave');
    assert(t2resolved, 'S6-T2 l15 hostile unit never resolved');
    console.log('✓ S6-T2 l15 panic cue on target before arrival, clears after resolution:', t2helpSetup);

    await client.eval(`window.__jellygo.loadLevel('l15')`);
    await sleep(300);
    const t2aggSetup = await client.eval(`(() => {
      const strength = (b) => (b.owner === 'neutral' ? b.n : Math.min(b.capacity, b.n + (b.baseProduction + b.bonusProduction) * 5)) * (b.baseDefense + b.bonusDefense);
      const s = window.__jellygo.getSim();
      const tgt = s.buildings.find((b) => b.owner === 'blue');
      tgt.owner = 'blue'; tgt.n = 50;
      const threshold = strength(tgt) * 0.9;
      const single = Math.floor(threshold * 0.6);
      const srcs = s.buildings.filter((b) => b.owner !== 'blue' && b.owner !== 'neutral')
        .sort((a, b) => Math.hypot(a.x - tgt.x, a.y - tgt.y) - Math.hypot(b.x - tgt.x, b.y - tgt.y)).slice(0, 2);
      for (const b of s.buildings) {
        if (b !== tgt && !srcs.includes(b)) { b.owner = 'neutral'; b.n = 0; }
      }
      const unitIds = [];
      for (const src of srcs) {
        src.n = single + 10;
        const before = new Set(s.units.map((u) => u.id));
        s.sendTroops(src, tgt, 1);
        const u = s.units.find((x) => !before.has(x.id) && x.sourceId === src.id);
        if (u) { u.n = single; unitIds.push(u.id); }
      }
      return { tgtId: tgt.id, unitIds, single, threshold: Math.round(threshold * 10) / 10 };
    })()`);
    assert(t2aggSetup.unitIds.length === 2 && t2aggSetup.single >= 2 && t2aggSetup.single * 2 > t2aggSetup.threshold && t2aggSetup.single <= t2aggSetup.threshold,
      `S6-T2 aggregate setup wrong: ${JSON.stringify(t2aggSetup)}`);
    let t2aggSawBoth = false;
    for (let t2i = 0; t2i < 600; t2i++) {
      await client.eval(`window.__jellygo.stepSim(0.1)`);
      const st = await client.eval(`(() => {
        const s = window.__jellygo.getSim();
        const c = window.__jellygo.getRenderer().getBuildingCueState().find((x) => x.id === ${JSON.stringify(t2aggSetup.tgtId)});
        return { help: c?.help ?? null, alive: ${JSON.stringify(t2aggSetup.unitIds)}.filter((id) => s.units.some((u) => u.id === id)).length };
      })()`);
      if (st.alive === 2) t2aggSawBoth = true;
      assert(st.help === false, `S6-T2 aggregate inbound triggered help: ${JSON.stringify({ st, t2aggSetup })}`);
      if (st.alive === 0) break;
    }
    assert(t2aggSawBoth, 'S6-T2 aggregate units never airborne together');
    console.log('✓ S6-T2 help is per-unit: two sub-threshold hostiles summing over 90% never trigger it:', t2aggSetup);

    await client.setViewport(852, 393, true);
    await client.eval(`window.__jellygo.loadLevel('l1')`);
    await sleep(500);
    await client.eval(`(() => {
      window.__t3watch = { cap: null, modal: null };
      window.__t3timer = setInterval(() => {
        const w = window.__t3watch;
        if (w.cap === null && window.__jellygo.getSim().status === 'victory') w.cap = performance.now();
        if (w.cap !== null && w.modal === null && document.querySelector('.jg-victory-card') && !document.querySelector('.jg-modal-backdrop').classList.contains('hidden')) w.modal = performance.now();
      }, 10);
    })()`);
    const t3setup = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const reds = s.buildings.filter((b) => b.owner === 'red');
      const tgt = reds[0];
      for (const b of s.buildings) if (b.id !== tgt.id) b.owner = 'blue';
      tgt.owner = 'red'; tgt.n = 1;
      const src = s.buildings.filter((b) => b.owner === 'blue' && b.id !== tgt.id).sort((a, b) => Math.hypot(a.x - tgt.x, a.y - tgt.y) - Math.hypot(b.x - tgt.x, b.y - tgt.y))[0];
      src.n = Math.max(src.n, 60);
      const before = new Set(s.units.map((u) => u.id));
      s.sendTroops(src, tgt, 0.9);
      const u = s.units.find((x) => !before.has(x.id) && x.sourceId === src.id);
      if (u) u.n = 300;
      return { tgtId: tgt.id, srcId: src.id, unitId: u?.id ?? null };
    })()`);
    assert(t3setup.unitId !== null, `S6-T3 setup failed: ${JSON.stringify(t3setup)}`);
    let t3Capture = null;
    let t3ModalAt = null;
    let t3At300 = null;
    let t3UnitsBefore = null;
    let t3UnitsAfter = null;
    let t3PauseDuring = null;
    const t3t0 = Date.now();
    while (Date.now() - t3t0 < 30000) {
      await client.eval(`(() => {
        const w = window.__t3watch;
        const s = window.__jellygo.getSim();
        const t0 = performance.now();
        const wasPlaying = s.status === 'playing';
        window.__jellygo.stepSim(1 / 60);
        if (wasPlaying && s.status === 'victory' && w.cap === null) w.cap = t0;
      })()`);
      const st = await client.eval(`(() => {
        const s = window.__jellygo.getSim();
        const c = window.__jellygo.getRenderer().getBuildingCueState().find((x) => x.id === ${JSON.stringify(t3setup.tgtId)});
        return {
          status: s.status,
          card: !document.querySelector('.jg-modal-backdrop').classList.contains('hidden') && Boolean(document.querySelector('.jg-victory-card')),
          lock: document.querySelector('.jg-hud')?.classList.contains('jg-beat-lock') ?? false,
          fight: c?.fight ?? null,
          beatImpact: c?.beatImpact ?? null,
          units: s.units.length,
          tutHidden: document.querySelector('.jg-tutorial-strip')?.classList.contains('hidden') ?? null,
          rejoicing: window.__jellygo.getRenderer().getBuildingCueState().filter((c) => c.owner === 'blue' && c.rejoicing).map((c) => c.id),
          topBlue: (() => {
            const strength = (b) => (b.owner === 'neutral' ? b.n : Math.min(b.capacity, b.n + (b.baseProduction + b.bonusProduction) * 5)) * (b.baseDefense + b.bonusDefense);
            return s.buildings.filter((b) => b.owner === 'blue').sort((a, b) => strength(b) - strength(a)).slice(0, 4).map((b) => b.id);
          })(),
        };
      })()`);
      if (t3Capture === null && st.status === 'victory') t3Capture = Date.now();
      if (t3Capture !== null && t3At300 === null && Date.now() - t3Capture >= 300) {
        t3At300 = st;
        await client.screenshot(path.join(SHOT_DIR, 'final-blow-beat.png'));
        t3UnitsBefore = st.units;
        for (let k = 0; k < 5; k++) {
          await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 426, y: 196, button: 'left', clickCount: 1 });
          await sleep(30);
          await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 426, y: 196, button: 'left', clickCount: 1 });
          await sleep(30);
        }
        await client.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyP', key: 'p', windowsVirtualKeyCode: 80 });
        await sleep(120);
        t3PauseDuring = await client.eval(`Boolean(document.querySelector('.jg-pause-card'))`);
        t3UnitsAfter = await client.eval(`window.__jellygo.getSim().units.length`);
      }
      if (st.card) { t3ModalAt = Date.now(); break; }
      await sleep(25);
    }
    assert(t3Capture !== null, 'S6-T3 victory never triggered by final capture');
    assert(t3ModalAt !== null, 'S6-T3 victory modal never appeared after beat');
    const t3Watch = await client.eval(`(() => { const w = window.__t3watch; clearInterval(window.__t3timer); return w; })()`);
    const t3BeatMs = t3Watch && t3Watch.cap !== null && t3Watch.modal !== null ? Math.round(t3Watch.modal - t3Watch.cap) : t3ModalAt - t3Capture;
    assert(t3Watch && t3Watch.cap !== null && t3Watch.modal !== null, `S6-T3 page-side beat watcher missed stamps: ${JSON.stringify(t3Watch)}`);
    assert(t3At300 && t3At300.card === false && t3At300.lock === true, `S6-T3 no beat lock at +0.3s: ${JSON.stringify(t3At300)}`);
    assert(t3At300.fight === true, 'S6-T3 fight squash not active on fallen building at +0.3s');
    assert(t3At300.beatImpact === true, 'S6-T3 held beat impact not active on fallen building at +0.3s');
    assert(t3At300.tutHidden === true, 'S6-T3 tutorial strip visible during beat');
    assert(t3At300.topBlue.every((id) => t3At300.rejoicing.includes(id)), `S6-T2 victory rejoice missing on strongest blue: ${JSON.stringify(t3At300)}`);
    assert(t3UnitsAfter === t3UnitsBefore, `S6-T3 pointer spam dispatched during beat: ${t3UnitsBefore} -> ${t3UnitsAfter}`);
    assert(t3PauseDuring === false, 'S6-T3 pause opened during beat');
    assert(t3BeatMs >= 600 && t3BeatMs <= 2500, `S6-T3 beat timing ${t3BeatMs}ms outside 600..2500`);
    console.log('✓ S6-T3 final-blow beat: no modal at +0.3s with fight squash, modal after beat, spam inert:', { beatMs: t3BeatMs, pollMs: t3ModalAt - t3Capture, tgt: t3setup.tgtId });

    await client.eval(`window.__jellygo.loadLevel('l1')`);
    await sleep(400);
    const t3d0 = Date.now();
    await client.eval(`(() => { window.__jellygo.getSim().status = 'defeat'; window.__jellygo.stepSim(1 / 60); })()`);
    let t3DefeatMs = null;
    for (let i = 0; i < 60; i++) {
      if (await client.eval(`Boolean(document.querySelector('.jg-defeat-card'))`)) { t3DefeatMs = Date.now() - t3d0; break; }
      await sleep(25);
    }
    assert(t3DefeatMs !== null && t3DefeatMs < 400, `S6-T3 defeat must stay immediate, took ${t3DefeatMs}ms`);
    console.log('✓ S6-T3 defeat timing unchanged (immediate):', t3DefeatMs);

    await client.eval(`(() => { const sv = window.__jellygo.getSave(); const keep = sv.state.achievements.filter((a) => a !== 'King'); sv.state.achievements.length = 0; sv.state.achievements.push(...keep); })()`);
    await client.eval(`window.__jellygo.loadLevel('l45')`);
    await sleep(500);
    const t3e0 = Date.now();
    await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      for (const b of s.buildings) b.owner = 'blue';
      s.units.length = 0;
      window.__jellygo.stepSim(0.2);
    })()`);
    let t3EndingMs = null;
    for (let i = 0; i < 120; i++) {
      if (await client.eval(`!document.querySelector('.jg-modal-backdrop').classList.contains('hidden') && Boolean(document.querySelector('.jg-victory-card'))`)) { t3EndingMs = Date.now() - t3e0; break; }
      await sleep(25);
    }
    assert(t3EndingMs !== null && t3EndingMs >= 600, `S6-T3 l45 victory must follow the beat, took ${t3EndingMs}ms`);
    await client.eval(`document.querySelector('[data-act="next"]')?.click()`);
    await sleep(300);
    assert(await client.eval(`Boolean(document.querySelector('.jg-ending-modal'))`), 'S6-T3 l45 victory next must open ending modal');
    console.log('✓ S6-T3 l45 victory+ending follows the beat:', t3EndingMs);

    // rAF is frozen and driven with absolute synthetic timestamps so mid-count sampling and the capture are deterministic.
    await client.setViewport(852, 393, true);
    await client.eval(`window.__jellygo.loadLevel('l1')`);
    await sleep(400);
    const t4TicksBefore = await client.eval(`window.__jellygo.getAudio().playCounts['result_tick'] ?? 0`);
    const t4GoodBefore = await client.eval(`window.__jellygo.getAudio().playCounts['good'] ?? 0`);
    await client.eval(`(() => {
      window.__rafQ = [];
      window.__rafOrig = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) => { window.__rafQ.push(cb); return window.__rafQ.length; };
      const s = window.__jellygo.getSim();
      for (const b of s.buildings) { b.owner = 'blue'; b.n = 25; }
      s.units.length = 0;
      window.__jellygo.stepSim(0.2);
    })()`);
    const t4Finals = await client.eval(`(() => { const sn = window.__jellygo.getSim().getSnapshot(); return { blue: sn.factionTotals.blue, upgrades: sn.upgradesCost, killed: sn.enemiesKilled + sn.enemiesKilledFort, score: sn.score, stars: sn.stars }; })()`);
    const t4ReadModal = () => client.eval(`(() => {
      const q = (sel) => document.querySelector(sel)?.textContent ?? null;
      return {
        card: !document.querySelector('.jg-modal-backdrop').classList.contains('hidden') && Boolean(document.querySelector('.jg-victory-card')),
        left: q('.jg-v-left'), upgrades: q('.jg-v-upgrades'), killed: q('.jg-v-killed'), score: q('.jg-v-score'),
        earned: document.querySelectorAll('.jg-v-star.earned').length,
      };
    })()`);
    const t4Drive = (off) => client.eval(`(() => {
      const cb = window.__rafQ.shift();
      if (!cb) return false;
      cb(window.__t4base + ${off});
      return true;
    })()`);
    let t4Card = false;
    for (let i = 0; i < 80 && !t4Card; i++) {
      await client.eval(`window.__jellygo.stepSim(1 / 60)`);
      t4Card = (await t4ReadModal()).card;
      if (!t4Card) await sleep(50);
    }
    assert(t4Card, 'S6-T4 victory card never appeared after beat');
    await client.eval(`window.__t4base = performance.now()`);
    const t4samples = [await t4ReadModal()];
    let t4Mid = null;
    for (const off of [0, 150, 300, 450, 600, 750, 900, 1050]) {
      assert(await t4Drive(off), 'S6-T4 no roll-up frame queued');
      const st = await t4ReadModal();
      t4samples.push(st);
      if (Number(st.score) > 0 && Number(st.score) < t4Finals.score) { t4Mid = st; break; }
    }
    assert(t4Mid !== null, `S6-T4 no strictly-mid score frame: ${JSON.stringify(t4samples.map((s) => s.score))}`);
    await client.screenshot(path.join(SHOT_DIR, 'victory-rollup.png'));
    for (const off of [1400, 1650, 1900, 2200]) {
      await t4Drive(off);
      t4samples.push(await t4ReadModal());
    }
    await client.eval(`(() => { const q = window.__rafQ || []; window.__rafQ = []; window.requestAnimationFrame = window.__rafOrig; for (const cb of q) window.__rafOrig(cb); })()`);
    const t4Last = t4samples[t4samples.length - 1];
    const t4TicksAfter = await client.eval(`window.__jellygo.getAudio().playCounts['result_tick'] ?? 0`);
    const t4GoodAfter = await client.eval(`window.__jellygo.getAudio().playCounts['good'] ?? 0`);
    assert(t4Finals.score > 0 && t4Finals.blue > 0, `S6-T4 finals must be positive: ${JSON.stringify(t4Finals)}`);
    assert(t4Last.score === String(t4Finals.score) && t4Last.left === String(t4Finals.blue) &&
      t4Last.upgrades === String(t4Finals.upgrades) && t4Last.killed === String(t4Finals.killed),
      `S6-T4 finals mismatch: ${JSON.stringify({ t4Last, t4Finals })}`);
    assert(t4Last.earned === t4Finals.stars, `S6-T4 earned stars ${t4Last.earned} != ${t4Finals.stars}`);
    const t4Seq = t4samples.map((s) => s.earned);
    assert(t4Seq.every((v, i) => i === 0 || v >= t4Seq[i - 1]), 'S6-T4 stars did not reveal left-to-right');
    assert(t4TicksAfter > t4TicksBefore, 'S6-T4 result_tick never played during counting');
    assert(t4GoodAfter - t4GoodBefore >= 1, 'S6-T4 good chime never played at star landing');
    console.log('✓ S6-T4 roll-up counts to exact finals, stars in order, tick+chime fired:', {
      finals: t4Finals, midScore: t4Mid.score, tickDelta: t4TicksAfter - t4TicksBefore, goodDelta: t4GoodAfter - t4GoodBefore,
    });

    await client.eval(`window.__jellygo.loadLevel('l1')`);
    await sleep(400);
    await client.eval(`(() => {
      window.__rafQ = [];
      window.__rafOrig = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) => { window.__rafQ.push(cb); return window.__rafQ.length; };
      const s = window.__jellygo.getSim();
      for (const b of s.buildings) { b.owner = 'blue'; b.n = 25; }
      s.units.length = 0;
      window.__jellygo.stepSim(0.2);
    })()`);
    let t4HatsCard = false;
    for (let i = 0; i < 80 && !t4HatsCard; i++) {
      await client.eval(`window.__jellygo.stepSim(1 / 60)`);
      t4HatsCard = (await t4ReadModal()).card;
      if (!t4HatsCard) await sleep(50);
    }
    assert(t4HatsCard, 'S6-T4 hats-stop victory card never appeared');
    await client.eval(`window.__t4hbase = performance.now()`);
    await client.eval(`(() => { const cb = window.__rafQ.shift(); if (cb) cb(window.__t4hbase + 150); })()`);
    await client.eval(`document.querySelector('[data-act="hats"]')?.click()`);
    await sleep(150);
    const t4HatsOpen = await client.eval(`(() => ({
      hats: Boolean(document.querySelector('.jg-hat-card')) || Boolean(document.querySelector('.jg-modal-backdrop')?.textContent?.includes('Choose Hat')),
      tick: window.__jellygo.getAudio().playCounts['result_tick'] ?? 0,
      good: window.__jellygo.getAudio().playCounts['good'] ?? 0,
    }))()`);
    for (const off of [2000, 2600]) {
      await client.eval(`(() => { const cb = window.__rafQ.shift(); if (cb) cb(window.__t4hbase + ${off}); })()`);
    }
    const t4AfterHats = await client.eval(`(() => ({
      tick: window.__jellygo.getAudio().playCounts['result_tick'] ?? 0,
      good: window.__jellygo.getAudio().playCounts['good'] ?? 0,
    }))()`);
    await client.eval(`(() => { const q = window.__rafQ || []; window.__rafQ = []; window.requestAnimationFrame = window.__rafOrig; for (const cb of q) window.__rafOrig(cb); })()`);
    assert(t4HatsOpen.hats, `S6-T4 hats modal did not open during roll-up: ${JSON.stringify(t4HatsOpen)}`);
    assert(t4AfterHats.tick === t4HatsOpen.tick && t4AfterHats.good === t4HatsOpen.good,
      `S6-T4 stale roll-up frames ticked/chimed after hats opened: open=${JSON.stringify(t4HatsOpen)} after=${JSON.stringify(t4AfterHats)}`);
    console.log('✓ S6-T4 opening Hats during roll-up stops ticks and chimes:', t4AfterHats);

    await client.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await client.eval(`window.__jellygo.loadLevel('l1')`);
    await sleep(400);
    await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      for (const b of s.buildings) { b.owner = 'blue'; b.n = 25; }
      s.units.length = 0;
      window.__jellygo.stepSim(0.2);
    })()`);
    const t4FinalsR = await client.eval(`(() => { const sn = window.__jellygo.getSim().getSnapshot(); return { score: sn.score, stars: sn.stars }; })()`);
    let t4ReducedFirst = null;
    for (let i = 0; i < 80; i++) {
      const st = await t4ReadModal();
      if (st.card) { t4ReducedFirst = st; break; }
      await sleep(50);
    }
    assert(t4ReducedFirst && t4ReducedFirst.score === String(t4FinalsR.score) && t4ReducedFirst.earned === t4FinalsR.stars,
      `S6-T4 reduced-motion values not instant: ${JSON.stringify({ t4ReducedFirst, t4FinalsR })}`);
    console.log('✓ S6-T4 reduced-motion shows final values immediately:', { t4ReducedFirst, t4FinalsR });
    await client.send('Emulation.setEmulatedMedia', { features: [] });

    await client.eval(`localStorage.clear()`);
    await client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 2, mobile: false });
    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/?level=l19&fps=1`);
    await sleep(500);
    const t5Burst = () => client.eval(`(() => {
      const r = window.__jellygo.getRenderer();
      const before = r.fxParticlesSpawned;
      r.processEvents([{ type: 'captured', x: 400, y: 300, owner: 'blue' }]);
      return r.fxParticlesSpawned - before;
    })()`);
    const t5Dpr = () => client.eval(`window.__jellygo.getPerfStats().dpr`);
    const t5HiDpr = await t5Dpr();
    const t5HiQ = await client.eval(`window.__jellygo.getSave().state.quality ?? null`);
    const t5HiBurst = await t5Burst();
    await client.eval(`window.__jellygo.resetPerfStats()`);
    await sleep(3000);
    const t5HiFps = await client.eval(`window.__jellygo.getPerfStats()`);
    assert(t5HiDpr === 2 && t5HiQ === 'high' && t5HiBurst === 16, `S6-T5 high baseline wrong: dpr=${t5HiDpr} q=${t5HiQ} burst=${t5HiBurst}`);

    await client.setViewport(852, 393, true);
    await client.eval(`document.querySelector('.jg-pause-btn').click()`);
    await sleep(250);
    await client.screenshot(path.join(SHOT_DIR, 't5-pause-phone.png'));
    const t5PauseCheck = await client.eval(`(() => ({
      hasQuality: Boolean(document.querySelector('[data-q]')),
      hasUnlock: Boolean(document.querySelector('[data-act="toggle-sandbox"]')),
      hasOptionsTab: Boolean(document.querySelector('[data-act="toggle-options"]')),
      drawerOpenBefore: document.querySelector('.jg-options-drawer')?.classList.contains('open') ?? false,
    }))()`);
    assert(!t5PauseCheck.hasQuality && !t5PauseCheck.hasUnlock && t5PauseCheck.hasOptionsTab && !t5PauseCheck.drawerOpenBefore,
      `S6-T5 pause layout wrong: ${JSON.stringify(t5PauseCheck)}`);
    await client.eval(`document.querySelector('[data-act="toggle-options"]').click()`);
    await sleep(150);
    await client.eval(`document.querySelector('[data-act="toggle-sfx"]').click()`);
    await client.eval(`document.querySelector('[data-act="toggle-music"]').click()`);
    await sleep(150);
    const t5AudioOff = await client.eval(`(() => ({
      drawerOpen: document.querySelector('.jg-options-drawer')?.classList.contains('open') ?? false,
      sfx: window.__jellygo.getAudio().sfxEnabled,
      music: window.__jellygo.getAudio().musicEnabled,
    }))()`);
    assert(t5AudioOff.drawerOpen && !t5AudioOff.sfx && !t5AudioOff.music, `S6-T5 options drawer toggle failed: ${JSON.stringify(t5AudioOff)}`);
    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/?level=l19`);
    await sleep(300);
    const t5AudioPersisted = await client.eval(`(() => ({
      sfx: window.__jellygo.getAudio().sfxEnabled,
      music: window.__jellygo.getAudio().musicEnabled,
    }))()`);
    assert(!t5AudioPersisted.sfx && !t5AudioPersisted.music, `S6-T5 audio prefs did not persist across reload: ${JSON.stringify(t5AudioPersisted)}`);
    // Regression check: first-click unmute when both SFX and Music start disabled
    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/`);
    await sleep(250);
    const mutedBootMusic = await client.eval(`window.__jellygo.getAudio()`);
    assert(
      !mutedBootMusic.sfxEnabled && !mutedBootMusic.musicEnabled && !mutedBootMusic.unlocked && mutedBootMusic.ctxState === 'uninitialized',
      `Double-muted title boot state unexpected: ${JSON.stringify(mutedBootMusic)}`,
    );
    const musicBtnPos = await client.eval(`(() => {
      const r = document.querySelector('.jg-title-audio[data-k="music"]').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await realClickAt(musicBtnPos.x, musicBtnPos.y);
    let afterMusicUnmute = await client.eval(`window.__jellygo.getAudio()`);
    for (let i = 0; i < 30 && (!afterMusicUnmute.unlocked || !afterMusicUnmute.musicPlaying); i++) {
      await sleep(50);
      afterMusicUnmute = await client.eval(`window.__jellygo.getAudio()`);
    }
    assert(
      afterMusicUnmute.unlocked && afterMusicUnmute.musicEnabled && afterMusicUnmute.musicPlaying && afterMusicUnmute.ctxState === 'running',
      `Double-muted first-click music unmute failed: ${JSON.stringify(afterMusicUnmute)}`,
    );
    await client.eval(`window.__jellygo.getSave().setAudioPrefs({ sfx: false, music: false })`);
    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/`);
    await sleep(250);
    const sfxBtnPos = await client.eval(`(() => {
      const r = document.querySelector('.jg-title-audio[data-k="sfx"]').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await realClickAt(sfxBtnPos.x, sfxBtnPos.y);
    let afterSfxUnmute = await client.eval(`window.__jellygo.getAudio()`);
    for (let i = 0; i < 20 && (!afterSfxUnmute.unlocked || afterSfxUnmute.ctxState !== 'running'); i++) {
      await sleep(50);
      afterSfxUnmute = await client.eval(`window.__jellygo.getAudio()`);
    }
    assert(
      afterSfxUnmute.unlocked && afterSfxUnmute.sfxEnabled && !afterSfxUnmute.musicEnabled && afterSfxUnmute.ctxState === 'running',
      `Double-muted first-click SFX unmute failed: ${JSON.stringify(afterSfxUnmute)}`,
    );
    await client.eval(`window.__jellygo.getSave().setAudioPrefs({ sfx: true, music: true })`);
    console.log('✓ S6-T5 Flash Pause Options drawer & persistent SFX/Music + double-muted first-click unmute verified (no Quality/UnlockAll)');

    // PR 4 HUD scaling, Info_mc centering/clearance, 10000 upgrade filter, tutorial geometry, and portrait water wings
    await client.setViewport(1280, 720, false);
    await navigateAndWait(`http://127.0.0.1:${PREVIEW_PORT}/?level=l1`);
    await sleep(250);
    const pr4L1 = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const b = s.buildings.find((x) => x.owner === 'blue');
      const r = window.__jellygo.getRenderer();
      const p = r.worldToScreen(b.x, b.y);
      return { x: p.x, y: p.y };
    })()`);
    await realClickAt(pr4L1.x, pr4L1.y);
    await sleep(150);
    const pr4L1Geom = await client.eval(`(() => {
      const radTexts = [...document.querySelectorAll('.jg-radial-btn')].map((b) => b.textContent);
      const upgBtn = document.querySelector('.jg-upgrade-all-btn');
      const upgRect = upgBtn.getBoundingClientRect();
      const allRect = document.querySelector('.jg-all-btn').getBoundingClientRect();
      const stripRect = document.querySelector('.jg-tutorial-strip').getBoundingClientRect();
      return {
        radTexts,
        upgVisible: !upgBtn.classList.contains('hidden') && upgRect.width >= 58,
        upgText: upgBtn.textContent.trim(),
        sameSize: Math.abs(upgRect.width - allRect.width) <= 1 && Math.abs(upgRect.height - allRect.height) <= 1,
        allBottom: allRect.bottom,
        stripTop: stripRect.top,
      };
    })()`);
    assert(
      pr4L1Geom.radTexts.length === 0 &&
        pr4L1Geom.upgVisible &&
        pr4L1Geom.sameSize &&
        !pr4L1Geom.upgText.includes('10000'),
      `PR4 L1 Upgrade All / radial check failed: ${JSON.stringify(pr4L1Geom)}`,
    );
    assert(pr4L1Geom.allBottom <= pr4L1Geom.stripTop + 1, `PR4 L1 ALL overlaps tutorial strip: ${JSON.stringify(pr4L1Geom)}`);

    await client.eval(`window.__jellygo.loadLevel('l9')`);
    await sleep(250);
    for (const [vw, vh, mob] of [[1280, 720, false], [844, 390, true], [390, 844, true]]) {
      await client.setViewport(vw, vh, mob);
      if (vw < vh) await client.eval(`document.querySelector('.jg-pg-dismiss')?.click()`);
      await sleep(120);
      const pr4L9 = await client.eval(`(() => {
        const s = window.__jellygo.getSim();
        const r = window.__jellygo.getRenderer();
        const b8 = s.buildings.find((b) => b.id === 'l9_b8');
        const p8 = r.worldToScreen(b8.x, b8.y);
        return p8;
      })()`);
      await realClickAt(pr4L9.x, pr4L9.y);
      await sleep(150);
      const chk = await client.eval(`(() => {
        const over = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        const skip = document.querySelector('.jg-tutorial-skip').getBoundingClientRect();
        const lvl = document.querySelector('.jg-level-pill').getBoundingClientRect();
        const topR = document.querySelector('.jg-top-right').getBoundingClientRect();
        const s = window.__jellygo.getSim();
        const r = window.__jellygo.getRenderer();
        const b11 = s.buildings.find((b) => b.id === 'l9_b11');
        const p11 = r.worldToScreen(b11.x, b11.y);
        const b11Box = { left: p11.x - 24 * r.worldScale, right: p11.x + 24 * r.worldScale, top: p11.y - 24 * r.worldScale, bottom: p11.y + 24 * r.worldScale };
        const bubble = document.querySelector('.jg-tutorial-bubble').getBoundingClientRect();
        const rads = [...document.querySelectorAll('.jg-radial-btn, .jg-radial-badge')].map((el) => el.getBoundingClientRect());
        return {
          skipLvlOver: over(skip, lvl),
          skipTopROver: over(skip, topR),
          skipB11Over: over(skip, b11Box),
          bubbleLeft: bubble.left,
          bubbleRadOver: rads.reduce((sum, rr) => sum + over(bubble, rr), 0),
        };
      })()`);
      assert(chk.skipLvlOver === 0 && chk.skipTopROver === 0 && chk.skipB11Over === 0, `PR4 L9 Skip overlap at ${vw}x${vh}: ${JSON.stringify(chk)}`);
      assert(chk.bubbleLeft >= 8 && chk.bubbleRadOver === 0, `PR4 L9 Bubble overlap/clip at ${vw}x${vh}: ${JSON.stringify(chk)}`);
    }

    await client.setViewport(2560, 1440, false);
    await client.eval(`window.__jellygo.loadLevel('l16')`);
    await sleep(250);
    const qhd = await client.eval(`(() => {
      const uiScale = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--jg-ui-scale'));
      const pill = document.querySelector('.jg-level-pill').getBoundingClientRect();
      return { uiScale, pillH: pill.height };
    })()`);
    assert(qhd.uiScale >= 1.8 && qhd.pillH >= 58, `PR4 2560x1440 scaling wrong: ${JSON.stringify(qhd)}`);

    await client.setViewport(390, 844, true);
    await sleep(200);
    const port = await client.eval(`(() => ({
      barH: document.querySelector('.jg-bottom-bar').getBoundingClientRect().height,
      margins: window.__jellygo.getRenderer().getMarginDebug(),
    }))()`);
    assert(port.barH >= 20 && port.margins.top && port.margins.bottom && !port.margins.left, `PR4 390x844 portrait wrong: ${JSON.stringify(port)}`);
    console.log('✓ PR4 HUD scale, Info_mc/bubble/skip clearance & portrait water wings verified');

    let t6Caches = [];
    for (let i = 0; i < 20; i++) {
      t6Caches = await client.eval(`caches ? caches.keys() : []`).catch(() => []);
      if (t6Caches.some((n) => /^jellygo-[0-9a-f]{8}$/.test(n))) break;
      await sleep(250);
    }
    assert(t6Caches.some((n) => /^jellygo-[0-9a-f]{8}$/.test(n)), `S6-T6 no stamped SW cache present: ${JSON.stringify(t6Caches)}`);
    console.log('✓ S6-T6 stamped service-worker cache present:', t6Caches);

    assert(errors.length === 0, `Browser errors detected: ${errors.join(' | ')}`);
    assert(failedUrls.length === 0, `404/Failed asset requests: ${failedUrls.join(' | ')}`);
    console.log('ALL CHECKS PASSED WITH 0 CONSOLE ERRORS AND 0 FAILED REQUESTS.');
  } finally {
    if (client) client.close();
    if (chrome?.pid) { try { process.kill(-chrome.pid, 'SIGKILL'); } catch {} }
    try { process.kill(-preview.pid, 'SIGKILL'); } catch {}
    await sleep(300);
    await fs.rm(chromeProfile, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
