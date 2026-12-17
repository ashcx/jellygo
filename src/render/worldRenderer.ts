import { Container, Graphics, Matrix, Rectangle, Sprite, Texture } from 'pixi.js';
import buildingCuesRaw from '../data/building_cues.json';
import buildingVisualsRaw from '../data/building_visuals.json';
import { BURST_DURATION, FORT_RANGE, LAUNCH_DURATION, GameSimulation } from '../game/simulation';
import { buildingStrength } from '../game/pathfinding';
import {
  FACTION_HEX,
  type BonusStat,
  type BuildingEntity,
  type BuildingType,
  type FactionColor,
  type Point2D,
  type QualityLevel,
  type SimEvent,
  type WeaponType,
} from '../game/types';
import { createDigitLabel, getDigitAtlas, updateDigitLabel, type DigitAtlas, type DigitLabel } from './digitAtlas';
import { AssetRegistry, type BackgroundBundle, type BuildingAssetSet } from './textures';

const MAX_UNIT_POOL = 64;
const MAX_MISSILE_POOL = 48;
const MAX_PARTICLE_POOL = 96;
const MAX_RING_POOL = 32;
const RING_BASE_RADIUS = 56;

export interface PreparedSimAssets {
  readonly seq: number;
  readonly bgBundle: BackgroundBundle | null;
}

interface BuildingVisualSpec {
  fillTopY: number;
  fillBottomY: number;
  numY: number;
  shadowScale: number;
  ringScale: number;
  upgX: number;
  upgY: number;
  upgScale: number;
  hatOffsetY: number;
  hatScale: number;
  labBarX: number;
  labBarY: number;
  labGlowY: number;
  labGlowScale: number;
}

const buildingVisuals = buildingVisualsRaw as Record<string, BuildingVisualSpec>;

const SQUASH_FPS = 35;
const SQUASH_FRAMES = 78;
// AS3 class_169.method_481 appends tweens of 1, 9, 29, 39 frames (class_271
// timeline semantics): cumulative keyframes at frames 0/1/10/39/78.
const SQUASH_KEYS: Array<[number, number, number]> = [
  [0, 1, 1],
  [1, 1, 1],
  [10, 0.913, 1.087],
  [39, 1.087, 0.913],
  [78, 1, 1],
];

function squashAtFrame(framePos: number, out: { x: number; y: number }): void {
  const f = ((framePos % SQUASH_FRAMES) + SQUASH_FRAMES) % SQUASH_FRAMES;
  for (let i = 1; i < SQUASH_KEYS.length; i++) {
    const [f1, x1, y1] = SQUASH_KEYS[i - 1];
    const [f2, x2, y2] = SQUASH_KEYS[i];
    if (f <= f2) {
      const t = f2 === f1 ? 0 : (f - f1) / (f2 - f1);
      out.x = x1 + (x2 - x1) * t;
      out.y = y1 + (y2 - y1) * t;
      return;
    }
  }
  out.x = 1;
  out.y = 1;
}

const WEAPON_COLORS: Record<WeaponType, number> = {
  freeze: 0x00dcff,
  infect: 0x16ff2b,
  capture: 0xff1f1f,
};

type CueState =
  | ''
  | 'sleep'
  | 'idle'
  | 'rejoice'
  | 'help'
  | 'shoot'
  | 'fight'
  | 'superweapon'
  | 'barracks'
  | 'fort'
  | 'lab'
  | 'upgrade';

const CUE_PRIORITY: readonly CueState[] = [
  '',
  'sleep',
  'idle',
  'rejoice',
  'help',
  'shoot',
  'fight',
  'superweapon',
  'barracks',
  'fort',
  'lab',
  'upgrade',
];

const CUE_FPS = 35;

const CUE_TEXTURE_KEY: Record<number, string> = {
  1634: 'cue_sleep_z',
  1642: 'cue_help_bubble',
  1644: 'cue_help_text',
  2198: 'cue_boss_bubble',
  2200: 'cue_boss_text',
  1652: 'cue_idle_pupil',
};

interface CuePlacement {
  char: number;
  x: number;
  y: number;
  sx: number | null;
  sy: number | null;
}

interface CueLabelSpec {
  frame: number;
  sleep?: CuePlacement;
  help?: CuePlacement;
  idle?: CuePlacement;
}

interface RawPlaceRow {
  frame: number;
  depth: number;
  remove?: boolean;
  char?: number | null;
  x?: number | null;
  y?: number | null;
  sx?: number | null;
  sy?: number | null;
  r0?: number | null;
  r1?: number | null;
  alpha?: number | null;
  clipDepth?: number;
}

interface RawClipSpec {
  totalFrames: number;
  place: RawPlaceRow[];
}

interface BakedCueItem {
  texKey: string;
  x: number;
  y: number;
  sx: number;
  sy: number;
  r0: number;
  r1: number;
  alpha: number;
}

interface BakedClip {
  totalFrames: number;
  frames: BakedCueItem[][];
}

const buildingCues = buildingCuesRaw as {
  fps: number;
  labels: Record<string, CueLabelSpec>;
  clips: Record<string, RawClipSpec>;
};

const BAKED_CLIPS = new Map<number, BakedClip>();
for (const [cidStr, clipSpec] of Object.entries(buildingCues.clips)) {
  const byFrame = new Map<number, RawPlaceRow[]>();
  for (const row of clipSpec.place) {
    const list = byFrame.get(row.frame);
    if (list) list.push(row);
    else byFrame.set(row.frame, [row]);
  }
  const active = new Map<
    number,
    {
      char: number;
      x: number;
      y: number;
      sx: number;
      sy: number;
      r0: number;
      r1: number;
      alpha: number;
      clipDepth?: number;
    }
  >();
  const frames: BakedCueItem[][] = [];
  for (let f = 1; f <= clipSpec.totalFrames; f++) {
    for (const row of byFrame.get(f) ?? []) {
      if (row.remove) {
        active.delete(row.depth);
        continue;
      }
      const prev = active.get(row.depth);
      const next = {
        char: row.char ?? prev?.char ?? 0,
        x: row.x ?? prev?.x ?? 0,
        y: row.y ?? prev?.y ?? 0,
        sx: row.sx ?? prev?.sx ?? 1,
        sy: row.sy ?? prev?.sy ?? 1,
        r0: row.r0 ?? prev?.r0 ?? 0,
        r1: row.r1 ?? prev?.r1 ?? 0,
        alpha: row.alpha ?? prev?.alpha ?? 1,
        clipDepth: row.clipDepth ?? prev?.clipDepth,
      };
      active.set(row.depth, next);
    }
    const items: BakedCueItem[] = [];
    for (const d of [...active.keys()].sort((a, b) => a - b)) {
      const it = active.get(d)!;
      const texKey = CUE_TEXTURE_KEY[it.char];
      if (it.clipDepth === undefined && texKey) {
        items.push({
          texKey,
          x: it.x,
          y: it.y,
          sx: it.sx,
          sy: it.sy,
          r0: it.r0,
          r1: it.r1,
          alpha: it.alpha,
        });
      }
    }
    frames.push(items);
  }
  BAKED_CLIPS.set(Number(cidStr), { totalFrames: clipSpec.totalFrames, frames });
}

interface AmbientBubble {
  sprite: Sprite;
  xFrac: number;
  yFrac: number;
  speedY: number;
  driftPhase: number;
  baseScale: number;
}

interface FxParticle {
  sprite: Sprite;
  vx: number;
  vy: number;
  gravity: number;
  life: number;
  maxLife: number;
  startScale: number;
}

interface FxRing {
  x: number;
  y: number;
  x2?: number;
  y2?: number;
  color: number;
  weapon?: WeaponType;
  kind: 'ring' | 'beam';
  life: number;
  maxLife: number;
  maxRadius: number;
  sprite?: Sprite;
}

interface BuildingNodeView {
  root: Container;
  shadowSprite: Sprite;
  selectRingSprite: Sprite;
  fortRangeSprite: Sprite;
  fortRangeBaseSize: number;
  lastFortRangeScale: number;
  labCoreGlowSprite: Sprite;
  labGlowSprite: Sprite;
  bodyGroup: Container;
  fillSprite: Sprite;
  fillCropTex: Texture;
  shellSprite: Sprite;
  iceSprite: Sprite;
  slimeSprite: Sprite;
  hatSprite: Sprite;
  upgradeArrow: Sprite;
  upgradeArrowActive: boolean;
  labBarContainer: Container;
  labBarGlowSprite: Sprite;
  labBarFrameSprite: Sprite;
  labBarFillSprite: Sprite;
  labBarCropTex: Texture;
  labBarGlossSprite: Sprite;
  labBarChargedSprite: Sprite;
  targetReticleGfx: Graphics;
  lastReticleKey: string;
  countText: Container;
  countLabel: DigitLabel;
  lastCountStr: string;
  lastOverCap: boolean;
  bonusBadgeSprite: Sprite;
  lastType: BuildingType | '';
  lastLevel: number;
  lastKey: string;
  cachedKey: string;
  cachedAsset: BuildingAssetSet;
  cachedVis: BuildingVisualSpec;
  lastOwner: FactionColor | '';
  lastHat: string;
  lastLabWeapon: WeaponType | null;
  lastBonusBadge: BonusStat | '';
  lastFillMaskH: number;
  lastLabBarW: number;
  hadReticle: boolean;
  fortGrowStart: number;
  eyeCueGroup: Container;
  eyePupilSprites: Sprite[];
  lastEyeCueKey: string;
  cueContainer: Container;
  cueSprites: Sprite[];
  lastWorldCueKey: string;
  cueState: CueState;
  cueStart: number;
  lastShellMode: 'normal' | 'sleep' | 'help' | 'idle';
  idleSince: number;
  lastSeenOwner: FactionColor | '';
  rejoiceStart: number;
  fightStart: number;
}

interface UnitNodeView {
  root: Container;
  fillSprite: Sprite;
  glassSprite: Sprite;
  bubbleSprite: Sprite;
  bubbleVisible: boolean;
  countText: Container;
  countLabel: DigitLabel;
  lastCountStr: string;
  lastCountScale: number;
  movingSince: number | null;
  squashX: number;
  squashY: number;
}

interface MissileNodeView {
  root: Container;
  body: Sprite;
  gloss: Sprite;
}

export interface AimPreviewState {
  selectedIds: string[];
  chainIds: string[];
  pointerWorld: Point2D | null;
  hoveredTarget: BuildingEntity | null;
  marqueeRect: { x: number; y: number; w: number; h: number } | null;
  sendFraction: number;
  inputMode: 'mouse' | 'touch';
}

export class WorldRenderer {
  public readonly stageRoot = new Container();
  private readonly bgLayer = new Container();
  private readonly atmoLayer = new Container();
  private readonly leftMarginSprite = new Sprite();
  private readonly leftSeamSprite = new Sprite();
  private readonly rightMarginSprite = new Sprite();
  private readonly rightSeamSprite = new Sprite();
  private readonly topMarginSprite = new Sprite();
  private readonly topSeamSprite = new Sprite();
  private readonly bottomMarginSprite = new Sprite();
  private readonly bottomSeamSprite = new Sprite();
  private readonly atmoRays = new Graphics();
  private readonly bubblesLayer = new Container();

  public readonly worldContainer = new Container();
  private readonly bgSprite = new Sprite();
  private readonly wallsGfx = new Graphics();
  private readonly fortRangeLayer = new Container();
  private readonly buildingsLayer = new Container();
  private readonly unitsLayer = new Container();
  private readonly missilesLayer = new Container();
  private readonly cuesLayer = new Container();
  private readonly bonusLayer = new Container();
  private readonly fxLayer = new Container();
  private readonly fxGfx = new Graphics();
  private readonly aimDotsLayer = new Container();
  private readonly overlayGfx = new Graphics();

  private readonly assets: AssetRegistry;
  private digitAtlas: DigitAtlas | null = null;
  private sim!: GameSimulation;

  private buildingViews = new Map<string, BuildingNodeView>();
  private unitViews = new Map<number, UnitNodeView>();
  private missileViews = new Map<number, MissileNodeView>();
  private buildingViewPool: BuildingNodeView[] = [];
  private unitViewPool: UnitNodeView[] = [];
  private missileViewPool: MissileNodeView[] = [];
  private particleSpritePool: Sprite[] = [];
  private ringSpritePool: Sprite[] = [];
  private aimDotSprites: Sprite[] = [];
  private readonly aimDotScale: number;
  private usedAimDots = 0;
  private aliveUnitIds = new Set<number>();
  private aliveMissileIds = new Set<number>();
  private selectedSet = new Set<string>();
  private squashScratch = { x: 1, y: 1 };
  private cachedCanvasRect: DOMRect | null = null;
  private bonusSprite: Sprite | null = null;
  private bonusGlowSprite: Sprite | null = null;
  private bonusPickupAnim: { sprite: Sprite; life: number; maxLife: number; startY: number } | null = null;
  private bonusBeamGfx = new Graphics();
  private bgBundle: BackgroundBundle | null = null;
  private attachSeq = 0;
  private canvasEl: HTMLCanvasElement | null = null;

  private ambientBubbles: AmbientBubble[] = [];
  private fxParticles: FxParticle[] = [];
  private fxRings: FxRing[] = [];

  private vw = 1280;
  private vh = 720;
  public worldScale = 1;
  public worldX = 0;
  public worldY = 0;

  public aimDebug: { lines: number; halo: boolean } = { lines: 0, halo: false };
  public flightDressing = true;
  public particleScale = 1;
  public fxParticlesSpawned = 0;

  public setQuality(level: QualityLevel): void {
    this.particleScale = level === 'low' ? 0.25 : level === 'med' ? 0.5 : 1;
    const dressing = level !== 'low';
    this.flightDressing = dressing;
    this.bubblesLayer.visible = dressing;
  }
  public lastCapturedBuildingId: string | null = null;
  public tutorialForcedRangeId: string | null = null;
  public tutorialGlowUpgradeCheck: ((b: BuildingEntity) => boolean) | null = null;
  private victoryRejoiceFired = false;
  public beatImpactBuildingId: string | null = null;
  private beatImpactStart = 0;
  private beatImpactColor = 0xffffff;

  private animTime = 0;
  private cuePollAccum = 0;
  private cueReuseMatrix = new Matrix();
  private hadBonusBeam = false;
  private hadFxRings = false;
  private hadOverlay = false;

  constructor(assets: AssetRegistry) {
    this.assets = assets;
    this.aimDotScale = 4.6 / Math.max(1, this.assets.dotTex.width);

    this.bgLayer.addChild(this.bgSprite);

    this.atmoLayer.addChild(
      this.leftMarginSprite,
      this.leftSeamSprite,
      this.rightMarginSprite,
      this.rightSeamSprite,
      this.topMarginSprite,
      this.topSeamSprite,
      this.bottomMarginSprite,
      this.bottomSeamSprite,
      this.atmoRays,
      this.bubblesLayer,
    );

    this.bgSprite.width = 800;
    this.bgSprite.height = 600;
    this.worldContainer.addChild(
      this.wallsGfx,
      this.fortRangeLayer,
      this.buildingsLayer,
      this.unitsLayer,
      this.missilesLayer,
      this.cuesLayer,
      this.bonusBeamGfx,
      this.bonusLayer,
      this.fxGfx,
      this.fxLayer,
      this.aimDotsLayer,
      this.overlayGfx,
    );

    this.stageRoot.addChild(this.bgLayer, this.atmoLayer, this.worldContainer);
    this.initAmbientBubbles();
  }

  private initAmbientBubbles(): void {
    for (let i = 0; i < 18; i++) {
      const sp = new Sprite(this.assets.glowTex);
      sp.anchor.set(0.5);
      sp.alpha = 0.06 + Math.random() * 0.1;
      const baseScale = 0.22 + Math.random() * 0.5;
      sp.scale.set(baseScale);
      this.bubblesLayer.addChild(sp);
      this.ambientBubbles.push({
        sprite: sp,
        xFrac: Math.random(),
        yFrac: Math.random(),
        speedY: 0.015 + Math.random() * 0.025,
        driftPhase: Math.random() * Math.PI * 2,
        baseScale,
      });
    }
  }

  public async prepareSimulation(
    sim: GameSimulation,
    opts?: { warmup?: boolean },
  ): Promise<PreparedSimAssets | null> {
    const seq = opts?.warmup ? this.attachSeq : ++this.attachSeq;
    const bgId = sim.level.backgroundId ?? 559;
    if (!opts?.warmup) {
      this.assets.setPendingBackground(bgId);
    }
    const [coreRes, bgRes] = await Promise.allSettled([
      this.assets.preloadCore(),
      this.assets.getBackgroundBundle(bgId),
    ]);
    if (seq !== this.attachSeq) return null;
    if (coreRes.status === 'rejected' || !this.assets.isCoreReady()) {
      return null;
    }
    return {
      seq,
      bgBundle: bgRes.status === 'fulfilled' ? bgRes.value : null,
    };
  }

  public commitSimulation(sim: GameSimulation, prepared: PreparedSimAssets): boolean {
    if (prepared.seq !== this.attachSeq || !this.assets.isCoreReady()) return false;

    const nextBg = prepared.bgBundle && !prepared.bgBundle.destroyed ? prepared.bgBundle : null;
    this.sim = sim;
    this.bgBundle = nextBg;

    const activeBgId = sim.level.backgroundId ?? 559;
    this.assets.setActiveBackground(activeBgId);

    for (const v of this.buildingViews.values()) {
      this.releaseBuildingView(v);
    }
    this.buildingViews.clear();

    for (const uv of this.unitViews.values()) {
      this.releaseUnitView(uv);
    }
    this.unitViews.clear();

    for (const mv of this.missileViews.values()) {
      this.releaseMissileView(mv);
    }
    this.missileViews.clear();

    for (const p of this.fxParticles) {
      this.releaseParticleSprite(p.sprite);
    }
    this.fxParticles.length = 0;

    for (const r of this.fxRings) {
      if (r.sprite) this.releaseRingSprite(r.sprite);
    }
    this.fxRings.length = 0;

    if (this.bonusPickupAnim) {
      this.fxLayer.removeChild(this.bonusPickupAnim.sprite);
      this.bonusPickupAnim.sprite.destroy();
      this.bonusPickupAnim = null;
    }
    if (this.bonusSprite || this.bonusGlowSprite) {
      this.bonusLayer.removeChildren();
      this.bonusSprite?.destroy();
      this.bonusGlowSprite?.destroy();
      this.bonusSprite = null;
      this.bonusGlowSprite = null;
    }

    for (let i = 0; i < this.usedAimDots; i++) {
      const dot = this.aimDotSprites[i];
      dot.scale.set(0);
      dot.alpha = 0;
    }
    this.usedAimDots = 0;

    this.bonusBeamGfx.clear();
    this.fxGfx.clear();
    this.overlayGfx.clear();
    this.hadBonusBeam = false;
    this.hadFxRings = false;
    this.hadOverlay = false;
    this.cuePollAccum = 0;

    const activeFillKeys = new Set<string>();
    for (const b of sim.buildings) {
      const asset = this.assets.getBuildingAssets(b.type, b.level);
      activeFillKeys.add(`${asset.key}_${b.owner}`);
    }
    this.assets.pruneBakedFills(activeFillKeys);

    if (nextBg) {
      this.bgSprite.visible = true;
      this.bgSprite.width = 800;
      this.bgSprite.height = 600;
      this.layoutWidescreenMargins();
    } else {
      this.bgSprite.texture = Texture.EMPTY;
      this.bgSprite.visible = false;
      this.leftMarginSprite.texture = Texture.EMPTY;
      this.leftSeamSprite.texture = Texture.EMPTY;
      this.rightMarginSprite.texture = Texture.EMPTY;
      this.rightSeamSprite.texture = Texture.EMPTY;
      this.topMarginSprite.texture = Texture.EMPTY;
      this.topSeamSprite.texture = Texture.EMPTY;
      this.bottomMarginSprite.texture = Texture.EMPTY;
      this.bottomSeamSprite.texture = Texture.EMPTY;
      this.layoutWidescreenMargins();
      this.retryBackground(prepared.seq, sim, sim.level.backgroundId ?? 559);
    }

    // Dark dripping ooze walls are already baked directly into the SWF background vector art
    this.wallsGfx.clear();

    // Buildings in exact Flash z-order:
    // shadow -> selectionRing -> fortRange -> labGlow -> bodyGroup(fill/mask/shell/ice/slime/hat) -> upgradeArrow -> labBar -> targetReticle -> countText
    for (const b of sim.buildings) {
      const asset = this.assets.getBuildingAssets(b.type, b.level);
      const vis = buildingVisuals[asset.key] ?? buildingVisuals.barracks_l0;
      const baseFill = this.assets.getBakedBuildingFill(b.type, b.level, b.owner);
      const overCap = b.owner !== 'neutral' && b.n >= b.capacity;
      const countStr = String(b.n);
      const initialSleep = b.owner === 'neutral' && b.type !== 'boss' && !b.frozen;
      const bView = this.acquireBuildingView(b, asset, vis, baseFill, countStr, overCap, initialSleep);
      const initFillFrac = b.capacity > 0 ? Math.max(0.15, Math.min(1, b.n / b.capacity)) : 1;
      const initMaskH = Math.max(10, vis.fillBottomY - vis.fillTopY) * initFillFrac;
      bView.lastFillMaskH = initMaskH;
      this.updateBuildingFillCrop(bView, baseFill, vis.fillBottomY, initMaskH);
      this.buildingViews.set(b.id, bView);
    }

    this.rejoiceTopBlue();
    this.lastCapturedBuildingId = null;
    this.victoryRejoiceFired = false;
    this.beatImpactBuildingId = null;
    return true;
  }

  private releaseBuildingView(v: BuildingNodeView): void {
    v.root.visible = false;
    v.fortRangeSprite.visible = false;
    v.cueContainer.visible = false;
    if (v.hadReticle) {
      v.targetReticleGfx.clear();
      v.hadReticle = false;
    }
    v.lastReticleKey = '';
    v.lastKey = '';
    v.lastOwner = '';
    v.lastHat = '';
    v.lastLabWeapon = null;
    v.lastBonusBadge = '';
    v.lastFillMaskH = -1;
    v.lastLabBarW = -1;
    v.lastShellMode = 'normal';
    v.lastEyeCueKey = '';
    v.lastWorldCueKey = '';
    v.lastFortRangeScale = -1;
    v.upgradeArrow.visible = false;
    v.upgradeArrow.alpha = 0;
    v.upgradeArrow.scale.set(0);
    v.upgradeArrowActive = false;
    v.bodyGroup.scale.set(1);
    v.bodyGroup.rotation = 0;
    v.bodyGroup.position.set(0, 0);
    this.buildingViewPool.push(v);
  }

  private acquireBuildingView(
    b: BuildingEntity,
    asset: ReturnType<AssetRegistry['getBuildingAssets']>,
    vis: BuildingVisualSpec,
    baseFill: Texture,
    countStr: string,
    overCap: boolean,
    initialSleep: boolean,
  ): BuildingNodeView {
    const fortRangeTex = this.assets.sprites.get('fort_range')!;
    const fortRangeBaseSize = Math.max(1, fortRangeTex.width || 1);
    const initRangeScale = (FORT_RANGE * 2) / fortRangeBaseSize;
    const shellTexture = initialSleep ? asset.sleepShell : asset.shell;
    const pooled = this.buildingViewPool.pop();

    if (pooled) {
      pooled.root.x = b.x;
      pooled.root.y = b.y;
      pooled.root.visible = true;

      pooled.shadowSprite.y = 23 * b.scale;
      pooled.shadowSprite.scale.set(vis.shadowScale * b.scale);

      pooled.selectRingSprite.scale.set(vis.ringScale * b.scale);
      pooled.selectRingSprite.visible = false;

      pooled.fortRangeSprite.x = b.x;
      pooled.fortRangeSprite.y = b.y;
      pooled.fortRangeBaseSize = fortRangeBaseSize;
      pooled.lastFortRangeScale = initRangeScale;
      pooled.fortRangeSprite.scale.set(initRangeScale);
      pooled.fortRangeSprite.visible = false;

      pooled.labCoreGlowSprite.y = vis.labGlowY * b.scale;
      pooled.labCoreGlowSprite.scale.set(b.scale);
      pooled.labCoreGlowSprite.visible = false;

      pooled.labGlowSprite.texture = Texture.EMPTY;
      pooled.labGlowSprite.y = vis.labGlowY * b.scale;
      pooled.labGlowSprite.scale.set(vis.labGlowScale * 1.35 * b.scale);
      pooled.labGlowSprite.rotation = 0;
      pooled.labGlowSprite.visible = false;

      pooled.bodyGroup.scale.set(b.scale);
      pooled.bodyGroup.rotation = 0;
      pooled.bodyGroup.position.set(0, 0);

      pooled.iceSprite.texture = asset.ice;
      pooled.iceSprite.visible = false;
      pooled.slimeSprite.texture = asset.slime;
      pooled.slimeSprite.visible = false;
      pooled.hatSprite.texture = Texture.EMPTY;
      pooled.hatSprite.visible = false;
      pooled.eyeCueGroup.visible = false;
      for (const sp of pooled.eyePupilSprites) {
        sp.alpha = 0;
        sp.scale.set(0);
      }

      pooled.shellSprite.texture = shellTexture;

      pooled.upgradeArrow.x = vis.upgX * b.scale;
      pooled.upgradeArrow.y = vis.upgY * b.scale;
      pooled.upgradeArrow.scale.set(0);
      pooled.upgradeArrow.alpha = 0;
      pooled.upgradeArrow.visible = false;
      pooled.upgradeArrowActive = false;

      pooled.labBarContainer.x = vis.labBarX * b.scale;
      pooled.labBarContainer.y = vis.labBarY * b.scale;
      pooled.labBarContainer.scale.set(b.scale);
      pooled.labBarContainer.visible = false;
      pooled.labBarFrameSprite.texture = this.assets.sprites.get('lab_bar_freeze')!;
      pooled.labBarChargedSprite.texture = this.assets.sprites.get('lab_bar_charged_freeze')!;
      pooled.labBarChargedSprite.visible = false;

      if (pooled.countText.y !== vis.numY * b.scale) {
        pooled.countText.y = vis.numY * b.scale;
      }
      pooled.countText.scale.set(b.scale);
      const atlas = this.ensureDigitAtlas();
      updateDigitLabel(
        pooled.countLabel,
        countStr,
        atlas.buildingGlyphs,
        atlas.buildingAdvances,
        atlas.blankTex,
        overCap ? 0xffff00 : 0xffffff,
      );

      pooled.bonusBadgeSprite.texture = Texture.EMPTY;
      pooled.bonusBadgeSprite.x = 18.7 * b.scale;
      pooled.bonusBadgeSprite.y = 13.3 * b.scale;
      pooled.bonusBadgeSprite.scale.set(0.95 * b.scale);
      pooled.bonusBadgeSprite.visible = false;

      pooled.cueContainer.visible = false;
      for (const sp of pooled.cueSprites) {
        sp.alpha = 0;
        sp.scale.set(0);
      }

      pooled.lastCountStr = countStr;
      pooled.lastOverCap = overCap;
      pooled.lastType = b.type;
      pooled.lastLevel = b.level;
      pooled.lastKey = asset.key;
      pooled.cachedKey = `${b.type}_l${b.level}`;
      pooled.cachedAsset = asset;
      pooled.cachedVis = vis;
      pooled.lastOwner = b.owner;
      pooled.lastHat = '';
      pooled.lastLabWeapon = null;
      pooled.lastBonusBadge = '';
      pooled.lastFillMaskH = -1;
      pooled.lastLabBarW = -1;
      pooled.hadReticle = false;
      pooled.lastReticleKey = '';
      pooled.fortGrowStart = -1e9;
      pooled.lastEyeCueKey = '';
      pooled.lastWorldCueKey = '';
      pooled.cueState = initialSleep ? 'sleep' : '';
      pooled.cueStart = this.animTime;
      pooled.lastShellMode = initialSleep ? 'sleep' : 'normal';
      pooled.idleSince = this.animTime;
      pooled.lastSeenOwner = b.owner;
      pooled.rejoiceStart = -1e9;
      pooled.fightStart = -1e9;
      return pooled;
    }

    const root = new Container();
    root.x = b.x;
    root.y = b.y;

    const shadowSprite = new Sprite(this.assets.sprites.get('building_shadow'));
    shadowSprite.anchor.set(0.5);
    shadowSprite.y = 23 * b.scale;
    shadowSprite.scale.set(vis.shadowScale * b.scale);

    const selectRingSprite = new Sprite(this.assets.sprites.get('selection_ring'));
    selectRingSprite.anchor.set(0.5);
    selectRingSprite.scale.set(vis.ringScale * b.scale);
    selectRingSprite.visible = false;

    const fortRangeSprite = new Sprite(fortRangeTex);
    fortRangeSprite.anchor.set(0.5);
    fortRangeSprite.x = b.x;
    fortRangeSprite.y = b.y;
    fortRangeSprite.scale.set(initRangeScale);
    fortRangeSprite.visible = false;
    this.fortRangeLayer.addChild(fortRangeSprite);

    const labCoreGlowSprite = new Sprite(this.assets.glowTex);
    labCoreGlowSprite.anchor.set(0.5);
    labCoreGlowSprite.y = vis.labGlowY * b.scale;
    labCoreGlowSprite.visible = false;

    const labGlowSprite = new Sprite(Texture.EMPTY);
    labGlowSprite.anchor.set(0.5);
    labGlowSprite.y = vis.labGlowY * b.scale;
    labGlowSprite.scale.set(vis.labGlowScale * 1.35 * b.scale);
    labGlowSprite.visible = false;

    const bodyGroup = new Container();
    bodyGroup.scale.set(b.scale);
    const fillCropTex = new Texture({
      source: baseFill.source,
      frame: baseFill.frame.clone(),
      orig: baseFill.orig.clone(),
      trim: baseFill.trim?.clone() ?? new Rectangle(0, 0, baseFill.frame.width, baseFill.frame.height),
      dynamic: true,
    });
    const fillSprite = new Sprite(fillCropTex);
    fillSprite.anchor.set(0.5, 0);

    const iceSprite = new Sprite(asset.ice);
    iceSprite.anchor.set(0.5);
    iceSprite.visible = false;

    const slimeSprite = new Sprite(asset.slime);
    slimeSprite.anchor.set(0.5);
    slimeSprite.visible = false;

    const hatSprite = new Sprite(Texture.EMPTY);
    hatSprite.anchor.set(0.5);
    hatSprite.visible = false;

    const eyeCueGroup = new Container();
    eyeCueGroup.visible = false;
    const eyePupilSprites = [0, 1].map(() => {
      const sp = new Sprite(this.assets.sprites.get('cue_idle_pupil'));
      sp.anchor.set(0.5);
      sp.visible = true;
      sp.alpha = 0;
      sp.scale.set(0);
      eyeCueGroup.addChild(sp);
      return sp;
    });

    const shellSprite = new Sprite(shellTexture);
    shellSprite.anchor.set(0.5);

    bodyGroup.addChild(fillSprite, shellSprite, eyeCueGroup, iceSprite, slimeSprite, hatSprite);

    const upgradeArrow = new Sprite(this.assets.sprites.get('upgrade_arrow'));
    upgradeArrow.anchor.set(0.5);
    upgradeArrow.x = vis.upgX * b.scale;
    upgradeArrow.y = vis.upgY * b.scale;
    upgradeArrow.scale.set(0);
    upgradeArrow.alpha = 0;
    upgradeArrow.visible = false;

    const labBarContainer = new Container();
    labBarContainer.x = vis.labBarX * b.scale;
    labBarContainer.y = vis.labBarY * b.scale;
    labBarContainer.scale.set(b.scale);
    labBarContainer.visible = false;

    const labBarGlowSprite = new Sprite(this.assets.glowTex);
    labBarGlowSprite.anchor.set(0.5);
    labBarGlowSprite.x = 0;
    labBarGlowSprite.y = 7.85;
    labBarGlowSprite.scale.set(1.65, 0.72);

    const labBarFrameSprite = new Sprite(this.assets.sprites.get('lab_bar_freeze'));
    labBarFrameSprite.anchor.set(0.5, 0);
    labBarFrameSprite.y = -0.9;

    const baseLabFill = this.assets.sprites.get('lab_bar_fill_freeze')!;
    const labBarCropTex = new Texture({
      source: baseLabFill.source,
      frame: baseLabFill.frame.clone(),
      orig: baseLabFill.orig.clone(),
      trim: baseLabFill.trim?.clone() ?? new Rectangle(0, 0, baseLabFill.frame.width, baseLabFill.frame.height),
      dynamic: true,
    });
    const labBarFillSprite = new Sprite(labBarCropTex);
    labBarFillSprite.anchor.set(0, 0.5);
    labBarFillSprite.x = -26.1;
    labBarFillSprite.y = 7.85;

    const labBarGlossSprite = new Sprite(this.assets.sprites.get('lab_bar_gloss'));
    labBarGlossSprite.anchor.set(0.5, 0);
    labBarGlossSprite.y = -0.9;

    const labBarChargedSprite = new Sprite(this.assets.sprites.get('lab_bar_charged_freeze'));
    labBarChargedSprite.anchor.set(0.5);
    labBarChargedSprite.x = 0;
    labBarChargedSprite.y = 7.85;
    labBarChargedSprite.scale.set(0.52, 1.15);
    labBarChargedSprite.visible = false;

    labBarContainer.addChild(
      labBarGlowSprite,
      labBarChargedSprite,
      labBarFrameSprite,
      labBarFillSprite,
      labBarGlossSprite,
    );

    const targetReticleGfx = new Graphics();

    const atlas = this.ensureDigitAtlas();
    const countLabel = createDigitLabel(4, atlas.blankTex);
    updateDigitLabel(
      countLabel,
      countStr,
      atlas.buildingGlyphs,
      atlas.buildingAdvances,
      atlas.blankTex,
      overCap ? 0xffff00 : 0xffffff,
    );
    const countText = countLabel.container;
    countText.y = vis.numY * b.scale;
    countText.scale.set(b.scale);

    const bonusBadgeSprite = new Sprite(Texture.EMPTY);
    bonusBadgeSprite.anchor.set(0.5);
    bonusBadgeSprite.x = 18.7 * b.scale;
    bonusBadgeSprite.y = 13.3 * b.scale;
    bonusBadgeSprite.scale.set(0.95 * b.scale);
    bonusBadgeSprite.visible = false;

    const cueContainer = new Container();
    cueContainer.visible = false;
    const cueSprites = [0, 1, 2, 3].map(() => {
      const sp = new Sprite(Texture.EMPTY);
      sp.anchor.set(0.5);
      sp.visible = true;
      sp.alpha = 0;
      sp.scale.set(0);
      cueContainer.addChild(sp);
      return sp;
    });
    this.cuesLayer.addChild(cueContainer);

    root.addChild(
      shadowSprite,
      selectRingSprite,
      labCoreGlowSprite,
      labGlowSprite,
      bodyGroup,
      upgradeArrow,
      labBarContainer,
      targetReticleGfx,
      countText,
      bonusBadgeSprite,
    );
    this.buildingsLayer.addChild(root);

    return {
      root,
      shadowSprite,
      selectRingSprite,
      fortRangeSprite,
      fortRangeBaseSize,
      lastFortRangeScale: initRangeScale,
      labCoreGlowSprite,
      labGlowSprite,
      bodyGroup,
      fillSprite,
      fillCropTex,
      shellSprite,
      iceSprite,
      slimeSprite,
      hatSprite,
      upgradeArrow,
      upgradeArrowActive: false,
      labBarContainer,
      labBarGlowSprite,
      labBarFrameSprite,
      labBarFillSprite,
      labBarCropTex,
      labBarGlossSprite,
      labBarChargedSprite,
      targetReticleGfx,
      lastReticleKey: '',
      countText,
      countLabel,
      lastCountStr: countStr,
      lastOverCap: overCap,
      bonusBadgeSprite,
      lastType: b.type,
      lastLevel: b.level,
      lastKey: asset.key,
      cachedKey: `${b.type}_l${b.level}`,
      cachedAsset: asset,
      cachedVis: vis,
      lastOwner: b.owner,
      lastHat: '',
      lastLabWeapon: null,
      lastBonusBadge: '',
      lastFillMaskH: -1,
      lastLabBarW: -1,
      hadReticle: false,
      fortGrowStart: -1e9,
      eyeCueGroup,
      eyePupilSprites,
      lastEyeCueKey: '',
      cueContainer,
      cueSprites,
      lastWorldCueKey: '',
      cueState: initialSleep ? 'sleep' : '',
      cueStart: this.animTime,
      lastShellMode: initialSleep ? 'sleep' : 'normal',
      idleSince: this.animTime,
      lastSeenOwner: b.owner,
      rejoiceStart: -1e9,
      fightStart: -1e9,
    };
  }

  private updateBuildingFillCrop(view: BuildingNodeView, baseFill: Texture, fillBottomY: number, maskH: number): void {
    const origW = baseFill.orig.width;
    const origH = baseFill.orig.height;
    const spriteTop = -origH * 0.5;
    const spriteBot = origH * 0.5;
    const visTop = Math.max(spriteTop, fillBottomY - maskH);
    const visBot = Math.min(spriteBot, fillBottomY + 10);
    const trimX = baseFill.trim?.x ?? 0;
    const trimY = baseFill.trim?.y ?? 0;
    const frameW = baseFill.frame.width;
    const frameH = baseFill.frame.height;
    const clipTop = Math.max(trimY, visTop - spriteTop);
    const clipBot = Math.min(trimY + frameH, visBot - spriteTop);
    const cropH = clipBot - clipTop;
    if (cropH <= 0.25) {
      view.fillSprite.visible = false;
      return;
    }
    view.fillSprite.visible = true;
    if (view.fillCropTex.source !== baseFill.source) {
      view.fillCropTex.source = baseFill.source;
    }
    view.fillCropTex.frame.set(baseFill.frame.x, baseFill.frame.y + (clipTop - trimY), frameW, cropH);
    view.fillCropTex.orig.set(0, 0, origW, cropH);
    view.fillCropTex.trim?.set(trimX, 0, frameW, cropH);
    view.fillCropTex.update();
    view.fillSprite.y = spriteTop + clipTop;
  }

  private updateLabBarCrop(view: BuildingNodeView, baseTex: Texture, fillW: number): void {
    const trimX = baseTex.trim?.x ?? 0;
    const trimY = baseTex.trim?.y ?? 0;
    const clipStart = Math.max(trimX, 0);
    const clipEnd = Math.min(trimX + baseTex.frame.width, fillW);
    const cropW = clipEnd - clipStart;
    if (cropW <= 0.25) {
      view.labBarFillSprite.visible = false;
      return;
    }
    view.labBarFillSprite.visible = true;
    if (view.labBarCropTex.source !== baseTex.source) {
      view.labBarCropTex.source = baseTex.source;
    }
    view.labBarCropTex.frame.set(baseTex.frame.x + (clipStart - trimX), baseTex.frame.y, cropW, baseTex.frame.height);
    view.labBarCropTex.orig.set(0, 0, baseTex.orig.width, baseTex.orig.height);
    if (view.labBarCropTex.trim) {
      view.labBarCropTex.trim.set(clipStart, trimY, cropW, baseTex.frame.height);
    }
    view.labBarCropTex.update();
  }

  private ensureDigitAtlas(): DigitAtlas {
    if (!this.digitAtlas) {
      this.digitAtlas = getDigitAtlas();
    }
    return this.digitAtlas;
  }

  private acquireUnitView(n: number): UnitNodeView {
    const atlas = this.ensureDigitAtlas();
    const pooled = this.unitViewPool.pop();
    if (pooled) {
      pooled.root.alpha = 1;
      pooled.root.scale.set(1);
      pooled.bubbleVisible = false;
      pooled.bubbleSprite.alpha = 0;
      pooled.bubbleSprite.scale.set(0);
      pooled.movingSince = null;
      pooled.squashX = 1;
      pooled.squashY = 1;
      const str = String(n);
      if (pooled.lastCountStr !== str) {
        pooled.lastCountStr = str;
        updateDigitLabel(pooled.countLabel, str, atlas.unitGlyphs, atlas.unitAdvances, atlas.blankTex);
      }
      const scale = n >= 100 ? 0.84 : 1;
      if (pooled.lastCountScale !== scale) {
        pooled.lastCountScale = scale;
        pooled.countText.scale.set(scale);
      }
      return pooled;
    }
    const root = new Container();
    const fillSprite = new Sprite(this.assets.sprites.get('jelly_fill'));
    fillSprite.anchor.set(0.5);
    const glassSprite = new Sprite(this.assets.sprites.get('jelly_glass'));
    glassSprite.anchor.set(0.5);
    const bubbleSprite = new Sprite(this.assets.sprites.get('jelly_bubble'));
    bubbleSprite.anchor.set(0.5);
    bubbleSprite.scale.set(0);
    bubbleSprite.alpha = 0;
    const str = String(n);
    const scale = n >= 100 ? 0.84 : 1;
    const countLabel = createDigitLabel(3, atlas.blankTex);
    updateDigitLabel(countLabel, str, atlas.unitGlyphs, atlas.unitAdvances, atlas.blankTex);
    const countText = countLabel.container;
    countText.y = 0;
    countText.scale.set(scale);
    root.addChild(fillSprite, glassSprite, bubbleSprite, countText);
    this.unitsLayer.addChild(root);
    return {
      root,
      fillSprite,
      glassSprite,
      bubbleSprite,
      bubbleVisible: false,
      countText,
      countLabel,
      lastCountStr: str,
      lastCountScale: scale,
      movingSince: null,
      squashX: 1,
      squashY: 1,
    };
  }

  private releaseUnitView(uv: UnitNodeView): void {
    if (this.unitViewPool.length < MAX_UNIT_POOL) {
      uv.root.scale.set(0);
      uv.root.alpha = 0;
      this.unitViewPool.push(uv);
    } else {
      this.unitsLayer.removeChild(uv.root);
      uv.root.destroy({ children: true });
    }
  }

  private acquireMissileView(owner: FactionColor): MissileNodeView {
    const tex = this.assets.missiles.get(owner);
    const pooled = this.missileViewPool.pop();
    if (pooled) {
      if (tex && pooled.body.texture !== tex) pooled.body.texture = tex;
      pooled.root.scale.set(1);
      pooled.root.alpha = 1;
      return pooled;
    }
    const root = new Container();
    const body = new Sprite(tex);
    body.anchor.set(0.5);
    const gloss = new Sprite(this.assets.missileGloss);
    gloss.anchor.set(0.5);
    root.addChild(body, gloss);
    this.missilesLayer.addChild(root);
    return { root, body, gloss };
  }

  private releaseMissileView(mv: MissileNodeView): void {
    if (this.missileViewPool.length < MAX_MISSILE_POOL) {
      mv.root.scale.set(0);
      mv.root.alpha = 0;
      this.missileViewPool.push(mv);
    } else {
      this.missilesLayer.removeChild(mv.root);
      mv.root.destroy({ children: true });
    }
  }

  private acquireParticleSprite(): Sprite {
    const pooled = this.particleSpritePool.pop();
    if (pooled) {
      return pooled;
    }
    const sp = new Sprite(this.assets.glowTex);
    sp.anchor.set(0.5);
    this.fxLayer.addChild(sp);
    return sp;
  }

  private releaseParticleSprite(sp: Sprite): void {
    if (this.particleSpritePool.length < MAX_PARTICLE_POOL) {
      sp.scale.set(0);
      sp.alpha = 0;
      this.particleSpritePool.push(sp);
    } else {
      this.fxLayer.removeChild(sp);
      sp.destroy();
    }
  }

  private acquireRingSprite(x: number, y: number, color: number): Sprite {
    let sp = this.ringSpritePool.pop();
    if (!sp) {
      sp = new Sprite(this.assets.ringTex);
      sp.anchor.set(0.5);
      this.fxLayer.addChild(sp);
    }
    sp.x = x;
    sp.y = y;
    sp.tint = color;
    sp.alpha = 1;
    sp.scale.set(14 / RING_BASE_RADIUS);
    return sp;
  }

  private releaseRingSprite(sp: Sprite): void {
    if (this.ringSpritePool.length < MAX_RING_POOL) {
      sp.scale.set(0);
      sp.alpha = 0;
      this.ringSpritePool.push(sp);
    } else {
      this.fxLayer.removeChild(sp);
      sp.destroy();
    }
  }

  private spawnRing(x: number, y: number, color: number, maxLife: number, maxRadius: number): void {
    this.fxRings.push({
      x,
      y,
      color,
      kind: 'ring',
      life: 0,
      maxLife,
      maxRadius,
      sprite: this.acquireRingSprite(x, y, color),
    });
  }

  private retryBackground(seq: number, sim: GameSimulation, bgId: number): void {
    void (async () => {
      let delayMs = 750;
      const deadline = performance.now() + 60000;
      while (seq === this.attachSeq && this.sim === sim && !this.bgBundle && performance.now() < deadline) {
        try {
          const bundle = await this.assets.getBackgroundBundle(bgId);
          if (seq !== this.attachSeq || this.sim !== sim) return;
          this.bgBundle = bundle;
          this.layoutWidescreenMargins();
          return;
        } catch {
          if (performance.now() >= deadline) break;
          await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
          delayMs = Math.min(delayMs * 2, 8000);
        }
      }
      // Safety net: the level's own background never arrived within a minute.
      // Fall back to the level-1 background rather than a blank backdrop.
      if (seq === this.attachSeq && this.sim === sim && !this.bgBundle) {
        try {
          this.bgBundle = await this.assets.getBackgroundBundle(559);
          this.layoutWidescreenMargins();
        } catch {
          // Default background also unavailable; stay blank and keep playing.
        }
      }
    })();
  }

  public async attachSimulation(sim: GameSimulation): Promise<boolean> {
    const prepared = await this.prepareSimulation(sim);
    if (!prepared) return false;
    return this.commitSimulation(sim, prepared);
  }

  private setBuildingCue(view: BuildingNodeView, b: BuildingEntity, next: CueState, forced = false): void {
    if (b.frozen && !forced) return;
    if (forced || CUE_PRIORITY.indexOf(next) > CUE_PRIORITY.indexOf(view.cueState)) {
      view.cueState = next;
      view.cueStart = this.animTime;
    }
    view.idleSince = this.animTime;
  }

  private cueDuration(state: CueState, b: BuildingEntity): number {
    switch (state) {
      case 'sleep':
        return Infinity;
      case 'help':
        return 90 / CUE_FPS;
      case 'idle':
        return (b.type === 'boss' ? 90 : 40) / CUE_FPS;
      case 'rejoice':
        return 0.9;
      case 'fight':
        return 0.7;
      case '':
        return Infinity;
      default:
        return 0.57;
    }
  }

  private renderBakedClip(
    sprites: Sprite[],
    cid: number,
    elapsedSec: number,
    looping: boolean,
    prevKey: string,
  ): string {
    const clip = BAKED_CLIPS.get(cid);
    if (!clip || clip.frames.length === 0) {
      for (const sp of sprites) {
        sp.alpha = 0;
        sp.scale.set(0);
      }
      return '';
    }
    const rawFrame = Math.floor(elapsedSec * CUE_FPS);
    const frameIdx = looping
      ? ((rawFrame % clip.totalFrames) + clip.totalFrames) % clip.totalFrames
      : Math.min(clip.totalFrames - 1, Math.max(0, rawFrame));
    const nextKey = `${cid}:${frameIdx}`;
    if (nextKey === prevKey) return nextKey;
    const items = clip.frames[frameIdx] ?? [];
    for (let i = 0; i < sprites.length; i++) {
      const sp = sprites[i];
      const item = items[i];
      if (!item) {
        sp.alpha = 0;
        sp.scale.set(0);
        continue;
      }
      const tex = this.assets.sprites.get(item.texKey);
      if (!tex) {
        sp.alpha = 0;
        sp.scale.set(0);
        continue;
      }
      if (item.alpha > 0.01) {
        sp.texture = tex;
        this.cueReuseMatrix.set(item.sx, item.r0, item.r1, item.sy, item.x, item.y);
        sp.setFromMatrix(this.cueReuseMatrix);
        sp.alpha = item.alpha;
      } else {
        sp.alpha = 0;
        sp.scale.set(0);
      }
    }
    return nextKey;
  }

  private rejoiceTopBlue(): void {
    const cheerful = this.sim.buildings
      .filter((b) => b.owner === 'blue')
      .sort((a, b2) => buildingStrength(b2, 5) - buildingStrength(a, 5))
      .slice(0, 4);
    for (const b of cheerful) {
      const view = this.buildingViews.get(b.id);
      if (view) {
        view.rejoiceStart = this.animTime;
        this.setBuildingCue(view, b, 'rejoice', true);
      }
    }
  }

  public resize(width: number, height: number): void {
    this.vw = Math.max(1, width);
    this.vh = Math.max(1, height);
    this.worldScale = Math.min(this.vw / 800, this.vh / 600);
    this.worldX = (this.vw - 800 * this.worldScale) * 0.5;
    this.worldY = (this.vh - 600 * this.worldScale) * 0.5;
    this.cachedCanvasRect = null;

    this.bgLayer.x = this.worldX;
    this.bgLayer.y = this.worldY;
    this.bgLayer.scale.set(this.worldScale);

    this.worldContainer.x = this.worldX;
    this.worldContainer.y = this.worldY;
    this.worldContainer.scale.set(this.worldScale);

    this.layoutWidescreenMargins();
  }

  private layoutWidescreenMargins(): void {
    const worldW = 800 * this.worldScale;
    const worldH = 600 * this.worldScale;
    const isWide = this.vw > worldW + 4;
    const isTall = !isWide && this.vh > worldH + 4;
    const overlap = 38 * this.worldScale;
    const leftOuterW = isWide ? Math.max(0, this.worldX) : 0;
    const rightOuterW = isWide ? Math.max(0, this.vw - (this.worldX + worldW)) : 0;
    const topOuterH = isTall ? Math.max(0, this.worldY) : 0;
    const bottomOuterH = isTall ? Math.max(0, this.vh - (this.worldY + worldH)) : 0;

    if (!this.bgBundle || this.bgBundle.destroyed) {
      this.bgSprite.visible = false;
      this.leftMarginSprite.visible = false;
      this.leftSeamSprite.visible = false;
      this.rightMarginSprite.visible = false;
      this.rightSeamSprite.visible = false;
      this.topMarginSprite.visible = false;
      this.topSeamSprite.visible = false;
      this.bottomMarginSprite.visible = false;
      this.bottomSeamSprite.visible = false;
      this.atmoRays.clear();
      return;
    }

    this.bgSprite.visible = true;
    this.bgSprite.texture = this.bgBundle.center;
    this.bgSprite.width = 800;
    this.bgSprite.height = 600;

    const showLeft = isWide && leftOuterW > 2;
    const showRight = isWide && rightOuterW > 2;
    const showTop = isTall && topOuterH > 2;
    const showBottom = isTall && bottomOuterH > 2;

    if (showLeft) {
      this.leftMarginSprite.texture = this.bgBundle.leftWing;
      this.leftSeamSprite.texture = this.bgBundle.leftSeam;
    }
    if (showRight) {
      this.rightMarginSprite.texture = this.bgBundle.rightWing;
      this.rightSeamSprite.texture = this.bgBundle.rightSeam;
    }
    if (showTop) {
      this.topMarginSprite.texture = this.bgBundle.topWing;
      this.topSeamSprite.texture = this.bgBundle.topSeam;
    }
    if (showBottom) {
      this.bottomMarginSprite.texture = this.bgBundle.bottomWing;
      this.bottomSeamSprite.texture = this.bgBundle.bottomSeam;
    }

    this.leftMarginSprite.visible = showLeft;
    this.leftMarginSprite.x = 0;
    this.leftMarginSprite.y = this.worldY;
    this.leftMarginSprite.width = leftOuterW;
    this.leftMarginSprite.height = worldH;

    this.leftSeamSprite.visible = showLeft;
    this.leftSeamSprite.x = this.worldX;
    this.leftSeamSprite.y = this.worldY;
    this.leftSeamSprite.width = overlap;
    this.leftSeamSprite.height = worldH;

    this.rightMarginSprite.visible = showRight;
    this.rightMarginSprite.x = this.worldX + worldW;
    this.rightMarginSprite.y = this.worldY;
    this.rightMarginSprite.width = rightOuterW;
    this.rightMarginSprite.height = worldH;

    this.rightSeamSprite.visible = showRight;
    this.rightSeamSprite.x = this.worldX + worldW - overlap;
    this.rightSeamSprite.y = this.worldY;
    this.rightSeamSprite.width = overlap;
    this.rightSeamSprite.height = worldH;

    this.topMarginSprite.visible = showTop;
    this.topMarginSprite.x = 0;
    this.topMarginSprite.y = 0;
    this.topMarginSprite.width = this.vw;
    this.topMarginSprite.height = topOuterH;

    this.topSeamSprite.visible = showTop;
    this.topSeamSprite.x = 0;
    this.topSeamSprite.y = this.worldY;
    this.topSeamSprite.width = this.vw;
    this.topSeamSprite.height = overlap;

    this.bottomMarginSprite.visible = showBottom;
    this.bottomMarginSprite.x = 0;
    this.bottomMarginSprite.y = this.worldY + worldH;
    this.bottomMarginSprite.width = this.vw;
    this.bottomMarginSprite.height = bottomOuterH;

    this.bottomSeamSprite.visible = showBottom;
    this.bottomSeamSprite.x = 0;
    this.bottomSeamSprite.y = this.worldY + worldH - overlap;
    this.bottomSeamSprite.width = this.vw;
    this.bottomSeamSprite.height = overlap;

    this.atmoRays.clear();
  }

  public getMarginDebug(): { left: boolean; right: boolean; top: boolean; bottom: boolean } {
    return {
      left: this.leftMarginSprite.visible,
      right: this.rightMarginSprite.visible,
      top: this.topMarginSprite.visible,
      bottom: this.bottomMarginSprite.visible,
    };
  }

  public setCanvasElement(el: HTMLCanvasElement): void {
    this.canvasEl = el;
    this.cachedCanvasRect = null;
  }

  public invalidateCanvasRect(): void {
    this.cachedCanvasRect = null;
  }

  public cancelPendingAttach(): void {
    this.attachSeq++;
    this.assets.setPendingBackground(null);
  }

  public screenToWorld(clientX: number, clientY: number): Point2D {
    if (this.canvasEl) {
      let rect = this.cachedCanvasRect;
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        rect = this.canvasEl.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) this.cachedCanvasRect = rect;
      }
      if (rect && rect.width > 0 && rect.height > 0) {
        const lx = ((clientX - rect.left) * this.vw) / rect.width;
        const ly = ((clientY - rect.top) * this.vh) / rect.height;
        return {
          x: (lx - this.worldX) / this.worldScale,
          y: (ly - this.worldY) / this.worldScale,
        };
      }
    }
    return {
      x: (clientX - this.worldX) / this.worldScale,
      y: (clientY - this.worldY) / this.worldScale,
    };
  }

  public worldToScreen(wx: number, wy: number): Point2D {
    return {
      x: this.worldX + wx * this.worldScale,
      y: this.worldY + wy * this.worldScale,
    };
  }

  public processEvents(events: SimEvent[]): void {
    for (const ev of events) {
      const b = ev.buildingId ? this.sim.buildingMap.get(ev.buildingId) : undefined;
      const view = ev.buildingId ? this.buildingViews.get(ev.buildingId) : undefined;
      if (ev.type === 'captured' && ev.x !== undefined && ev.y !== undefined) {
        const col = ev.owner ? FACTION_HEX[ev.owner] : 0xffffff;
        this.spawnBurst(ev.x, ev.y, col, 16, 130);
        this.spawnRing(ev.x, ev.y, col, 0.45, 56);
        if (ev.buildingId) this.lastCapturedBuildingId = ev.buildingId;
        if (b && view) {
          view.rejoiceStart = this.animTime;
          this.setBuildingCue(view, b, 'rejoice', true);
        }
      } else if (ev.type === 'hit') {
        if (b && view) {
          view.fightStart = this.animTime;
          this.setBuildingCue(view, b, 'fight', false);
        }
      } else if (ev.type === 'shoot' && b && view) {
        this.setBuildingCue(view, b, 'shoot', false);
      } else if (ev.type === 'fort_shoot' && b && view) {
        if (view.cueState === 'sleep') {
          this.setBuildingCue(view, b, '', true);
        }
      } else if (ev.type === 'building_help' && b && view) {
        this.setBuildingCue(view, b, 'help', false);
      } else if (ev.type === 'boss_idle' && b && view) {
        this.setBuildingCue(view, b, 'idle', false);
      } else if ((ev.type === 'upgrade' || ev.type === 'transform') && ev.x !== undefined && ev.y !== undefined) {
        this.spawnBurst(ev.x, ev.y, 0x38bdf8, 14, 100);
        this.spawnRing(ev.x, ev.y, 0x7dd3fc, 0.4, 48);
        if (b && view) {
          const nextCue: CueState =
            ev.type === 'upgrade' ? 'upgrade' : b.type === 'fort' || b.type === 'lab' ? b.type : 'barracks';
          this.setBuildingCue(view, b, nextCue, true);
        }
      } else if (ev.type === 'decay' && ev.x !== undefined && ev.y !== undefined) {
        const decayBuilding = ev.buildingId ? this.sim.buildingMap.get(ev.buildingId) : undefined;
        const decayCol = decayBuilding?.infected
          ? 0x16ff2b
          : decayBuilding
            ? FACTION_HEX[decayBuilding.owner]
            : 0xffffff;
        this.spawnBurst(ev.x, ev.y, decayCol, Math.min(8, 2 + (ev.amount ?? 1)), 60, 100);
      } else if (ev.type === 'missile_hit' && ev.x !== undefined && ev.y !== undefined) {
        this.spawnBurst(ev.x, ev.y, 0xfef08a, 5, 70, 100);
      } else if (ev.type === 'jelly_burst' && ev.x !== undefined && ev.y !== undefined) {
        const col = ev.owner ? FACTION_HEX[ev.owner] : 0xffffff;
        this.spawnBurst(ev.x, ev.y, col, 10, 95);
      } else if (ev.type === 'weapon_fired' && ev.x !== undefined && ev.y !== undefined) {
        if (b && view) this.setBuildingCue(view, b, 'superweapon', false);
        const col = ev.weapon ? WEAPON_COLORS[ev.weapon] : 0xffffff;
        if (ev.x2 !== undefined && ev.y2 !== undefined) {
          this.fxRings.push({
            x: ev.x,
            y: ev.y,
            x2: ev.x2,
            y2: ev.y2,
            color: col,
            weapon: ev.weapon,
            kind: 'beam',
            life: 0,
            maxLife: 0.55,
            maxRadius: 68,
          });
          if (ev.weapon === 'freeze') {
            this.spawnBurst(ev.x2, ev.y2, 0xa5f3fc, 14, 110, 100);
          } else if (ev.weapon === 'infect') {
            this.spawnBurst(ev.x2, ev.y2, 0x4ade80, 16, 75, 100);
          } else {
            this.spawnBurst(ev.x2, ev.y2, col, 20, 145);
          }
        }
      } else if (ev.type === 'bonus_activated' && ev.x !== undefined && ev.y !== undefined) {
        if (b && view) this.setBuildingCue(view, b, 'rejoice', false);
        this.spawnBurst(ev.x, ev.y, 0xfacc15, 18, 125);
        this.spawnRing(ev.x, ev.y, 0xfacc15, 0.6, 65);
        if (ev.stat) {
          if (this.bonusPickupAnim) {
            this.fxLayer.removeChild(this.bonusPickupAnim.sprite);
            this.bonusPickupAnim.sprite.destroy();
          }
          const sp = new Sprite(this.assets.sprites.get(`bonus_${ev.stat}`));
          sp.anchor.set(0.5);
          sp.x = ev.x;
          sp.y = ev.y;
          this.fxLayer.addChild(sp);
          this.bonusPickupAnim = { sprite: sp, life: 0, maxLife: 0.65, startY: ev.y };
        }
      }
    }
  }

  public spawnTouchPulse(x: number, y: number, color = 0x7dd3fc): void {
    this.spawnRing(x, y, color, 0.3, 42);
  }

  private spawnBurst(x: number, y: number, color: number, count: number, maxSpeed: number, gravity = 0): void {
    const scaledCount = Math.max(1, Math.round(count * this.particleScale));
    this.fxParticlesSpawned += scaledCount;
    for (let i = 0; i < scaledCount; i++) {
      const ang = (Math.PI * 2 * i) / scaledCount + (Math.random() - 0.5) * 0.4;
      const spd = maxSpeed * (0.35 + Math.random() * 0.75);
      const sp = this.acquireParticleSprite();
      sp.x = x;
      sp.y = y;
      sp.tint = color;
      sp.alpha = 1;
      const startScale = 0.22 + Math.random() * 0.2;
      sp.scale.set(startScale);
      this.fxParticles.push({
        sprite: sp,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        gravity,
        life: 0,
        maxLife: 0.35 + Math.random() * 0.25,
        startScale,
      });
    }
  }

  private static easeOutElastic(t: number): number {
    const c4 = (2 * Math.PI) / 3;
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * c4) + 1;
  }

  public update(dt: number, preview: AimPreviewState): void {
    this.animTime += dt;

    // 1. Subtle ambient wing bokeh bubbles (skip entirely when hidden on low quality)
    if (this.bubblesLayer.visible) {
      for (const b of this.ambientBubbles) {
        b.yFrac -= b.speedY * dt;
        if (b.yFrac < -0.05) {
          b.yFrac = 1.05;
          b.xFrac = Math.random();
        }
        const drift = Math.sin(this.animTime * 0.9 + b.driftPhase) * 8;
        b.sprite.x = b.xFrac * this.vw + drift;
        b.sprite.y = b.yFrac * this.vh;
      }
    }

    if (!this.sim) return;

    if (this.sim.status === 'victory' && !this.victoryRejoiceFired) {
      this.victoryRejoiceFired = true;
      this.rejoiceTopBlue();
    }

    // 2. Buildings
    this.selectedSet.clear();
    for (const id of preview.selectedIds) this.selectedSet.add(id);
    const labCandidateId =
      preview.chainIds.length === 1
        ? preview.chainIds[0]
        : preview.selectedIds.length === 1
          ? preview.selectedIds[0]
          : undefined;
    const activeLab = labCandidateId ? this.sim.buildingMap.get(labCandidateId) : undefined;
    const isLoadedLabSelected = Boolean(activeLab && activeLab.type === 'lab' && activeLab.labState === 'loaded');

    this.cuePollAccum += dt;
    let pollIdleRoll = false;
    if (this.cuePollAccum >= 1.0) {
      this.cuePollAccum %= 1.0;
      pollIdleRoll = true;
    }
    let playedAmbientIdle = false;

    for (const b of this.sim.buildings) {
      const view = this.buildingViews.get(b.id);
      if (!view) continue;

      const typeOrLevelChanged = view.lastType !== b.type || view.lastLevel !== b.level;
      if (typeOrLevelChanged) {
        view.lastType = b.type;
        view.lastLevel = b.level;
        view.cachedKey = `${b.type}_l${b.level}`;
        view.cachedAsset = this.assets.getBuildingAssets(b.type, b.level);
        view.cachedVis = buildingVisuals[view.cachedKey] ?? buildingVisuals.barracks_l0;
      }
      const key = view.cachedKey;
      const asset = view.cachedAsset;
      const vis = view.cachedVis;
      const keyChanged = view.lastKey !== key;
      const ownerChanged = view.lastOwner !== b.owner;
      if (keyChanged && b.type === 'fort' && !view.lastKey.startsWith('fort_')) {
        view.fortGrowStart = this.animTime;
        view.lastFortRangeScale = -1;
      }

      if (keyChanged) {
        view.lastKey = key;
        view.iceSprite.texture = asset.ice;
        view.slimeSprite.texture = asset.slime;
        view.shadowSprite.scale.set(vis.shadowScale * b.scale);
        view.shadowSprite.y = 23 * b.scale;
        view.selectRingSprite.scale.set(vis.ringScale * b.scale);
        view.upgradeArrow.x = vis.upgX * b.scale;
        view.upgradeArrow.y = vis.upgY * b.scale;
        view.upgradeArrow.scale.set(vis.upgScale * b.scale);
        view.labBarContainer.x = vis.labBarX * b.scale;
        view.labBarContainer.y = vis.labBarY * b.scale;
        view.labGlowSprite.y = vis.labGlowY * b.scale;
        view.countText.y = vis.numY * b.scale;
      }

      // Faithful vertical liquid fill crop (class_125 line 447: clamp(n / capacity, 0.15, 1))
      const fillFrac = b.capacity > 0 ? Math.max(0.15, Math.min(1, b.n / b.capacity)) : 1;
      const totalH = Math.max(10, vis.fillBottomY - vis.fillTopY);
      const maskH = totalH * fillFrac;
      if (keyChanged || ownerChanged || Math.abs(maskH - view.lastFillMaskH) > 0.25) {
        view.lastOwner = b.owner;
        view.lastFillMaskH = maskH;
        const baseFill = this.assets.getBakedBuildingFill(b.type, b.level, b.owner);
        this.updateBuildingFillCrop(view, baseFill, vis.fillBottomY, maskH);
      }

      // Status overlays (per-building custom-fitted ice/slime)
      view.iceSprite.visible = b.frozen;
      view.slimeSprite.visible = b.infected;

      // Hat (use boss_pirate on boss_l0, exact Flash offsets & scale from building_visuals.json)
      const effectiveHat = b.type === 'boss' && b.hat === 'pirate' ? 'boss_pirate' : b.hat;
      if (effectiveHat && this.assets.hats.has(effectiveHat)) {
        if (view.lastHat !== effectiveHat || keyChanged) {
          view.lastHat = effectiveHat;
          view.hatSprite.texture = this.assets.hats.get(effectiveHat)!;
          if (effectiveHat === 'boss_pirate') {
            view.hatSprite.y = -7.5;
            view.hatSprite.scale.set(1.1183);
          } else {
            view.hatSprite.y = vis.hatOffsetY;
            view.hatSprite.scale.set(vis.hatScale);
          }
        }
        view.hatSprite.visible = true;
      } else if (view.hatSprite.visible) {
        view.hatSprite.visible = false;
      }

      // Overflow scale & subtle idle jelly squash/stretch
      const idleBreathe = Math.sin(b.jigglePhase * 0.5) * 0.012;
      const bounce = Math.sin(b.jigglePhase * 2.4) * b.jiggleAmp;
      let cueBoost = 0;
      const rejoiceT = (this.animTime - view.rejoiceStart) / 0.9;
      if (rejoiceT >= 0 && rejoiceT < 1) cueBoost += Math.sin(rejoiceT * Math.PI * 4) * 0.12 * (1 - rejoiceT);
      const fightT = (this.animTime - view.fightStart) / 0.7;
      if (fightT >= 0 && fightT < 1) cueBoost += Math.sin(fightT * Math.PI * 6) * 0.22 * (1 - fightT);
      view.bodyGroup.scale.set(
        b.scale * (1 + bounce + idleBreathe + cueBoost),
        b.scale * (1 - bounce - idleBreathe - cueBoost),
      );

      if (view.lastSeenOwner !== b.owner) {
        view.lastSeenOwner = b.owner;
        view.idleSince = this.animTime;
      }

      if (b.frozen) {
        if (view.cueState !== '') this.setBuildingCue(view, b, '', true);
      } else {
        const dur = this.cueDuration(view.cueState, b);
        if (view.cueState !== '' && this.animTime - view.cueStart >= dur) {
          this.setBuildingCue(view, b, '', true);
        }
        if (pollIdleRoll && this.animTime - view.idleSince > 5.0) {
          if (b.owner === 'neutral' && b.type !== 'boss') {
            this.setBuildingCue(view, b, 'sleep', false);
          } else if (
            !playedAmbientIdle &&
            b.n <= b.capacity &&
            Math.random() < 0.1 &&
            (b.type !== 'boss' || b.owner !== 'blue')
          ) {
            this.setBuildingCue(view, b, 'idle', false);
            playedAmbientIdle = true;
          }
        }
      }

      const shellMode: 'normal' | 'sleep' | 'help' | 'idle' =
        view.cueState === 'sleep' && b.type !== 'boss'
          ? 'sleep'
          : view.cueState === 'help' && b.type !== 'boss'
            ? 'help'
            : view.cueState === 'idle' && b.type !== 'boss'
              ? 'idle'
              : 'normal';
      if (keyChanged || view.lastShellMode !== shellMode) {
        view.lastShellMode = shellMode;
        view.shellSprite.texture =
          shellMode === 'sleep'
            ? asset.sleepShell
            : shellMode === 'help'
              ? asset.helpShell
              : shellMode === 'idle'
                ? asset.idleShell
                : asset.shell;
      }

      const cueElapsed = Math.max(0, this.animTime - view.cueStart);
      const labelSpec = buildingCues.labels[`${key}_${view.cueState}`];
      const showNonBossEyes = view.cueState === 'idle' && b.type !== 'boss' && Boolean(labelSpec?.idle);
      view.eyeCueGroup.visible = showNonBossEyes;
      if (showNonBossEyes && labelSpec?.idle) {
        view.eyeCueGroup.x = labelSpec.idle.x;
        view.eyeCueGroup.y = labelSpec.idle.y;
        view.lastEyeCueKey = this.renderBakedClip(
          view.eyePupilSprites,
          labelSpec.idle.char,
          cueElapsed,
          false,
          view.lastEyeCueKey,
        );
      } else if (view.lastEyeCueKey !== '') {
        view.lastEyeCueKey = '';
        for (const sp of view.eyePupilSprites) {
          sp.alpha = 0;
          sp.scale.set(0);
        }
      }

      if (view.cueState === 'sleep' && labelSpec?.sleep) {
        view.cueContainer.visible = true;
        view.cueContainer.x = b.x + labelSpec.sleep.x * b.scale;
        view.cueContainer.y = b.y + labelSpec.sleep.y * b.scale;
        view.cueContainer.scale.set(b.scale);
        view.lastWorldCueKey = this.renderBakedClip(
          view.cueSprites,
          labelSpec.sleep.char,
          cueElapsed,
          true,
          view.lastWorldCueKey,
        );
      } else if (view.cueState === 'help' && labelSpec?.help) {
        view.cueContainer.visible = true;
        view.cueContainer.x = Math.min(800 - 65 * b.scale, Math.max(40, b.x + labelSpec.help.x * b.scale));
        view.cueContainer.y = Math.max(42 * b.scale, Math.min(588, b.y + labelSpec.help.y * b.scale));
        view.cueContainer.scale.set(b.scale);
        view.lastWorldCueKey = this.renderBakedClip(
          view.cueSprites,
          labelSpec.help.char,
          cueElapsed,
          false,
          view.lastWorldCueKey,
        );
      } else if (view.cueState === 'idle' && b.type === 'boss' && labelSpec?.idle) {
        view.cueContainer.visible = true;
        view.cueContainer.x = Math.max(12 + 162 * b.scale, b.x + labelSpec.idle.x * b.scale);
        view.cueContainer.y = Math.max(26 * b.scale, b.y + labelSpec.idle.y * b.scale);
        view.cueContainer.scale.set(b.scale);
        view.lastWorldCueKey = this.renderBakedClip(
          view.cueSprites,
          labelSpec.idle.char,
          cueElapsed,
          false,
          view.lastWorldCueKey,
        );
      } else if (view.cueContainer.visible || view.lastWorldCueKey !== '') {
        view.cueContainer.visible = false;
        view.lastWorldCueKey = '';
        for (const sp of view.cueSprites) {
          sp.alpha = 0;
          sp.scale.set(0);
        }
      }

      // Upgradable arrow at exact Flash offset (scaled cleanly by b.scale)
      const canUp = b.owner === 'blue' && this.sim.canTransformNow(b);
      if (canUp) {
        if (!view.upgradeArrowActive) {
          view.upgradeArrowActive = true;
          view.upgradeArrow.visible = true;
        }
        const isTutGlow =
          (preview.hoveredTarget?.id === b.id || preview.selectedIds.includes(b.id)) &&
          Boolean(this.tutorialGlowUpgradeCheck?.(b));
        const pulse = isTutGlow ? 1 + 0.16 * (0.5 + 0.5 * Math.sin(this.animTime * 11)) : 1;
        view.upgradeArrow.x = vis.upgX * b.scale;
        view.upgradeArrow.y = (vis.upgY + Math.sin(this.animTime * 5) * 2.5) * b.scale;
        view.upgradeArrow.scale.set(vis.upgScale * b.scale * pulse);
        view.upgradeArrow.alpha = isTutGlow ? 1 : 0.92;
        view.upgradeArrow.tint = isTutGlow ? 0xd8ffff : 0xffffff;
      } else if (view.upgradeArrowActive) {
        view.upgradeArrowActive = false;
        view.upgradeArrow.visible = false;
        view.upgradeArrow.alpha = 0;
        view.upgradeArrow.scale.set(0);
      }

      // Layered Glossy Lab Charge Bar & Vivid Completed Glow
      if (b.type === 'lab' && b.labState !== 'idle' && b.labWeapon) {
        const wCol = WEAPON_COLORS[b.labWeapon];
        view.labBarContainer.visible = true;

        const weaponChanged = view.lastLabWeapon !== b.labWeapon;
        if (weaponChanged) {
          view.lastLabWeapon = b.labWeapon;
          view.labBarFrameSprite.texture = this.assets.sprites.get(`lab_bar_${b.labWeapon}`)!;
          view.labBarChargedSprite.texture = this.assets.sprites.get(`lab_bar_charged_${b.labWeapon}`)!;
          view.labGlowSprite.texture = this.assets.sprites.get(`lab_glow_${b.labWeapon}`)!;
          view.labBarGlowSprite.tint = wCol;
          view.labCoreGlowSprite.tint = wCol;
        }

        const frac = Math.max(0.08, Math.min(1, b.labChargeElapsed / b.labChargeDuration));
        const fillW = 52.2 * frac;
        if (weaponChanged || Math.abs(fillW - view.lastLabBarW) > 0.25) {
          view.lastLabBarW = fillW;
          const baseLabFill = this.assets.sprites.get(`lab_bar_fill_${b.labWeapon}`)!;
          this.updateLabBarCrop(view, baseLabFill, fillW);
        }

        if (b.labState === 'loaded') {
          const pulseWave = Math.sin(this.animTime * 5.5);
          view.labCoreGlowSprite.visible = true;
          view.labCoreGlowSprite.y = vis.labGlowY * b.scale;
          view.labCoreGlowSprite.scale.set((2.35 + 0.22 * pulseWave) * b.scale);
          view.labCoreGlowSprite.alpha = 0.8 + 0.16 * pulseWave;

          view.labGlowSprite.visible = true;
          view.labGlowSprite.y = vis.labGlowY * b.scale;
          view.labGlowSprite.alpha = 0.85 + 0.13 * pulseWave;
          view.labGlowSprite.scale.set(vis.labGlowScale * (1.28 + 0.1 * pulseWave) * b.scale);
          view.labGlowSprite.rotation = Math.sin(this.animTime * 1.5) * 0.12;

          view.labBarGlowSprite.alpha = 0.86 + 0.1 * pulseWave;
          view.labBarGlowSprite.scale.set(1.95 + 0.15 * pulseWave, 0.86);
          view.labBarChargedSprite.visible = true;
          view.labBarChargedSprite.alpha = 0.85 + 0.15 * pulseWave;
          view.labBarChargedSprite.scale.set(0.5, 1.08 + 0.06 * pulseWave);
        } else {
          view.labCoreGlowSprite.visible = false;
          view.labGlowSprite.visible = false;
          view.labBarChargedSprite.visible = false;
          view.labBarGlowSprite.alpha = 0.48 + 0.15 * Math.sin(this.animTime * 6);
          view.labBarGlowSprite.scale.set(1.65, 0.72);
        }
      } else {
        view.labBarContainer.visible = false;
        view.labCoreGlowSprite.visible = false;
        view.labGlowSprite.visible = false;
        view.labBarChargedSprite.visible = false;
        view.lastLabBarW = -1;
      }

      // Count text (scaled with building b.scale; shared DigitAtlas eliminates Text canvas redraws)
      const overCap = b.owner !== 'neutral' && b.n >= b.capacity;
      const txtStr = String(b.n);
      if (view.lastCountStr !== txtStr || view.lastOverCap !== overCap) {
        view.lastCountStr = txtStr;
        view.lastOverCap = overCap;
        const atlas = this.ensureDigitAtlas();
        updateDigitLabel(
          view.countLabel,
          txtStr,
          atlas.buildingGlyphs,
          atlas.buildingAdvances,
          atlas.blankTex,
          overCap ? 0xffff00 : 0xffffff,
        );
      }

      // Per-building active Power-Up badge (_-3y) at bottom-right corner
      const activeStat: BonusStat | '' =
        b.bonusProduction > 0
          ? 'production'
          : b.bonusDefense > 0
            ? 'defense'
            : b.bonusSpeed > 0
              ? 'speed'
              : '';
      if (activeStat) {
        if (view.lastBonusBadge !== activeStat) {
          view.lastBonusBadge = activeStat;
          view.bonusBadgeSprite.texture = this.assets.sprites.get(`bonus_badge_${activeStat}`)!;
        }
        view.bonusBadgeSprite.visible = true;
      } else if (view.bonusBadgeSprite.visible) {
        view.bonusBadgeSprite.visible = false;
      }

      // Exact Flash Selection Halo (`_-DE`)
      const isSelected = this.selectedSet.has(b.id) || preview.chainIds.includes(b.id);
      const isHovered = preview.hoveredTarget?.id === b.id;
      view.selectRingSprite.visible = isSelected;

      // Original FortRange_mc (`2585`) subtly visible by default, stronger when selected/hovered/tutorial
      view.fortRangeSprite.visible = b.type === 'fort';
      if (view.fortRangeSprite.visible) {
        const forcedRange = this.tutorialForcedRangeId === b.id;
        view.fortRangeSprite.alpha = forcedRange ? 0.68 : isSelected ? 0.55 : isHovered ? 0.4 : 0.2;
        const growT = Math.max(0, Math.min(1, (this.animTime - view.fortGrowStart) / 3));
        const growScale = Math.max(0.01, growT >= 1 ? 1 : WorldRenderer.easeOutElastic(growT));
        const targetSpriteScale = (FORT_RANGE * 2 * growScale) / view.fortRangeBaseSize;
        if (Math.abs(targetSpriteScale - view.lastFortRangeScale) > 0.0005) {
          view.lastFortRangeScale = targetSpriteScale;
          view.fortRangeSprite.scale.set(targetSpriteScale);
        }
      }

      // Hover ring (during chain-drag) or Loaded Lab weapon reticle (cached geometry, alpha pulsed)
      const showHoverRing = isHovered && preview.chainIds.length > 0 && !isSelected;
      const showWeaponReticle = Boolean(
        isLoadedLabSelected && activeLab && this.sim.canTargetWithWeapon(activeLab, b),
      );
      if (showHoverRing || showWeaponReticle) {
        const ringCol = showHoverRing ? (b.owner === 'blue' ? 0x22d3ee : 0xfb7185) : 0;
        const wType = showWeaponReticle && activeLab ? activeLab.labWeapon! : '';
        const reticleKey = `${key}|${showHoverRing ? ringCol : 0}|${wType}`;
        if (reticleKey !== view.lastReticleKey) {
          view.lastReticleKey = reticleKey;
          view.targetReticleGfx.clear();
          view.hadReticle = true;
          if (showHoverRing) {
            const rad = (b.type === 'boss' ? 54 : 33) * b.scale;
            view.targetReticleGfx.circle(0, 2, rad).stroke({ width: 2.6, color: ringCol, alpha: 0.92 });
          }
          if (showWeaponReticle && activeLab) {
            const wCol = WEAPON_COLORS[activeLab.labWeapon!];
            const r = (b.type === 'boss' ? 56 : 36) * b.scale;
            view.targetReticleGfx.circle(0, 2, r).stroke({ width: 2.5, color: wCol, alpha: 1 });
            view.targetReticleGfx
              .moveTo(-r - 6, 2)
              .lineTo(-r + 5, 2)
              .moveTo(r - 5, 2)
              .lineTo(r + 6, 2)
              .moveTo(0, 2 - r - 6)
              .lineTo(0, 2 - r + 5)
              .moveTo(0, 2 + r - 5)
              .lineTo(0, 2 + r + 6)
              .stroke({ width: 2.2, color: wCol, alpha: 1 });
          }
        }
        view.targetReticleGfx.alpha = showWeaponReticle ? 0.78 + 0.22 * Math.sin(this.animTime * 8) : 1;
      } else if (view.hadReticle) {
        view.targetReticleGfx.clear();
        view.hadReticle = false;
        view.lastReticleKey = '';
      }
    }

    this.aliveUnitIds.clear();
    for (const u of this.sim.units) {
      this.aliveUnitIds.add(u.id);
      let uv = this.unitViews.get(u.id);
      if (!uv) {
        uv = this.acquireUnitView(u.n);
        this.unitViews.set(u.id, uv);
      }

      if (u.delayRemaining > 0) {
        if (uv.root.alpha !== 0) {
          uv.root.scale.set(0);
          uv.root.alpha = 0;
        }
        continue;
      }
      uv.root.x = u.x;
      uv.root.y = u.y;
      const scaleFactor = Math.min(u.n / 100 + 1, 1.5);
      let launchFade = 1;
      if (u.phase === 'launching') {
        launchFade = Math.max(0.25, Math.min(1, u.phaseTimer / 0.25));
      } else if (u.phase === 'arriving') {
        launchFade = Math.max(0.2, 1 - u.phaseTimer / 0.34);
      }
      const burstScale =
        u.phase === 'bursting' ? Math.max(0.2, 1 - 0.8 * Math.min(1, u.phaseTimer / BURST_DURATION)) : 1;
      // Squash-stretch loop (AS3 class_169.method_481): piecewise-linear over
      // 78 frames at 35fps, starting at moving-phase onset.
      let squashX = 1;
      let squashY = 1;
      if (u.phase === 'moving') {
        if (uv.movingSince === null) uv.movingSince = this.animTime;
        squashAtFrame((this.animTime - uv.movingSince) * SQUASH_FPS, this.squashScratch);
        squashX = this.squashScratch.x;
        squashY = this.squashScratch.y;
      } else {
        uv.movingSince = null;
      }
      uv.squashX = squashX;
      uv.squashY = squashY;
      const baseScale = scaleFactor * (0.85 + 0.15 * launchFade) * burstScale;
      uv.root.scale.set(baseScale * squashX, baseScale * squashY);
      uv.root.alpha = launchFade;
      uv.fillSprite.tint = FACTION_HEX[u.owner];
      const showBubble = (u.phase === 'launching' || u.phase === 'arriving') && this.flightDressing;
      if (uv.bubbleVisible !== showBubble) {
        uv.bubbleVisible = showBubble;
        uv.bubbleSprite.alpha = showBubble ? 0.9 : 0;
        uv.bubbleSprite.scale.set(showBubble ? 1.35 : 0);
      }
      const shownCount = this.displayedUnitCount(u);
      const shownStr = String(shownCount);
      if (uv.lastCountStr !== shownStr) {
        uv.lastCountStr = shownStr;
        const atlas = this.ensureDigitAtlas();
        updateDigitLabel(uv.countLabel, shownStr, atlas.unitGlyphs, atlas.unitAdvances, atlas.blankTex);
      }
      const countScale = shownCount >= 100 ? 0.84 : 1;
      if (uv.lastCountScale !== countScale) {
        uv.lastCountScale = countScale;
        uv.countText.scale.set(countScale);
      }
    }
    for (const [id, uv] of this.unitViews) {
      if (!this.aliveUnitIds.has(id)) {
        this.releaseUnitView(uv);
        this.unitViews.delete(id);
      }
    }

    // 4. Missiles
    this.aliveMissileIds.clear();
    for (const m of this.sim.missiles) {
      this.aliveMissileIds.add(m.id);
      let mv = this.missileViews.get(m.id);
      if (!mv) {
        mv = this.acquireMissileView(m.owner);
        this.missileViews.set(m.id, mv);
      }
      mv.root.x = m.x;
      mv.root.y = m.y;
      mv.root.alpha = m.alpha;
    }
    for (const [id, mv] of this.missileViews) {
      if (!this.aliveMissileIds.has(id)) {
        this.releaseMissileView(mv);
        this.missileViews.delete(id);
      }
    }

    // 5. Bonus orb (centered high above building top with clean warm glow & bob)
    const bonus = this.sim.bonus;
    if (bonus && (bonus.state === 'falling' || bonus.state === 'landing' || bonus.state === 'waiting_capture')) {
      if (!this.bonusSprite) {
        this.bonusGlowSprite = new Sprite(this.assets.glowTex);
        this.bonusGlowSprite.anchor.set(0.5);
        this.bonusGlowSprite.tint = 0xfacc15;
        this.bonusGlowSprite.scale.set(1.15);
        this.bonusSprite = new Sprite(this.assets.sprites.get(`bonus_${bonus.stat}`));
        this.bonusSprite.anchor.set(0.5);
        this.bonusLayer.addChild(this.bonusGlowSprite, this.bonusSprite);
      }
      const bob = bonus.state === 'waiting_capture' ? Math.sin(this.animTime * 4) * 3 : 0;
      this.bonusSprite.x = bonus.x;
      this.bonusSprite.y = bonus.y + bob;
      this.bonusGlowSprite!.x = bonus.x;
      this.bonusGlowSprite!.y = bonus.y + bob;
      this.bonusGlowSprite!.alpha = 0.5 + 0.2 * Math.sin(this.animTime * 5);
      this.bonusGlowSprite!.scale.set(1.08 + 0.14 * Math.sin(this.animTime * 4));
      if (bonus.state === 'falling') {
        this.bonusBeamGfx.clear();
        this.bonusBeamGfx.rect(bonus.x - 10, 0, 20, bonus.y).fill({ color: 0xfef08a, alpha: 0.13 });
        this.hadBonusBeam = true;
      } else if (this.hadBonusBeam) {
        this.bonusBeamGfx.clear();
        this.hadBonusBeam = false;
      }
    } else {
      if (this.hadBonusBeam) {
        this.bonusBeamGfx.clear();
        this.hadBonusBeam = false;
      }
      if (this.bonusSprite) {
        this.bonusLayer.removeChildren();
        this.bonusSprite.destroy();
        this.bonusGlowSprite?.destroy();
        this.bonusSprite = null;
        this.bonusGlowSprite = null;
      }
    }

    // 6. FX Particles & Rings
    this.updateFx(dt);

    // 7. Tactical Input Overlay (Chain-Swipe Ribbon, Live Dotted Arrows, Marquee Box)
    this.drawTacticalOverlay(preview);
  }

  private displayedUnitCount(u: { n: number; phase: string; phaseTimer: number }): number {
    if (u.phase !== 'launching' || u.n <= 1) return u.n;
    const t = Math.max(0, Math.min(1, u.phaseTimer / LAUNCH_DURATION));
    return Math.max(1, Math.round(1 + (u.n - 1) * t));
  }

  public getUnitDressingState(): Array<{
    id: number;
    phase: string;
    bubbleVisible: boolean;
    scaleX: number;
    scaleY: number;
    shownCount: number;
    n: number;
    x: number;
    y: number;
    squashX: number;
    squashY: number;
    movingFrames: number | null;
  }> {
    if (!this.sim) return [];
    return this.sim.units.flatMap((u) => {
      const uv = this.unitViews.get(u.id);
      if (!uv) return [];
      return [
        {
          id: u.id,
          phase: u.phase,
          x: u.x,
          y: u.y,
          bubbleVisible: uv.bubbleVisible,
          scaleX: uv.root.scale.x,
          scaleY: uv.root.scale.y,
          shownCount: this.displayedUnitCount(u),
          n: u.n,
          squashX: uv.squashX,
          squashY: uv.squashY,
          movingFrames: uv.movingSince === null ? null : (this.animTime - uv.movingSince) * SQUASH_FPS,
        },
      ];
    });
  }

  public cueBuildingFight(buildingId: string): void {
    const view = this.buildingViews.get(buildingId);
    const b = this.sim?.buildingMap.get(buildingId);
    if (view && b) {
      view.fightStart = this.animTime;
      this.setBuildingCue(view, b, 'fight', false);
    }
  }

  public setBeatImpact(buildingId: string | null): void {
    this.beatImpactBuildingId = buildingId;
    if (!buildingId) return;
    const b = this.sim?.buildingMap.get(buildingId);
    if (!b) return;
    this.beatImpactStart = this.animTime;
    this.beatImpactColor = FACTION_HEX[b.owner];
    this.spawnBurst(b.x, b.y, this.beatImpactColor, 16, 130);
  }

  public getBuildingCueState(): Array<{
    id: string;
    owner: FactionColor;
    sleep: boolean;
    help: boolean;
    rejoicing: boolean;
    fight: boolean;
    beatImpact: boolean;
    state: CueState;
    bossIdle: boolean;
  }> {
    if (!this.sim) return [];
    return this.sim.buildings.flatMap((b) => {
      const view = this.buildingViews.get(b.id);
      if (!view) return [];
      const rejoiceT = (this.animTime - view.rejoiceStart) / 0.9;
      const fightT = (this.animTime - view.fightStart) / 0.7;
      return [
        {
          id: b.id,
          owner: b.owner,
          sleep: view.cueState === 'sleep',
          help: view.cueState === 'help',
          rejoicing: rejoiceT >= 0 && rejoiceT < 1,
          fight: fightT >= 0 && fightT < 1,
          beatImpact: this.beatImpactBuildingId === b.id,
          state: view.cueState,
          bossIdle: b.type === 'boss' && view.cueState === 'idle',
        },
      ];
    });
  }

  private updateFx(dt: number): void {
    if (this.bonusPickupAnim) {
      this.bonusPickupAnim.life += dt;
      const t = Math.min(1, this.bonusPickupAnim.life / this.bonusPickupAnim.maxLife);
      this.bonusPickupAnim.sprite.y = this.bonusPickupAnim.startY - 75 * t;
      this.bonusPickupAnim.sprite.scale.set(1 + 0.75 * t);
      this.bonusPickupAnim.sprite.alpha = 1 - t;
      if (this.bonusPickupAnim.life >= this.bonusPickupAnim.maxLife) {
        this.fxLayer.removeChild(this.bonusPickupAnim.sprite);
        this.bonusPickupAnim.sprite.destroy();
        this.bonusPickupAnim = null;
      }
    }

    for (let i = this.fxParticles.length - 1; i >= 0; i--) {
      const p = this.fxParticles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.releaseParticleSprite(p.sprite);
        const last = this.fxParticles.length - 1;
        if (i !== last) this.fxParticles[i] = this.fxParticles[last];
        this.fxParticles.pop();
        continue;
      }
      const t = p.life / p.maxLife;
      p.vy += p.gravity * dt;
      p.sprite.x += p.vx * dt;
      p.sprite.y += p.vy * dt;
      p.vx *= 0.94;
      p.vy *= 0.94;
      p.sprite.alpha = 1 - t;
      p.sprite.scale.set(p.startScale * (1 - 0.5 * t));
    }

    const beatBuilding = this.beatImpactBuildingId ? this.sim?.buildingMap.get(this.beatImpactBuildingId) : undefined;
    let clearedFxGfx = false;
    let drewFxGfx = false;
    const ensureFxGfxCleared = () => {
      if (!clearedFxGfx) {
        this.fxGfx.clear();
        clearedFxGfx = true;
      }
      drewFxGfx = true;
      this.hadFxRings = true;
    };

    for (let i = this.fxRings.length - 1; i >= 0; i--) {
      const r = this.fxRings[i];
      r.life += dt;
      if (r.life >= r.maxLife) {
        if (r.sprite) this.releaseRingSprite(r.sprite);
        this.fxRings.splice(i, 1);
        continue;
      }
      const t = r.life / r.maxLife;
      if (r.kind === 'ring') {
        const sp = r.sprite;
        if (sp) {
          sp.x = r.x;
          sp.y = r.y;
          sp.tint = r.color;
          sp.alpha = 1 - t;
          sp.scale.set((14 + r.maxRadius * t) / RING_BASE_RADIUS);
        }
      } else if (r.x2 !== undefined && r.y2 !== undefined) {
        ensureFxGfxCleared();
        if (r.weapon === 'freeze') {
          this.fxGfx
            .moveTo(r.x, r.y)
            .lineTo(r.x2, r.y2)
            .stroke({ width: 4 * (1 - t), color: r.color, alpha: 0.9 * (1 - t) });
          for (const ang of [0.4, 2.4, 4.4]) {
            const shardLen = 10 + 16 * (1 - t);
            this.fxGfx
              .moveTo(r.x2, r.y2)
              .lineTo(r.x2 + Math.cos(ang) * shardLen, r.y2 + Math.sin(ang) * shardLen)
              .stroke({ width: 2.2 * (1 - t), color: 0xd9f9ff, alpha: 0.95 * (1 - t) });
          }
          this.fxGfx
            .circle(r.x2, r.y2, 8 + r.maxRadius * 0.5 * t)
            .stroke({ width: 2.5 * (1 - t), color: r.color, alpha: 0.9 * (1 - t) });
        } else if (r.weapon === 'infect') {
          this.fxGfx
            .moveTo(r.x, r.y)
            .lineTo(r.x2, r.y2)
            .stroke({ width: 7 * (1 - t), color: r.color, alpha: 0.65 * (1 - t) });
          for (let j = 1; j <= 5; j++) {
            const f = j / 6;
            const wobble = Math.sin(this.animTime * 18 + j * 1.7) * 5;
            const dx = r.x2 - r.x;
            const dy = r.y2 - r.y;
            const len = Math.hypot(dx, dy) || 1;
            const px = r.x + dx * f + (-dy / len) * wobble;
            const py = r.y + dy * f + (dx / len) * wobble;
            this.fxGfx
              .circle(px, py, 3 + 2.5 * (1 - t))
              .fill({ color: 0x86efac, alpha: 0.8 * (1 - t) });
          }
          this.fxGfx
            .circle(r.x2, r.y2, 14 + r.maxRadius * 0.6 * t)
            .stroke({ width: 3 * (1 - t), color: r.color, alpha: 0.9 * (1 - t) });
        } else {
          this.fxGfx
            .moveTo(r.x, r.y)
            .lineTo(r.x2, r.y2)
            .stroke({ width: 6 * (1 - t), color: r.color, alpha: 0.85 * (1 - t) });
          this.fxGfx
            .circle(r.x2, r.y2, 16 + r.maxRadius * t)
            .stroke({ width: 3.5 * (1 - t), color: r.color, alpha: 1 - t });
        }
      }
    }
    if (beatBuilding) {
      ensureFxGfxCleared();
      const phase = ((this.animTime - this.beatImpactStart) % 0.45 + 0.45) % 0.45 / 0.45;
      for (const t of [phase, (phase + 0.5) % 1]) {
        this.fxGfx
          .circle(beatBuilding.x, beatBuilding.y, 14 + 56 * t)
          .stroke({ width: 0.8 + 2.7 * (1 - t), color: this.beatImpactColor, alpha: 0.35 + 0.55 * (1 - t) });
      }
    }
    if (!drewFxGfx && this.hadFxRings) {
      this.fxGfx.clear();
      this.hadFxRings = false;
    }
  }

  private acquireAimDot(x: number, y: number, color: number, alpha: number): void {
    const idx = this.usedAimDots++;
    let sp = this.aimDotSprites[idx];
    if (!sp) {
      sp = new Sprite(this.assets.dotTex);
      sp.anchor.set(0.5);
      this.aimDotSprites.push(sp);
      this.aimDotsLayer.addChild(sp);
    }
    sp.x = x;
    sp.y = y;
    sp.tint = color;
    sp.scale.set(this.aimDotScale);
    sp.alpha = alpha;
  }

  private drawTacticalOverlay(preview: AimPreviewState): void {
    const prevDots = this.usedAimDots;
    this.usedAimDots = 0;

    const mouseSelected =
      preview.inputMode === 'mouse' && preview.chainIds.length === 0 && preview.selectedIds.length > 0
        ? preview.selectedIds
        : [];
    const activeSources = preview.chainIds.length > 0 ? preview.chainIds : mouseSelected;
    const hasDraw = Boolean(preview.marqueeRect || preview.chainIds.length >= 2 || (activeSources.length > 0 && preview.pointerWorld));
    this.aimDebug.lines = 0;
    this.aimDebug.halo = false;
    if (!hasDraw) {
      for (let i = 0; i < prevDots; i++) {
        const dot = this.aimDotSprites[i];
        dot.scale.set(0);
        dot.alpha = 0;
      }
      if (this.hadOverlay) {
        this.overlayGfx.clear();
        this.hadOverlay = false;
      }
      return;
    }

    this.overlayGfx.clear();
    this.hadOverlay = true;

    if (preview.marqueeRect) {
      const { x, y, w, h } = preview.marqueeRect;
      this.overlayGfx.rect(x, y, w, h).fill({ color: 0xffffff, alpha: 0.08 });
      this.overlayGfx.rect(x, y, w, h).stroke({ width: 1.5, color: 0xffffff, alpha: 0.8 });
    }

    if (preview.chainIds.length >= 2) {
      const pts: Point2D[] = [];
      for (const id of preview.chainIds) {
        const b = this.sim.buildingMap.get(id);
        if (b) pts.push({ x: b.x, y: b.y });
      }
      if (pts.length >= 2) {
        this.overlayGfx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) {
          this.overlayGfx.lineTo(pts[i].x, pts[i].y);
        }
        this.overlayGfx.stroke({ width: 6, color: 0x38bdf8, alpha: 0.25 });
        this.overlayGfx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) {
          this.overlayGfx.lineTo(pts[i].x, pts[i].y);
        }
        this.overlayGfx.stroke({ width: 2.4, color: 0xffffff, alpha: 0.92 });
      }
    }

    if (activeSources.length > 0 && preview.pointerWorld) {
      const target = preview.hoveredTarget;
      const aimX = target ? target.x : preview.pointerWorld.x;
      const aimY = target ? target.y : preview.pointerWorld.y;
      const isFriendlyReinforce = Boolean(target && target.owner === 'blue');

      const singleSrc = activeSources.length === 1 ? this.sim.buildingMap.get(activeSources[0]) : undefined;
      const loadedWeapon =
        singleSrc && singleSrc.type === 'lab' && singleSrc.labState === 'loaded' ? singleSrc.labWeapon : null;

      const arrowCol = loadedWeapon
        ? WEAPON_COLORS[loadedWeapon]
        : !target
          ? preview.sendFraction >= 1
            ? 0xfde047
            : 0xffffff
          : isFriendlyReinforce
            ? 0x7dd3fc
            : preview.sendFraction >= 1
              ? 0xfacc15
              : 0xffffff;

      for (const sid of activeSources) {
        if (target && sid === target.id) continue;
        const src = this.sim.buildingMap.get(sid);
        if (!src) continue;
        if (activeSources.length === 1 && !target && Math.hypot(aimX - src.x, aimY - src.y) < 18) {
          continue;
        }
        const srcRim = (src.type === 'boss' ? 52 : 36) * Math.max(0.85, src.baseScale);
        const trimStart = preview.chainIds.length === 0 ? srcRim : 18;
        const trimEnd = target ? (target.type === 'boss' ? 52 : 36) * Math.max(0.85, target.baseScale) : 14;
        this.drawDottedArrow(this.overlayGfx, src.x, src.y, aimX, aimY, arrowCol, 0.92, trimStart, trimEnd);
        this.aimDebug.lines++;
      }

      if (preview.chainIds.length === 0 && target && !activeSources.includes(target.id)) {
        const haloR = (target.type === 'boss' ? 52 : 36) * Math.max(0.85, target.baseScale) + 6;
        this.overlayGfx.circle(target.x, target.y, haloR).stroke({ width: 2.5, color: 0xffffff, alpha: 0.6 });
        this.aimDebug.halo = true;
      }
    }

    for (let i = this.usedAimDots; i < prevDots; i++) {
      const dot = this.aimDotSprites[i];
      dot.scale.set(0);
      dot.alpha = 0;
    }
  }

  private drawDottedArrow(
    g: Graphics,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    color: number,
    alpha: number,
    trimStart = 18,
    trimEnd = 14,
  ): void {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy);
    if (dist < trimStart + trimEnd + 8) return;
    const ux = dx / dist;
    const uy = dy / dist;

    const start = trimStart;
    const end = dist - trimEnd;
    const step = 13;
    const phaseOffset = (this.animTime * 42) % step;

    for (let d = start + phaseOffset; d < end; d += step) {
      this.acquireAimDot(x1 + ux * d, y1 + uy * d, color, alpha);
    }

    const tipX = x1 + ux * end;
    const tipY = y1 + uy * end;
    const perpX = -uy;
    const perpY = ux;
    g.moveTo(tipX, tipY)
      .lineTo(tipX - ux * 9 + perpX * 5.5, tipY - uy * 9 + perpY * 5.5)
      .lineTo(tipX - ux * 9 - perpX * 5.5, tipY - uy * 9 - perpY * 5.5)
      .closePath()
      .fill({ color, alpha });
  }
}
