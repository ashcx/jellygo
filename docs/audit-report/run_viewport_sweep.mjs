import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../..');
const SHOT_DIR = path.join(__dirname, 'screenshots', 'vp');
const TELEMETRY_PATH = path.join(__dirname, 'viewport_telemetry.json');

const PREVIEW_PORT = 4201;
const CDP_PORT = 9233;
const CHROME_PROFILE = '/tmp/jg_chrome_viewport';

const VIEWPORTS = [
  { name: 'desktop_1280x720', width: 1280, height: 720, mobile: false, deviceScaleFactor: 1 },
  { name: 'fhd_1920x1080', width: 1920, height: 1080, mobile: false, deviceScaleFactor: 1 },
  { name: 'qhd_2560x1440', width: 2560, height: 1440, mobile: false, deviceScaleFactor: 1 },
  { name: 'ultrawide_2560x1080', width: 2560, height: 1080, mobile: false, deviceScaleFactor: 1 },
  { name: 'ultrashort_1600x500', width: 1600, height: 500, mobile: false, deviceScaleFactor: 1 },
  { name: 'flash43_800x600', width: 800, height: 600, mobile: false, deviceScaleFactor: 1 },
  { name: 'narrow_desktop_700x900', width: 700, height: 900, mobile: false, deviceScaleFactor: 1 },
  { name: 'square_900x900', width: 900, height: 900, mobile: false, deviceScaleFactor: 1 },
  { name: 'phone_land_844x390', width: 844, height: 390, mobile: true, deviceScaleFactor: 2 },
  { name: 'phone_port_390x844', width: 390, height: 844, mobile: true, deviceScaleFactor: 2 },
];

const SHOTS_TITLE = new Set([
  'ultrawide_2560x1080',
  'ultrashort_1600x500',
  'narrow_desktop_700x900',
  'phone_land_844x390',
  'phone_port_390x844',
  'qhd_2560x1440',
  'flash43_800x600',
]);
const SHOTS_STORY = new Set([
  'ultrawide_2560x1080',
  'ultrashort_1600x500',
  'narrow_desktop_700x900',
  'phone_land_844x390',
  'phone_port_390x844',
]);
const SHOTS_LEVELS = new Set([
  'fhd_1920x1080',
  'ultrashort_1600x500',
  'narrow_desktop_700x900',
  'phone_land_844x390',
  'phone_port_390x844',
]);
const SHOTS_L1 = new Set([
  'qhd_2560x1440',
  'ultrawide_2560x1080',
  'ultrashort_1600x500',
  'phone_land_844x390',
  'phone_port_390x844',
]);
const SHOTS_L9 = new Set([
  'desktop_1280x720',
  'qhd_2560x1440',
  'ultrashort_1600x500',
  'narrow_desktop_700x900',
  'phone_land_844x390',
  'phone_port_390x844',
]);
const SHOTS_PAUSE = new Set([
  'desktop_1280x720',
  'qhd_2560x1440',
  'ultrashort_1600x500',
  'phone_land_844x390',
  'phone_port_390x844',
]);
const SHOTS_VICTORY_HATS = new Set([
  'ultrashort_1600x500',
  'phone_land_844x390',
  'qhd_2560x1440',
  'phone_port_390x844',
]);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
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

  async setViewport(vp) {
    await this.send('Emulation.setDeviceMetricsOverride', {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: vp.deviceScaleFactor,
      mobile: vp.mobile,
    });
    await this.send('Emulation.setTouchEmulationEnabled', {
      enabled: vp.mobile,
      maxTouchPoints: vp.mobile ? 5 : 1,
    });
    await this.eval('window.dispatchEvent(new Event("resize"))');
    await sleep(220);
  }

  async screenshot(filePath) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, Buffer.from(data, 'base64'));
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

const BOOT_PROBE_SCRIPT = `
(() => {
  const captureBoot = () => {
    const el = document.getElementById('jg-boot-loading');
    if (!el || window.__jgBootMeasure) return;
    const rect = (node) => {
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return {
        left: Number(r.left.toFixed(2)),
        top: Number(r.top.toFixed(2)),
        right: Number(r.right.toFixed(2)),
        bottom: Number(r.bottom.toFixed(2)),
        width: Number(r.width.toFixed(2)),
        height: Number(r.height.toFixed(2)),
      };
    };
    const title = el.querySelector('.jg-boot-title');
    const track = el.querySelector('.jg-boot-track');
    const pct = el.querySelector('#jg-boot-pct');
    const csEl = getComputedStyle(el);
    const csTitle = title ? getComputedStyle(title) : null;
    const csPct = pct ? getComputedStyle(pct) : null;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cRect = rect(el);
    const tRect = rect(title);
    const trRect = rect(track);
    const pRect = rect(pct);
    const allRects = [tRect, trRect, pRect].filter(Boolean);
    const overflowsX = allRects.some((r) => r.left < 0 || r.right > vw);
    const overflowsY = allRects.some((r) => r.top < 0 || r.bottom > vh);
    window.__jgBootMeasure = {
      vw,
      vh,
      display: csEl.display,
      gap: csEl.gap,
      containerRect: cRect,
      titleRect: tRect,
      trackRect: trRect,
      pctRect: pRect,
      titleFontSize: csTitle?.fontSize ?? null,
      titleFontFamily: csTitle?.fontFamily ?? null,
      pctFontSize: csPct?.fontSize ?? null,
      overflowsX,
      overflowsY,
      fitsViewport: !overflowsX && !overflowsY,
    };
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', captureBoot, { once: true });
  } else {
    captureBoot();
  }
})();
`;

const BROWSER_HELPERS = `
(() => {
  if (window.__jgSweepHelpers) return;
  const round2 = (n) => Number((Number(n) || 0).toFixed(2));
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      left: round2(r.left),
      top: round2(r.top),
      right: round2(r.right),
      bottom: round2(r.bottom),
      width: round2(r.width),
      height: round2(r.height),
      cx: round2(r.left + r.width / 2),
      cy: round2(r.top + r.height / 2),
    };
  };
  const isVisible = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0.5 && r.height > 0.5;
  };
  const intersect = (a, b) => {
    if (!a || !b) return { overlaps: false, width: 0, height: 0, area: 0 };
    const left = Math.max(a.left, b.left);
    const top = Math.max(a.top, b.top);
    const right = Math.min(a.right, b.right);
    const bottom = Math.min(a.bottom, b.bottom);
    const width = Math.max(0, right - left);
    const height = Math.max(0, bottom - top);
    const area = width * height;
    return {
      overlaps: area > 0.5,
      width: round2(width),
      height: round2(height),
      area: round2(area),
      left: round2(left),
      top: round2(top),
      right: round2(right),
      bottom: round2(bottom),
    };
  };
  const circleIntersectsRect = (cx, cy, r, box) => {
    if (!box) return false;
    const closestX = Math.max(box.left, Math.min(cx, box.right));
    const closestY = Math.max(box.top, Math.min(cy, box.bottom));
    const dx = cx - closestX;
    const dy = cy - closestY;
    return dx * dx + dy * dy < r * r;
  };
  const distinctRowCount = (rects, tol = 6) => {
    const tops = [];
    for (const r of rects) {
      if (!r) continue;
      if (!tops.some((t) => Math.abs(t - r.top) <= tol)) tops.push(r.top);
    }
    return tops.length;
  };
  const gridRowDistribution = (cards, tol = 6) => {
    const rows = [];
    for (const c of cards) {
      const r = rect(c);
      let row = rows.find((rw) => Math.abs(rw.top - r.top) <= tol);
      if (!row) {
        row = { top: r.top, count: 0 };
        rows.push(row);
      }
      row.count += 1;
    }
    rows.sort((a, b) => a.top - b.top);
    return rows.map((rw) => rw.count);
  };
  window.__jgSweepHelpers = {
    round2,
    rect,
    isVisible,
    intersect,
    circleIntersectsRect,
    distinctRowCount,
    gridRowDistribution,
  };
})();
`;

async function main() {
  await fs.mkdir(SHOT_DIR, { recursive: true });

  const preview = spawn(
    path.join(ROOT, 'node_modules/.bin/vite'),
    ['preview', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort'],
    {
      cwd: ROOT,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  preview.stderr.on('data', (d) => {
    const s = String(d).trim();
    if (s) console.error('[vite stderr]', s);
  });

  await fs.rm(CHROME_PROFILE, { recursive: true, force: true }).catch(() => {});

  let chrome;
  let client;
  const errors = [];
  const failedUrls = [];

  try {
    await waitForHttp(`http://127.0.0.1:${PREVIEW_PORT}/`);
    chrome = spawn(
      '/usr/bin/google-chrome',
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${CHROME_PROFILE}`,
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

    async function refetchTarget() {
      const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      pageTarget = targets.find((t) => t.type === 'page' && t.url.includes(`:${PREVIEW_PORT}`)) || pageTarget;
    }

    let currentViewportTag = 'boot';
    async function attachClient() {
      client = new CDPClient(pageTarget.webSocketDebuggerUrl);
      await client.connect();
      await client.send('Page.enable');
      await client.send('Runtime.enable');
      await client.send('Network.enable');
      await client.send('Page.addScriptToEvaluateOnNewDocument', { source: BOOT_PROBE_SCRIPT });
      client.on('Runtime.exceptionThrown', (p) => {
        errors.push(`[${currentViewportTag}] Exception: ${p.exceptionDetails?.text || JSON.stringify(p)}`);
      });
      client.on('Runtime.consoleAPICalled', (p) => {
        if (p.type === 'error') {
          errors.push(`[${currentViewportTag}] Console error: ${p.args.map((a) => a.value ?? a.description).join(' ')}`);
        }
      });
      client.on('Network.responseReceived', (p) => {
        if (p.response.status >= 400) {
          failedUrls.push(`[${currentViewportTag}] ${p.response.status} ${p.response.url}`);
        }
      });
      await client.eval('document.readyState');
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

    async function pollBooted() {
      let failures = 0;
      for (let i = 0; i < 60; i++) {
        let ready = false;
        try {
          ready = await client.eval(
            'Boolean(window.__jellygo && window.__jellygo.getSim() && window.__jellygo.getFlowState().screen)',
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
            } catch {
              // retry
            }
          }
        }
        if (ready) return true;
        await sleep(200);
      }
      return false;
    }

    async function waitFrames(count = 2) {
      await client.eval(
        `new Promise((resolve) => {
          let n = ${count};
          const step = () => (--n <= 0 ? resolve(true) : requestAnimationFrame(step));
          requestAnimationFrame(step);
        })`,
      );
    }

    async function waitForSelector(selector, timeoutMs = 5000) {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        const ok = await client.eval(
          `(() => {
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el || el.classList.contains('hidden')) return false;
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden') return false;
            const r = el.getBoundingClientRect();
            return r.width > 0.5 && r.height > 0.5;
          })()`,
        );
        if (ok) return true;
        await sleep(100);
      }
      return false;
    }

    assert(await pollBooted(), 'Initial __jellygo boot failed');

    const telemetry = {
      generatedAt: new Date().toISOString(),
      previewUrl: `http://127.0.0.1:${PREVIEW_PORT}/`,
      viewports: {},
      errors: [],
      failedUrls: [],
    };

    for (const vp of VIEWPORTS) {
      currentViewportTag = vp.name;
      console.log(`\n=== Testing viewport: ${vp.name} (${vp.width}x${vp.height}, mobile=${vp.mobile}, dpr=${vp.deviceScaleFactor}) ===`);

      await client.setViewport(vp);
      await client.eval('localStorage.clear()');
      await client.send('Page.reload', { ignoreCache: true });
      assert(await pollBooted(), `Reload boot failed at ${vp.name}`);
      await client.setViewport(vp);
      await waitFrames(3);
      await client.eval(BROWSER_HELPERS);

      const meta = await client.eval(`(() => ({
        name: ${JSON.stringify(vp.name)},
        width: ${vp.width},
        height: ${vp.height},
        mobile: ${vp.mobile},
        deviceScaleFactor: ${vp.deviceScaleFactor},
        actualInnerWidth: window.innerWidth,
        actualInnerHeight: window.innerHeight,
        actualDpr: window.devicePixelRatio,
        aspectRatio: Number((window.innerWidth / window.innerHeight).toFixed(4)),
      }))()`);
      assert(
        meta.actualInnerWidth === vp.width && meta.actualInnerHeight === vp.height,
        `Viewport mismatch for ${vp.name}: got ${meta.actualInnerWidth}x${meta.actualInnerHeight}`,
      );

      // 1. Boot screen telemetry
      const bootScreen = await client.eval(`window.__jgBootMeasure ?? null`);

      // 2. Portrait guard telemetry + screenshot if active
      const portraitBefore = await client.eval(`(() => {
        const H = window.__jgSweepHelpers;
        const pg = document.querySelector('.jg-portrait-guard');
        const card = pg?.querySelector('.jg-pg-card');
        const dismiss = pg?.querySelector('.jg-pg-dismiss');
        const visible = H.isVisible(pg);
        return {
          visibleBeforeDismiss: visible,
          dismissedClass: pg?.classList.contains('dismissed') ?? false,
          cardRect: visible ? H.rect(card) : null,
          dismissRect: visible ? H.rect(dismiss) : null,
          h2Rect: visible ? H.rect(pg?.querySelector('h2')) : null,
          pRect: visible ? H.rect(pg?.querySelector('p')) : null,
          iconRect: visible ? H.rect(pg?.querySelector('.jg-pg-icon')) : null,
          dismissFontSize: visible && dismiss ? getComputedStyle(dismiss).fontSize : null,
        };
      })()`);

      let portraitGuardResult = { ...portraitBefore, visibleAfterDismiss: null };
      if (portraitBefore.visibleBeforeDismiss) {
        const pgShot = path.join(SHOT_DIR, `vp_${vp.name}_portrait_guard.png`);
        await client.screenshot(pgShot);
        await client.eval(`document.querySelector('.jg-pg-dismiss')?.click()`);
        await sleep(180);
        const visibleAfterDismiss = await client.eval(
          `window.__jgSweepHelpers.isVisible(document.querySelector('.jg-portrait-guard'))`,
        );
        assert(!visibleAfterDismiss, `Portrait guard stayed visible after dismiss on ${vp.name}`);
        portraitGuardResult.visibleAfterDismiss = visibleAfterDismiss;
      }

      // 3. Title screen telemetry + screenshot
      assert(await waitForSelector('.jg-title-screen', 3000), `Title screen not visible on ${vp.name}`);
      await waitFrames(2);
      const titleScreen = await client.eval(`(() => {
        const H = window.__jgSweepHelpers;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const screen = document.querySelector('.jg-title-screen');
        const frame = document.querySelector('.jg-title-frame');
        const hats = document.querySelector('.jg-title-hats-btn');
        const play = document.querySelector('.jg-title-play');
        const credits = document.querySelector('.jg-title-credits-btn');
        const sfx = document.querySelector('.jg-title-audio[data-k="sfx"]');
        const music = document.querySelector('.jg-title-audio[data-k="music"]');
        const sRect = H.rect(screen);
        const fRect = H.rect(frame);
        const hRect = H.rect(hats);
        const pRect = H.rect(play);
        const cRect = H.rect(credits);
        const sfxRect = H.rect(sfx);
        const musicRect = H.rect(music);
        const insideFrame = Boolean(
          hRect && fRect &&
          hRect.left >= fRect.left - 0.5 &&
          hRect.right <= fRect.right + 0.5 &&
          hRect.top >= fRect.top - 0.5 &&
          hRect.bottom <= fRect.bottom + 0.5
        );
        return {
          screenRect: sRect,
          frameRect: fRect,
          frameAspectRatio: fRect ? H.round2(fRect.width / fRect.height) : null,
          expectedArtAspectRatio: H.round2(937 / 684),
          letterboxMargins: fRect ? {
            left: fRect.left,
            right: H.round2(vw - fRect.right),
            top: fRect.top,
            bottom: H.round2(vh - fRect.bottom),
          } : null,
          hatsBtn: {
            rect: hRect,
            fontSize: hats ? getComputedStyle(hats).fontSize : null,
            insideTitleFrame: insideFrame,
            insideViewport: Boolean(hRect && hRect.left >= 0 && hRect.top >= 0 && hRect.right <= vw && hRect.bottom <= vh),
            offsetRightFromFrame: hRect && fRect ? H.round2(fRect.right - hRect.right) : null,
            offsetTopFromFrame: hRect && fRect ? H.round2(hRect.top - fRect.top) : null,
          },
          audioBtns: {
            sfx: sfxRect ? {
              rect: sfxRect,
              below44pxMinTarget: sfxRect.width < 44 || sfxRect.height < 44,
              areaPx: H.round2(sfxRect.width * sfxRect.height),
            } : null,
            music: musicRect ? {
              rect: musicRect,
              below44pxMinTarget: musicRect.width < 44 || musicRect.height < 44,
              areaPx: H.round2(musicRect.width * musicRect.height),
            } : null,
            gapPx: sfxRect && musicRect ? H.round2(musicRect.left - sfxRect.right) : null,
          },
          playBtn: { rect: pRect },
          creditsBtn: { rect: cRect },
        };
      })()`);
      if (SHOTS_TITLE.has(vp.name)) {
        await client.screenshot(path.join(SHOT_DIR, `vp_${vp.name}_title.png`));
      }

      // 4. Story cards (card 0 via clicking START on fresh save, then card 1 after advancing)
      // Preload & decode story images so CSS background-image paints synchronously without flash/delay,
      // and hold the 2600ms auto-advance timer so slow software screenshots never skip past card 0 or card 1.
      await client.eval(`Promise.all(['./assets/story/story-before-1.png', './assets/story/story-before.png'].map((src) => new Promise((res) => {
        const im = new Image();
        im.onload = () => (im.decode ? im.decode().then(res, res) : res());
        im.onerror = res;
        im.src = src;
      })))`);
      await client.eval(`(() => {
        window.__origSetTimeout = window.setTimeout.bind(window);
        window.__heldStoryTimers = [];
        window.setTimeout = (fn, ms, ...args) => {
          if (ms === 2600) {
            window.__heldStoryTimers.push(() => fn(...args));
            return 900000 + window.__heldStoryTimers.length;
          }
          return window.__origSetTimeout(fn, ms, ...args);
        };
      })()`);
      await client.eval(`document.querySelector('.jg-title-play').click()`);
      let card0Ready = false;
      for (let i = 0; i < 80 && !card0Ready; i++) {
        card0Ready = await client.eval(
          `(() => {
            const scr = document.querySelector('.jg-story-screen');
            const card = document.querySelector('.jg-story-card');
            return Boolean(
              scr && !scr.classList.contains('hidden') &&
              card && !card.classList.contains('hidden') &&
              card.style.backgroundImage.includes('story-before-1.png')
            );
          })()`,
        );
        if (!card0Ready) await sleep(100);
      }
      assert(card0Ready, `Story card 0 never appeared on ${vp.name}`);
      await waitFrames(3);
      const storyCard0 = await client.eval(`(() => {
        const H = window.__jgSweepHelpers;
        const card = document.querySelector('.jg-story-card');
        const skip = document.querySelector('.jg-story-skip');
        const cs = card ? getComputedStyle(card) : null;
        return {
          flowState: window.__jellygo.getFlowState(),
          cardRect: H.rect(card),
          backgroundImage: cs?.backgroundImage ?? null,
          backgroundSize: cs?.backgroundSize ?? null,
          backgroundPosition: cs?.backgroundPosition ?? null,
          skipRect: H.rect(skip),
          skipFontSize: skip ? getComputedStyle(skip).fontSize : null,
        };
      })()`);
      if (SHOTS_STORY.has(vp.name)) {
        await client.screenshot(path.join(SHOT_DIR, `vp_${vp.name}_story0.png`));
      }

      // Advance deterministically from card 0 to card 1 (story-before.png at 0% 0%)
      await client.eval(`(() => { const fn = window.__heldStoryTimers?.shift(); if (fn) fn(); })()`);
      let card1Ready = false;
      for (let i = 0; i < 60 && !card1Ready; i++) {
        card1Ready = await client.eval(
          `(() => {
            const card = document.querySelector('.jg-story-card');
            return Boolean(card && card.style.backgroundImage.includes('story-before.png') && card.style.backgroundPosition === '0% 0%');
          })()`,
        );
        if (!card1Ready) await sleep(100);
      }
      assert(card1Ready, `Story card 1 (story-before.png 0% 0%) did not appear on ${vp.name}`);
      await waitFrames(3);
      const storyCard1 = await client.eval(`(() => {
        const H = window.__jgSweepHelpers;
        const card = document.querySelector('.jg-story-card');
        const skip = document.querySelector('.jg-story-skip');
        const cs = card ? getComputedStyle(card) : null;
        const cRect = H.rect(card);
        const quadrantNatAspect = 376.5 / 282.5;
        const cardAspect = cRect ? cRect.width / cRect.height : 1;
        const aspectDistortionRatio = cardAspect / quadrantNatAspect;
        const stretchFactor = Math.max(aspectDistortionRatio, 1 / aspectDistortionRatio);
        return {
          flowState: window.__jellygo.getFlowState(),
          cardRect: cRect,
          backgroundImage: cs?.backgroundImage ?? null,
          backgroundSize: cs?.backgroundSize ?? null,
          backgroundPosition: cs?.backgroundPosition ?? null,
          quadrantNaturalSize: { width: 376.5, height: 282.5, aspect: Number(quadrantNatAspect.toFixed(4)) },
          renderedAspect: Number(cardAspect.toFixed(4)),
          aspectDistortionRatio: Number(aspectDistortionRatio.toFixed(4)),
          stretchFactor: Number(stretchFactor.toFixed(4)),
          stretchPct: Number(((stretchFactor - 1) * 100).toFixed(1)),
          distortionDirection: aspectDistortionRatio > 1.01
            ? 'horizontally_stretched'
            : aspectDistortionRatio < 0.99
              ? 'vertically_stretched'
              : 'near_1_to_1',
          skipRect: H.rect(skip),
        };
      })()`);
      if (SHOTS_STORY.has(vp.name)) {
        await client.screenshot(path.join(SHOT_DIR, `vp_${vp.name}_story1.png`));
      }
      await client.eval(`(() => { if (window.__origSetTimeout) { window.setTimeout = window.__origSetTimeout; window.__heldStoryTimers = []; } })()`);

      // 5. Level Select modal (click Skip from Story -> opens Levels)
      await client.eval(`document.querySelector('.jg-story-skip').click()`);
      assert(await waitForSelector('.jg-levels-modal', 4000), `Levels modal did not open on ${vp.name}`);
      await waitFrames(3);
      const levelsModal = await client.eval(`(() => {
        const H = window.__jgSweepHelpers;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const modal = document.querySelector('.jg-levels-modal');
        const head = modal.querySelector('.jg-modal-head');
        const headChildren = [...head.children].map((el) => ({
          tag: el.tagName.toLowerCase(),
          className: el.className,
          text: (el.textContent || '').trim(),
          rect: H.rect(el),
        }));
        const grid = modal.querySelector('.jg-level-grid');
        const cards = [...modal.querySelectorAll('.jg-lvl-card')];
        const firstCard = cards[0];
        const numEl = firstCard?.querySelector('.num');
        const tagEl = firstCard?.querySelector('.tag');
        const starsEl = firstCard?.querySelector('.stars');
        const minimap = modal.querySelector('.jg-minimap');
        const previewRow = modal.querySelector('.jg-ls-preview');
        const previewLabel = modal.querySelector('.jg-ls-preview-label');
        const foot = modal.querySelector('.jg-ach-foot');
        const mRect = H.rect(modal);
        const fRect = H.rect(foot);
        const rowDistribution = H.gridRowDistribution(cards);
        const distinctLefts = [];
        for (const c of cards) {
          const r = H.rect(c);
          if (!distinctLefts.some((x) => Math.abs(x - r.left) <= 4)) distinctLefts.push(r.left);
        }
        const cols = distinctLefts.length;
        const lastRowCount = rowDistribution[rowDistribution.length - 1] ?? 0;
        const headRows = H.distinctRowCount(headChildren.map((c) => c.rect));
        return {
          modalRect: mRect,
          scrollHeight: modal.scrollHeight,
          clientHeight: modal.clientHeight,
          scrollWidth: modal.scrollWidth,
          clientWidth: modal.clientWidth,
          overflowsY: modal.scrollHeight > modal.clientHeight + 1,
          clippedHeightPx: Math.max(0, modal.scrollHeight - modal.clientHeight),
          header: {
            headRect: H.rect(head),
            distinctRows: headRows,
            wrapped: headRows > 1,
            items: headChildren,
          },
          grid: {
            gridRect: H.rect(grid),
            computedColumns: getComputedStyle(grid).gridTemplateColumns,
            columnCount: cols,
            cardCount: cards.length,
            rowDistribution,
            lastRowCount,
            hasOrphanRow: cols > 0 && lastRowCount > 0 && lastRowCount < cols,
            singleOrphan: lastRowCount === 1,
          },
          lvlCard: {
            sampleRect: H.rect(firstCard),
            cardFontSize: firstCard ? getComputedStyle(firstCard).fontSize : null,
            numFontSize: numEl ? getComputedStyle(numEl).fontSize : null,
            tagFontSize: tagEl ? getComputedStyle(tagEl).fontSize : null,
            starsFontSize: starsEl ? getComputedStyle(starsEl).fontSize : null,
          },
          minimap: {
            rect: H.rect(minimap),
            attrWidth: minimap?.getAttribute('width'),
            attrHeight: minimap?.getAttribute('height'),
            previewRowRect: H.rect(previewRow),
            previewLabelRect: H.rect(previewLabel),
          },
          footer: {
            rect: fRect,
            visibleWithoutScroll: Boolean(fRect && mRect && fRect.bottom <= mRect.bottom + 1 && fRect.bottom <= vh),
          },
        };
      })()`);
      if (SHOTS_LEVELS.has(vp.name)) {
        await client.screenshot(path.join(SHOT_DIR, `vp_${vp.name}_levels.png`));
      }

      // 6. L1 Tutorial + HUD
      await client.eval(`window.__jellygo.loadLevel('l1')`);
      await waitFrames(3);
      await sleep(200);
      if (vp.mobile) {
        // Trigger touch input mode cleanly on mobile viewports by touching empty corner
        await client.eval(`(() => {
          const c = document.querySelector('#app canvas');
          c.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 91, pointerType: 'touch',
            clientX: 10, clientY: window.innerHeight / 2, button: 0, buttons: 1
          }));
          c.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 91, pointerType: 'touch',
            clientX: 10, clientY: window.innerHeight / 2, button: 0, buttons: 0
          }));
        })()`);
        await waitFrames(2);
      }
      const l1Hud = await client.eval(`(() => {
        const H = window.__jgSweepHelpers;
        const r = window.__jellygo.getRenderer();
        const sim = window.__jellygo.getSim();
        const tut = window.__jellygo.getTutorial()?.debugState?.() ?? null;
        const allBtn = document.querySelector('.jg-all-btn');
        const strip = document.querySelector('.jg-tutorial-strip');
        const tutText = document.querySelector('.jg-tutorial-text');
        const tutProf = document.querySelector('.jg-tutorial-professor');
        const tutSkip = document.querySelector('.jg-tutorial-skip');
        const tutBubble = document.querySelector('.jg-tutorial-bubble');
        const tutHl = document.querySelector('.jg-tutorial-highlight');
        const levelPill = document.querySelector('.jg-level-pill');
        const speedBtn = document.querySelector('.jg-speed-btn');
        const restartBtn = document.querySelector('.jg-restart-btn');
        const pauseBtn = document.querySelector('.jg-pause-btn');
        const bottomBar = document.querySelector('.jg-bottom-bar');
        const powerBar = document.querySelector('.jg-power-bar');
        const powerSegs = [...document.querySelectorAll('.jg-power-seg')];

        const allRect = H.rect(allBtn);
        const stripRect = H.rect(strip);
        const skipRect = H.rect(tutSkip);
        const profRect = H.rect(tutProf);
        const allVsStrip = H.intersect(allRect, stripRect);
        const allArea = allRect ? allRect.width * allRect.height : 0;

        const buildingLayer = r.worldContainer.children[3];
        const bldOverlapsSkip = [];
        sim.buildings.forEach((b, idx) => {
          const pt = r.worldToScreen(b.x, b.y);
          const hitR = (b.type === 'boss' ? 52 : 36) * Math.max(0.85, b.baseScale) * r.worldScale;
          const hitBox = {
            left: H.round2(pt.x - hitR),
            top: H.round2(pt.y - hitR),
            right: H.round2(pt.x + hitR),
            bottom: H.round2(pt.y + hitR),
            width: H.round2(hitR * 2),
            height: H.round2(hitR * 2),
          };
          const nodeRoot = buildingLayer?.children?.[idx];
          const bodyGroup = nodeRoot?.children?.[4];
          const vb = bodyGroup?.getBounds?.();
          const visBox = vb ? {
            left: H.round2(vb.x),
            top: H.round2(vb.y),
            right: H.round2(vb.x + vb.width),
            bottom: H.round2(vb.y + vb.height),
            width: H.round2(vb.width),
            height: H.round2(vb.height),
          } : hitBox;
          const visInter = H.intersect(skipRect, visBox);
          const hitInter = H.intersect(skipRect, hitBox);
          const circleHit = H.circleIntersectsRect(pt.x, pt.y, hitR, skipRect);
          if (visInter.overlaps || hitInter.overlaps || circleHit) {
            bldOverlapsSkip.push({
              id: b.id,
              type: b.type,
              owner: b.owner,
              visualIntersection: visInter,
              hitBoxIntersection: hitInter,
              circleIntersects: circleHit,
            });
          }
        });

        const segInfo = powerSegs.map((seg) => {
          const span = seg.querySelector('span');
          const sRect = H.rect(seg);
          const spRect = H.rect(span);
          const cs = getComputedStyle(seg);
          const spCs = span ? getComputedStyle(span) : null;
          return {
            text: (seg.textContent || '').trim(),
            rect: sRect,
            spanRect: spRect,
            fontSize: cs.fontSize,
            fontFamily: cs.fontFamily,
            spanFontSize: spCs?.fontSize ?? null,
            clippedX: seg.scrollWidth > seg.clientWidth + 1,
          };
        });

        return {
          worldScale: Number(r.worldScale.toFixed(4)),
          inputMode: window.__jellygo.getInput().lastInputMode,
          tutorialState: tut,
          allBtnRect: allRect,
          tutorialStripRect: stripRect,
          allBtnVsTutorialStrip: {
            ...allVsStrip,
            overlapPctOfAllBtn: allArea > 0 ? H.round2((allVsStrip.area / allArea) * 100) : 0,
          },
          tutorialText: tutText ? {
            text: (tutText.textContent || '').trim(),
            rect: H.rect(tutText),
            fontSize: getComputedStyle(tutText).fontSize,
            fontFamily: getComputedStyle(tutText).fontFamily,
            fontStyle: getComputedStyle(tutText).fontStyle,
            lineHeight: getComputedStyle(tutText).lineHeight,
            scrollHeight: tutText.scrollHeight,
            clientHeight: tutText.clientHeight,
            clippedY: tutText.scrollHeight > tutText.clientHeight + 1,
          } : null,
          tutorialProfRect: profRect,
          tutorialSkip: tutSkip ? {
            rect: skipRect,
            fontSize: getComputedStyle(tutSkip).fontSize,
            overlapsProf: H.intersect(skipRect, profRect),
            overlapsAllBtn: H.intersect(skipRect, allRect),
            overlapsLevelPill: H.intersect(skipRect, H.rect(levelPill)),
            overlapsSpeedBtn: H.intersect(skipRect, H.rect(speedBtn)),
            overlapsRestartBtn: H.intersect(skipRect, H.rect(restartBtn)),
            overlapsPauseBtn: H.intersect(skipRect, H.rect(pauseBtn)),
            overlapsBuildings: bldOverlapsSkip,
          } : null,
          tutorialBubble: tutBubble && H.isVisible(tutBubble) ? {
            text: (tutBubble.textContent || '').trim(),
            rect: H.rect(tutBubble),
            fontSize: getComputedStyle(tutBubble).fontSize,
          } : null,
          tutorialHighlightRect: tutHl && H.isVisible(tutHl) ? H.rect(tutHl) : null,
          levelPill: levelPill ? {
            rect: H.rect(levelPill),
            fontSize: getComputedStyle(levelPill).fontSize,
          } : null,
          topRight: {
            speedRect: H.rect(speedBtn),
            restartRect: H.rect(restartBtn),
            pauseRect: H.rect(pauseBtn),
          },
          bottomBarRect: H.rect(bottomBar),
          powerBar: {
            rect: H.rect(powerBar),
            fontSize: powerSegs[0] ? getComputedStyle(powerSegs[0]).fontSize : null,
            segments: segInfo,
          },
        };
      })()`);
      if (SHOTS_L1.has(vp.name)) {
        await client.screenshot(path.join(SHOT_DIR, `vp_${vp.name}_l1.png`));
      }

      // 7. Pause Menu on L1 (where Skip Level is shown!)
      await client.eval(`document.querySelector('.jg-pause-btn').click()`);
      assert(await waitForSelector('.jg-pause-card', 3000), `Pause card did not open on ${vp.name}`);
      await waitFrames(2);
      const pauseMenu = await client.eval(`(() => {
        const H = window.__jgSweepHelpers;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const card = document.querySelector('.jg-pause-card');
        const cRect = H.rect(card);
        const inspectEl = (sel, label) => {
          const el = card.querySelector(sel);
          if (!el) return null;
          const r = H.rect(el);
          const cs = getComputedStyle(el);
          return {
            label,
            selector: sel,
            text: (el.textContent || '').trim(),
            rect: r,
            heightPctOfCard: cRect && cRect.height > 0 ? H.round2((r.height / cRect.height) * 100) : null,
            fontSize: cs.fontSize,
            lineHeight: cs.lineHeight,
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
            clippedX: el.scrollWidth > el.clientWidth + 1,
            clippedY: el.scrollHeight > el.clientHeight + 1,
            below36pxHeight: r.height < 36,
            below44pxHeight: r.height < 44,
          };
        };
        const rows = [
          inspectEl('.jg-p-resume', 'Resume'),
          inspectEl('.jg-p-restart', 'Restart'),
          inspectEl('.jg-p-levels', 'Levels'),
          inspectEl('.jg-p-skip-btn', 'Skip Level'),
          inspectEl('.jg-quality-row', 'Quality Row'),
          inspectEl('.jg-p-audio-row', 'Audio Row'),
          inspectEl('.jg-pause-foot-row', 'Foot Row'),
        ].filter(Boolean);

        const childButtons = [
          inspectEl('.jg-quality-label', 'Quality Label'),
          inspectEl('[data-q="low"]', 'Quality Low'),
          inspectEl('[data-q="med"]', 'Quality Med'),
          inspectEl('[data-q="high"]', 'Quality High'),
          inspectEl('[data-act="toggle-sfx"]', 'SFX Toggle'),
          inspectEl('[data-act="toggle-music"]', 'Music Toggle'),
          inspectEl('[data-act="achievements"]', 'Achievements'),
          inspectEl('[data-act="toggle-sandbox"]', 'Unlock All'),
        ].filter(Boolean);

        const verticalGaps = [];
        for (let i = 0; i < rows.length - 1; i++) {
          const cur = rows[i];
          const nxt = rows[i + 1];
          const gap = H.round2(nxt.rect.top - cur.rect.bottom);
          verticalGaps.push({
            from: cur.label,
            to: nxt.label,
            gapPx: gap,
            overlaps: gap < -0.5,
          });
        }
        return {
          cardRect: cRect,
          fitsViewport: Boolean(cRect && cRect.left >= 0 && cRect.top >= 0 && cRect.right <= vw && cRect.bottom <= vh),
          hasSkipButton: Boolean(card.querySelector('.jg-p-skip-btn')),
          rows,
          childButtons,
          verticalGaps,
        };
      })()`);
      assert(pauseMenu.hasSkipButton, `Skip Level button missing in L1 Pause on ${vp.name}`);
      if (SHOTS_PAUSE.has(vp.name)) {
        await client.screenshot(path.join(SHOT_DIR, `vp_${vp.name}_pause.png`));
      }
      await client.eval(`document.querySelector('[data-act="resume"]').click()`);
      await waitFrames(2);

      // 8. L9 Lab Selected + Info_mc Hover
      await client.eval(`window.__jellygo.loadLevel('l9')`);
      await waitFrames(3);
      await sleep(200);
      const labScreen = await client.eval(`(() => {
        const sim = window.__jellygo.getSim();
        const r = window.__jellygo.getRenderer();
        const lab = sim.buildings.find((b) => b.owner === 'blue' && b.type === 'lab');
        if (!lab) return null;
        return {
          id: lab.id,
          world: { x: lab.x, y: lab.y },
          screen: r.worldToScreen(lab.x, lab.y),
        };
      })()`);
      assert(labScreen, `Blue Lab not found on L9 at ${vp.name}`);

      if (vp.mobile) {
        // Touch tap on Lab: opens radial menu AND shows Info_mc via updateTouchPeek(null, radialTarget)
        await client.eval(`(() => {
          const c = document.querySelector('#app canvas');
          const pt = ${JSON.stringify(labScreen.screen)};
          c.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 92, pointerType: 'touch',
            clientX: pt.x, clientY: pt.y, button: 0, buttons: 1
          }));
          c.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 92, pointerType: 'touch',
            clientX: pt.x, clientY: pt.y, button: 0, buttons: 0
          }));
        })()`);
      } else {
        // Real mouse move + click on Lab so hover Info_mc, radial menu, AND tutorial bubble are all active
        await client.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: labScreen.screen.x,
          y: labScreen.screen.y,
        });
        await client.send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: labScreen.screen.x,
          y: labScreen.screen.y,
          button: 'left',
          clickCount: 1,
        });
        await client.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: labScreen.screen.x,
          y: labScreen.screen.y,
          button: 'left',
          clickCount: 1,
        });
        await client.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: labScreen.screen.x + 1,
          y: labScreen.screen.y + 1,
        });
      }
      await waitFrames(3);
      await sleep(150);

      const l9State = await client.eval(`(() => {
        const H = window.__jgSweepHelpers;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const sim = window.__jellygo.getSim();
        const r = window.__jellygo.getRenderer();
        const inp = window.__jellygo.getInput();
        const tut = window.__jellygo.getTutorial()?.debugState?.() ?? null;
        const tooltipEl = document.querySelector('.jg-tooltip');
        const infoCard = document.querySelector('.jg-info-card');
        const radialBtns = [...document.querySelectorAll('.jg-radial-btn')];
        const tutBubble = document.querySelector('.jg-tutorial-bubble');
        const tutHl = document.querySelector('.jg-tutorial-highlight');
        const tutSkip = document.querySelector('.jg-tutorial-skip');

        const cardRect = infoCard && H.isVisible(tooltipEl) ? H.rect(infoCard) : null;
        const topHalfCenterY = cardRect ? cardRect.top + cardRect.height * 0.25 : null;
        const botHalfCenterY = cardRect ? cardRect.top + cardRect.height * 0.75 : null;
        const svgTopPillCenterY = cardRect ? cardRect.top + cardRect.height * (9.575 / 34.8) : null;
        const svgBotPillCenterY = cardRect ? cardRect.top + cardRect.height * (24.975 / 34.8) : null;

        const infoVals = infoCard
          ? ['prod', 'cap', 'def', 'spd'].map((cls) => {
              const el = infoCard.querySelector('.jg-info-val.' + cls);
              const vr = H.rect(el);
              const isTop = cls === 'prod' || cls === 'cap';
              const halfCenter = isTop ? topHalfCenterY : botHalfCenterY;
              const pillCenter = isTop ? svgTopPillCenterY : svgBotPillCenterY;
              return {
                key: cls,
                text: (el?.textContent || '').trim(),
                rect: vr,
                fontSize: el ? getComputedStyle(el).fontSize : null,
                topRatioInCard: vr && cardRect ? H.round2((vr.cy - cardRect.top) / cardRect.height) : null,
                offsetFromHalfCenterPx: vr && halfCenter !== null ? H.round2(vr.cy - halfCenter) : null,
                offsetFromSvgPillCenterPx: vr && pillCenter !== null ? H.round2(vr.cy - pillCenter) : null,
              };
            })
          : [];

        const radialInfo = radialBtns.map((btn) => {
          const badge = btn.querySelector('.jg-radial-badge');
          const br = H.rect(btn);
          const bgr = H.rect(badge);
          return {
            title: btn.title,
            rect: br,
            badgeRect: bgr,
            badgeText: (badge?.textContent || '').trim(),
            badgeFontSize: badge ? getComputedStyle(badge).fontSize : null,
          };
        });

        const bubbleRect = tutBubble && H.isVisible(tutBubble) ? H.rect(tutBubble) : null;
        const skipRect = tutSkip && H.isVisible(tutSkip) ? H.rect(tutSkip) : null;

        const bubbleVsRadialBtns = radialInfo.map((rb) => ({
          title: rb.title,
          ...H.intersect(bubbleRect, rb.rect),
        }));
        const bubbleVsInfoCard = H.intersect(bubbleRect, cardRect);
        const infoCardVsRadialBtns = radialInfo.map((rb) => ({
          title: rb.title,
          ...H.intersect(cardRect, rb.rect),
        }));

        const buildingLayer = r.worldContainer.children[3];
        const skipOverlapsBuildings = [];
        const allBuildingBoxes = [];
        sim.buildings.forEach((b, idx) => {
          const pt = r.worldToScreen(b.x, b.y);
          const hitR = (b.type === 'boss' ? 52 : 36) * Math.max(0.85, b.baseScale) * r.worldScale;
          const hitBox = {
            left: H.round2(pt.x - hitR),
            top: H.round2(pt.y - hitR),
            right: H.round2(pt.x + hitR),
            bottom: H.round2(pt.y + hitR),
            width: H.round2(hitR * 2),
            height: H.round2(hitR * 2),
          };
          const nodeRoot = buildingLayer?.children?.[idx];
          const bodyGroup = nodeRoot?.children?.[4];
          const vb = bodyGroup?.getBounds?.();
          const visBox = vb ? {
            left: H.round2(vb.x),
            top: H.round2(vb.y),
            right: H.round2(vb.x + vb.width),
            bottom: H.round2(vb.y + vb.height),
            width: H.round2(vb.width),
            height: H.round2(vb.height),
          } : hitBox;
          allBuildingBoxes.push({ id: b.id, type: b.type, owner: b.owner, screen: pt, hitBox, visualBox: visBox });
          const visInter = H.intersect(skipRect, visBox);
          const hitInter = H.intersect(skipRect, hitBox);
          const circleHit = H.circleIntersectsRect(pt.x, pt.y, hitR, skipRect);
          if (visInter.overlaps || hitInter.overlaps || circleHit) {
            skipOverlapsBuildings.push({
              id: b.id,
              type: b.type,
              owner: b.owner,
              visualIntersection: visInter,
              hitBoxIntersection: hitInter,
              circleIntersects: circleHit,
            });
          }
        });

        return {
          worldScale: Number(r.worldScale.toFixed(4)),
          worldX: H.round2(r.worldX),
          worldY: H.round2(r.worldY),
          inputMode: inp.lastInputMode,
          radialTargetId: inp.radialTargetId,
          hoveredId: inp.getHoveredBuilding?.()?.id ?? null,
          tutorialState: tut,
          infoCard: {
            visible: Boolean(cardRect),
            rect: cardRect,
            tooltipTransform: tooltipEl ? getComputedStyle(tooltipEl).transform : null,
            computedCardScale: Number(Math.max(0.8, Math.min(1, r.worldScale)).toFixed(4)),
            values: infoVals,
          },
          radial: {
            count: radialInfo.length,
            btnSizePx: radialInfo[0]?.rect?.width ?? null,
            badgeSizePx: radialInfo[0]?.badgeRect?.width ?? null,
            badgeFontSize: radialInfo[0]?.badgeFontSize ?? null,
            buttons: radialInfo,
          },
          tutorialBubble: {
            visible: Boolean(bubbleRect),
            rect: bubbleRect,
            text: tutBubble ? (tutBubble.textContent || '').trim() : null,
            fontSize: tutBubble ? getComputedStyle(tutBubble).fontSize : null,
            outsideViewport: bubbleRect
              ? bubbleRect.left < 0 || bubbleRect.top < 0 || bubbleRect.right > vw || bubbleRect.bottom > vh
              : null,
          },
          tutorialHighlightRect: tutHl && H.isVisible(tutHl) ? H.rect(tutHl) : null,
          tutorialSkip: {
            visible: Boolean(skipRect),
            rect: skipRect,
            overlapsLevelPill: H.intersect(skipRect, H.rect(document.querySelector('.jg-level-pill'))),
            overlapsAnyBuilding: skipOverlapsBuildings.length > 0,
            overlappingBuildings: skipOverlapsBuildings,
          },
          intersections: {
            bubbleVsRadialBtns,
            anyBubbleVsRadialOverlap: bubbleVsRadialBtns.some((x) => x.overlaps),
            bubbleVsInfoCard,
            infoCardVsRadialBtns,
            anyInfoCardVsRadialOverlap: infoCardVsRadialBtns.some((x) => x.overlaps),
          },
        };
      })()`);

      assert(l9State.infoCard.visible, `L9 info card not visible at ${vp.name}`);
      assert(l9State.radial.count >= 1, `L9 radial menu not open at ${vp.name}`);
      assert(l9State.tutorialBubble.visible, `L9 tutorial bubble not visible at ${vp.name}`);

      if (SHOTS_L9.has(vp.name)) {
        await client.screenshot(path.join(SHOT_DIR, `vp_${vp.name}_l9.png`));
      }

      // 9. Victory & Hats modals
      await client.eval(`(() => {
        const s = window.__jellygo.getSim();
        for (const b of s.buildings) { b.owner = 'blue'; b.n = 25; }
        s.units.length = 0;
        window.__jellygo.stepSim(0.2);
      })()`);
      let victoryOpened = false;
      for (let i = 0; i < 80 && !victoryOpened; i++) {
        victoryOpened = await client.eval(`(() => {
          window.__jellygo.stepSim(1 / 60);
          return Boolean(document.querySelector('.jg-victory-card'));
        })()`);
        if (!victoryOpened) await sleep(120);
      }
      assert(victoryOpened && (await waitForSelector('.jg-victory-card', 4000)), `Victory card did not open on ${vp.name}`);
      // Wait for roll-up score & stars animation (~1.8s)
      await sleep(1900);
      await waitFrames(2);

      const victoryModal = await client.eval(`(() => {
        const H = window.__jgSweepHelpers;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const card = document.querySelector('.jg-victory-card');
        const cRect = H.rect(card);
        const statSels = ['.jg-v-left', '.jg-v-upgrades', '.jg-v-killed', '.jg-v-time', '.jg-v-score'];
        const stats = statSels.map((sel) => {
          const el = card.querySelector(sel);
          return {
            selector: sel,
            text: (el?.textContent || '').trim(),
            rect: H.rect(el),
            fontSize: el ? getComputedStyle(el).fontSize : null,
          };
        });
        const btns = [...card.querySelectorAll('.jg-swf-btn')].map((el) => ({
          act: el.getAttribute('data-act'),
          rect: H.rect(el),
        }));
        return {
          cardRect: cRect,
          fitsViewport: Boolean(cRect && cRect.left >= 0 && cRect.top >= 0 && cRect.right <= vw && cRect.bottom <= vh),
          overflowsViewportX: Boolean(cRect && (cRect.left < 0 || cRect.right > vw)),
          overflowsViewportY: Boolean(cRect && (cRect.top < 0 || cRect.bottom > vh)),
          starsRect: H.rect(card.querySelector('.jg-v-stars')),
          earnedStars: card.querySelectorAll('.jg-v-star.earned').length,
          stats,
          buttons: btns,
        };
      })()`);
      if (SHOTS_VICTORY_HATS.has(vp.name)) {
        await client.screenshot(path.join(SHOT_DIR, `vp_${vp.name}_victory.png`));
      }

      // Open Hats modal from Victory
      await client.eval(`document.querySelector('[data-act="hats"]').click()`);
      assert(await waitForSelector('.jg-hat-grid', 3000), `Hats modal did not open on ${vp.name}`);
      await waitFrames(2);
      const hatsModal = await client.eval(`(() => {
        const H = window.__jgSweepHelpers;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const modal = document.querySelector('.jg-modal');
        const head = modal.querySelector('.jg-modal-head');
        const headChildren = [...head.children].map((el) => H.rect(el));
        const grid = modal.querySelector('.jg-hat-grid');
        const cards = [...modal.querySelectorAll('.jg-hat-card')];
        const firstCard = cards[0];
        const secondCard = cards[1];
        const reqEl = secondCard?.querySelector('.jg-hat-req');
        const rowDistribution = H.gridRowDistribution(cards);
        const distinctLefts = [];
        for (const c of cards) {
          const r = H.rect(c);
          if (!distinctLefts.some((x) => Math.abs(x - r.left) <= 4)) distinctLefts.push(r.left);
        }
        const cols = distinctLefts.length;
        const lastRowCount = rowDistribution[rowDistribution.length - 1] ?? 0;
        const clippedCards = cards.filter((c) => c.scrollHeight > c.clientHeight + 1 || c.scrollWidth > c.clientWidth + 1).length;
        const mRect = H.rect(modal);
        return {
          modalRect: mRect,
          fitsViewport: Boolean(mRect && mRect.left >= 0 && mRect.top >= 0 && mRect.right <= vw && mRect.bottom <= vh),
          scrollHeight: modal.scrollHeight,
          clientHeight: modal.clientHeight,
          overflowsY: modal.scrollHeight > modal.clientHeight + 1,
          clippedHeightPx: Math.max(0, modal.scrollHeight - modal.clientHeight),
          headerRows: H.distinctRowCount(headChildren),
          hatGrid: {
            gridRect: H.rect(grid),
            computedColumns: getComputedStyle(grid).gridTemplateColumns,
            columnCount: cols,
            cardCount: cards.length,
            rowDistribution,
            lastRowCount,
            hasOrphanRow: cols > 0 && lastRowCount > 0 && lastRowCount < cols,
            singleOrphan: lastRowCount === 1,
          },
          sampleCard: {
            rect: H.rect(secondCard || firstCard),
            fontSize: secondCard ? getComputedStyle(secondCard).fontSize : null,
            reqFontSize: reqEl ? getComputedStyle(reqEl).fontSize : null,
            clippedCardCount: clippedCards,
          },
        };
      })()`);
      if (SHOTS_VICTORY_HATS.has(vp.name)) {
        await client.screenshot(path.join(SHOT_DIR, `vp_${vp.name}_hats.png`));
      }

      telemetry.viewports[vp.name] = {
        meta,
        bootScreen,
        portraitGuard: portraitGuardResult,
        titleScreen,
        storyCards: { card0: storyCard0, card1: storyCard1 },
        levelsModal,
        l1TutorialHud: l1Hud,
        pauseMenu,
        l9LabAndInfoCard: l9State,
        victoryModal,
        hatsModal,
      };

      console.log(
        `✓ ${vp.name}: worldScale(L9)=${l9State.worldScale} | allVsStripOverlap=${l1Hud.allBtnVsTutorialStrip.area}px² | ` +
          `bubbleVsRadial=${l9State.intersections.anyBubbleVsRadialOverlap} | skipVsBld=${l9State.tutorialSkip.overlapsAnyBuilding} | ` +
          `story1Distort=${storyCard1.aspectDistortionRatio} | pauseSkip=${pauseMenu.hasSkipButton}`,
      );
    }

    telemetry.errors = errors;
    telemetry.failedUrls = failedUrls;

    await fs.writeFile(TELEMETRY_PATH, `${JSON.stringify(telemetry, null, 2)}\n`, 'utf8');
    console.log(`\nSaved telemetry to ${TELEMETRY_PATH}`);
    console.log(`Console/Page errors: ${errors.length}, Failed URLs: ${failedUrls.length}`);
    assert(errors.length === 0, `Browser errors detected: ${errors.join(' | ')}`);
    assert(failedUrls.length === 0, `Failed network requests: ${failedUrls.join(' | ')}`);
    console.log('VIEWPORT SWEEP COMPLETED SUCCESSFULLY (0 ERRORS, 0 FAILED REQUESTS).');
  } finally {
    if (client) client.close();
    if (chrome?.pid) {
      try {
        process.kill(-chrome.pid, 'SIGKILL');
      } catch {
        try {
          chrome.kill('SIGKILL');
        } catch {}
      }
    }
    try {
      process.kill(-preview.pid, 'SIGKILL');
    } catch {
      try {
        preview.kill('SIGKILL');
      } catch {}
    }
    await sleep(300);
    await fs.rm(CHROME_PROFILE, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
