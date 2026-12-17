import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Rasterize SVG jobs to PNG references in headless Chrome (same engine that
// decodes SVG at runtime). Usage: node rasterize.mjs <jobs.json> <outdir>
// jobs.json: [{ "src": "assets/backgrounds/bg_559.svg", "out": "backgrounds/bg_559.png",
//               "width": 1600, "height": 1200 }]
// src is resolved under public/. out is resolved under outdir.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const [, , jobsPath, outDirArg] = process.argv;
if (!jobsPath || !outDirArg) { console.error('usage: rasterize.mjs <jobs.json> <outdir>'); process.exit(2); }
const REFS_DIR = path.resolve(outDirArg);
const jobs = JSON.parse(await fs.readFile(jobsPath, 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDPClient {
  constructor(wsUrl) { this.ws = new WebSocket(wsUrl); this.nextId = 1; this.pending = new Map(); }
  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
      this.ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        const p = this.pending.get(msg.id);
        if (p) { this.pending.delete(msg.id); msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result); }
      });
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expr) {
    const res = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(`Eval error: ${JSON.stringify(res.exceptionDetails)}`);
    return res.result?.value;
  }
  close() { this.ws.close(); }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/__baker.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html><html><body>refs</body></html>'); return; }
    if (req.method === 'POST' && url.pathname === '/__save') {
      const rel = url.searchParams.get('path') || '';
      const resolved = path.resolve(REFS_DIR, rel);
      if (!resolved.startsWith(REFS_DIR + path.sep)) { res.writeHead(403); res.end('forbidden'); return; }
      const chunks = []; for await (const ch of req) chunks.push(ch);
      await fs.mkdir(path.dirname(resolved), { recursive: true });
      await fs.writeFile(resolved, Buffer.concat(chunks));
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); return;
    }
    if (req.method === 'GET') {
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const resolved = path.resolve(PUBLIC_DIR, rel);
      if (!resolved.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); res.end('forbidden'); return; }
      const data = await fs.readFile(resolved);
      const ext = path.extname(resolved).toLowerCase();
      const mime = ext === '.svg' ? 'image/svg+xml' : ext === '.avif' ? 'image/avif' : ext === '.webp' ? 'image/webp' : 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': mime }); res.end(data); return;
    }
    res.writeHead(404); res.end('not found');
  } catch (err) { res.writeHead(500); res.end(String(err)); }
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const cdpPort = 9440 + (process.pid % 200);
const profileDir = `/tmp/opencode/size60refs_prof_${process.pid}`;
await fs.rm(profileDir, { recursive: true, force: true }).catch(() => {});
let chrome, client;
try {
  chrome = spawn('/usr/bin/google-chrome', ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`, `http://127.0.0.1:${port}/__baker.html`], { detached: true, stdio: 'ignore' });
  let wsUrl = null;
  for (let i = 0; i < 80 && !wsUrl; i++) {
    try { const res = await fetch(`http://127.0.0.1:${cdpPort}/json/list`); if (res.ok) { const list = await res.json(); wsUrl = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl; } } catch {}
    if (!wsUrl) await sleep(200);
  }
  if (!wsUrl) throw new Error('no CDP target');
  client = new CDPClient(wsUrl); await client.connect(); await client.send('Runtime.enable');
  const result = await client.eval(`(async () => {
    const jobs = ${JSON.stringify(jobs)};
    function loadImage(url) { return new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = () => reject(new Error('load '+url)); img.src = url; }); }
    const out = [];
    for (const job of jobs) {
      const img = await loadImage('/' + job.src);
      const c = document.createElement('canvas'); c.width = job.width; c.height = job.height;
      const ctx = c.getContext('2d'); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, job.width, job.height);
      const blob = await new Promise((resolve, reject) => c.toBlob((b) => b ? resolve(b) : reject(new Error('toBlob')), 'image/png'));
      const res = await fetch('/__save?path=' + encodeURIComponent(job.out), { method: 'POST', body: blob });
      if (!res.ok) throw new Error('save '+job.out+' '+res.status);
      out.push({src: job.src, out: job.out, bytes: blob.size});
    }
    return out;
  })()`);
  console.log(`rasterized ${result.length} refs`);
} finally {
  client?.close();
  if (chrome?.pid) { try { process.kill(-chrome.pid, 'SIGKILL'); } catch {} }
  server.close();
  await fs.rm(profileDir, { recursive: true, force: true }).catch(() => {});
}
