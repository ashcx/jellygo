import { CanvasSource, ImageSource, Rectangle, Texture } from 'pixi.js';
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
  readonly centerFeathered: Texture;
  readonly centerFeatheredVert: Texture;
  readonly leftWing: Texture;
  readonly rightWing: Texture;
  readonly topWing: Texture;
  readonly bottomWing: Texture;
  destroy(): void;
}

const DEFAULT_FETCH_TIMEOUT_MS = 6000;
const ATLAS_PAGE_TIMEOUT_MS = 12000;
const BG_FETCH_TIMEOUT_MS = 8000;
const MAX_BG_CACHE = 3;
const MAX_BAKED_FILLS = 32;

const cache = new Map<string, Texture>();
const bgCache = new Map<number, BackgroundBundle>();
const bgPending = new Map<number, Promise<BackgroundBundle>>();

async function fetchBlobWithTimeout(url: string, timeoutMs: number): Promise<Blob> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  if (!controller) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
    return await res.blob();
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
    if (!res.body?.getReader) {
      return await Promise.race([res.blob(), aborted]);
    }
    const reader = res.body.getReader();
    const chunks: BlobPart[] = [];
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), aborted]);
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(new Uint8Array(value));
        armStall();
      }
    }
    return new Blob(chunks, { type: res.headers.get('content-type') || undefined });
  } finally {
    if (stallTimer !== null) clearTimeout(stallTimer);
    if (capTimer !== null) clearTimeout(capTimer);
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

  const tex = new Texture({
    source: new CanvasSource({ resource: canvas, resolution: 1, autoDensity: false }),
  });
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

  const tex = new Texture({
    source: new CanvasSource({ resource: canvas, resolution: 1, autoDensity: false }),
  });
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
  private activeBgId: number | null = null;
  private bakedFillCanvases = new Map<string, HTMLCanvasElement>();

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
      if (id === preserveId || id === this.activeBgId) continue;
      bgCache.delete(id);
      bundle.destroy();
    }
  }

  public setActiveBackground(bgId: number): void {
    this.activeBgId = bgId;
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
      const bgResource = await loadBitmap(`./assets/backgrounds/bg_${bgId}.webp`, BG_FETCH_TIMEOUT_MS);

      const { w: pixW, h: pixH } = resourceDimensions(bgResource);
      const scale = pixW / 800;
      const createdCanvases: HTMLCanvasElement[] = [];

      const center =
        bgResource instanceof HTMLCanvasElement
          ? new Texture({ source: new CanvasSource({ resource: bgResource, resolution: scale, autoDensity: false }) })
          : new Texture({ source: new ImageSource({ resource: bgResource, resolution: scale }) });

      const featherCanvas = (horizontal: boolean): Texture => {
        const fCanvas = document.createElement('canvas');
        fCanvas.width = pixW;
        fCanvas.height = pixH;
        createdCanvases.push(fCanvas);
        const fCtx = fCanvas.getContext('2d')!;
        fCtx.drawImage(bgResource, 0, 0, pixW, pixH);
        const fadePx = Math.round(36 * scale);
        fCtx.globalCompositeOperation = 'destination-out';
        if (horizontal) {
          const lGrad = fCtx.createLinearGradient(0, 0, fadePx, 0);
          lGrad.addColorStop(0, 'rgba(0,0,0,1)');
          lGrad.addColorStop(1, 'rgba(0,0,0,0)');
          fCtx.fillStyle = lGrad;
          fCtx.fillRect(0, 0, fadePx, fCanvas.height);

          const rGrad = fCtx.createLinearGradient(fCanvas.width - fadePx, 0, fCanvas.width, 0);
          rGrad.addColorStop(0, 'rgba(0,0,0,0)');
          rGrad.addColorStop(1, 'rgba(0,0,0,1)');
          fCtx.fillStyle = rGrad;
          fCtx.fillRect(fCanvas.width - fadePx, 0, fadePx, fCanvas.height);
        } else {
          const tGrad = fCtx.createLinearGradient(0, 0, 0, fadePx);
          tGrad.addColorStop(0, 'rgba(0,0,0,1)');
          tGrad.addColorStop(1, 'rgba(0,0,0,0)');
          fCtx.fillStyle = tGrad;
          fCtx.fillRect(0, 0, fCanvas.width, fadePx);

          const bGrad = fCtx.createLinearGradient(0, fCanvas.height - fadePx, 0, fCanvas.height);
          bGrad.addColorStop(0, 'rgba(0,0,0,0)');
          bGrad.addColorStop(1, 'rgba(0,0,0,1)');
          fCtx.fillStyle = bGrad;
          fCtx.fillRect(0, fCanvas.height - fadePx, fCanvas.width, fadePx);
        }
        fCtx.globalCompositeOperation = 'source-over';
        return new Texture({
          source: new CanvasSource({ resource: fCanvas, resolution: scale, autoDensity: false }),
        });
      };

      const makeWing = (side: 'left' | 'right' | 'top' | 'bottom'): Texture => {
        const horiz = side === 'left' || side === 'right';
        const wOut = horiz ? 128 : 256;
        const hOut = horiz ? 256 : 128;
        const samplePx = Math.max(1, Math.round(48 * scale));
        const sx = side === 'right' ? Math.max(0, pixW - samplePx) : 0;
        const sy = side === 'bottom' ? Math.max(0, pixH - samplePx) : 0;
        const sw = horiz ? samplePx : pixW;
        const sh = horiz ? pixH : samplePx;

        // Progressive multi-step downsample + smooth upscale gives soft atmospheric blur without slow ctx.filter
        const s1 = document.createElement('canvas');
        s1.width = horiz ? 16 : 32;
        s1.height = horiz ? 32 : 16;
        const s1Ctx = s1.getContext('2d')!;
        s1Ctx.imageSmoothingEnabled = true;
        s1Ctx.imageSmoothingQuality = 'high';
        s1Ctx.drawImage(bgResource, sx, sy, sw, sh, 0, 0, s1.width, s1.height);

        const s2 = document.createElement('canvas');
        s2.width = horiz ? 48 : 96;
        s2.height = horiz ? 96 : 48;
        const s2Ctx = s2.getContext('2d')!;
        s2Ctx.imageSmoothingEnabled = true;
        s2Ctx.imageSmoothingQuality = 'high';
        s2Ctx.drawImage(s1, 0, 0, s2.width, s2.height);
        s1.width = 0;
        s1.height = 0;

        const out = document.createElement('canvas');
        out.width = wOut;
        out.height = hOut;
        createdCanvases.push(out);
        const octx = out.getContext('2d')!;
        octx.imageSmoothingEnabled = true;
        octx.imageSmoothingQuality = 'high';
        octx.drawImage(s2, 0, 0, wOut, hOut);
        s2.width = 0;
        s2.height = 0;

        const vig =
          side === 'left'
            ? octx.createLinearGradient(0, 0, wOut, 0)
            : side === 'right'
              ? octx.createLinearGradient(wOut, 0, 0, 0)
              : side === 'top'
                ? octx.createLinearGradient(0, 0, 0, hOut)
                : octx.createLinearGradient(0, hOut, 0, 0);
        vig.addColorStop(0, 'rgba(6, 5, 22, 0.28)');
        vig.addColorStop(1, 'rgba(6, 5, 22, 0)');
        octx.fillStyle = vig;
        octx.fillRect(0, 0, wOut, hOut);

        return new Texture({
          source: new CanvasSource({ resource: out, resolution: 1, autoDensity: false }),
        });
      };

      let cachedFeatheredH: Texture | null = null;
      let cachedFeatheredV: Texture | null = null;
      let cachedLeft: Texture | null = null;
      let cachedRight: Texture | null = null;
      let cachedTop: Texture | null = null;
      let cachedBottom: Texture | null = null;
      let destroyed = false;

      const bundle: BackgroundBundle = {
        center,
        get centerFeathered() {
          return (cachedFeatheredH ??= featherCanvas(true));
        },
        get centerFeatheredVert() {
          return (cachedFeatheredV ??= featherCanvas(false));
        },
        get leftWing() {
          return (cachedLeft ??= makeWing('left'));
        },
        get rightWing() {
          return (cachedRight ??= makeWing('right'));
        },
        get topWing() {
          return (cachedTop ??= makeWing('top'));
        },
        get bottomWing() {
          return (cachedBottom ??= makeWing('bottom'));
        },
        destroy() {
          if (destroyed) return;
          destroyed = true;
          center.destroy(true);
          cachedFeatheredH?.destroy(true);
          cachedFeatheredV?.destroy(true);
          cachedLeft?.destroy(true);
          cachedRight?.destroy(true);
          cachedTop?.destroy(true);
          cachedBottom?.destroy(true);
          cachedFeatheredH = null;
          cachedFeatheredV = null;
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

  public prefetchBackground(bgId: number): void {
    if (bgCache.has(bgId) || bgPending.has(bgId)) return;
    void this.getBackgroundBundle(bgId).catch(() => {});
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
  public pruneBakedFills(keepKeys: Set<string>, maxEntries = MAX_BAKED_FILLS): void {
    if (this.bakedFills.size <= maxEntries) return;
    for (const [key, tex] of this.bakedFills) {
      if (this.bakedFills.size <= maxEntries) break;
      if (keepKeys.has(key)) continue;
      this.bakedFills.delete(key);
      const canvas = this.bakedFillCanvases.get(key);
      this.bakedFillCanvases.delete(key);
      tex.destroy(true);
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
  }

  public getBakedBuildingFill(type: BuildingType, level: number, owner: FactionColor): Texture {
    const asset = this.getBuildingAssets(type, level);
    const cacheKey = `${asset.key}_${owner}`;
    const existing = this.bakedFills.get(cacheKey);
    if (existing) {
      this.bakedFills.delete(cacheKey);
      this.bakedFills.set(cacheKey, existing);
      return existing;
    }

    const canvas = document.createElement('canvas');
    let w: number;
    let h: number;

    if (asset.colorAtlas && asset.glowAtlas) {
      const cf = asset.colorAtlas.frame;
      const gf = asset.glowAtlas.frame;
      w = Math.round(cf.origW * asset.scale);
      h = Math.round(cf.origH * asset.scale);
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d')!;

      const drawColor = () =>
        ctx.drawImage(asset.colorAtlas!.resource, cf.x, cf.y, cf.w, cf.h, cf.trimX, cf.trimY, cf.w, cf.h);

      drawColor();
      ctx.globalCompositeOperation = 'source-in';
      ctx.fillStyle = FACTION_CSS[owner];
      ctx.fillRect(0, 0, w, h);

      ctx.globalCompositeOperation = 'overlay';
      ctx.globalAlpha = owner === 'black' ? 0.25 : 1;
      ctx.drawImage(asset.glowAtlas.resource, gf.x, gf.y, gf.w, gf.h, gf.trimX, gf.trimY, gf.w, gf.h);
      ctx.globalAlpha = 1;

      ctx.globalCompositeOperation = 'destination-in';
      drawColor();
      ctx.globalCompositeOperation = 'source-over';
    } else {
      const colorCanvas = asset.colorCanvas!;
      const glowCanvas = asset.glowCanvas!;
      w = colorCanvas.width;
      h = colorCanvas.height;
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
    }

    const tex = new Texture({
      source: new CanvasSource({
        resource: canvas,
        resolution: asset.scale,
        autoDensity: false,
      }),
    });
    this.bakedFills.set(cacheKey, tex);
    this.bakedFillCanvases.set(cacheKey, canvas);
    return tex;
  }
}
