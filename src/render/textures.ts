import { CanvasSource, ImageSource, Rectangle, Texture, type TextureSource } from 'pixi.js';
import { FACTION_CSS, type BuildingType, type FactionColor } from '../game/types';

interface AtlasFrame {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  trimX: number;
  trimY: number;
  origW: number;
  origH: number;
}

interface AtlasManifest {
  version: number;
  scale: number;
  pages: Array<{ file: string; width: number; height: number }>;
  frames: Record<string, AtlasFrame>;
}

export interface BuildingAssetSet {
  key: string;
  scale: number;
  colorCanvas?: HTMLCanvasElement;
  glowCanvas?: HTMLCanvasElement;
  colorAtlas?: { resource: CanvasImageSource; frame: AtlasFrame };
  glowAtlas?: { resource: CanvasImageSource; frame: AtlasFrame };
  shell: Texture;
  sleepShell: Texture;
  helpShell: Texture;
  idleShell: Texture;
  ice: Texture;
  slime: Texture;
}

export interface BackgroundBundle {
  readonly center: Texture;
  readonly leftWing: Texture;
  readonly leftSeam: Texture;
  readonly rightWing: Texture;
  readonly rightSeam: Texture;
  readonly topWing: Texture;
  readonly topSeam: Texture;
  readonly bottomWing: Texture;
  readonly bottomSeam: Texture;
  readonly destroyed: boolean;
  destroy(): void;
}

const DEFAULT_FETCH_TIMEOUT_MS = 6000;
const ATLAS_PAGE_TIMEOUT_MS = 12000;
const BG_FETCH_TIMEOUT_MS = 8000;
const MAX_BG_CACHE = 2;
const MAX_BAKED_FILLS = 48;

const cache = new Map<string, Texture>();
const bgCache = new Map<number, BackgroundBundle>();
const bgPending = new Map<number, Promise<BackgroundBundle>>();

let wingScratchCanvas: HTMLCanvasElement | null = null;
function getWingScratchCanvas(): HTMLCanvasElement {
  if (!wingScratchCanvas) {
    wingScratchCanvas = document.createElement('canvas');
    wingScratchCanvas.width = 32;
    wingScratchCanvas.height = 32;
  }
  return wingScratchCanvas;
}

function resolvedBlobMime(url: string, rawType: string | null | undefined): string | undefined {
  const clean = (rawType || '').trim();
  if ((!clean || clean.toLowerCase().startsWith('application/octet-stream')) && /\.avif(?:[?#]|$)/i.test(url)) {
    return 'image/avif';
  }
  return clean || undefined;
}

function ensureBlobMime(url: string, rawCt: string | null, blob: Blob): Blob {
  const ct = resolvedBlobMime(url, blob.type || rawCt);
  if (ct && blob.type !== ct) {
    return new Blob([blob], { type: ct });
  }
  return blob;
}

async function fetchBlobWithTimeout(url: string, timeoutMs: number): Promise<Blob> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  if (!controller) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
    return ensureBlobMime(url, res.headers.get('content-type'), await res.blob());
  }
  const capTimer = setTimeout(
    () => controller.abort(new Error(`Timeout after ${timeoutMs * 2}ms loading ${url}`)),
    timeoutMs * 2,
  );
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener(
      'abort',
      () => reject(controller.signal.reason instanceof Error ? controller.signal.reason : new Error(`Aborted loading ${url}`)),
      { once: true },
    );
  });
  void aborted.catch(() => {});
  try {
    const res = await Promise.race([fetch(url, { signal: controller.signal }), aborted]);
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
    return ensureBlobMime(url, res.headers.get('content-type'), await Promise.race([res.blob(), aborted]));
  } finally {
    clearTimeout(capTimer);
  }
}

async function fetchWithTimeout<T>(url: string, timeoutMs: number, parse: (res: Response) => Promise<T>): Promise<T> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  if (!controller) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
    return parse(res);
  }
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  let capTimer: ReturnType<typeof setTimeout> | null = null;
  const armStall = () => {
    if (stallTimer !== null) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => controller.abort(new Error(`Stalled after ${timeoutMs}ms loading ${url}`)), timeoutMs);
  };
  capTimer = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs * 5}ms loading ${url}`)), timeoutMs * 5);
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener(
      'abort',
      () => reject(controller.signal.reason instanceof Error ? controller.signal.reason : new Error(`Aborted loading ${url}`)),
      { once: true },
    );
  });
  void aborted.catch(() => {});
  try {
    armStall();
    const res = await Promise.race([fetch(url, { signal: controller.signal }), aborted]);
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
    return await Promise.race([parse(res), aborted]);
  } finally {
    if (stallTimer !== null) clearTimeout(stallTimer);
    if (capTimer !== null) clearTimeout(capTimer);
  }
}

function loadImage(url: string, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let settled = false;
    const cleanup = () => {
      img.onload = null;
      img.onerror = null;
      clearTimeout(timer);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      img.src = '';
      reject(new Error(`Timeout after ${timeoutMs}ms loading SVG/image: ${url}`));
    }, timeoutMs);
    img.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(img);
    };
    img.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`Failed to load SVG/image: ${url}`));
    };
    img.src = url;
  });
}

async function loadBitmap(url: string, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS): Promise<ImageBitmap | HTMLImageElement> {
  const blob = await fetchBlobWithTimeout(url, timeoutMs);
  if (typeof createImageBitmap === 'function') {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;
    try {
      return await Promise.race([
        createImageBitmap(blob),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            reject(new Error(`Decode timeout loading ${url}`));
          }, timeoutMs);
        }),
      ]);
    } catch {
      if (timedOut) throw new Error(`Decode timeout loading ${url}`);
      // Fallback to <img> decode
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }
  const objUrl = URL.createObjectURL(blob);
  try {
    return await loadImage(objUrl, timeoutMs);
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

export function createSoftGlowTexture(size = 64): Texture {
  const key = `__glow_${size}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const r = size / 2;
  const grad = ctx.createRadialGradient(r, r, 0, r, r, r);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.6)');
  grad.addColorStop(0.7, 'rgba(255,255,255,0.18)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const source = new CanvasSource({ resource: canvas, resolution: 1, autoDensity: false });
  source.autoGarbageCollect = false;
  const tex = new Texture({ source });
  cache.set(key, tex);
  return tex;
}

export function createDotTexture(size = 16): Texture {
  const key = `__dot_${size}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const r = size / 2;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(r, r, r - 1, 0, Math.PI * 2);
  ctx.fill();

  const source = new CanvasSource({ resource: canvas, resolution: 1, autoDensity: false });
  source.autoGarbageCollect = false;
  const tex = new Texture({ source });
  cache.set(key, tex);
  return tex;
}

export function createRingTexture(size = 128): Texture {
  const key = `__ring_${size}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const half = size * 0.5;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(4, size * (6 / 128));
  ctx.beginPath();
  ctx.arc(half, half, 56 * (size / 128), 0, Math.PI * 2);
  ctx.stroke();

  const source = new CanvasSource({ resource: canvas, resolution: 1, autoDensity: false });
  source.autoGarbageCollect = false;
  const tex = new Texture({ source });
  cache.set(key, tex);
  return tex;
}

function resourceDimensions(res: ImageBitmap | HTMLImageElement | HTMLCanvasElement): { w: number; h: number } {
  if (res instanceof HTMLImageElement) {
    return { w: Math.max(1, res.naturalWidth || res.width || 800), h: Math.max(1, res.naturalHeight || res.height || 600) };
  }
  return { w: Math.max(1, res.width), h: Math.max(1, res.height) };
}

export class AssetRegistry {
  public buildings = new Map<string, BuildingAssetSet>();
  public bakedFills = new Map<string, Texture>();
  public hats = new Map<string, Texture>();
  public sprites = new Map<string, Texture>();
  public missiles = new Map<FactionColor, Texture>();
  public missileGloss!: Texture;
  public glowTex: Texture = createSoftGlowTexture(64);
  public dotTex: Texture = createDotTexture(16);
  public ringTex: Texture = createRingTexture(128);
  private activeBgId: number | null = null;
  private pendingBgId: number | null = null;
  private bakedFillEntries = new Map<string, { tex: Texture; canvas: HTMLCanvasElement }>();

  private coreLoaded = false;
  private corePromise: Promise<void> | null = null;
  private readonly buildingKeys: Array<{ type: BuildingType; level: number; hasCustomOverlays: boolean }> = [
    { type: 'house', level: 0, hasCustomOverlays: true },
    { type: 'barracks', level: 0, hasCustomOverlays: true },
    { type: 'barracks', level: 1, hasCustomOverlays: true },
    { type: 'barracks', level: 2, hasCustomOverlays: true },
    { type: 'barracks', level: 3, hasCustomOverlays: true },
    { type: 'barracks', level: 4, hasCustomOverlays: true },
    { type: 'fort', level: 0, hasCustomOverlays: true },
    { type: 'fort', level: 1, hasCustomOverlays: true },
    { type: 'fort', level: 2, hasCustomOverlays: true },
    { type: 'fort', level: 3, hasCustomOverlays: true },
    { type: 'fort', level: 4, hasCustomOverlays: true },
    { type: 'lab', level: 0, hasCustomOverlays: true },
    { type: 'lab', level: 1, hasCustomOverlays: true },
    { type: 'lab', level: 2, hasCustomOverlays: true },
    { type: 'boss', level: 0, hasCustomOverlays: false },
  ];

  private readonly hatNames = [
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

  private readonly spriteNames = [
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

  private readonly cueNames = [
    'sleep_z',
    'help_bubble',
    'help_text',
    'boss_bubble',
    'boss_text',
    'idle_pupil',
  ];

  public isCoreReady(): boolean {
    return this.coreLoaded && this.buildings.size > 0;
  }

  public preloadCore(onProgress?: (done: number, total: number) => void): Promise<void> {
    if (this.coreLoaded && this.buildings.size > 0) {
      onProgress?.(1, 1);
      return Promise.resolve();
    }
    if (this.corePromise) return this.corePromise;

    this.corePromise = (async () => {
      this.glowTex = createSoftGlowTexture(64);
      const atlasLoaded = await this.tryPreloadAtlas(onProgress);
      if (!atlasLoaded) {
        throw new Error('Core assets incomplete: atlas failed to load');
      }
      if (this.buildings.size === 0) {
        throw new Error('Core assets incomplete: no building assets loaded');
      }
      this.coreLoaded = true;
    })().catch((err) => {
      this.coreLoaded = false;
      this.corePromise = null;
      throw err;
    });

    return this.corePromise;
  }

  private async tryPreloadAtlas(onProgress?: (done: number, total: number) => void): Promise<boolean> {
    if (await this.tryPreloadAtlasOnce(onProgress)) return true;
    // One retry after purging possibly-corrupt atlas cache entries: covers
    // transient fetch failures and partial-deploy windows without shipping
    // any backup assets.
    try {
      const names = await caches.keys();
      for (const name of names) {
        const cache = await caches.open(name);
        for (const req of await cache.keys()) {
          if (req.url.includes('core-atlas')) await cache.delete(req);
        }
      }
    } catch {
      // Cache API unavailable (insecure context differs) — retry anyway.
    }
    await new Promise((resolve) => setTimeout(resolve, 800));
    return this.tryPreloadAtlasOnce(onProgress);
  }

  private async tryPreloadAtlasOnce(onProgress?: (done: number, total: number) => void): Promise<boolean> {
    try {
      const manifest = await fetchWithTimeout(
        './assets/atlas/core-atlas.json',
        DEFAULT_FETCH_TIMEOUT_MS,
        (res) => res.json() as Promise<AtlasManifest>,
      );
      if (!manifest?.pages?.length || !manifest.frames) return false;

      const total = manifest.pages.length + 1;
      let done = 1;
      onProgress?.(done, total);

      const pageBitmaps = await Promise.all(
        manifest.pages.map(async (pg) => {
          const bmp = await loadBitmap(`./assets/atlas/${pg.file}`, ATLAS_PAGE_TIMEOUT_MS);
          done++;
          onProgress?.(done, total);
          return bmp;
        }),
      );

      const s = manifest.scale || 2;
      const pageSources = pageBitmaps.map((resource) => {
        const src = new ImageSource({
          resource,
          resolution: s,
        });
        // ImageSource constructor sets autoGarbageCollect = true unconditionally;
        // pin the core atlas explicitly so it never unloads while sitting in menus.
        src.autoGarbageCollect = false;
        return src;
      });

      const slice = (id: string): Texture | null => {
        const f = manifest.frames[id];
        if (!f) return null;
        const source = pageSources[f.page];
        if (!source) return null;
        return new Texture({
          source,
          frame: new Rectangle(f.x / s, f.y / s, f.w / s, f.h / s),
          orig: new Rectangle(0, 0, f.origW, f.origH),
          trim: new Rectangle(f.trimX / s, f.trimY / s, f.w / s, f.h / s),
          label: id,
        });
      };

      for (const sp of this.spriteNames) {
        const t = slice(`sprite:${sp}`);
        if (!t) return false;
        this.sprites.set(sp, t);
      }
      for (const c of this.cueNames) {
        const t = slice(`cue:${c}`);
        if (!t) return false;
        this.sprites.set(`cue_${c}`, t);
      }
      for (const h of this.hatNames) {
        const t = slice(`hat:${h}`);
        if (!t) return false;
        this.hats.set(h, t);
      }
      const gloss = slice('missile:gloss');
      if (!gloss) return false;
      this.missileGloss = gloss;
      for (const owner of Object.keys(FACTION_CSS) as FactionColor[]) {
        const t = slice(`missile:${owner}`);
        if (!t) return false;
        this.missiles.set(owner, t);
      }

      for (const { type, level, hasCustomOverlays } of this.buildingKeys) {
        const key = `${type}_l${level}`;
        const colorFrame = manifest.frames[`bldg:${key}:color`];
        const glowFrame = manifest.frames[`bldg:${key}:glow`];
        const shell = slice(`bldg:${key}:shell`);
        const idleShell = slice(`bldg:${key}:idle_shell`);
        if (!colorFrame || !glowFrame || !shell || !idleShell) return false;

        const sleepShell = hasCustomOverlays ? slice(`bldg:${key}:sleep_shell`) : null;
        const helpShell = hasCustomOverlays ? slice(`bldg:${key}:help_shell`) : null;
        const ice = hasCustomOverlays ? slice(`bldg:${key}:ice`) : this.sprites.get('overlay_ice')!;
        const slime = hasCustomOverlays ? slice(`bldg:${key}:slime`) : this.sprites.get('overlay_slime')!;
        if (!ice || !slime) return false;

        this.buildings.set(key, {
          key,
          scale: s,
          colorAtlas: { resource: pageBitmaps[colorFrame.page], frame: colorFrame },
          glowAtlas: { resource: pageBitmaps[glowFrame.page], frame: glowFrame },
          shell,
          sleepShell: sleepShell ?? shell,
          helpShell: helpShell ?? shell,
          idleShell: idleShell ?? shell,
          ice,
          slime,
        });
      }

      return true;
    } catch {
      return false;
    }
  }

  private evictBackgroundCache(preserveId: number): void {
    if (bgCache.size <= MAX_BG_CACHE) return;
    for (const [id, bundle] of bgCache) {
      if (bgCache.size <= MAX_BG_CACHE) break;
      if (id === preserveId || id === this.activeBgId || id === this.pendingBgId) continue;
      bgCache.delete(id);
      bundle.destroy();
    }
  }

  public setPendingBackground(bgId: number | null): void {
    this.pendingBgId = bgId;
  }

  public setActiveBackground(bgId: number): void {
    this.activeBgId = bgId;
    if (this.pendingBgId === bgId) this.pendingBgId = null;
    const hit = bgCache.get(bgId);
    if (hit) {
      bgCache.delete(bgId);
      bgCache.set(bgId, hit);
    }
    this.evictBackgroundCache(bgId);
  }

  public async getBackgroundBundle(bgId: number): Promise<BackgroundBundle> {
    const cached = bgCache.get(bgId);
    if (cached) {
      bgCache.delete(bgId);
      bgCache.set(bgId, cached);
      return cached;
    }

    const inflight = bgPending.get(bgId);
    if (inflight) return inflight;

    const prom = (async () => {
      const bgResource = await loadBitmap(`./assets/backgrounds/bg_${bgId}.avif`, BG_FETCH_TIMEOUT_MS);

      const { w: pixW, h: pixH } = resourceDimensions(bgResource);
      const scale = pixW / 800;
      const createdCanvases: HTMLCanvasElement[] = [];

      const center =
        bgResource instanceof HTMLCanvasElement
          ? new Texture({ source: new CanvasSource({ resource: bgResource, resolution: scale, autoDensity: false }) })
          : new Texture({ source: new ImageSource({ resource: bgResource, resolution: scale }) });

      const makeWingPair = (side: 'left' | 'right' | 'top' | 'bottom'): { wing: Texture; seam: Texture } => {
        if (destroyed || ('width' in bgResource && bgResource.width === 0)) {
          return { wing: Texture.EMPTY, seam: Texture.EMPTY };
        }
        const horiz = side === 'left' || side === 'right';
        const samplePx = Math.max(1, Math.round(48 * scale));
        const sx = side === 'right' ? Math.max(0, pixW - samplePx) : 0;
        const sy = side === 'bottom' ? Math.max(0, pixH - samplePx) : 0;
        const sw = horiz ? samplePx : pixW;
        const sh = horiz ? pixH : samplePx;

        const scratch = getWingScratchCanvas();
        const sw2 = horiz ? 16 : 32;
        const sh2 = horiz ? 32 : 16;
        const sctx = scratch.getContext('2d')!;
        sctx.clearRect(0, 0, sw2, sh2);
        sctx.imageSmoothingEnabled = true;
        sctx.imageSmoothingQuality = 'medium';
        sctx.drawImage(bgResource, sx, sy, sw, sh, 0, 0, sw2, sh2);

        const out = document.createElement('canvas');
        out.width = 64;
        out.height = 64;
        createdCanvases.push(out);
        const octx = out.getContext('2d')!;
        octx.imageSmoothingEnabled = true;
        octx.imageSmoothingQuality = 'medium';
        octx.drawImage(scratch, 0, 0, sw2, sh2, 0, 0, 64, 64);

        const vig =
          side === 'left'
            ? octx.createLinearGradient(0, 0, 48, 0)
            : side === 'right'
              ? octx.createLinearGradient(64, 0, 16, 0)
              : side === 'top'
                ? octx.createLinearGradient(0, 0, 0, 48)
                : octx.createLinearGradient(0, 64, 0, 16);
        vig.addColorStop(0, 'rgba(6, 5, 22, 0.28)');
        vig.addColorStop(1, 'rgba(6, 5, 22, 0)');
        octx.fillStyle = vig;
        octx.fillRect(0, 0, 64, 64);

        octx.globalCompositeOperation = 'destination-out';
        if (side === 'left') {
          const seam = octx.createLinearGradient(48, 0, 64, 0);
          seam.addColorStop(0, 'rgba(0,0,0,0)');
          seam.addColorStop(1, 'rgba(0,0,0,1)');
          octx.fillStyle = seam;
          octx.fillRect(48, 0, 16, 64);
        } else if (side === 'right') {
          const seam = octx.createLinearGradient(0, 0, 16, 0);
          seam.addColorStop(0, 'rgba(0,0,0,1)');
          seam.addColorStop(1, 'rgba(0,0,0,0)');
          octx.fillStyle = seam;
          octx.fillRect(0, 0, 16, 64);
        } else if (side === 'top') {
          const seam = octx.createLinearGradient(0, 48, 0, 64);
          seam.addColorStop(0, 'rgba(0,0,0,0)');
          seam.addColorStop(1, 'rgba(0,0,0,1)');
          octx.fillStyle = seam;
          octx.fillRect(0, 48, 64, 16);
        } else {
          const seam = octx.createLinearGradient(0, 0, 0, 16);
          seam.addColorStop(0, 'rgba(0,0,0,1)');
          seam.addColorStop(1, 'rgba(0,0,0,0)');
          octx.fillStyle = seam;
          octx.fillRect(0, 0, 64, 16);
        }
        octx.globalCompositeOperation = 'source-over';

        const source = new CanvasSource({ resource: out, resolution: 1, autoDensity: false });
        const wingFrame =
          side === 'left'
            ? new Rectangle(0, 0, 48, 64)
            : side === 'right'
              ? new Rectangle(16, 0, 48, 64)
              : side === 'top'
                ? new Rectangle(0, 0, 64, 48)
                : new Rectangle(0, 16, 64, 48);
        const seamFrame =
          side === 'left'
            ? new Rectangle(48, 0, 16, 64)
            : side === 'right'
              ? new Rectangle(0, 0, 16, 64)
              : side === 'top'
                ? new Rectangle(0, 48, 64, 16)
                : new Rectangle(0, 0, 64, 16);
        return {
          wing: new Texture({ source, frame: wingFrame }),
          seam: new Texture({ source, frame: seamFrame }),
        };
      };

      let cachedLeft: { wing: Texture; seam: Texture } | null = null;
      let cachedRight: { wing: Texture; seam: Texture } | null = null;
      let cachedTop: { wing: Texture; seam: Texture } | null = null;
      let cachedBottom: { wing: Texture; seam: Texture } | null = null;
      let destroyed = false;

      const bundle: BackgroundBundle = {
        center,
        get leftWing() {
          return (cachedLeft ??= makeWingPair('left')).wing;
        },
        get leftSeam() {
          return (cachedLeft ??= makeWingPair('left')).seam;
        },
        get rightWing() {
          return (cachedRight ??= makeWingPair('right')).wing;
        },
        get rightSeam() {
          return (cachedRight ??= makeWingPair('right')).seam;
        },
        get topWing() {
          return (cachedTop ??= makeWingPair('top')).wing;
        },
        get topSeam() {
          return (cachedTop ??= makeWingPair('top')).seam;
        },
        get bottomWing() {
          return (cachedBottom ??= makeWingPair('bottom')).wing;
        },
        get bottomSeam() {
          return (cachedBottom ??= makeWingPair('bottom')).seam;
        },
        get destroyed() {
          return destroyed;
        },
        destroy() {
          if (destroyed) return;
          destroyed = true;
          center.destroy(true);
          for (const pair of [cachedLeft, cachedRight, cachedTop, cachedBottom]) {
            if (!pair) continue;
            pair.wing.destroy(true);
            pair.seam.destroy(false);
          }
          cachedLeft = null;
          cachedRight = null;
          cachedTop = null;
          cachedBottom = null;
          for (const c of createdCanvases) {
            c.width = 0;
            c.height = 0;
          }
          createdCanvases.length = 0;
          if ('close' in bgResource && typeof bgResource.close === 'function') {
            try {
              bgResource.close();
            } catch {
              // ignore
            }
          }
        },
      };
      bgCache.set(bgId, bundle);
      this.evictBackgroundCache(bgId);
      return bundle;
    })().finally(() => {
      bgPending.delete(bgId);
    });

    bgPending.set(bgId, prom);
    return prom;
  }

  public prefetchBackground(
    bgId: number,
    gpuRenderer?: { texture?: { initSource?: (source: TextureSource) => void } },
  ): void {
    const warmGpu = (bundle: BackgroundBundle) => {
      if (bundle.destroyed) return;
      try {
        const wide = typeof window !== 'undefined' ? window.innerWidth >= window.innerHeight : true;
        const w1 = wide ? bundle.leftWing : bundle.topWing;
        const w2 = wide ? bundle.rightWing : bundle.bottomWing;
        const texSys = gpuRenderer?.texture;
        if (typeof texSys?.initSource === 'function') {
          texSys.initSource(bundle.center.source);
          texSys.initSource(w1.source);
          texSys.initSource(w2.source);
        }
      } catch {
        // Ignore non-fatal GPU pre-upload
      }
    };
    const existing = bgCache.get(bgId);
    if (existing) {
      warmGpu(existing);
      return;
    }
    const pending = bgPending.get(bgId);
    if (pending) {
      void pending
        .then((bundle) => {
          if (bgCache.has(bgId)) warmGpu(bundle);
        })
        .catch(() => {});
      return;
    }
    void this.getBackgroundBundle(bgId)
      .then((bundle) => {
        if (bgCache.has(bgId)) warmGpu(bundle);
      })
      .catch(() => {});
  }

  public getBuildingAssets(type: BuildingType, level: number): BuildingAssetSet {
    const key = `${type}_l${level}`;
    return this.buildings.get(key) ?? this.buildings.get(`${type}_l0`) ?? this.buildings.get('barracks_l0')!;
  }

  /**
   * 1:1 Flash liquid compositor:
   * 1) Tint `_color.svg` silhouette to exact SWF ColorTransform color (`source-in`)
   * 2) Composite `_glow.svg` using Canvas 2D `'overlay'`
   * 3) Clip strictly to `_color.svg` (`destination-in`) so exterior glass stays crystal clear
   */
  public pruneBakedFills(keepKeys: Set<string>): void {
    if (keepKeys.size === 0) {
      for (const entry of this.bakedFillEntries.values()) {
        entry.tex.destroy(true);
        entry.canvas.width = 0;
        entry.canvas.height = 0;
      }
      this.bakedFillEntries.clear();
      this.bakedFills.clear();
      return;
    }
    if (this.bakedFillEntries.size <= MAX_BAKED_FILLS) return;
    for (const [key, entry] of this.bakedFillEntries) {
      if (this.bakedFillEntries.size <= MAX_BAKED_FILLS) break;
      if (keepKeys.has(key)) continue;
      this.bakedFillEntries.delete(key);
      this.bakedFills.delete(key);
      entry.tex.destroy(true);
      entry.canvas.width = 0;
      entry.canvas.height = 0;
    }
  }

  public getBakedBuildingFill(type: BuildingType, level: number, owner: FactionColor): Texture {
    const asset = this.getBuildingAssets(type, level);
    const cacheKey = `${asset.key}_${owner}`;
    const hit = this.bakedFillEntries.get(cacheKey);
    if (hit) {
      this.bakedFillEntries.delete(cacheKey);
      this.bakedFillEntries.set(cacheKey, hit);
      return hit.tex;
    }

    if (asset.colorAtlas && asset.glowAtlas) {
      const cf = asset.colorAtlas.frame;
      const gf = asset.glowAtlas.frame;
      const s = asset.scale || 2;
      const fillCanvas = document.createElement('canvas');
      fillCanvas.width = cf.w;
      fillCanvas.height = cf.h;
      const fctx = fillCanvas.getContext('2d')!;

      const drawColor = () => fctx.drawImage(asset.colorAtlas!.resource, cf.x, cf.y, cf.w, cf.h, 0, 0, cf.w, cf.h);
      drawColor();
      fctx.globalCompositeOperation = 'source-in';
      fctx.fillStyle = FACTION_CSS[owner];
      fctx.fillRect(0, 0, cf.w, cf.h);

      fctx.save();
      fctx.beginPath();
      fctx.rect(0, 0, cf.w, cf.h);
      fctx.clip();
      fctx.globalCompositeOperation = 'overlay';
      fctx.globalAlpha = owner === 'black' ? 0.25 : 1;
      fctx.drawImage(
        asset.glowAtlas.resource,
        gf.x,
        gf.y,
        gf.w,
        gf.h,
        gf.trimX - cf.trimX,
        gf.trimY - cf.trimY,
        gf.w,
        gf.h,
      );
      fctx.restore();
      fctx.globalAlpha = 1;

      fctx.globalCompositeOperation = 'destination-in';
      drawColor();
      fctx.globalCompositeOperation = 'source-over';

      const tex = new Texture({
        source: new CanvasSource({ resource: fillCanvas, resolution: s, autoDensity: false }),
        frame: new Rectangle(0, 0, cf.w / s, cf.h / s),
        orig: new Rectangle(0, 0, cf.origW, cf.origH),
        trim: new Rectangle(cf.trimX / s, cf.trimY / s, cf.w / s, cf.h / s),
      });
      this.bakedFillEntries.set(cacheKey, { tex, canvas: fillCanvas });
      this.bakedFills.set(cacheKey, tex);
      return tex;
    }

    const canvas = document.createElement('canvas');
    const colorCanvas = asset.colorCanvas!;
    const glowCanvas = asset.glowCanvas!;
    const w = colorCanvas.width;
    const h = colorCanvas.height;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;

    ctx.drawImage(colorCanvas, 0, 0);
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = FACTION_CSS[owner];
    ctx.fillRect(0, 0, w, h);

    if (owner === 'black') {
      ctx.globalCompositeOperation = 'overlay';
      ctx.globalAlpha = 0.25;
      ctx.drawImage(glowCanvas, 0, 0);
      ctx.globalAlpha = 1;
    } else {
      ctx.globalCompositeOperation = 'overlay';
      ctx.drawImage(glowCanvas, 0, 0);
    }

    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(colorCanvas, 0, 0);
    ctx.globalCompositeOperation = 'source-over';

    const tex = new Texture({
      source: new CanvasSource({
        resource: canvas,
        resolution: asset.scale,
        autoDensity: false,
      }),
    });
    this.bakedFillEntries.set(cacheKey, { tex, canvas });
    this.bakedFills.set(cacheKey, tex);
    return tex;
  }
}
