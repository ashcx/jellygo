import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnGpuChrome } from '../../scripts/chrome_gpu.mjs';

const REPORT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PREVIEW_PORT = 4203;
const CDP_PORT = 9235;
const CHROME_PROFILE = '/tmp/jg_chrome_report';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.css': 'text/css',
  '.js': 'application/javascript',
};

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
    await sleep(150);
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
        for (const fn of this.listeners.get(msg.method) || []) fn(msg.params);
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
}

async function main() {
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const safeRel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const fullPath = path.resolve(REPORT_DIR, safeRel);
      if (!fullPath.startsWith(REPORT_DIR)) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      const data = await fs.readFile(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404).end('Not found');
    }
  });

  await new Promise((resolve) => server.listen(PREVIEW_PORT, '127.0.0.1', resolve));
  await fs.rm(CHROME_PROFILE, { recursive: true, force: true }).catch(() => {});

  let chrome;
  let client;
  const errors = [];
  const failedUrls = [];

  try {
    chrome = await spawnGpuChrome(
      '/usr/bin/google-chrome',
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${CDP_PORT}`,
        `--user-data-dir=${CHROME_PROFILE}`,
        'about:blank',
      ],
      { detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let pageTarget = null;
    for (let i = 0; i < 60 && !pageTarget; i++) {
      const targets = await (await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      pageTarget = targets.find((t) => t.type === 'page') || null;
      if (!pageTarget) await sleep(150);
    }
    if (!pageTarget) throw new Error('Chrome CDP target not found');

    client = new CDPClient(pageTarget.webSocketDebuggerUrl);
    await client.connect();
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    await client.send('Network.enable');

    client.on('Runtime.exceptionThrown', (p) => {
      errors.push(`RuntimeException: ${p.exceptionDetails?.text || JSON.stringify(p)}`);
    });
    client.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') errors.push(`ConsoleError: ${JSON.stringify(p.args)}`);
    });
    client.on('Network.responseReceived', (p) => {
      if (p.response.status >= 400) failedUrls.push(`${p.response.status} ${p.response.url}`);
    });
    client.on('Network.loadingFailed', (p) => {
      if (!p.canceled) failedUrls.push(`FAILED ${p.errorText}`);
    });

    await client.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await client.send('Page.navigate', { url: `http://127.0.0.1:${PREVIEW_PORT}/index.html` });
    await sleep(800);

    // Screenshot 1: Top Executive Summary view
    const shotTop = await client.send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile('/tmp/jg_report_check.png', Buffer.from(shotTop.data, 'base64'));

    // Force eager image loading & scroll down so all lazy images fetch & decode
    await client.eval(`(() => {
      document.querySelectorAll('img').forEach(img => { img.loading = 'eager'; });
    })()`);
    const docH = await client.eval('document.documentElement.scrollHeight');
    for (let y = 0; y <= docH; y += 700) {
      await client.eval(`window.scrollTo(0, ${y})`);
      await sleep(80);
    }
    await sleep(500);

    // Verify every single <img> decoded properly
    const imgStatus = await client.eval(`(() => {
      const imgs = Array.from(document.querySelectorAll('img')).filter(i => i.getAttribute('src'));
      const broken = imgs.filter(i => !i.complete || i.naturalWidth === 0).map(i => i.getAttribute('src'));
      return { total: imgs.length, broken };
    })()`);
    if (imgStatus.broken.length > 0) {
      throw new Error(`Broken images: ${JSON.stringify(imgStatus.broken)}`);
    }

    // Capture Section 4 Non-Gameplay UI Redesign Blueprint
    await client.eval(`document.getElementById('ui-redesign').scrollIntoView({ behavior: 'instant' })`);
    await sleep(200);
    const shotRedesign = await client.send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile('/tmp/jg_report_redesign.png', Buffer.from(shotRedesign.data, 'base64'));

    // Capture Section 4F Building Speech Bubbles & Status Cues
    await client.eval(`document.getElementById('building-cues').scrollIntoView({ behavior: 'instant' })`);
    await sleep(250);
    const shotCues = await client.send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile('/tmp/jg_report_cues.png', Buffer.from(shotCues.data, 'base64'));

    // Test interactive filter controls
    await client.eval(`document.getElementById('issue-catalog').scrollIntoView({ behavior: 'instant' })`);
    await sleep(200);
    const shotCatalog = await client.send('Page.captureScreenshot', { format: 'png' });
    await fs.writeFile('/tmp/jg_report_catalog.png', Buffer.from(shotCatalog.data, 'base64'));

    const filterCheck = await client.eval(`(() => {
      const visibleCount = () => document.querySelectorAll('.issue-card:not(.hidden)').length;
      const initial = visibleCount();
      document.querySelector('.chip-group[data-filter-type="sev"] .chip[data-val="Critical"]').click();
      const critOnly = visibleCount();
      document.querySelector('.chip-group[data-filter-type="cat"] .chip[data-val="Tutorials"]').click();
      const critTut = visibleCount();
      document.querySelector('.chip-group[data-filter-type="sev"] .chip[data-val="all"]').click();
      document.querySelector('.chip-group[data-filter-type="cat"] .chip[data-val="all"]').click();
      const restored = visibleCount();
      return { initial, critOnly, critTut, restored, label: document.getElementById('issue-count').textContent };
    })()`);
    if (filterCheck.critOnly >= filterCheck.initial || filterCheck.critTut >= filterCheck.critOnly || filterCheck.restored !== filterCheck.initial) {
      throw new Error(`Filter test failed: ${JSON.stringify(filterCheck)}`);
    }

    // Test Lightbox open -> Next -> Escape close
    await client.eval(`document.querySelector('.thumb[data-lightbox]').click()`);
    await sleep(150);
    const lbOpenSrc1 = await client.eval(`document.getElementById('lightbox').classList.contains('open') ? document.getElementById('lb-img').getAttribute('src') : null`);
    await client.eval(`document.getElementById('lb-next').click()`);
    await sleep(100);
    const lbOpenSrc2 = await client.eval(`document.getElementById('lb-img').getAttribute('src')`);
    await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(100);
    const lbClosed = await client.eval(`!document.getElementById('lightbox').classList.contains('open')`);
    if (!lbOpenSrc1 || !lbOpenSrc2 || lbOpenSrc1 === lbOpenSrc2 || !lbClosed) {
      throw new Error(`Lightbox test failed: src1=${lbOpenSrc1} src2=${lbOpenSrc2} closed=${lbClosed}`);
    }

    if (errors.length > 0 || failedUrls.length > 0) {
      throw new Error(`Browser errors detected: errors=${JSON.stringify(errors)} failedUrls=${JSON.stringify(failedUrls)}`);
    }

    console.log('REPORT VERIFIED CLEAN:', JSON.stringify({
      imagesVerified: imgStatus.total,
      brokenImages: imgStatus.broken.length,
      filterCheck,
      lightboxCheck: { lbOpenSrc1, lbOpenSrc2, lbClosed },
      errors: errors.length,
      failedUrls: failedUrls.length,
    }));
  } finally {
    client?.ws?.close();
    if (chrome?.pid) {
      try {
        process.kill(-chrome.pid, 'SIGKILL');
      } catch {}
    }
    server.close();
    await fs.rm(CHROME_PROFILE, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
