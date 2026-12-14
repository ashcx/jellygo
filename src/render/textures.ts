import { CanvasSource, Texture } from 'pixi.js';
import { FACTION_CSS, type BuildingType, type FactionColor } from '../game/types';

export interface BuildingAssetSet {
  key: string;
  colorCanvas: HTMLCanvasElement;
  glowCanvas: HTMLCanvasElement;
  shell: Texture;
  sleepShell: Texture;
  helpShell: Texture;
  idleShell: Texture;
  ice: Texture;
  slime: Texture;
}

export interface BackgroundBundle {
  center: Texture;
  centerFeathered: Texture;
  centerFeatheredVert: Texture;
  leftWing: Texture;
  rightWing: Texture;
  topWing: Texture;
  bottomWing: Texture;
}

const cache = new Map<string, Texture>();
const pending = new Map<string, Promise<Texture>>();
const bgCache = new Map<number, BackgroundBundle>();
const bgPending = new Map<number, Promise<BackgroundBundle>>();

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load SVG/image: ${url}`));
    img.src = url;
  });
}

async function svgToCanvas(url: string, scale: number): Promise<HTMLCanvasElement> {
  const img = await loadImage(url);
  const w = Math.max(1, img.naturalWidth || img.width || 128);
  const h = Math.max(1, img.naturalHeight || img.height || 128);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  }
  return canvas;
}

export async function loadSvgTexture(url: string, scale = 3): Promise<Texture> {
  const key = `${url}@${scale}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const inflight = pending.get(key);
  if (inflight) return inflight;

  const prom = (async () => {
    const canvas = await svgToCanvas(url, scale);
    const tex = new Texture({
      source: new CanvasSource({
        resource: canvas,
        resolution: scale,
        autoDensity: false,
      }),
    });
    cache.set(key, tex);
    pending.delete(key);
    return tex;
  })();

  pending.set(key, prom);
  return prom;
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

export class AssetRegistry {
  public buildings = new Map<string, BuildingAssetSet>();
  public bakedFills = new Map<string, Texture>();
  public hats = new Map<string, Texture>();
  public sprites = new Map<string, Texture>();
  public missiles = new Map<FactionColor, Texture>();
  public missileGloss!: Texture;
  public glowTex!: Texture;

  private readonly buildingScale = 2.5;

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

  public async preloadCore(onProgress?: (done: number, total: number) => void): Promise<void> {
    this.glowTex = createSoftGlowTexture(64);

    let done = 0;
    const total =
      this.spriteNames.length +
      this.cueNames.length +
      this.hatNames.length +
      Object.keys(FACTION_CSS).length +
      this.buildingKeys.length;
    const report = () => {
      done++;
      onProgress?.(done, total);
    };

    // Preload base sprites & fallback overlays first
    const tasks: Promise<void>[] = [];
    for (const s of this.spriteNames) {
      tasks.push(
        loadSvgTexture(`./assets/sprites/${s}.svg`, 3).then((t) => {
          this.sprites.set(s, t);
          report();
        }),
      );
    }

    for (const c of this.cueNames) {
      tasks.push(
        loadSvgTexture(`./assets/cues/${c}.svg`, 3).then((t) => {
          this.sprites.set(`cue_${c}`, t);
          report();
        }),
      );
    }

    for (const h of this.hatNames) {
      tasks.push(
        loadSvgTexture(`./assets/hats/${h}.svg`, 3).then((t) => {
          this.hats.set(h, t);
          report();
        }),
      );
    }

    const missileSvg = await (await fetch('./assets/sprites/missile_body.svg')).text();
    this.missileGloss = await loadSvgTexture('./assets/sprites/missile_gloss.svg', 3);
    for (const owner of Object.keys(FACTION_CSS) as FactionColor[]) {
      const svg = missileSvg.replaceAll('#b70000', FACTION_CSS[owner]);
      const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      tasks.push(
        loadSvgTexture(url, 3).then((t) => {
          this.missiles.set(owner, t);
          URL.revokeObjectURL(url);
          report();
        }),
      );
    }

    await Promise.all(tasks);

    const bTasks: Promise<void>[] = [];
    for (const { type, level, hasCustomOverlays } of this.buildingKeys) {
      const key = `${type}_l${level}`;
      bTasks.push(
        Promise.all([
          svgToCanvas(`./assets/buildings/${key}_color.svg`, this.buildingScale),
          svgToCanvas(`./assets/buildings/${key}_glow.svg`, this.buildingScale),
          loadSvgTexture(`./assets/buildings/${key}_shell.svg`, this.buildingScale),
          hasCustomOverlays
            ? loadSvgTexture(`./assets/buildings/${key}_sleep_shell.svg`, this.buildingScale)
            : Promise.resolve<Texture | null>(null),
          hasCustomOverlays
            ? loadSvgTexture(`./assets/buildings/${key}_help_shell.svg`, this.buildingScale)
            : Promise.resolve<Texture | null>(null),
          loadSvgTexture(`./assets/buildings/${key}_idle_shell.svg`, this.buildingScale),
          hasCustomOverlays
            ? loadSvgTexture(`./assets/buildings/${key}_ice.svg`, this.buildingScale)
            : Promise.resolve(this.sprites.get('overlay_ice')!),
          hasCustomOverlays
            ? loadSvgTexture(`./assets/buildings/${key}_slime.svg`, this.buildingScale)
            : Promise.resolve(this.sprites.get('overlay_slime')!),
        ]).then(([colorCanvas, glowCanvas, shell, sleepShell, helpShell, idleShell, ice, slime]) => {
          this.buildings.set(key, {
            key,
            colorCanvas,
            glowCanvas,
            shell,
            sleepShell: sleepShell ?? shell,
            helpShell: helpShell ?? shell,
            idleShell: idleShell ?? shell,
            ice,
            slime,
          });
          report();
        }),
      );
    }

    await Promise.all(bTasks);
  }

  public async getBackgroundBundle(bgId: number): Promise<BackgroundBundle> {
    const cached = bgCache.get(bgId);
    if (cached) return cached;

    const inflight = bgPending.get(bgId);
    if (inflight) return inflight;

    const prom = (async () => {
      const scale = 2;
      const canvas = await svgToCanvas(`./assets/backgrounds/bg_${bgId}.svg`, scale);
      const center = new Texture({
        source: new CanvasSource({ resource: canvas, resolution: scale, autoDensity: false }),
      });

      const featherCanvas = (horizontal: boolean): Texture => {
        const fCanvas = document.createElement('canvas');
        fCanvas.width = canvas.width;
        fCanvas.height = canvas.height;
        const fCtx = fCanvas.getContext('2d')!;
        fCtx.drawImage(canvas, 0, 0);
        const fadePx = 36 * scale;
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
        const samplePx = 48 * scale;
        const sx = side === 'right' ? Math.max(0, canvas.width - samplePx) : 0;
        const sy = side === 'bottom' ? Math.max(0, canvas.height - samplePx) : 0;
        const sw = horiz ? samplePx : canvas.width;
        const sh = horiz ? canvas.height : samplePx;

        const pad = 48;
        const tmp = document.createElement('canvas');
        tmp.width = wOut + pad * 2;
        tmp.height = hOut + pad * 2;
        const tctx = tmp.getContext('2d')!;
        tctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, tmp.width, tmp.height);

        const out = document.createElement('canvas');
        out.width = wOut;
        out.height = hOut;
        const octx = out.getContext('2d')!;
        octx.filter = 'blur(26px)';
        octx.drawImage(tmp, -pad, -pad);
        octx.filter = 'none';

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

      const bundle: BackgroundBundle = {
        center,
        centerFeathered: featherCanvas(true),
        centerFeatheredVert: featherCanvas(false),
        leftWing: makeWing('left'),
        rightWing: makeWing('right'),
        topWing: makeWing('top'),
        bottomWing: makeWing('bottom'),
      };
      bgCache.set(bgId, bundle);
      bgPending.delete(bgId);
      return bundle;
    })();

    bgPending.set(bgId, prom);
    return prom;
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
  public getBakedBuildingFill(type: BuildingType, level: number, owner: FactionColor): Texture {
    const asset = this.getBuildingAssets(type, level);
    const cacheKey = `${asset.key}_${owner}`;
    const existing = this.bakedFills.get(cacheKey);
    if (existing) return existing;

    const w = asset.colorCanvas.width;
    const h = asset.colorCanvas.height;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;

    ctx.drawImage(asset.colorCanvas, 0, 0);
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = FACTION_CSS[owner];
    ctx.fillRect(0, 0, w, h);

    // Subtle lift on #000000 so Canvas overlay formula (2 * a * b) gives sleek glossy specular without muting black
    if (owner === 'black') {
      ctx.globalCompositeOperation = 'overlay';
      ctx.globalAlpha = 0.25;
      ctx.drawImage(asset.glowCanvas, 0, 0);
      ctx.globalAlpha = 1;
    } else {
      ctx.globalCompositeOperation = 'overlay';
      ctx.drawImage(asset.glowCanvas, 0, 0);
    }

    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(asset.colorCanvas, 0, 0);
    ctx.globalCompositeOperation = 'source-over';

    const tex = new Texture({
      source: new CanvasSource({
        resource: canvas,
        resolution: this.buildingScale,
        autoDensity: false,
      }),
    });
    this.bakedFills.set(cacheKey, tex);
    return tex;
  }
}
