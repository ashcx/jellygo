import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertGpuRenderer, spawnGpuChrome } from './chrome_gpu.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'public/assets/previews');
const PORT = 4313;
const CDP_PORT = 9313;

function parseArgs(argv) {
  let crf = 28;
  let keepPngDir = null;
  let concurrency = 4;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--crf' && argv[i + 1]) {
      crf = Number.parseInt(argv[++i], 10);
      if (!Number.isFinite(crf) || crf < 0 || crf > 63) throw new Error(`Invalid --crf: ${argv[i]}`);
    } else if (arg === '--keep-png-dir' && argv[i + 1]) {
      keepPngDir = path.resolve(argv[++i]);
    } else if (arg === '--concurrency' && argv[i + 1]) {
      concurrency = Number.parseInt(argv[++i], 10);
      if (!Number.isFinite(concurrency) || concurrency < 1) throw new Error(`Invalid --concurrency: ${argv[i]}`);
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  return { crf, keepPngDir, concurrency };
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-400)}`));
    });
  });
}

async function encodeAvif(inPng, outAvif, crf) {
  await runFfmpeg([
    '-v', 'error', '-y', '-i', inPng,
    '-vf', 'scale=out_color_matrix=bt601:out_range=full',
    '-pix_fmt', 'yuv420p',
    '-color_range', 'pc', '-colorspace', 'bt470bg',
    '-color_primaries', 'bt709', '-color_trc', 'iec61966-2-1',
    '-c:v', 'libaom-av1', '-still-picture', '1',
    '-crf', String(crf), '-b:v', '0', '-cpu-used', '4',
    '-frames:v', '1', outAvif,
  ]);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForHttp(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {}
    await sleep(200);
  }
  throw new Error(`Timeout waiting for ${url}`);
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
      throw new Error(`Eval exception: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  close() {
    this.ws.close();
  }
}

async function main() {
  const { crf, keepPngDir, concurrency } = parseArgs(process.argv.slice(2));
  await fs.mkdir(OUT_DIR, { recursive: true });
  const profileDir = '/tmp/jg_previews_prof';
  await fs.rm(profileDir, { recursive: true, force: true }).catch(() => {});
  const pngDir = keepPngDir ?? (await fs.mkdtemp(path.join(os.tmpdir(), 'jg-preview-pngs-')));
  const stageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jg-preview-avif-'));
  await fs.mkdir(pngDir, { recursive: true });

  let preview = spawn(
    path.join(ROOT, 'node_modules/.bin/vite'),
    ['preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let chrome;
  let client;
  try {
    await waitForHttp(`http://127.0.0.1:${PORT}/`);
    chrome = await spawnGpuChrome(
      '/usr/bin/google-chrome',
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${profileDir}`,
        `http://127.0.0.1:${PORT}/?level=l1&preview=1&unlockAll=1`,
      ],
      { detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let target = null;
    for (let i = 0; i < 60 && !target; i++) {
      try {
        const res = await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/list`, 2000);
        const list = await res.json();
        target = list.find((t) => t.type === 'page' && t.url.includes(`:${PORT}`)) || null;
      } catch {}
      if (!target) await sleep(200);
    }
    if (!target) throw new Error('Chrome CDP page target not found');

    client = new CDPClient(target.webSocketDebuggerUrl);
    await client.connect();
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 560,
      height: 420,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await client.eval('window.dispatchEvent(new Event("resize"))');

    for (let i = 0; i < 60; i++) {
      const ok = await client.eval('Boolean(window.__jellygo && window.__jellygo.getSim())');
      if (ok) break;
      await sleep(200);
    }
    assertGpuRenderer(
      await client.eval('window.__jellygo.getPerfStats().glRenderer'),
      'render_level_previews WebGL renderer',
    );
    await client.eval('window.dispatchEvent(new Event("resize"))');
    await client.eval('document.fonts.ready');
    await sleep(150);

    const pngHashes = new Set();
    const previewIds = [...Array.from({ length: 75 }, (_, i) => `l${i + 1}`), 'l76'];
    for (let i = 0; i < previewIds.length; i++) {
      const lid = previewIds[i];
      const ok = await client.eval(`window.__jellygo.loadLevel(${JSON.stringify(lid)})`);
      if (!ok) throw new Error(`loadLevel(${lid}) returned false`);
      await client.eval(
        'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))',
      );
      await sleep(100);
      const { data } = await client.send('Page.captureScreenshot', { format: 'png' });
      const buf = Buffer.from(data, 'base64');
      if (buf.length < 10000) {
        throw new Error(`Preview ${lid}.png too small: ${buf.length} bytes`);
      }
      pngHashes.add(createHash('sha256').update(buf).digest('hex'));
      await fs.writeFile(path.join(pngDir, `${lid}.png`), buf);
      if ((i + 1) % 15 === 0) console.log(`Captured ${i + 1}/76 lossless PNGs`);
    }

    if (pngHashes.size !== 76) {
      throw new Error(`Expected 76 unique preview PNGs, got ${pngHashes.size}`);
    }

    // Stop browser/server before CPU-heavy AVIF encoding.
    client.close();
    client = null;
    if (chrome?.pid) {
      try {
        process.kill(-chrome.pid, 'SIGKILL');
      } catch {}
      chrome = null;
    }
    if (preview?.pid) {
      try {
        process.kill(-preview.pid, 'SIGKILL');
      } catch {}
      preview = null;
    }

    const avifHashes = new Set();
    let nextIdx = 0;
    let encodedCount = 0;
    const workerCount = Math.min(concurrency, previewIds.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (nextIdx < previewIds.length) {
        const lid = previewIds[nextIdx++];
        const inPng = path.join(pngDir, `${lid}.png`);
        const outAvif = path.join(stageDir, `${lid}.avif`);
        await encodeAvif(inPng, outAvif, crf);
        const buf = await fs.readFile(outAvif);
        if (buf.length < 2000) {
          throw new Error(`Preview ${lid}.avif too small: ${buf.length} bytes`);
        }
        avifHashes.add(createHash('sha256').update(buf).digest('hex'));
        encodedCount++;
        if (encodedCount % 15 === 0) console.log(`Encoded ${encodedCount}/76 AVIF previews (crf=${crf})`);
      }
    });
    await Promise.all(workers);

    if (avifHashes.size !== 76) {
      throw new Error(`Expected 76 unique preview AVIFs, got ${avifHashes.size}`);
    }

    for (const lid of previewIds) {
      await fs.copyFile(path.join(stageDir, `${lid}.avif`), path.join(OUT_DIR, `${lid}.avif`));
      await fs.rm(path.join(OUT_DIR, `${lid}.webp`), { force: true });
    }
    console.log(`Generated 76/76 unique 560x420 AVIF map previews (crf=${crf}) cleanly.`);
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
    await fs.rm(profileDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
    if (!keepPngDir) {
      await fs.rm(pngDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

await main();
