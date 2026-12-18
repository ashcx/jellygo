#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertGpuRenderer, spawnGpuChrome } from '../../../../scripts/chrome_gpu.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../..');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function statePath(runId) {
  return `/tmp/jellygo-verify-${runId}.json`;
}

function defaultEvidenceDir(runId) {
  return `/tmp/jellygo-verify-evidence/${runId}`;
}

async function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(150);
  }
  throw new Error(`HTTP server not reachable within ${timeoutMs}ms: ${url}`);
}

async function waitForCdpTarget(cdpPort, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {
      // retry
    }
    await sleep(150);
  }
  throw new Error(`CDP target not ready on port ${cdpPort} within ${timeoutMs}ms`);
}

function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    ws.onopen = () => {
      const send = (method, params = {}) =>
        new Promise((res, rej) => {
          const id = nextId++;
          pending.set(id, { res, rej });
          ws.send(JSON.stringify({ id, method, params }));
        });
      const evalExpr = async (expression) => {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) {
          throw new Error(`Page eval failed: ${JSON.stringify(r.exceptionDetails)}`);
        }
        return r.result?.value;
      };
      resolve({ ws, send, eval: evalExpr });
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.rej(new Error(msg.error.message));
        else p.res(msg.result);
      }
    };
    ws.onerror = reject;
  });
}

function pidAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopPid(pid) {
  if (!pidAlive(pid)) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return;
  }
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && pidAlive(pid)) {
    await sleep(100);
  }
  if (pidAlive(pid)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ignore
    }
    await sleep(150);
  }
}

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(a);
    }
  }
  return { command: positionals[0] || 'help', args: positionals.slice(1), flags };
}

function loadRun(flags) {
  const runId = String(flags['run-id'] || 'default');
  const sp = statePath(runId);
  if (!fs.existsSync(sp)) {
    throw new Error(`No active run found for --run-id=${runId}. Run 'launch --run-id ${runId}' first.`);
  }
  return JSON.parse(fs.readFileSync(sp, 'utf8'));
}

async function cmdLaunch(flags) {
  const distDir = path.join(REPO_ROOT, 'dist');
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(`Built dist/index.html missing in ${REPO_ROOT}. Run 'npm run build' first.`);
  }
  const runId = String(flags['run-id'] || `run-${Date.now()}`);
  const sp = statePath(runId);
  if (fs.existsSync(sp)) {
    throw new Error(`Run '${runId}' already exists at ${sp}. Run 'cleanup --run-id ${runId}' first or pick another --run-id.`);
  }

  const port = flags.port ? Number(flags.port) : await pickFreePort();
  const cdpPort = flags['cdp-port'] ? Number(flags['cdp-port']) : await pickFreePort();
  const width = Number(flags.width || 1280);
  const height = Number(flags.height || 720);
  const mobile = Boolean(flags.mobile);
  const userDataDir = `/tmp/jellygo-verify-profile-${runId}`;
  const evidenceDir = path.resolve(String(flags['evidence-dir'] || defaultEvidenceDir(runId)));
  fs.rmSync(userDataDir, { recursive: true, force: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(evidenceDir, { recursive: true });

  const viteBin = path.join(REPO_ROOT, 'node_modules/.bin/vite');
  const vite = spawn(viteBin, ['preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: REPO_ROOT,
    detached: true,
    stdio: 'ignore',
  });
  vite.unref();

  const chrome = await spawnGpuChrome(
    'google-chrome',
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu-sandbox',
      '--enable-webgl',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      `--window-size=${width},${height}`,
      'about:blank',
    ],
    {
      cwd: REPO_ROOT,
      detached: true,
      stdio: 'ignore',
      persistentDisplay: true,
    },
  );
  chrome.unref();

  const baseUrl = `http://127.0.0.1:${port}/`;
  try {
    await waitForHttp(baseUrl);
    const wsUrl = await waitForCdpTarget(cdpPort);
    const client = await connectCdp(wsUrl);
    let glRenderer = null;
    try {
      await client.send('Page.enable');
      await client.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: mobile ? 2 : 1,
        mobile,
      });
      await client.send('Page.navigate', { url: baseUrl });
      const deadline = Date.now() + 15000;
      let ready = false;
      while (Date.now() < deadline) {
        ready = await client.eval('Boolean(window.__jellygo && document.readyState === "complete" && !document.getElementById("jg-boot-loading"))').catch(() => false);
        if (ready) break;
        await sleep(150);
      }
      if (!ready) throw new Error('App did not initialize window.__jellygo after launch');
      glRenderer = assertGpuRenderer(
        await client.eval('window.__jellygo.getPerfStats().glRenderer'),
        'control-jellygo WebGL renderer',
      );
    } finally {
      client.ws.close();
    }

    const state = {
      runId,
      port,
      cdpPort,
      baseUrl,
      wsUrl,
      previewPid: vite.pid,
      chromePid: chrome.pid,
      xvfbPid: chrome.gpuDisplay?.pid ?? null,
      display: chrome.gpuDisplay?.display ?? null,
      glRenderer,
      userDataDir,
      evidenceDir,
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(sp, JSON.stringify(state, null, 2));
    console.log(JSON.stringify(state, null, 2));
  } catch (err) {
    await stopPid(chrome.pid);
    await stopPid(chrome.gpuDisplay?.pid);
    await stopPid(vite.pid);
    fs.rmSync(userDataDir, { recursive: true, force: true });
    throw err;
  }
}

async function cmdDoctor(flags) {
  const run = loadRun(flags);
  const report = {
    runId: run.runId,
    previewAlive: pidAlive(run.previewPid),
    chromeAlive: pidAlive(run.chromePid),
    xvfbAlive: pidAlive(run.xvfbPid),
    glRenderer: run.glRenderer ?? null,
    httpOk: false,
    cdpOk: false,
    appReady: false,
    flow: null,
  };
  const res = await fetch(run.baseUrl).catch(() => null);
  report.httpOk = Boolean(res && res.ok);
  const wsUrl = await waitForCdpTarget(run.cdpPort, 4000).catch(() => null);
  report.cdpOk = Boolean(wsUrl);
  if (wsUrl) {
    const client = await connectCdp(wsUrl);
    try {
      const info = await client.eval(`(() => ({
        ready: document.readyState,
        hasApp: Boolean(window.__jellygo),
        flow: window.__jellygo?.getFlowState?.() ?? null,
        url: location.href,
      }))()`);
      report.appReady = info.ready === 'complete' && info.hasApp;
      report.flow = info.flow;
      report.url = info.url;
    } finally {
      client.ws.close();
    }
  }
  console.log(JSON.stringify(report, null, 2));
  if (!report.previewAlive || !report.chromeAlive || !report.httpOk || !report.cdpOk || !report.appReady) {
    process.exitCode = 1;
  }
}

async function withClient(flags, fn) {
  const run = loadRun(flags);
  const wsUrl = await waitForCdpTarget(run.cdpPort, 6000);
  const client = await connectCdp(wsUrl);
  try {
    return await fn(run, client);
  } finally {
    client.ws.close();
  }
}

const KEY_DEFS = {
  Escape: { code: 'Escape', keyCode: 27 },
  Enter: { code: 'Enter', keyCode: 13 },
  Space: { key: ' ', code: 'Space', keyCode: 32 },
  ' ': { key: ' ', code: 'Space', keyCode: 32 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  r: { code: 'KeyR', keyCode: 82 },
  p: { code: 'KeyP', keyCode: 80 },
  u: { code: 'KeyU', keyCode: 85 },
  f: { code: 'KeyF', keyCode: 70 },
};

async function cmdPress(keyName, flags) {
  if (!keyName) throw new Error('Usage: press --run-id <id> <key>');
  await withClient(flags, async (_run, client) => {
    const def = KEY_DEFS[keyName] || {
      key: keyName,
      code: keyName.length === 1 ? `Key${keyName.toUpperCase()}` : keyName,
      keyCode: keyName.toUpperCase().charCodeAt(0),
    };
    const key = def.key ?? keyName;
    await client.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      code: def.code,
      windowsVirtualKeyCode: def.keyCode,
    });
    await client.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code: def.code,
      windowsVirtualKeyCode: def.keyCode,
    });
    console.log(JSON.stringify({ pressed: keyName, code: def.code }));
  });
}

async function cmdViewport(flags) {
  const width = Number(flags.width || 1280);
  const height = Number(flags.height || 720);
  const mobile = Boolean(flags.mobile);
  await withClient(flags, async (_run, client) => {
    await client.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: mobile ? 2 : 1,
      mobile,
    });
    await client.eval("window.dispatchEvent(new Event('resize'));");
    await sleep(150);
    const dims = await client.eval('({ innerWidth: window.innerWidth, innerHeight: window.innerHeight })');
    console.log(JSON.stringify({ viewport: { width, height, mobile }, ...dims }));
  });
}

async function cmdNavigate(flags) {
  await withClient(flags, async (run, client) => {
    const target = flags.url
      ? String(flags.url)
      : new URL(String(flags.path || '/'), run.baseUrl).toString();
    await client.send('Page.enable');
    const currentHref = await client.eval('location.href').catch(() => '');
    await client.eval('window.__jg_pre_nav = 1').catch(() => {});
    if (currentHref === target) {
      await client.send('Page.reload', { ignoreCache: true });
    } else {
      await client.send('Page.navigate', { url: target });
    }
    const deadline = Date.now() + 15000;
    let info = null;
    while (Date.now() < deadline) {
      info = await client
        .eval('({ complete: document.readyState === "complete", hasApp: Boolean(!window.__jg_pre_nav && window.__jellygo && !document.getElementById("jg-boot-loading")), href: location.href })')
        .catch(() => null);
      if (info?.complete && info?.hasApp) break;
      await sleep(150);
    }
    if (!info?.hasApp) throw new Error(`Navigation did not boot JellyGo at ${target}`);
    console.log(JSON.stringify(info));
  });
}

async function cmdClick(selector, flags) {
  if (!selector) throw new Error('Usage: click --run-id <id> "<selector>"');
  await withClient(flags, async (_run, client) => {
    const res = await client.eval(`(() => {
      const els = [...document.querySelectorAll(${JSON.stringify(selector)})];
      const vis = els.filter((el) => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' && (r.width > 0 || r.height > 0);
      });
      const el = vis[0] || els[0];
      if (!el) return { found: false, count: 0 };
      const rect = el.getBoundingClientRect();
      const disabled = Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true';
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.click();
      return {
        found: true,
        count: els.length,
        tag: el.tagName.toLowerCase(),
        disabled,
        label: el.getAttribute('aria-label') || el.textContent?.trim() || '',
        rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
      };
    })()`);
    if (!res.found) throw new Error(`Element not found for selector: ${selector}`);
    console.log(JSON.stringify(res));
  });
}

async function cmdClickRole(role, name, flags) {
  if (!role || !name) throw new Error('Usage: click-role --run-id <id> <role> <name>');
  await withClient(flags, async (_run, client) => {
    const res = await client.eval(`(() => {
      const wantRole = ${JSON.stringify(role.toLowerCase())};
      const wantName = ${JSON.stringify(name)};
      const roleFor = (el) => {
        const explicit = el.getAttribute('role');
        if (explicit) return explicit.toLowerCase();
        if (el.tagName === 'BUTTON') return 'button';
        if (el.tagName === 'A' && el.hasAttribute('href')) return 'link';
        return '';
      };
      const candidates = [...document.querySelectorAll('button, a, [role]')];
      const match = candidates.find((el) => {
        if (roleFor(el) !== wantRole) return false;
        const s = getComputedStyle(el);
        if (s.display === 'none' || s.visibility === 'hidden') return false;
        const text = (el.getAttribute('aria-label') || el.textContent || '').trim();
        return text.includes(wantName);
      });
      if (!match) return { found: false };
      match.scrollIntoView({ block: 'center', inline: 'center' });
      match.click();
      return {
        found: true,
        role: wantRole,
        label: (match.getAttribute('aria-label') || match.textContent || '').trim(),
        disabled: Boolean(match.disabled),
      };
    })()`);
    if (!res.found) throw new Error(`No visible element with role='${role}' and name~='${name}'`);
    console.log(JSON.stringify(res));
  });
}

async function cmdEval(expr, flags) {
  if (!expr) throw new Error('Usage: eval --run-id <id> "<js>" [--wait-until "<boolJs>"] [--timeout 6000]');
  await withClient(flags, async (_run, client) => {
    if (flags['wait-until']) {
      const deadline = Date.now() + Number(flags.timeout || 6000);
      let ok = false;
      while (Date.now() < deadline) {
        ok = Boolean(await client.eval(String(flags['wait-until'])));
        if (ok) break;
        await sleep(120);
      }
      if (!ok) throw new Error(`Timed out waiting for --wait-until: ${flags['wait-until']}`);
    }
    const val = await client.eval(expr);
    console.log(JSON.stringify(val, null, 2));
  });
}

async function cmdAria(flags) {
  await withClient(flags, async (run, client) => {
    const snap = await client.eval(`(() => {
      const roleOf = (el) => el.getAttribute('role') || (el.tagName === 'BUTTON' ? 'button' : el.tagName === 'A' ? 'link' : el.tagName === 'IMG' ? 'img' : el.tagName.toLowerCase());
      const items = [...document.querySelectorAll('button, a, [role], h1, h2, h3, img, .jg-tut-photo, .jg-tutorial-text, .jg-tutorial-bubble, .jg-tutorial-good')]
        .map((el) => {
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          if (cs.display === 'none' || cs.visibility === 'hidden' || (r.width === 0 && r.height === 0)) return null;
          return {
            role: roleOf(el),
            cls: typeof el.className === 'string' ? el.className : '',
            name: (el.getAttribute('aria-label') || el.getAttribute('alt') || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 120),
            disabled: Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true',
            rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
          };
        })
        .filter(Boolean);
      return {
        url: location.href,
        viewport: { w: window.innerWidth, h: window.innerHeight },
        flow: window.__jellygo?.getFlowState?.() ?? null,
        itemCount: items.length,
        items,
      };
    })()`);
    const outFile = path.isAbsolute(String(flags.out || ''))
      ? String(flags.out)
      : path.join(run.evidenceDir, String(flags.out || 'aria.json'));
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(snap, null, 2));
    console.log(JSON.stringify({ file: outFile, itemCount: snap.itemCount, flow: snap.flow, viewport: snap.viewport }));
  });
}

async function cmdScreenshot(flags) {
  await withClient(flags, async (run, client) => {
    const outFile = path.isAbsolute(String(flags.out || ''))
      ? String(flags.out)
      : path.join(run.evidenceDir, String(flags.out || `shot-${Date.now()}.png`));
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    const { data } = await client.send('Page.captureScreenshot', { format: 'png' });
    const buf = Buffer.from(data, 'base64');
    fs.writeFileSync(outFile, buf);
    console.log(JSON.stringify({ file: outFile, bytes: buf.length }));
  });
}

async function cmdCleanup(flags) {
  const runId = String(flags['run-id'] || 'default');
  const sp = statePath(runId);
  if (!fs.existsSync(sp)) {
    console.log(JSON.stringify({ runId, cleaned: false, reason: 'no state file' }));
    return;
  }
  const run = JSON.parse(fs.readFileSync(sp, 'utf8'));
  await stopPid(run.chromePid);
  await stopPid(run.xvfbPid);
  await stopPid(run.previewPid);
  if (run.userDataDir) fs.rmSync(run.userDataDir, { recursive: true, force: true });
  fs.rmSync(sp, { force: true });
  console.log(
    JSON.stringify({
      runId: run.runId,
      cleaned: true,
      chromeDead: !pidAlive(run.chromePid),
      xvfbDead: !pidAlive(run.xvfbPid),
      previewDead: !pidAlive(run.previewPid),
      evidencePreservedAt: run.evidenceDir,
    }),
  );
}

const { command, args, flags } = parseArgs(process.argv.slice(2));
try {
  switch (command) {
    case 'launch':
      await cmdLaunch(flags);
      break;
    case 'doctor':
      await cmdDoctor(flags);
      break;
    case 'viewport':
      await cmdViewport(flags);
      break;
    case 'navigate':
      await cmdNavigate(flags);
      break;
    case 'click':
      await cmdClick(args[0], flags);
      break;
    case 'click-role':
      await cmdClickRole(args[0], args[1], flags);
      break;
    case 'press':
      await cmdPress(args[0], flags);
      break;
    case 'eval':
      await cmdEval(args[0], flags);
      break;
    case 'aria':
      await cmdAria(flags);
      break;
    case 'screenshot':
      await cmdScreenshot(flags);
      break;
    case 'cleanup':
      await cmdCleanup(flags);
      break;
    default:
      console.error(
        'Commands: launch | doctor | viewport | navigate | click | click-role | press | eval | aria | screenshot | cleanup',
      );
      process.exitCode = command === 'help' ? 0 : 1;
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
