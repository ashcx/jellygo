// Pipeline: prepare_assets.py -> bake_assets.mjs (this file) -> optimize_package.py
// -> npm run build -> gate_size60.mjs. optimize_package.py applies the size60
// per-asset encodes/deletions; do not ship bake_assets output directly.
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnGpuChrome } from './chrome_gpu.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const ATLAS_DIR = path.join(PUBLIC_DIR, 'assets/atlas');

const ATLAS_SCALE = 2;
const MAX_PAGE_DIM = 2048;
const TILE_GUTTER = 2;

const SPRITE_NAMES = [
  'building_shadow',
  'selection_ring',
  'fort_range',
  'jelly_fill',
  'jelly_glass',
  'jelly_bubble',
  'lab_bar_freeze',
  'lab_bar_infect',
  'lab_bar_capture',
  'lab_bar_gloss',
  'lab_bar_fill_freeze',
  'lab_bar_fill_infect',
  'lab_bar_fill_capture',
  'lab_bar_charged_freeze',
  'lab_bar_charged_infect',
  'lab_bar_charged_capture',
  'lab_glow_freeze',
  'lab_glow_infect',
  'lab_glow_capture',
  'overlay_ice',
  'overlay_slime',
  'upgrade_arrow',
  'bonus_production',
  'bonus_defense',
  'bonus_speed',
  'bonus_badge_production',
  'bonus_badge_defense',
  'bonus_badge_speed',
];

const CUE_NAMES = ['sleep_z', 'help_bubble', 'help_text', 'boss_bubble', 'boss_text', 'idle_pupil'];

const HAT_NAMES = [
  'headband',
  'horns',
  'angel',
  'gentleman',
  'viking',
  'comrad',
  'emo',
  'pirate',
  'king',
  'student',
  'napoleon',
  'america',
  'fbi',
  'wizard',
  'cowboy',
  'helmet',
  'boss_pirate',
];

const BUILDING_KEYS = [
  { key: 'house_l0', hasCustomOverlays: true },
  { key: 'barracks_l0', hasCustomOverlays: true },
  { key: 'barracks_l1', hasCustomOverlays: true },
  { key: 'barracks_l2', hasCustomOverlays: true },
  { key: 'barracks_l3', hasCustomOverlays: true },
  { key: 'barracks_l4', hasCustomOverlays: true },
  { key: 'fort_l0', hasCustomOverlays: true },
  { key: 'fort_l1', hasCustomOverlays: true },
  { key: 'fort_l2', hasCustomOverlays: true },
  { key: 'fort_l3', hasCustomOverlays: true },
  { key: 'fort_l4', hasCustomOverlays: true },
  { key: 'lab_l0', hasCustomOverlays: true },
  { key: 'lab_l1', hasCustomOverlays: true },
  { key: 'lab_l2', hasCustomOverlays: true },
  { key: 'boss_l0', hasCustomOverlays: false },
];

async function readFactionCss() {
  const typesSrc = await fs.readFile(path.join(ROOT, 'src/game/types.ts'), 'utf8');
  const match = typesSrc.match(/export const FACTION_CSS[^=]*=\s*\{([\s\S]*?)\};/);
  if (!match) throw new Error('Could not find FACTION_CSS in src/game/types.ts');
  const out = {};
  for (const m of match[1].matchAll(/(\w+)\s*:\s*'([^']+)'/g)) {
    out[m[1]] = m[2];
  }
  return out;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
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
  throw new Error(`Timeout waiting for CDP on port ${cdpPort}`);
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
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
      }
    });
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
      throw new Error(`Eval error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  close() {
    this.ws.close();
  }
}

async function startBakerServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/__baker.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body>baker</body></html>');
        return;
      }
      if (req.method === 'POST' && url.pathname === '/__save') {
        const rel = url.searchParams.get('path') || '';
        const resolved = path.resolve(PUBLIC_DIR, rel);
        if (!resolved.startsWith(PUBLIC_DIR + path.sep)) {
          res.writeHead(403);
          res.end('forbidden');
          return;
        }
        const chunks = [];
        for await (const ch of req) chunks.push(ch);
        await fs.mkdir(path.dirname(resolved), { recursive: true });
        await fs.writeFile(resolved, Buffer.concat(chunks));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
        return;
      }
      if (req.method === 'GET') {
        const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
        const resolved = path.resolve(PUBLIC_DIR, rel);
        if (!resolved.startsWith(PUBLIC_DIR + path.sep)) {
          res.writeHead(403);
          res.end('forbidden');
          return;
        }
        const data = await fs.readFile(resolved);
        const ext = path.extname(resolved).toLowerCase();
        const mime =
          ext === '.svg'
            ? 'image/svg+xml'
            : ext === '.webp'
              ? 'image/webp'
              : ext === '.png'
                ? 'image/png'
                : ext === '.json'
                  ? 'application/json'
                  : 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': mime });
        res.end(data);
        return;
      }
      res.writeHead(404);
      res.end('not found');
    } catch (err) {
      res.writeHead(500);
      res.end(String(err));
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return { server, port: addr.port };
}

async function main() {
  const factionCss = await readFactionCss();
  const frames = [];
  for (const s of SPRITE_NAMES) frames.push({ id: `sprite:${s}`, url: `/assets/sprites/${s}.svg` });
  for (const c of CUE_NAMES) frames.push({ id: `cue:${c}`, url: `/assets/cues/${c}.svg` });
  for (const h of HAT_NAMES) frames.push({ id: `hat:${h}`, url: `/assets/hats/${h}.svg` });
  frames.push({ id: 'missile:gloss', url: '/assets/sprites/missile_gloss.svg' });
  for (const [owner, color] of Object.entries(factionCss)) {
    frames.push({ id: `missile:${owner}`, url: '/assets/sprites/missile_body.svg', replaceColor: color });
  }
  for (const { key, hasCustomOverlays } of BUILDING_KEYS) {
    const parts = hasCustomOverlays
      ? ['color', 'glow', 'shell', 'sleep_shell', 'help_shell', 'idle_shell', 'ice', 'slime']
      : ['color', 'glow', 'shell', 'idle_shell'];
    for (const p of parts) {
      frames.push({ id: `bldg:${key}:${p}`, url: `/assets/buildings/${key}_${p}.svg` });
    }
  }

  const bgFiles = (await fs.readdir(path.join(PUBLIC_DIR, 'assets/backgrounds')))
    .filter((f) => /^bg_\d+\.svg$/.test(f))
    .sort();
  const webpJobs = [
    ...bgFiles.map((f) => ({
      src: `/assets/backgrounds/${f}`,
      outRel: `assets/backgrounds/${f.replace(/\.svg$/, '.webp')}`,
      width: 1600,
      height: 1200,
      quality: 0.86,
    })),
    {
      src: '/assets/ui/menu_bg.svg',
      outRel: 'assets/ui/menu_bg.webp',
      width: 1600,
      height: 1200,
      quality: 0.90,
    },
    {
      src: '/assets/ui/level_screen_bg.svg',
      outRel: 'assets/ui/level_screen_bg.webp',
      width: 1600,
      height: 1200,
      quality: 0.90,
    },
  ];

  await fs.rm(ATLAS_DIR, { recursive: true, force: true });
  await fs.mkdir(ATLAS_DIR, { recursive: true });

  const { server, port } = await startBakerServer();
  const cdpPort = 9340 + (process.pid % 200);
  const profileDir = `/tmp/jg_bake_prof_${process.pid}`;
  await fs.rm(profileDir, { recursive: true, force: true }).catch(() => {});

  let chrome;
  let client;
  try {
    chrome = await spawnGpuChrome(
      '/usr/bin/google-chrome',
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${profileDir}`,
        `http://127.0.0.1:${port}/__baker.html`,
      ],
      { detached: true, stdio: 'ignore' },
    );

    const wsUrl = await waitForCdpTarget(cdpPort);
    client = new CDPClient(wsUrl);
    await client.connect();
    await client.send('Runtime.enable');

    const result = await client.eval(`(async () => {
      const SCALE = ${ATLAS_SCALE};
      const MAX_DIM = ${MAX_PAGE_DIM};
      const GUTTER = ${TILE_GUTTER};
      const framesSpec = ${JSON.stringify(frames)};
      const webpJobs = ${JSON.stringify(webpJobs)};

      function loadImage(url) {
        return new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error('Load failed: ' + url));
          img.src = url;
        });
      }

      async function saveBlob(outRel, blob) {
        const res = await fetch('/__save?path=' + encodeURIComponent(outRel), {
          method: 'POST',
          body: blob,
        });
        if (!res.ok) throw new Error('Save failed for ' + outRel + ': ' + res.status);
      }

      function canvasToWebpBlob(canvas, quality) {
        return new Promise((resolve, reject) => {
          canvas.toBlob((blob) => {
            if (!blob) reject(new Error('toBlob failed'));
            else resolve(blob);
          }, 'image/webp', quality);
        });
      }

      const missileSvg = await (await fetch('/assets/sprites/missile_body.svg')).text();

      const rasterized = [];
      for (const spec of framesSpec) {
        let imgUrl = spec.url;
        let revokeUrl = null;
        if (spec.replaceColor) {
          const svg = missileSvg.replaceAll('#b70000', spec.replaceColor);
          revokeUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
          imgUrl = revokeUrl;
        }
        const img = await loadImage(imgUrl);
        if (revokeUrl) URL.revokeObjectURL(revokeUrl);

        const w = Math.max(1, img.naturalWidth || img.width || 128);
        const h = Math.max(1, img.naturalHeight || img.height || 128);
        const cw = Math.round(w * SCALE);
        const ch = Math.round(h * SCALE);

        const c = document.createElement('canvas');
        c.width = cw;
        c.height = ch;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, cw, ch);

        const data = ctx.getImageData(0, 0, cw, ch).data;
        let minX = cw, minY = ch, maxX = -1, maxY = -1;
        for (let y = 0; y < ch; y++) {
          const row = y * cw * 4;
          for (let x = 0; x < cw; x++) {
            if (data[row + x * 4 + 3] > 0) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }

        let trimX = 0, trimY = 0, tw = 1, th = 1;
        if (maxX >= minX && maxY >= minY) {
          minX = Math.max(0, minX - 1);
          minY = Math.max(0, minY - 1);
          maxX = Math.min(cw - 1, maxX + 1);
          maxY = Math.min(ch - 1, maxY + 1);
          trimX = minX;
          trimY = minY;
          tw = maxX - minX + 1;
          th = maxY - minY + 1;
        }

        rasterized.push({
          id: spec.id,
          canvas: c,
          trimX,
          trimY,
          w: tw,
          h: th,
          origW: cw / SCALE,
          origH: ch / SCALE,
        });
      }

      // Pack sorted descending by height then width into <= 2048x2048 shelf pages
      rasterized.sort((a, b) => (b.h - a.h) || (b.w - a.w));

      const pages = [];
      let curPage = { items: [], x: GUTTER, y: GUTTER, rowH: 0, maxUsedX: 0, maxUsedY: 0 };
      pages.push(curPage);

      for (const item of rasterized) {
        if (item.w + GUTTER * 2 > MAX_DIM || item.h + GUTTER * 2 > MAX_DIM) {
          throw new Error('Item exceeds MAX_DIM: ' + item.id + ' ' + item.w + 'x' + item.h);
        }
        if (curPage.x + item.w + GUTTER > MAX_DIM) {
          curPage.x = GUTTER;
          curPage.y += curPage.rowH + GUTTER;
          curPage.rowH = 0;
        }
        if (curPage.y + item.h + GUTTER > MAX_DIM) {
          curPage = { items: [], x: GUTTER, y: GUTTER, rowH: 0, maxUsedX: 0, maxUsedY: 0 };
          pages.push(curPage);
        }
        const px = curPage.x;
        const py = curPage.y;
        curPage.items.push({ ...item, px, py });
        curPage.x += item.w + GUTTER;
        curPage.rowH = Math.max(curPage.rowH, item.h);
        curPage.maxUsedX = Math.max(curPage.maxUsedX, px + item.w + GUTTER);
        curPage.maxUsedY = Math.max(curPage.maxUsedY, py + item.h + GUTTER);
      }

      const manifestPages = [];
      const manifestFrames = {};
      for (let pi = 0; pi < pages.length; pi++) {
        const pg = pages[pi];
        const pw = Math.min(MAX_DIM, Math.max(2, pg.maxUsedX));
        const ph = Math.min(MAX_DIM, Math.max(2, pg.maxUsedY));
        const pCanvas = document.createElement('canvas');
        pCanvas.width = pw;
        pCanvas.height = ph;
        const pCtx = pCanvas.getContext('2d');
        for (const it of pg.items) {
          pCtx.drawImage(it.canvas, it.trimX, it.trimY, it.w, it.h, it.px, it.py, it.w, it.h);
          manifestFrames[it.id] = {
            page: pi,
            x: it.px,
            y: it.py,
            w: it.w,
            h: it.h,
            trimX: it.trimX,
            trimY: it.trimY,
            origW: it.origW,
            origH: it.origH,
          };
        }
        const file = 'core-atlas-' + pi + '.webp';
        const blob = await canvasToWebpBlob(pCanvas, 0.92);
        await saveBlob('assets/atlas/' + file, blob);
        manifestPages.push({ file, width: pw, height: ph, bytes: blob.size });
      }

      const manifest = {
        version: 1,
        scale: SCALE,
        pages: manifestPages.map(({ file, width, height }) => ({ file, width, height })),
        frames: manifestFrames,
      };
      await saveBlob('assets/atlas/core-atlas.json', new Blob([JSON.stringify(manifest)], { type: 'application/json' }));

      let webpBytes = 0;
      for (const job of webpJobs) {
        const img = await loadImage(job.src);
        const c = document.createElement('canvas');
        c.width = job.width;
        c.height = job.height;
        const ctx = c.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, job.width, job.height);
        const blob = await canvasToWebpBlob(c, job.quality);
        webpBytes += blob.size;
        await saveBlob(job.outRel, blob);
      }

      return {
        frameCount: Object.keys(manifestFrames).length,
        pages: manifestPages,
        webpCount: webpJobs.length,
        webpBytes,
      };
    })()`);

    console.log(
      `Baked ${result.frameCount} atlas frames into ${result.pages.length} page(s): ${JSON.stringify(result.pages)}, plus ${result.webpCount} WebPs (${Math.round(result.webpBytes / 1024)} KB total)`,
    );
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
    await fs.rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
