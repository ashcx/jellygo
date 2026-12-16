import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'public/assets/previews');
const PORT = 4313;
const CDP_PORT = 9313;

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
  await fs.mkdir(OUT_DIR, { recursive: true });
  const profileDir = '/tmp/jg_previews_prof';
  await fs.rm(profileDir, { recursive: true, force: true }).catch(() => {});

  const preview = spawn(
    path.join(ROOT, 'node_modules/.bin/vite'),
    ['preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  let chrome;
  let client;
  try {
    await waitForHttp(`http://127.0.0.1:${PORT}/`);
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

    for (let i = 0; i < 60; i++) {
      const ok = await client.eval('Boolean(window.__jellygo && window.__jellygo.getSim())');
      if (ok) break;
      await sleep(200);
    }
    await client.eval('document.fonts.ready');
    await sleep(150);

    const hashes = new Set();
    const previewIds = [...Array.from({ length: 75 }, (_, i) => `l${i + 1}`), 'l76'];
    for (let i = 0; i < previewIds.length; i++) {
      const lid = previewIds[i];
      await client.eval(`window.__jellygo.loadLevel(${JSON.stringify(lid)})`);
      await client.eval(
        'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))',
      );
      await sleep(90);
      const { data } = await client.send('Page.captureScreenshot', { format: 'webp', quality: 82 });
      const buf = Buffer.from(data, 'base64');
      if (buf.length < 3000) {
        throw new Error(`Preview ${lid}.webp too small: ${buf.length} bytes`);
      }
      hashes.add(createHash('sha256').update(buf).digest('hex'));
      await fs.writeFile(path.join(OUT_DIR, `${lid}.webp`), buf);
      if ((i + 1) % 15 === 0) console.log(`Rendered ${i + 1}/76 previews`);
    }

    if (hashes.size !== 76) {
      throw new Error(`Expected 76 unique preview images, got ${hashes.size}`);
    }
    console.log('Generated 76/76 unique 560x420 WebP map previews cleanly.');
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
  }
}

await main();
