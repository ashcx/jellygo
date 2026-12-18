import { spawn } from 'node:child_process';
import fs from 'node:fs';

export const GPU_CHROME_ARGS = ['--no-first-run', '--use-gl=angle', '--use-angle=gl'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const socketFor = (n) => `/tmp/.X11-unix/X${n}`;

let cached = null;
let exitHooked = false;

function pidAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function lockPid(n) {
  try {
    const pid = Number.parseInt(fs.readFileSync(`/tmp/.X${n}-lock`, 'utf8'), 10);
    return Number.isFinite(pid) ? pid : null;
  } catch {
    return null;
  }
}

function socketExists(n) {
  if (fs.existsSync(socketFor(n))) return true;
  try {
    return fs.readFileSync('/proc/net/unix', 'utf8').includes(`@/tmp/.X11-unix/X${n}\n`);
  } catch {
    return false;
  }
}

function existingDisplay() {
  const display = process.env.DISPLAY || '';
  const match = /^:(\d+)(?:\.\d+)?$/.exec(display);
  if (match && socketExists(Number(match[1]))) return display;
  return null;
}

function pickFreeDisplay(exclude = new Set()) {
  for (let n = 99; n < 130; n++) {
    if (exclude.has(n)) continue;
    if (socketExists(n)) continue;
    const pid = lockPid(n);
    if (pid && pidAlive(pid)) continue;
    if (pid) fs.rmSync(`/tmp/.X${n}-lock`, { force: true });
    return n;
  }
  return null;
}

export async function ensureGpuDisplay({ persistent = false } = {}) {
  if (cached) return cached;

  const env = { ...process.env, GALLIUM_DRIVER: 'd3d12' };
  const reused = existingDisplay();
  if (reused) {
    cached = { display: reused, env, pid: null, stop: async () => {} };
    return cached;
  }

  const tried = new Set();
  for (let attempt = 0; attempt < 5; attempt++) {
    const n = pickFreeDisplay(tried);
    if (n === null) break;
    tried.add(n);
    const xvfb = spawn('Xvfb', [`:${n}`, '-ac', '-screen', '0', '1280x1024x24'], {
      detached: true,
      stdio: 'ignore',
    });
    xvfb.unref();
    if (!xvfb.pid) continue;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && pidAlive(xvfb.pid) && !socketExists(n)) {
      await sleep(50);
    }
    if (!pidAlive(xvfb.pid) || !socketExists(n)) {
      if (pidAlive(xvfb.pid)) {
        try { process.kill(xvfb.pid, 'SIGKILL'); } catch {}
      }
      continue;
    }

    const pid = xvfb.pid;
    const display = {
      display: `:${n}`,
      env: { ...env, DISPLAY: `:${n}` },
      pid,
      stop: async () => {
        if (pidAlive(pid)) {
          try { process.kill(pid, 'SIGTERM'); } catch {}
        }
        if (cached === display) cached = null;
      },
    };
    cached = display;
    if (!persistent && !exitHooked) {
      exitHooked = true;
      process.on('exit', () => {
        if (pidAlive(pid)) {
          try { process.kill(pid, 'SIGTERM'); } catch {}
        }
      });
    }
    return cached;
  }
  throw new Error(
    'No usable X display for D3D12 Chrome: install Xvfb or start `Xvfb :99 -ac -screen 0 1280x1024x24` and set DISPLAY=:99. Refusing SwiftShader fallback.',
  );
}

export async function spawnGpuChrome(bin = '/usr/bin/google-chrome', args = [], options = {}) {
  const { persistentDisplay = false, ...spawnOptions } = options;
  const display = await ensureGpuDisplay({ persistent: persistentDisplay });
  const chrome = spawn(bin, [...GPU_CHROME_ARGS, ...args], {
    ...spawnOptions,
    env: { ...display.env, ...(spawnOptions.env || {}) },
  });
  chrome.gpuDisplay = display;
  return chrome;
}

export function hasD3d12Renderer(renderer) {
  const r = String(renderer || '');
  return /D3D12/.test(r) && !/SwiftShader|llvmpipe|Software/i.test(r);
}

export function assertGpuRenderer(renderer, label = 'WebGL renderer') {
  if (!hasD3d12Renderer(renderer)) {
    throw new Error(
      `${label} is not D3D12 GPU (${String(renderer || 'empty')}); refusing to trust software-rendered results. Check DISPLAY/Xvfb, GALLIUM_DRIVER=d3d12, --use-angle=gl.`,
    );
  }
  return String(renderer);
}
