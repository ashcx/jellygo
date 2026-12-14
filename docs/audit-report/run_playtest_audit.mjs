import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const AUDIT_DIR = path.join(ROOT, 'docs/audit-report');
const SHOT_DIR = path.join(AUDIT_DIR, 'screenshots');
const TELEMETRY_PATH = path.join(AUDIT_DIR, 'playtest_telemetry.json');
const PREVIEW_PORT = 4199;
const CDP_PORT = 9231;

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
    await sleep(220);
  }

  async mouseMove(x, y) {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(x),
      y: Math.round(y),
      button: 'none',
    });
    await sleep(60);
  }

  async mouseClick(x, y, clickCount = 1, modifiers = 0) {
    const rx = Math.round(x);
    const ry = Math.round(y);
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: rx,
      y: ry,
      button: 'none',
      modifiers,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: rx,
      y: ry,
      button: 'left',
      clickCount,
      modifiers,
    });
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: rx,
      y: ry,
      button: 'left',
      clickCount,
      modifiers,
    });
    await sleep(90);
  }

  async doubleClick(x, y) {
    await this.mouseClick(x, y, 1);
    await sleep(70);
    await this.mouseClick(x, y, 2);
  }

  async pressKey(code, key, keyCode) {
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      code,
      key,
      windowsVirtualKeyCode: keyCode,
    });
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      code,
      key,
      windowsVirtualKeyCode: keyCode,
    });
    await sleep(80);
  }

  async screenshot(name) {
    const filePath = path.join(SHOT_DIR, name);
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, Buffer.from(data, 'base64'));
    return filePath;
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

const INSPECT_EXPR = `(() => {
  const q = (sel) => document.querySelector(sel);
  const qa = (sel) => Array.from(document.querySelectorAll(sel));
  const vis = (el) => {
    if (!el) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      x: Number(r.x.toFixed(1)),
      y: Number(r.y.toFixed(1)),
      w: Number(r.width.toFixed(1)),
      h: Number(r.height.toFixed(1)),
      fontSize: cs.fontSize,
      fontFamily: cs.fontFamily,
      fontStyle: cs.fontStyle,
      fontWeight: cs.fontWeight,
      display: cs.display,
      visible: vis(el),
      text: (el.textContent || '').trim().slice(0, 120),
    };
  };
  const overlap = (a, b) => {
    if (!a || !b || !a.visible || !b.visible) return null;
    const x1 = Math.max(a.x, b.x);
    const y1 = Math.max(a.y, b.y);
    const x2 = Math.min(a.x + a.w, b.x + b.w);
    const y2 = Math.min(a.y + a.h, b.y + b.h);
    if (x2 <= x1 || y2 <= y1) return null;
    return { w: Number((x2 - x1).toFixed(1)), h: Number((y2 - y1).toFixed(1)), area: Number(((x2 - x1) * (y2 - y1)).toFixed(1)) };
  };

  const jg = window.__jellygo;
  const sim = jg?.getSim?.();
  const rend = jg?.getRenderer?.();
  const tut = jg?.getTutorial?.()?.debugState?.() ?? null;
  const flow = jg?.getFlowState?.() ?? null;

  const allBtn = rect(q('.jg-all-btn'));
  const tutStrip = rect(q('.jg-tutorial-strip'));
  const tutText = rect(q('.jg-tutorial-text'));
  const tutBubble = rect(q('.jg-tutorial-bubble'));
  const tutSkip = rect(q('.jg-tutorial-skip'));
  const infoCard = rect(q('.jg-info-card'));
  const infoVals = qa('.jg-info-val').map((el) => ({ cls: el.className, ...rect(el) }));
  const radialBtns = qa('.jg-radial-btn').map((el) => ({
    title: el.title,
    disabled: el.classList.contains('disabled'),
    btn: rect(el),
    badge: rect(el.querySelector('.jg-radial-badge')),
  }));
  const powerSegs = qa('.jg-power-seg').map((el) => rect(el));

  return {
    vw: window.innerWidth,
    vh: window.innerHeight,
    worldScale: rend ? Number(rend.worldScale.toFixed(4)) : null,
    flow,
    tut,
    level: sim ? { id: sim.level.id, index: sim.level.index, status: sim.status, elapsed: Number(sim.elapsedTime.toFixed(2)) } : null,
    hud: {
      levelPill: rect(q('.jg-level-pill')),
      speedBtn: rect(q('.jg-speed-btn')),
      restartBtn: rect(q('.jg-restart-btn')),
      pauseBtn: rect(q('.jg-pause-btn')),
      allBtn,
      powerBar: rect(q('.jg-bottom-bar')),
      powerSegs,
      tutStrip,
      tutText,
      tutBubble,
      tutSkip,
      infoCard,
      infoVals,
      radialBtns,
    },
    overlaps: {
      allBtnVsTutStrip: overlap(allBtn, tutStrip),
      tutBubbleVsRadialBtns: radialBtns.map((rb) => ({ title: rb.title, overlap: overlap(tutBubble, rb.btn) })).filter((x) => x.overlap),
      tutBubbleVsInfoCard: overlap(tutBubble, infoCard),
      infoCardVsRadialBtns: radialBtns.map((rb) => ({ title: rb.title, overlap: overlap(infoCard, rb.btn) })).filter((x) => x.overlap),
    },
  };
})()`;

async function main() {
  const fromArg = process.argv.find((a) => a.startsWith('--from='))?.split('=')[1] ?? '';
  const telemetry = {
    startedAt: new Date().toISOString(),
    errors: [],
    failedUrls: [],
    fonts: [],
    bootScreen: null,
    titleScreen: null,
    storySequence: [],
    levelSelect: null,
    levels: {},
    defeatModal: null,
    overflowRepro: [],
  };

  const preview = spawn(
    path.join(ROOT, 'node_modules/.bin/vite'),
    ['preview', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort'],
    { cwd: ROOT, detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  preview.stderr.on('data', (d) => console.error('[vite]', String(d).trim()));

  const chromeProfile = '/tmp/jg_chrome_playtest';
  await fs.rm(chromeProfile, { recursive: true, force: true }).catch(() => {});

  let chrome;
  let client;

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
        `--user-data-dir=${chromeProfile}`,
        'about:blank',
      ],
      { detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let pageTarget = null;
    for (let i = 0; i < 60 && !pageTarget; i++) {
      const targetsRes = await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/list`);
      const targets = await targetsRes.json();
      pageTarget = targets.find((t) => t.type === 'page') || null;
      if (!pageTarget) await sleep(200);
    }
    if (!pageTarget) throw new Error('No Chrome page target found');

    client = new CDPClient(pageTarget.webSocketDebuggerUrl);
    await client.connect();
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('Network.enable');

    client.on('Runtime.exceptionThrown', (p) => {
      telemetry.errors.push(`Exception: ${p.exceptionDetails?.text || JSON.stringify(p)}`);
    });
    client.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        telemetry.errors.push(`Console error: ${p.args.map((a) => a.value ?? a.description).join(' ')}`);
      }
    });
    client.on('Network.responseReceived', (p) => {
      if (p.response.status >= 400) {
        telemetry.failedUrls.push(`${p.response.status} ${p.response.url}`);
      }
    });

    await client.setViewport(1280, 720, false);

    // 1. Cold Boot with slight throttling so #jg-boot-loading is captured mid-progress!
    await client.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 60,
      downloadThroughput: 350 * 1024,
      uploadThroughput: 200 * 1024,
    });
    await client.send('Page.navigate', { url: `http://127.0.0.1:${PREVIEW_PORT}/` });

    let bootFoitCaptured = false;
    let bootLoadedCaptured = false;
    for (let i = 0; i < 80; i++) {
      try {
        const bootInfo = await client.eval(`(() => {
          const el = document.getElementById('jg-boot-loading');
          if (!el) return null;
          const title = el.querySelector('.jg-boot-title');
          const track = el.querySelector('.jg-boot-track');
          const fill = document.getElementById('jg-boot-bar-fill');
          const pct = document.getElementById('jg-boot-pct');
          const komika = Array.from(document.fonts).find(f => f.family === 'KomikaDisplay');
          return {
            pctText: pct ? pct.textContent : null,
            fillW: fill ? fill.style.width : null,
            komikaStatus: komika ? komika.status : 'missing',
            titleRect: title ? { ...title.getBoundingClientRect().toJSON(), fontSize: getComputedStyle(title).fontSize, fontFamily: getComputedStyle(title).fontFamily, fontDisplay: 'block' } : null,
            trackRect: track ? track.getBoundingClientRect().toJSON() : null,
            pctRect: pct ? { ...pct.getBoundingClientRect().toJSON(), fontSize: getComputedStyle(pct).fontSize } : null,
          };
        })()`);
        if (!bootInfo) {
          if (bootFoitCaptured) break;
        } else {
          if (!bootFoitCaptured) {
            telemetry.bootScreenFoit = bootInfo;
            await client.screenshot('01_boot_loading_foit.png');
            bootFoitCaptured = true;
          }
          if (bootInfo.komikaStatus === 'loaded' && !bootLoadedCaptured) {
            telemetry.bootScreen = bootInfo;
            await client.screenshot('01b_boot_loading_loaded.png');
            bootLoadedCaptured = true;
            break;
          }
        }
      } catch {
        // page still loading DOM
      }
      await sleep(70);
    }

    // Lift throttling and wait for full boot
    await client.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    for (let i = 0; i < 80; i++) {
      const ok = await client.eval('Boolean(window.__jellygo && window.__jellygo.getSim())').catch(() => false);
      if (ok) break;
      await sleep(200);
    }
    assert(await client.eval('Boolean(window.__jellygo && window.__jellygo.getSim())'), 'App failed to boot');

    if (fromArg !== 'l6') {
      // Clear storage to guarantee fresh first-open state and reload cleanly
      await client.eval('localStorage.clear()');
    await client.send('Page.reload', { ignoreCache: true });
    for (let i = 0; i < 80; i++) {
      const ok = await client.eval('Boolean(window.__jellygo && window.__jellygo.getSim())').catch(() => false);
      if (ok) break;
      await sleep(200);
    }
    await sleep(300);

    // Check loaded fonts & initial save state
    telemetry.fonts = await client.eval(`Array.from(document.fonts).map(f => ({ family: f.family, weight: f.weight, style: f.style, status: f.status }))`);
    const initSave = await client.eval(`window.__jellygo.getSave().state`);

    // 2. Title Screen
    await client.screenshot('02_title_screen.png');
    telemetry.titleScreen = await client.eval(`(() => {
      const q = (s) => document.querySelector(s);
      const r = (s) => {
        const el = q(s);
        if (!el) return null;
        const b = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return { x: Number(b.x.toFixed(1)), y: Number(b.y.toFixed(1)), w: Number(b.width.toFixed(1)), h: Number(b.height.toFixed(1)), fontSize: cs.fontSize };
      };
      return {
        initialSave: ${JSON.stringify(initSave)},
        titleFrame: r('.jg-title-frame'),
        playBtn: r('.jg-title-play'),
        creditsBtn: r('.jg-title-credits-btn'),
        sfxBtn: r('.jg-title-audio[data-k="sfx"]'),
        musicBtn: r('.jg-title-audio[data-k="music"]'),
        hatsBtn: r('.jg-title-hats-btn'),
      };
    })()`);

    // Credits check
    await client.eval(`document.querySelector('.jg-title-credits-btn').click()`);
    await sleep(180);
    await client.screenshot('03_title_credits.png');
    await client.eval(`document.querySelector('.jg-credits-close').click()`);
    await sleep(150);

    // Hats from Title check
    await client.eval(`document.querySelector('.jg-title-hats-btn').click()`);
    await sleep(220);
    await client.screenshot('04_title_hats.png');
    telemetry.titleScreen.hatsModal = await client.eval(`(() => {
      const cards = Array.from(document.querySelectorAll('.jg-hat-card'));
      return {
        totalHats: cards.length,
        lockedCount: cards.filter(c => c.classList.contains('locked')).length,
        modalRect: document.querySelector('.jg-modal')?.getBoundingClientRect().toJSON(),
        reqFont: getComputedStyle(document.querySelector('.jg-hat-req')).fontSize,
      };
    })()`);
    await client.eval(`document.querySelector('.jg-close-btn').click()`);
    await sleep(180);

    // Toggle SFX & Music muted
    await client.eval(`document.querySelector('.jg-title-audio[data-k="sfx"]').click(); document.querySelector('.jg-title-audio[data-k="music"]').click();`);
    await sleep(150);
    await client.screenshot('05_title_audio_muted.png');
    // Restore audio on
    await client.eval(`document.querySelector('.jg-title-audio[data-k="sfx"]').click(); document.querySelector('.jg-title-audio[data-k="music"]').click();`);
    await sleep(100);

    // Verify clicking dead "More games" wooden sign on title frame does nothing
    const moreGamesPt = await client.eval(`(() => {
      const f = document.querySelector('.jg-title-frame').getBoundingClientRect();
      return { x: f.x + f.width * 0.44, y: f.y + f.height * 0.81 };
    })()`);
    await client.mouseClick(moreGamesPt.x, moreGamesPt.y);
    await sleep(120);
    telemetry.titleScreen.moreGamesClickFlow = await client.eval(`window.__jellygo.getFlowState()`);

    // Preload story PNGs into browser cache so Story Card 0 paints instantly (we separately test weird viewports in viewport_telemetry)
    await client.eval(`Promise.all(['./assets/story/story-before-1.png', './assets/story/story-before.png'].map(u => new Promise(res => { const im = new Image(); im.onload = res; im.onerror = res; im.src = u; })))`);

    // 3. Click START -> Story Intro
    await client.eval(`document.querySelector('.jg-title-play').click()`);
    for (let i = 0; i < 120; i++) {
      const st = await client.eval(`(() => {
        const scr = document.querySelector('.jg-story-screen');
        const card = document.querySelector('.jg-story-card');
        const cs = card ? getComputedStyle(card) : null;
        return {
          flow: window.__jellygo.getFlowState(),
          scrHidden: scr?.classList.contains('hidden'),
          hidden: card?.classList.contains('hidden'),
          bgImg: cs?.backgroundImage || '',
        };
      })()`);
      if (st.flow.screen === 'story' && st.flow.storyPhase === 'cards' && !st.scrHidden && !st.hidden && st.bgImg.includes('story-before-1')) {
        break;
      }
      await sleep(40);
    }
    await sleep(80);
    const captureStoryCard = async (shotName, label) => {
      const info = await client.eval(`(() => {
        const card = document.querySelector('.jg-story-card');
        const skip = document.querySelector('.jg-story-skip');
        const cs = card ? getComputedStyle(card) : null;
        return {
          label: ${JSON.stringify(label)},
          flow: window.__jellygo.getFlowState(),
          cardHidden: card?.classList.contains('hidden'),
          cardRect: card ? card.getBoundingClientRect().toJSON() : null,
          bgImg: cs?.backgroundImage,
          bgSize: cs?.backgroundSize,
          bgPos: cs?.backgroundPosition,
          skipRect: skip ? { ...skip.getBoundingClientRect().toJSON(), fontSize: getComputedStyle(skip).fontSize } : null,
        };
      })()`);
      telemetry.storySequence.push(info);
      await client.screenshot(shotName);
    };

    await captureStoryCard('06_story_card0_before1.png', 'card0_before1');
    // Verify clicking story card does NOT advance early
    await client.mouseClick(640, 360);
    await sleep(60);

    // Wait for cards 1..4 (each ~2.6s)
    const waitStoryBg = async (targetNeedle, timeoutMs = 6000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        const pos = await client.eval(`(() => {
          const card = document.querySelector('.jg-story-card');
          return {
            flow: window.__jellygo.getFlowState(),
            bgPos: card ? getComputedStyle(card).backgroundPosition : '',
            bgImg: card ? getComputedStyle(card).backgroundImage : '',
            hidden: card?.classList.contains('hidden'),
          };
        })()`);
        if (targetNeedle(pos)) return pos;
        await sleep(120);
      }
      return null;
    };

    await waitStoryBg((p) => p.bgImg.includes('story-before.png') && p.bgPos.startsWith('0%'));
    await sleep(120);
    await captureStoryCard('07_story_card1_panel1_dup.png', 'card1_panel1_dup');

    await waitStoryBg((p) => p.bgPos.startsWith('100% 0%'));
    await sleep(120);
    await captureStoryCard('08_story_card2.png', 'card2');

    await waitStoryBg((p) => p.bgPos.startsWith('0% 100%'));
    await sleep(120);
    await captureStoryCard('09_story_card3.png', 'card3');

    await waitStoryBg((p) => p.bgPos.startsWith('100% 100%'));
    await sleep(120);
    await captureStoryCard('10_story_card4.png', 'card4');

    await waitStoryBg((p) => p.flow.storyPhase === 'demo', 8000);
    await client.eval(`window.__jellygo.stepSim(4.5)`);
    await sleep(150);
    await captureStoryCard('11_story_demo.png', 'demo');

    // Advance demo past 12.3s to reach 'after' card
    await client.eval(`window.__jellygo.stepSim(9.0)`);
    await waitStoryBg((p) => p.flow.storyPhase === 'after', 4000);
    await sleep(150);
    await captureStoryCard('12_story_after.png', 'after');

    // Wait for story to auto-transition to Level Select
    for (let i = 0; i < 40; i++) {
      const fl = await client.eval(`window.__jellygo.getFlowState()`);
      if (fl.screen === 'levels') break;
      await sleep(150);
    }
    await sleep(200);

    // 4. Level Switcher & Achievements
    await client.screenshot('13_level_select_page1.png');
    telemetry.levelSelect = await client.eval(`(() => {
      const modal = document.querySelector('.jg-levels-modal');
      const head = document.querySelector('.jg-modal-head');
      const grid = document.querySelector('.jg-level-grid');
      const cards = Array.from(document.querySelectorAll('.jg-lvl-card'));
      const mm = document.querySelector('.jg-minimap');
      const rowYs = [...new Set(cards.map(c => Math.round(c.getBoundingClientRect().y)))];
      return {
        modalRect: modal?.getBoundingClientRect().toJSON(),
        scrollHeight: modal?.scrollHeight,
        clientHeight: modal?.clientHeight,
        headRect: head?.getBoundingClientRect().toJSON(),
        gridRect: grid?.getBoundingClientRect().toJSON(),
        rows: rowYs.length,
        cardsPerRow: rowYs.map(ry => cards.filter(c => Math.round(c.getBoundingClientRect().y) === ry).length),
        unlockedCards: cards.filter(c => !c.classList.contains('locked')).length,
        cardFont: getComputedStyle(cards[0].querySelector('.num')).fontSize,
        minimapRect: mm?.getBoundingClientRect().toJSON(),
        previewLabel: document.querySelector('.jg-ls-preview-label')?.textContent,
      };
    })()`);

    // Flip to page 5 and hover L75
    await client.eval(`document.querySelector('[data-act="ls-page"][data-page="4"]').click()`);
    await sleep(120);
    const l75Pt = await client.eval(`(() => {
      const r = document.querySelector('[data-lid="l75"]').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    await client.mouseMove(l75Pt.x, l75Pt.y);
    await sleep(150);
    await client.screenshot('14_level_select_page5_minimap.png');

    // Open Achievements from Level Select
    await client.eval(`document.querySelector('[data-act="ls-achievements"]').click()`);
    await sleep(180);
    await client.screenshot('15_achievements_p1.png');
    await client.eval(`document.querySelector('[data-act="ach-next"]').click()`);
    await sleep(150);
    await client.screenshot('16_achievements_p2.png');
    await client.eval(`document.querySelector('[data-act="ach-close"]').click()`);
    await sleep(150);

    // Return to page 1 and click Level 1
    await client.eval(`document.querySelector('[data-act="ls-page"][data-page="0"]').click()`);
    await sleep(150);
    await client.eval(`document.querySelector('[data-lid="l1"]').click()`);
    await sleep(300);
    }

    // Helpers for building screen coordinates
    const ptOf = async (id) =>
      client.eval(`(() => {
        const s = window.__jellygo.getSim();
        const r = window.__jellygo.getRenderer();
        const b = s.buildingMap.get(${JSON.stringify(id)});
        return b ? r.worldToScreen(b.x, b.y) : null;
      })()`);

    const clearSel = async () => {
      await client.eval(`window.__jellygo.getInput().clearSelection()`);
      await sleep(60);
    };

    const selectBuilding = async (id) => {
      await clearSel();
      const pt = await ptOf(id);
      assert(pt, `Building ${id} not found`);
      await client.mouseClick(pt.x, pt.y);
      await sleep(120);
      return pt;
    };

    const sendClick = async (srcId, dstId, full = false) => {
      await selectBuilding(srcId);
      const dst = await ptOf(dstId);
      assert(dst, `Target ${dstId} not found`);
      if (full) await client.doubleClick(dst.x, dst.y);
      else await client.mouseClick(dst.x, dst.y);
      await sleep(100);
    };

    const radialCenterOf = async (titleStartsWith) =>
      client.eval(`(() => {
        const btn = Array.from(document.querySelectorAll('.jg-radial-btn')).find(el => el.title.startsWith(${JSON.stringify(titleStartsWith)}));
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, title: btn.title, badge: btn.querySelector('.jg-radial-badge')?.textContent };
      })()`);

    const waitVictory = async (maxStepLoops = 45) => {
      for (let i = 0; i < maxStepLoops; i++) {
        const st = await client.eval(`window.__jellygo.getSim().status`);
        if (st !== 'playing') break;
        await client.eval(`window.__jellygo.stepSim(1.5)`);
        await sleep(30);
      }
      const status = await client.eval(`window.__jellygo.getSim().status`);
      // Wait for victory beat (700ms) and rollup animation (~1600ms)
      await sleep(2600);
      return status;
    };

    const autoPlayToWin = async (maxRounds = 140, allowUpgrades = true) => {
      for (let round = 0; round < maxRounds; round++) {
        if ((await client.eval(`window.__jellygo.getSim().status`)) !== 'playing') break;
        await client.eval(`window.__jellygo.stepSim(1.5)`);
        if (allowUpgrades) {
          await client.eval(`(() => {
            const s = window.__jellygo.getSim();
            for (const b of s.buildings) {
              if (b.owner === 'blue' && b.type === 'barracks' && s.canUpgrade(b)) {
                const cost = s.getUpgradeCost(b.type, b.level + 1);
                if (b.n >= cost + 5 || b.n >= b.capacity * 0.8) s.upgradeBuilding(b);
              }
            }
          })()`);
        }
        const plan = await client.eval(`(() => {
          const s = window.__jellygo.getSim();
          const r = window.__jellygo.getRenderer();
          const blues = s.buildings.filter(b => b.owner === 'blue' && (b.type === 'barracks' || b.type === 'house') && !s.isBusy(b));
          if (blues.length === 0) return null;
          const sortedBlues = [...blues].sort((a, b) => b.n - a.n);
          const biggest = sortedBlues[0];
          const blueSum = blues.reduce((a, b) => a + b.n, 0);
          const activeHostileForts = s.buildings.filter(f => f.type === 'fort' && f.owner !== 'blue' && !f.frozen);
          const distToSeg = (px, py, ax, ay, bx, by) => {
            const dx = bx - ax, dy = by - ay;
            const len2 = dx * dx + dy * dy;
            if (len2 === 0) return Math.hypot(px - ax, py - ay);
            const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
            return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
          };
          const fortPadFor = (src, dst) => activeHostileForts.some(f => distToSeg(f.x, f.y, src.x, src.y, dst.x, dst.y) <= 170) ? 10 : 3;
          const hasBlueInFlight = (t) => s.units.some(u => u.owner === 'blue' && u.targetId === t.id && u.phase !== 'dead');
          const enemies = s.buildings.filter(b => b.owner !== 'blue' && b.owner !== 'neutral' && !hasBlueInFlight(b));
          const neutrals = s.buildings.filter(b => b.owner === 'neutral' && (b.type !== 'fort' || b.n <= 4) && !hasBlueInFlight(b));
          const needOf = (t, src = biggest) => Math.ceil(t.n * s.getEffectiveDefense(t)) + fortPadFor(src, t);
          neutrals.sort((a, b) => (needOf(a, biggest) + Math.hypot(a.x - biggest.x, a.y - biggest.y) * 0.04) - (needOf(b, biggest) + Math.hypot(b.x - biggest.x, b.y - biggest.y) * 0.04));
          enemies.sort((a, b) => (needOf(a, biggest) + Math.hypot(a.x - biggest.x, a.y - biggest.y) * 0.02) - (needOf(b, biggest) + Math.hypot(b.x - biggest.x, b.y - biggest.y) * 0.02));
          const totalEnemyDef = enemies.reduce((a, b) => a + needOf(b, biggest), 0);

          const nTgt = neutrals[0];
          if (nTgt && biggest.n >= needOf(nTgt, biggest) * 1.9 && needOf(nTgt, biggest) <= biggest.capacity * 0.85) {
            return { srcId: biggest.id, pt: r.worldToScreen(nTgt.x, nTgt.y), full: false };
          }
          const eTgt = enemies[0];
          if (eTgt && (neutrals.length === 0 || blueSum > 65)) {
            if (biggest.n * 0.5 >= needOf(eTgt, biggest)) {
              return { srcId: biggest.id, pt: r.worldToScreen(eTgt.x, eTgt.y), full: false };
            }
            if (blueSum * 0.5 >= needOf(eTgt, biggest) * 1.25 || blues.every(b => b.n >= b.capacity * 0.8)) {
              const full = (enemies.length === 1 && blueSum > needOf(eTgt, biggest) * 1.25) || blueSum > totalEnemyDef * 1.6;
              return { all: true, pt: r.worldToScreen(eTgt.x, eTgt.y), full };
            }
          }
          return null;
        })()`);
        if (plan) {
          if (plan.all) {
            await clearSel();
            await client.pressKey('Space', ' ', 32);
            if (plan.full) await client.doubleClick(plan.pt.x, plan.pt.y);
            else await client.mouseClick(plan.pt.x, plan.pt.y);
          } else if (plan.srcId) {
            await selectBuilding(plan.srcId);
            if (plan.full) await client.doubleClick(plan.pt.x, plan.pt.y);
            else await client.mouseClick(plan.pt.x, plan.pt.y);
          }
        }
      }
    };

    const inspect = async () => client.eval(INSPECT_EXPR);

    if (fromArg === 'l6') {
      telemetry.fonts = await client.eval(`Array.from(document.fonts).map(f => ({ family: f.family, weight: f.weight, style: f.style, status: f.status }))`);
      await client.eval(`window.__jellygo.loadLevel("l6")`);
      await sleep(300);
    } else {
    // ============ LEVEL 1 ============
    await sleep(250);
    await client.screenshot('17_l1_start_tutorial.png');
    telemetry.levels.l1 = { start: await inspect() };

    const l1b2 = await ptOf('l1_b2');
    await client.mouseMove(l1b2.x, l1b2.y);
    await sleep(120);
    await client.screenshot('18_l1_hover_infocard.png');
    telemetry.levels.l1.hoverInfoCard = await inspect();

    await selectBuilding('l1_b2');
    await sleep(160);
    await client.screenshot('19_l1_selected_radial.png');
    telemetry.levels.l1.selectedRadial = await inspect();

    // Pause menu
    await client.eval(`document.querySelector('.jg-pause-btn').click()`);
    await sleep(200);
    await client.screenshot('20_l1_pause_menu.png');
    telemetry.levels.l1.pauseCard = await client.eval(`(() => {
      const card = document.querySelector('.jg-pause-card');
      const items = ['.jg-p-resume', '.jg-p-restart', '.jg-p-levels', '.jg-p-skip-btn', '.jg-quality-row', '.jg-p-audio-row', '.jg-pause-foot-row'];
      const map = {};
      for (const s of items) {
        const el = document.querySelector(s);
        if (el) {
          const r = el.getBoundingClientRect();
          map[s] = { x: Number(r.x.toFixed(1)), y: Number(r.y.toFixed(1)), w: Number(r.width.toFixed(1)), h: Number(r.height.toFixed(1)), fontSize: getComputedStyle(el).fontSize };
        }
      }
      return { card: card?.getBoundingClientRect().toJSON(), items: map };
    })()`);
    await client.eval(`document.querySelector('[data-act="resume"]').click()`);
    await sleep(150);

    // Restart confirm
    await client.eval(`document.querySelector('.jg-restart-btn').click()`);
    await sleep(150);
    await client.screenshot('21_l1_restart_confirm.png');
    await client.eval(`document.querySelector('.jg-rp-no').click()`);
    await sleep(150);

    // Send 100% from l1_b2 to l1_b1
    await sendClick('l1_b2', 'l1_b1', true);
    await client.eval(`window.__jellygo.stepSim(1.6)`);
    await sleep(100);
    await client.screenshot('22_l1_midflight.png');

    const l1Status = await waitVictory();
    assert(l1Status === 'victory', `L1 did not win: ${l1Status}`);
    await client.screenshot('23_l1_victory.png');
    telemetry.levels.l1.victory = await client.eval(`(() => ({
      left: document.querySelector('.jg-v-left')?.textContent,
      upgrades: document.querySelector('.jg-v-upgrades')?.textContent,
      killed: document.querySelector('.jg-v-killed')?.textContent,
      time: document.querySelector('.jg-v-time')?.textContent,
      score: document.querySelector('.jg-v-score')?.textContent,
      starsEarned: document.querySelectorAll('.jg-v-star.earned').length,
      cardRect: document.querySelector('.jg-victory-card')?.getBoundingClientRect().toJSON(),
    }))()`);

    await client.eval(`document.querySelector('.jg-v-next').click()`);
    await sleep(300);

    // ============ LEVEL 2 ============
    assert((await client.eval('window.__jellygo.getSim().level.id')) === 'l2', 'Expected L2');
    await client.screenshot('24_l2_start_neutral.png');
    telemetry.levels.l2 = { start: await inspect() };

    const l2b2 = await ptOf('l2_b2');
    await selectBuilding('l2_b3');
    telemetry.levels.l2.selectedRadial = await inspect();
    const l2b1 = await ptOf('l2_b1');
    await client.mouseClick(l2b1.x, l2b1.y);
    for (let i = 0; i < 18; i++) {
      await client.eval(`window.__jellygo.stepSim(1.0)`);
      const st = await client.eval(`window.__jellygo.getTutorial().debugState().stepId`);
      if (st === 'select-all') break;
    }
    await sleep(150);
    await client.screenshot('25_l2_select_all_missing_bubble.png');
    telemetry.levels.l2.selectAllStep = await inspect();

    await client.pressKey('Space', ' ', 32);
    await sleep(120);
    await client.screenshot('26_l2_selected_all.png');
    await client.doubleClick(l2b2.x, l2b2.y);
    await client.eval(`window.__jellygo.stepSim(1.2)`);
    await sleep(100);
    await client.screenshot('27_l2_doubleclick_send.png');

    await autoPlayToWin(25, false);
    assert((await waitVictory()) === 'victory', 'L2 did not win');
    await client.eval(`document.querySelector('.jg-v-next').click()`);
    await sleep(300);

    // ============ LEVEL 3 ============
    assert((await client.eval('window.__jellygo.getSim().level.id')) === 'l3', 'Expected L3');
    await client.eval(`window.__jellygo.stepSim(13.5)`);
    await sleep(150);
    await client.screenshot('28_l3_upgrade_tutorial.png');
    telemetry.levels.l3 = { beforeUpgrade: await inspect() };

    await selectBuilding('l3_b2');
    await sleep(150);
    const upgPt = await radialCenterOf('Upgrade');
    if (upgPt) {
      await client.mouseMove(upgPt.x, upgPt.y);
      await sleep(120);
      await client.screenshot('29_l3_upgrade_radial_preview.png');
      telemetry.levels.l3.upgradePreview = await inspect();
      await client.mouseClick(upgPt.x, upgPt.y);
      await sleep(150);
    }
    await client.screenshot('30_l3_after_upgrade_production.png');
    telemetry.levels.l3.afterFirstUpgrade = await inspect();

    // Wait for upgrade 2 (cost 10 at 0.8/s -> ~13s), then wait for before-attack -> attack
    await client.eval(`window.__jellygo.stepSim(16.0)`);
    await selectBuilding('l3_b2');
    const upg2 = await radialCenterOf('Upgrade');
    if (upg2) await client.mouseClick(upg2.x, upg2.y);
    for (let k = 0; k < 25; k++) {
      await client.eval(`window.__jellygo.stepSim(2.5)`);
      const st = await client.eval(`window.__jellygo.getTutorial().debugState().stepId`);
      if (st === 'attack' || st === null) break;
    }
    await sendClick('l3_b2', 'l3_b1', true);
    await autoPlayToWin(25, true);
    assert((await waitVictory()) === 'victory', 'L3 did not win');
    await client.eval(`document.querySelector('.jg-v-next').click()`);
    await sleep(300);

    // ============ LEVEL 4 ============
    assert((await client.eval('window.__jellygo.getSim().level.id')) === 'l4', 'Expected L4');
    await sleep(200);
    await client.screenshot('31_l4_silent_tutorial.png');
    telemetry.levels.l4 = { start: await inspect() };

    await autoPlayToWin(90, true);
    assert((await waitVictory()) === 'victory', 'L4 did not win');
    await client.eval(`document.querySelector('.jg-v-next').click()`);
    await sleep(300);

    // ============ LEVEL 5 ============
    assert((await client.eval('window.__jellygo.getSim().level.id')) === 'l5', 'Expected L5');
    await sleep(200);
    const l5b2 = await ptOf('l5_b2');
    await client.mouseMove(l5b2.x, l5b2.y);
    await sleep(120);
    await client.screenshot('32_l5_fort_tutorial.png');
    telemetry.levels.l5 = { startFortHover: await inspect() };

    // Wait to accumulate enough jellies (2.0/s) and send a probe wave so fort fires
    await client.eval(`window.__jellygo.stepSim(12.0)`);
    await sendClick('l5_b1', 'l5_b2', false);
    await client.eval(`window.__jellygo.stepSim(2.5)`);
    await sleep(120);
    await client.screenshot('33_l5_fort_combat.png');
    telemetry.levels.l5.fortCombat = await inspect();

    // Send full waves to capture enemy fort
    for (let round = 0; round < 20; round++) {
      if ((await client.eval(`window.__jellygo.getSim().status`)) !== 'playing') break;
      await client.eval(`window.__jellygo.stepSim(18.0)`);
      await sendClick('l5_b1', 'l5_b2', true);
    }
    assert((await waitVictory()) === 'victory', 'L5 did not win');
    await client.eval(`document.querySelector('.jg-v-next').click()`);
    await sleep(300);

    // ============ LEVEL 6 ============
    } // end else !fromArg
    assert((await client.eval('window.__jellygo.getSim().level.id')) === 'l6', 'Expected L6');
    await client.eval(`window.__jellygo.stepSim(1.5)`);
    await client.pressKey('Space', ' ', 32);
    const l6b6 = await ptOf('l6_b6');
    await client.mouseMove(l6b6.x, l6b6.y);
    await sleep(120);
    await client.screenshot('34_l6_gameplay.png');
    telemetry.levels.l6 = { mid: await inspect() };

    const stateSnap = async () => await client.eval(`window.__jellygo.getSim().buildings.map(b => b.id+':'+b.owner[0]+b.level+'='+Math.round(b.n)).join(',')`);
    await autoPlayToWin(130, true);
    const l6St = await waitVictory();
    assert(l6St === 'victory', `L6 did not win: ${l6St} [${await stateSnap()}]`);
    await client.eval(`document.querySelector('.jg-v-next').click()`);
    await sleep(300);

    // ============ LEVEL 7 ============
    assert((await client.eval('window.__jellygo.getSim().level.id')) === 'l7', 'Expected L7');
    await autoPlayToWin(10, true);
    await client.pressKey('Space', ' ', 32);
    const l7b6 = await ptOf('l7_b6');
    await client.mouseMove(l7b6.x, l7b6.y);
    await sleep(120);
    await client.screenshot('35_l7_gameplay.png');
    telemetry.levels.l7 = { mid: await inspect() };

    await autoPlayToWin(180, true);
    const l7St = await waitVictory();
    assert(l7St === 'victory', `L7 did not win: ${l7St} [${await stateSnap()}]`);
    await client.eval(`document.querySelector('.jg-v-next').click()`);
    await sleep(300);

    // ============ LEVEL 8 ============
    assert((await client.eval('window.__jellygo.getSim().level.id')) === 'l8', 'Expected L8');
    await sleep(200);
    await client.screenshot('36_l8_lab_tutorial.png');
    const l8b1 = await ptOf('l8_b1');
    const l8b3 = await ptOf('l8_b3');
    await selectBuilding('l8_b2');
    await sleep(150);
    await client.screenshot('37_l8_lab_radial.png');
    telemetry.levels.l8 = { selectedRadial: await inspect() };

    const freezeBtn = await radialCenterOf('Freeze');
    assert(freezeBtn, 'L8 Freeze button not found');
    await client.mouseClick(freezeBtn.x, freezeBtn.y);
    await sleep(150);
    await client.screenshot('38_l8_lab_charging.png');

    await client.eval(`window.__jellygo.stepSim(15.5)`);
    await sleep(120);
    await client.screenshot('39_l8_lab_loaded.png');

    await selectBuilding('l8_b2');
    await client.mouseClick(l8b1.x, l8b1.y);
    await client.eval(`window.__jellygo.stepSim(0.2)`);
    await sleep(120);
    await client.screenshot('40_l8_freeze_fired.png');

    // Freeze second enemy fort l8_b3 to win L8
    await selectBuilding('l8_b2');
    const freezeBtn2 = await radialCenterOf('Freeze');
    if (freezeBtn2) await client.mouseClick(freezeBtn2.x, freezeBtn2.y);
    await client.eval(`window.__jellygo.stepSim(15.5)`);
    await selectBuilding('l8_b2');
    await client.mouseClick(l8b3.x, l8b3.y);
    const l8St = await waitVictory();
    assert(l8St === 'victory', `L8 did not win: ${l8St} [${await stateSnap()}]`);
    await client.eval(`document.querySelector('.jg-v-next').click()`);
    await sleep(300);

    // ============ LEVEL 9 ============
    assert((await client.eval('window.__jellygo.getSim().level.id')) === 'l9', 'Expected L9');
    await sleep(200);
    const l9b8 = await ptOf('l9_b8'); // blue lab (n=10)
    const l9b7 = await ptOf('l9_b7'); // red fort lvl 3 (n=30)
    const l9b10 = await ptOf('l9_b10'); // red fort lvl 3 (n=30)

    await client.mouseMove(l9b8.x, l9b8.y);
    await sleep(120);
    await client.screenshot('41_l9_hover_infocard.png');
    telemetry.levels.l9 = { hoverInfoCard: await inspect() };

    await selectBuilding('l9_b8');
    await sleep(150);
    await client.screenshot('42_l9_lab_radial_collision.png');
    telemetry.levels.l9.labSelectedRadial = await inspect();

    // Feed Lab from barracks so Lab has enough to upgrade (cost 15) + charge Infect (cost 30)
    await sendClick('l9_b2', 'l9_b8', true);
    await client.eval(`window.__jellygo.stepSim(12.0)`);
    await sendClick('l9_b2', 'l9_b8', true);
    await client.eval(`window.__jellygo.stepSim(10.0)`);

    // Upgrade Lab L0 -> L1
    await selectBuilding('l9_b8');
    const l9Upg1 = await radialCenterOf('Upgrade');
    assert(l9Upg1, 'L9 Lab Upgrade 1 not available');
    await client.mouseClick(l9Upg1.x, l9Upg1.y);
    await client.eval(`window.__jellygo.stepSim(1.0)`);

    // Ensure Lab >= 30 jellies, charge Infect
    await sendClick('l9_b2', 'l9_b8', true);
    await client.eval(`window.__jellygo.stepSim(12.0)`);
    await selectBuilding('l9_b8');
    const infectBtn = await radialCenterOf('Infect');
    assert(infectBtn, 'L9 Infect button not found');
    await client.mouseClick(infectBtn.x, infectBtn.y);
    await sleep(150);
    await client.screenshot('43_l9_infect_charging.png');

    await client.eval(`window.__jellygo.stepSim(15.5)`);
    await selectBuilding('l9_b8');
    await client.mouseClick(l9b7.x, l9b7.y);
    await client.eval(`window.__jellygo.stepSim(0.2)`);
    await sleep(120);
    await client.screenshot('44_l9_infect_fired.png');

    // Feed Lab more & final upgrade L1 -> L2
    for (let k = 0; k < 3; k++) {
      await client.eval(`window.__jellygo.stepSim(10.0)`);
      await sendClick('l9_b2', 'l9_b8', true);
      await client.eval(`window.__jellygo.stepSim(4.0)`);
    }
    await selectBuilding('l9_b8');
    const l9Upg2 = await radialCenterOf('Upgrade');
    assert(l9Upg2, 'L9 Lab Upgrade 2 not available');
    await client.mouseClick(l9Upg2.x, l9Upg2.y);
    await client.eval(`window.__jellygo.stepSim(1.0)`);

    // Ensure Lab >= 50 jellies for Capture
    for (let k = 0; k < 3; k++) {
      await client.eval(`window.__jellygo.stepSim(14.0)`);
      await sendClick('l9_b2', 'l9_b8', true);
      await client.eval(`window.__jellygo.stepSim(5.0)`);
    }
    await selectBuilding('l9_b8');
    await sleep(150);
    await client.screenshot('45_l9_capture_radial.png');
    telemetry.levels.l9.maxLabRadial = await inspect();

    const capBtn = await radialCenterOf('Capture');
    assert(capBtn, 'L9 Capture button not found');
    await client.mouseClick(capBtn.x, capBtn.y);
    await client.eval(`window.__jellygo.stepSim(15.5)`);
    await selectBuilding('l9_b8');
    await client.mouseClick(l9b10.x, l9b10.y);
    await client.eval(`window.__jellygo.stepSim(0.2)`);
    await sleep(150);
    await client.screenshot('46_l9_capture_fired.png');
    telemetry.levels.l9.completeStep = await inspect();

    // Finish remaining enemies on L9 (l9_b7 infected -> decaying; capture neutrals & finish l9_b1/l9_b7)
    await autoPlayToWin(120, true);
    for (let k = 0; k < 5; k++) {
      if ((await client.eval(`window.__jellygo.getSim().status`)) !== 'playing') break;
      await client.eval(`window.__jellygo.stepSim(20.0)`);
      await sendClick('l9_b2', 'l9_b8', true);
      await client.eval(`window.__jellygo.stepSim(4.0)`);
      await selectBuilding('l9_b8');
      const cap2 = (await radialCenterOf('Capture')) || (await radialCenterOf('Freeze'));
      if (cap2) {
        await client.mouseClick(cap2.x, cap2.y);
        await client.eval(`window.__jellygo.stepSim(15.5)`);
        const remEnemy = await client.eval(`(() => {
          const s = window.__jellygo.getSim();
          const r = window.__jellygo.getRenderer();
          const e = s.buildings.find(b => b.owner !== 'blue' && b.owner !== 'neutral');
          return e ? r.worldToScreen(e.x, e.y) : null;
        })()`);
        if (remEnemy) {
          await selectBuilding('l9_b8');
          await client.mouseClick(remEnemy.x, remEnemy.y);
        }
      }
      await autoPlayToWin(25, true);
    }
    const l9St = await waitVictory();
    assert(l9St === 'victory', `L9 did not win: ${l9St} [${await stateSnap()}]`);
    await client.screenshot('47_l9_victory.png');

    // ============ DEFEAT MODAL CHECK ============
    await client.eval(`window.__jellygo.loadLevel("l1")`);
    await sleep(250);
    await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const b = s.buildings.find(x => x.owner === 'blue');
      const red = s.buildings.find(x => x.owner === 'red');
      b.n = 1;
      red.n = 40;
      s.sendTroops(red, b, 1);
    })()`);
    for (let i = 0; i < 15 && (await client.eval(`window.__jellygo.getSim().status`)) === 'playing'; i++) {
      await client.eval(`window.__jellygo.stepSim(1.0)`);
    }
    await sleep(300);
    assert((await client.eval(`window.__jellygo.getSim().status`)) === 'defeat', 'Expected defeat');
    await client.screenshot('48_defeat_modal.png');
    telemetry.defeatModal = await client.eval(`(() => ({
      card: document.querySelector('.jg-defeat-card')?.getBoundingClientRect().toJSON(),
      skipBtn: document.querySelector('.jg-d-skip-btn')?.getBoundingClientRect().toJSON(),
    }))()`);

    // ============ >999 JELLY BUBBLE OVERFLOW REPRODUCTION ============
    // Case A: 1200 jellies, real double-click send -> 201 jellies vanish!
    await client.eval(`window.__jellygo.loadLevel("l7")`);
    await sleep(250);
    await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      s.buildingMap.get('l7_b2').n = 1200;
    })()`);
    const pSrc = await ptOf('l7_b2');
    const pDst = await ptOf('l7_b8');
    await client.mouseClick(pSrc.x, pSrc.y);
    await sleep(80);
    await client.doubleClick(pDst.x, pDst.y);
    await client.eval(`window.__jellygo.stepSim(1.0)`);
    await sleep(120);
    const caseA = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const src = s.buildingMap.get('l7_b2');
      const u = s.units.map(x => ({ id: x.id, n: x.n, phase: x.phase }));
      const sumAfter = src.n + s.units.reduce((a, x) => a + x.n, 0);
      return { case: '1200_double_click', beforeTotal: 1200, srcAfter: src.n, units: u, sumAfter, lostJellies: 1200 - sumAfter };
    })()`);
    telemetry.overflowRepro.push(caseA);
    await client.screenshot('49_overflow_1200_dblclick.png');

    // Case B: 2500 jellies, real double-click send -> 999 jellies vanish, 502 stranded!
    await client.eval(`window.__jellygo.loadLevel("l7")`);
    await sleep(250);
    await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      s.buildingMap.get('l7_b2').n = 2500;
    })()`);
    await client.mouseClick(pSrc.x, pSrc.y);
    await sleep(80);
    await client.doubleClick(pDst.x, pDst.y);
    await client.eval(`window.__jellygo.stepSim(1.0)`);
    await sleep(120);
    const caseB = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const src = s.buildingMap.get('l7_b2');
      const u = s.units.map(x => ({ id: x.id, n: x.n, phase: x.phase }));
      const sumAfter = src.n + s.units.reduce((a, x) => a + x.n, 0);
      return { case: '2500_double_click', beforeTotal: 2500, srcAfter: src.n, units: u, sumAfter, lostJellies: 2500 - sumAfter };
    })()`);
    telemetry.overflowRepro.push(caseB);
    await client.screenshot('50_overflow_2500_dblclick.png');

    // Case C: 2500 jellies, single 50% send (requests 1250 -> sends 999, strands 1501)
    await client.eval(`window.__jellygo.loadLevel("l7")`);
    await sleep(250);
    await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      s.buildingMap.get('l7_b2').n = 2500;
    })()`);
    await client.mouseClick(pSrc.x, pSrc.y);
    await sleep(80);
    await client.mouseClick(pDst.x, pDst.y);
    await client.eval(`window.__jellygo.stepSim(0.5)`);
    const caseC = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const src = s.buildingMap.get('l7_b2');
      return {
        case: '2500_single_50pct',
        requested: 1250,
        actualBubbleCount: s.units[0]?.n ?? 0,
        srcAfter: src.n,
        shortfall: 1250 - (s.units[0]?.n ?? 0),
      };
    })()`);
    telemetry.overflowRepro.push(caseC);

    // Case D: 2500 jellies, Shift+click 100% send (requests 2500 -> sends 999, leaves 1501)
    await client.eval(`window.__jellygo.loadLevel("l7")`);
    await sleep(250);
    await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      s.buildingMap.get('l7_b2').n = 2500;
    })()`);
    await client.mouseClick(pSrc.x, pSrc.y);
    await sleep(80);
    await client.mouseClick(pDst.x, pDst.y, 1, 8); // Shift modifier = 8
    await client.eval(`window.__jellygo.stepSim(0.5)`);
    const caseD = await client.eval(`(() => {
      const s = window.__jellygo.getSim();
      const src = s.buildingMap.get('l7_b2');
      return {
        case: '2500_shift_100pct',
        requested: 2500,
        actualBubbleCount: s.units[0]?.n ?? 0,
        srcAfter: src.n,
        shortfall: 2500 - (s.units[0]?.n ?? 0),
      };
    })()`);
    telemetry.overflowRepro.push(caseD);

    await fs.writeFile(TELEMETRY_PATH, JSON.stringify(telemetry, null, 2));
    console.log('PLAYTEST AUDIT COMPLETE.');
    console.log('Overflow Repro:', JSON.stringify(telemetry.overflowRepro));
    console.log('Errors:', telemetry.errors.length, 'Failed URLs:', telemetry.failedUrls.length);
  } finally {
    client?.close();
    if (chrome?.pid) {
      try {
        process.kill(-chrome.pid, 'SIGKILL');
      } catch {}
    }
    if (preview?.pid) {
      try {
        process.kill(-preview.pid, 'SIGKILL');
      } catch {}
    }
    await fs.rm(chromeProfile, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
