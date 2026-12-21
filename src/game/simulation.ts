import type {
  BonusEntity,
  BonusStat,
  BuildingEntity,
  BuildingLevelConfig,
  BuildingsConfigMap,
  BuildingType,
  FactionColor,
  LevelData,
  LevelStats,
  MissileEntity,
  Rng,
  SimEvent,
  SimSnapshot,
  UnitEntity,
  WeaponType,
} from './types';
import { PathFinder, buildingStrength, dist2D } from './pathfinding';

export type DevBulkBuildingType = Extract<BuildingType, 'fort' | 'lab' | 'boss'>;

export const MAX_BUBBLE_JELLIES = 999;
export const SPLIT_WAVE_STAGGER = 0.78;

export const FORT_RANGE = 318 / 2; // 159 px
export const FORT_RANGE_SQ = FORT_RANGE * FORT_RANGE;
export const MISSILE_SPEED = 200;
export const MISSILE_DAMAGE = 2;
export const MISSILE_DETECTION_SQ = 1000;
export const LAUNCH_DURATION = 0.9;
export const LAUNCH_RADIUS = 22;
export const LAUNCH_RADIUS_SQ = LAUNCH_RADIUS * LAUNCH_RADIUS;
export const ARRIVE_DURATION = 0.34;
export const PROD_TICK = 0.1;
export const DECAY_TICK = 1.5;
export const DECAY_RATE = 1;
export const OVERFLOW_MAX_SCALE = 1.3;
export const AI_START_DELAY = 1.3;
export const REPATH_CHECK_INTERVAL = 0.1;
export const WAYPOINT_REACH_SQ = 30 * 30;
export const UNIT_MAX_AGE = 60;
export const BONUS_FALL_SPEED = 60;
export const BONUS_LANDING_SECONDS = 1.0;
export const BURST_DURATION = 5 / 35;
export const BUSY_UPGRADE_SECONDS = 20 / 35;
export const BUSY_TRANSFORM_SECONDS = 20 / 35;
export const BUSY_CAPTURE_SECONDS = 18 / 35;
export const BUSY_CAPTURE_BOSS_SECONDS = 25 / 35;
export const LAB_IDLE_CHARGE_DURATION = 15;

const BUILDING_HALF_WIDTHS: Record<BuildingType, number[]> = {
  house: [26.25],
  barracks: [26.25, 36.58, 38.96, 39.91, 42.5],
  fort: [25.45, 26.25, 28.5, 31.35, 32.35],
  lab: [29.11, 30.82, 31.65],
  boss: [68.92],
};

const BONUS_DEFS: Array<{ stat: BonusStat; add: number; duration: number }> = [
  { stat: 'production', add: 1, duration: 25 },
  { stat: 'defense', add: 1.5, duration: 40 },
  { stat: 'speed', add: 50, duration: 80 },
];

// Exact Flash par times & 3-star thresholds from class_47.as (Levels 1..75)
const LEVEL_PAR_TIMES: number[] = [
  20, 30, 54, 48, 45, 66, 66, 46, 106, 70, 66, 63, 147, 140, 84, 120, 74, 130, 72, 135, 158, 139, 113, 98, 149,
  164, 119, 148, 138, 123, 133, 101, 82, 140, 278, 195, 156, 216, 188, 246, 116, 323, 310, 351, 398, 133, 178,
  112, 118, 168, 88, 171, 198, 123, 210, 264, 204, 262, 182, 162, 202, 135, 221, 172, 321, 303, 229, 259, 157,
  288, 143, 217, 389, 214, 245, 180,
];

const LEVEL_3STAR_SCORES: number[] = [
  5, 20, 30, 100, 30, 164, 210, 50, 372, 70, 165, 173, 398, 350, 338, 562, 329, 456, 318, 629, 818, 658, 283, 290,
  518, 805, 356, 327, 400, 353, 665, 285, 366, 773, 1486, 1273, 656, 1266, 1133, 2577, 866, 1663, 1477, 2988, 4580,
  577, 693, 469, 666, 467, 488, 548, 1005, 429, 852, 727, 687, 665, 360, 800, 902, 758, 1169, 863, 1869, 1776, 1637,
  2029, 956, 2734, 1377, 789, 2215, 2146, 4040, 2500,
];

export class GameSimulation {
  public readonly level: LevelData;
  public readonly buildingsConfig: BuildingsConfigMap;
  private readonly configByTypeLevel: Record<BuildingType, BuildingLevelConfig[]>;
  public readonly pathfinder: PathFinder;

  public buildings: BuildingEntity[] = [];
  public buildingMap = new Map<string, BuildingEntity>();
  public units: UnitEntity[] = [];
  public missiles: MissileEntity[] = [];
  public bonus: BonusEntity | null = null;
  public events: SimEvent[] = [];

  public status: 'playing' | 'victory' | 'defeat' = 'playing';
  public storyDemo = false;
  public elapsedTime = 0;
  public levelStats: LevelStats = {
    created_barracks: 0,
    created_forts: 0,
    created_labs: 0,
    upgrades: 0,
    upgrades_cost: 0,
    jellies_produced: 0,
    jellies_killed: 0,
    jellies_killed_fort: 0,
    lab_freezes: 0,
    lab_captures: 0,
    lab_infects: 0,
    bonuses: 0,
    captured_neutral: 0,
    captured_total: 0,
    maxed_barracks: 0,
    maxed_forts: 0,
    maxed_labs: 0,
    moves: 0,
  };

  public get upgrades(): number {
    return this.levelStats.upgrades;
  }
  public set upgrades(value: number) {
    this.levelStats.upgrades = value;
    this.statsVersion++;
  }
  public get upgradesCost(): number {
    return this.levelStats.upgrades_cost;
  }
  public set upgradesCost(value: number) {
    this.levelStats.upgrades_cost = value;
    this.statsVersion++;
  }
  public get enemiesKilled(): number {
    return this.levelStats.jellies_killed;
  }
  public set enemiesKilled(value: number) {
    this.levelStats.jellies_killed = value;
    this.statsVersion++;
  }
  public get enemiesKilledFort(): number {
    return this.levelStats.jellies_killed_fort;
  }
  public set enemiesKilledFort(value: number) {
    this.levelStats.jellies_killed_fort = value;
    this.statsVersion++;
  }
  public get capturedNeutral(): number {
    return this.levelStats.captured_neutral;
  }
  public set capturedNeutral(value: number) {
    this.levelStats.captured_neutral = value;
    this.statsVersion++;
  }

  private bump(field: keyof LevelStats, amount: number): void {
    this.levelStats[field] += amount;
    this.statsVersion++;
  }

  public statsVersion = 0;
  public balanceVersion = 0;
  private unitById = new Map<number, UnitEntity>();
  private nextUnitId = 1;
  private nextMissileId = 1;
  private prodAccum = 0;
  private decayAccum = 0;
  private bonusSpawnAt: number;
  private factionHats = new Map<FactionColor, string>();
  private readonly rng: Rng;
  private readonly snapTotals: Record<FactionColor, number> = {
    blue: 0,
    neutral: 0,
    red: 0,
    green: 0,
    black: 0,
    orange: 0,
  };
  private readonly snapActiveFactions: FactionColor[] = [];
  private readonly snapObj: SimSnapshot = {
    status: 'playing',
    elapsedTime: 0,
    upgrades: 0,
    upgradesCost: 0,
    enemiesKilled: 0,
    enemiesKilledFort: 0,
    capturedNeutral: 0,
    score: 0,
    stars: 1,
    factionTotals: this.snapTotals,
    activeFactions: this.snapActiveFactions,
  };

  constructor(level: LevelData, buildingsConfig: BuildingsConfigMap, playerHat = '', rng: Rng = Math.random) {
    this.rng = rng;
    this.level = level;
    this.buildingsConfig = buildingsConfig;
    this.configByTypeLevel = {
      house: [],
      barracks: [],
      fort: [],
      lab: [],
      boss: [],
    };
    for (const type of ['house', 'barracks', 'fort', 'lab', 'boss'] as const) {
      const dst = this.configByTypeLevel[type];
      for (const cfg of buildingsConfig[type]) {
        dst[cfg.level] = cfg;
      }
    }

    this.factionHats.set('blue', playerHat);
    this.factionHats.set('neutral', '');

    // Exact bot -> hat table from Flash class_54.as (const_37)
    const botHatMap: Record<string, string> = {
      easy: 'horns',
      expand: 'napoleon',
      defense: 'helmet',
      lab: 'wizard',
      smart: 'king',
      boss: 'pirate',
      story: 'king',
      hybrid: 'pirate',
    };
    for (const bot of level.bots) {
      this.factionHats.set(bot.color, botHatMap[bot.type] ?? '');
    }

    for (const def of level.buildings) {
      const cfg = this.getConfig(def.type, def.level);
      const hat =
        def.owner === 'neutral'
          ? ''
          : (this.factionHats.get(def.owner) ?? (def.type === 'boss' ? 'pirate' : ''));
      if (def.owner !== 'neutral' && !this.factionHats.has(def.owner)) {
        this.factionHats.set(def.owner, hat);
      }

      const entity: BuildingEntity = {
        id: def.id,
        type: def.type,
        level: def.level,
        n: def.count,
        owner: def.owner,
        hat,
        x: def.x,
        y: def.y,
        baseScale: def.scale,
        scale: def.scale,
        baseProduction: cfg.production,
        baseSpeed: cfg.speed,
        baseDefense: cfg.defense,
        capacity: cfg.capacity,
        firerate: cfg.firerate ?? 0,
        bonusProduction: 0,
        bonusDefense: 0,
        bonusSpeed: 0,
        prodCarryTime: 0,
        shootCooldown: 0,
        frozen: false,
        infected: false,
        labState: 'idle',
        labWeapon: null,
        labWeaponCost: Number.MAX_SAFE_INTEGER,
        labChargeElapsed: 0,
        labChargeDuration: LAB_IDLE_CHARGE_DURATION,
        busyTimer: 0,
        jiggleAmp: 0,
        jigglePhase: this.rng() * Math.PI * 2,
        wasUpgradable: false,
      };
      this.updateBuildingScale(entity);
      this.buildings.push(entity);
      this.buildingMap.set(entity.id, entity);
    }

    this.pathfinder = new PathFinder(this.buildings, level.waypoints, level.walls);
    // Bonus spawns between 30s and 60s when neutral buildings exist (class_51 line 109)
    this.bonusSpawnAt = 30 + this.rng() * 30;
  }

  public setPlayerHat(hat: string): void {
    this.factionHats.set('blue', hat);
    for (const b of this.buildings) {
      if (b.owner === 'blue') {
        b.hat = hat;
      }
    }
  }

  public getConfig(type: BuildingType, level: number): BuildingLevelConfig {
    const arr = this.configByTypeLevel[type];
    return arr[level] ?? arr[0];
  }

  public getEffectiveProduction(b: BuildingEntity): number {
    return b.baseProduction + b.bonusProduction;
  }

  public getEffectiveDefense(b: BuildingEntity): number {
    return b.baseDefense + b.bonusDefense;
  }

  public getEffectiveSpeed(b: BuildingEntity): number {
    return b.baseSpeed + b.bonusSpeed;
  }

  public getBuildingVisualRadius(b: BuildingEntity): number {
    const table = BUILDING_HALF_WIDTHS[b.type];
    const half = table[Math.min(b.level, table.length - 1)];
    return half * b.scale;
  }

  public getUpgradeCost(type: BuildingType, targetLevel: number): number {
    if (this.level.id === 'l1' || this.level.id === 'l2' || this.level.id === 'l8') {
      return 10000;
    }
    const cfg = this.configByTypeLevel[type][targetLevel];
    return cfg ? cfg.cost : Number.MAX_SAFE_INTEGER;
  }

  public upgradeExists(b: BuildingEntity): boolean {
    if (b.type === 'house' || b.type === 'boss') {
      return false;
    }
    return Boolean(this.configByTypeLevel[b.type][b.level + 1]);
  }

  public isUpgradeAllowed(b: BuildingEntity): boolean {
    return this.upgradeExists(b) && this.getUpgradeCost(b.type, b.level + 1) < 10000;
  }

  public isBusy(b: BuildingEntity): boolean {
    return b.busyTimer > 0;
  }

  public canUpgrade(b: BuildingEntity): boolean {
    if (!this.upgradeExists(b) || b.owner === 'neutral' || this.isBusy(b)) {
      return false;
    }
    return b.n >= this.getUpgradeCost(b.type, b.level + 1);
  }

  public canTransform(b: BuildingEntity): boolean {
    return b.type === 'house' && b.owner !== 'neutral' && !this.isBusy(b);
  }

  public canTransformNow(b: BuildingEntity): boolean {
    if (this.isBusy(b)) {
      return false;
    }
    if (b.type === 'house') {
      return (
        b.n >= this.getUpgradeCost('barracks', 0) ||
        b.n >= this.getUpgradeCost('fort', 0) ||
        b.n >= this.getUpgradeCost('lab', 0)
      );
    }
    return b.n >= this.getUpgradeCost(b.type, b.level + 1);
  }

  public getWeaponSpec(weapon: WeaponType) {
    for (const lvl of this.buildingsConfig.lab) {
      if (lvl.weapon?.name === weapon) {
        return this.level.id === 'story' && lvl.weapon ? { ...lvl.weapon, charge: 1 } : lvl.weapon;
      }
    }
    return { name: weapon, cost: 25, charge: this.level.id === 'story' ? 1 : 15 };
  }

  public isWeaponAvailable(b: BuildingEntity, weapon: WeaponType): boolean {
    if (b.type !== 'lab') {
      return false;
    }
    if (weapon === 'freeze') return b.level >= 0;
    if (weapon === 'infect') return b.level >= 1;
    if (weapon === 'capture') return b.level >= 2;
    return false;
  }

  public canTargetWithWeapon(lab: BuildingEntity, target: BuildingEntity): boolean {
    if (lab.type !== 'lab' || lab.labState !== 'loaded' || !lab.labWeapon) {
      return false;
    }
    if (lab.id === target.id || lab.owner === target.owner || target.type === 'boss') {
      return false;
    }
    if (target.frozen && lab.labWeapon === 'freeze') {
      return false;
    }
    if (target.infected && lab.labWeapon === 'infect') {
      return false;
    }
    return lab.n >= lab.labWeaponCost;
  }

  public upgradeBuilding(b: BuildingEntity): boolean {
    if (!this.canUpgrade(b)) {
      return false;
    }
    const nextCfg = this.getConfig(b.type, b.level + 1);
    b.level += 1;
    this.setBuildingCount(b, b.n - nextCfg.cost);
    this.applyConfig(b, nextCfg);
    b.busyTimer = BUSY_UPGRADE_SECONDS;
    b.jiggleAmp = 0.22;
    if (b.owner === 'blue') {
      this.upgrades += 1;
      this.upgradesCost += nextCfg.cost;
      if (!this.upgradeExists(b)) {
        if (b.type === 'barracks') this.bump('maxed_barracks', 1);
        else if (b.type === 'fort') this.bump('maxed_forts', 1);
        else if (b.type === 'lab') this.bump('maxed_labs', 1);
      }
    }
    this.events.push({ type: 'upgrade', x: b.x, y: b.y, owner: b.owner, buildingId: b.id });
    return true;
  }

  public upgradeAllOfType(scope: 'barracks' | 'fort' | 'lab', owner: FactionColor = 'blue'): number {
    let upgraded = 0;
    for (const b of this.buildings) {
      if (b.owner === owner && b.type === scope && this.upgradeBuilding(b)) {
        upgraded += 1;
      }
    }
    return upgraded;
  }

  public transformBuilding(b: BuildingEntity, targetType: 'barracks' | 'fort' | 'lab'): boolean {
    if (!this.canTransform(b)) {
      return false;
    }
    const cfg = this.getConfig(targetType, 0);
    const cost = this.getUpgradeCost(targetType, 0);
    if (b.n < cost) {
      return false;
    }
    b.type = targetType;
    b.level = 0;
    this.setBuildingCount(b, b.n - cost);
    this.applyConfig(b, cfg);
    b.busyTimer = BUSY_TRANSFORM_SECONDS;
    b.jiggleAmp = 0.24;
    if (b.owner === 'blue') {
      this.upgrades += 1;
      this.upgradesCost += cost;
      if (targetType === 'barracks') this.bump('created_barracks', 1);
      else if (targetType === 'fort') this.bump('created_forts', 1);
      else this.bump('created_labs', 1);
    }
    this.events.push({ type: 'transform', x: b.x, y: b.y, owner: b.owner, buildingId: b.id });
    return true;
  }

  /**
   * Dev-only cheat: instantly convert a blue-owned building to `targetType` at that type's
   * final config level for free. Never touches stats, lifetime, achievements, or score.
   */
  public devTransformBuilding(b: BuildingEntity, targetType: BuildingType): boolean {
    if (b.owner !== 'blue') return false;
    const configs = this.buildingsConfig[targetType];
    if (!configs || configs.length === 0) return false;
    const cfg = configs.reduce((best, cur) => (cur.level > best.level ? cur : best), configs[0]);

    b.type = targetType;
    b.level = cfg.level;
    this.applyConfig(b, cfg);

    b.frozen = false;
    b.infected = false;
    b.shootCooldown = 0;
    b.prodCarryTime = 0;
    b.busyTimer = 0;
    b.wasUpgradable = false;
    b.labState = 'idle';
    b.labWeapon = null;
    b.labWeaponCost = Number.MAX_SAFE_INTEGER;
    b.labChargeElapsed = 0;
    b.labChargeDuration = LAB_IDLE_CHARGE_DURATION;

    this.events.push({ type: 'transform', x: b.x, y: b.y, owner: b.owner, buildingId: b.id });
    return true;
  }

  public devTransformBlueBuildings(targetType: DevBulkBuildingType): number {
    let converted = 0;
    for (const b of this.buildings) {
      if (b.owner !== 'blue' || b.type === targetType) continue;
      if (b.type === 'lab' && b.labState !== 'idle') continue;
      if (this.devTransformBuilding(b, targetType)) converted++;
    }
    return converted;
  }

  public startLabWeapon(b: BuildingEntity, weapon: WeaponType): boolean {
    if (b.type !== 'lab' || this.isBusy(b) || !this.isWeaponAvailable(b, weapon)) {
      return false;
    }
    const spec = this.getWeaponSpec(weapon);
    if (b.n < spec.cost) {
      return false;
    }
    if (b.labState !== 'idle') {
      this.unloadLabWeapon(b, false);
    }
    b.labState = 'charging';
    b.labWeapon = weapon;
    b.labWeaponCost = spec.cost;
    b.labChargeElapsed = 0;
    b.labChargeDuration = spec.charge;
    this.events.push({ type: 'weapon_started', x: b.x, y: b.y, weapon, buildingId: b.id });
    return true;
  }

  public unloadLabWeapon(b: BuildingEntity, emitEvent = true): void {
    const wasActive = b.labState !== 'idle';
    b.labState = 'idle';
    b.labWeapon = null;
    b.labWeaponCost = Number.MAX_SAFE_INTEGER;
    b.labChargeElapsed = 0;
    if (wasActive && emitEvent) {
      this.events.push({ type: 'weapon_unloaded', x: b.x, y: b.y, buildingId: b.id });
    }
  }

  /**
   * Dispatch troops or fire loaded Lab superweapon.
   * Exact port of class_51.method_482.
   */
  public sendTroops(source: BuildingEntity, target: BuildingEntity, fraction: number): number {
    if (source.id === target.id || source.owner === 'neutral' || this.isBusy(source)) {
      return 0;
    }
    if (!Number.isFinite(fraction) || fraction <= 0 || fraction > 1) {
      return 0;
    }

    // Loaded Lab fires superweapon instead of sending troops
    if (source.type === 'lab' && source.labState !== 'idle') {
      if (source.labState === 'charging') {
        return 0;
      }
      if (!this.canTargetWithWeapon(source, target) || !source.labWeapon) {
        return 0;
      }
      const weapon = source.labWeapon;
      const cost = source.labWeaponCost;
      this.unloadLabWeapon(source, false);
      this.setBuildingCount(source, source.n - cost);
      this.fireLabWeapon(source, target, weapon);
      return cost;
    }

    const totalAmount = Math.round(source.n * fraction);
    if (!Number.isFinite(totalAmount) || totalAmount <= 0 || source.n < totalAmount) {
      return 0;
    }

    return this.spawnSplitPackets(source, target, totalAmount, { countMove: true });
  }

  private spawnSplitPackets(
    source: BuildingEntity,
    target: BuildingEntity,
    totalAmount: number,
    opts: { countMove: boolean; initialDelay?: number },
  ): number {
    if (!Number.isFinite(totalAmount)) return 0;
    let remaining = Math.min(Math.round(totalAmount), source.n);
    if (remaining <= 0) return 0;

    const totalDispatched = remaining;
    const waypoints = this.pathfinder.getWaypoints(source, target);
    const dist = this.pathfinder.getDistance(source, target);
    const maxSpeed = this.getEffectiveSpeed(source);
    const baseDelay = opts.initialDelay ?? 0;
    let waveIndex = 0;

    while (remaining > 0) {
      const chunk = Math.min(remaining, MAX_BUBBLE_JELLIES);
      this.setBuildingCount(source, source.n - chunk);
      remaining -= chunk;
      const delayRemaining = baseDelay + waveIndex * SPLIT_WAVE_STAGGER;
      const unit: UnitEntity = {
        id: this.nextUnitId++,
        owner: source.owner,
        sourceId: source.id,
        targetId: target.id,
        n: chunk,
        maxSpeed,
        speed: LAUNCH_RADIUS / LAUNCH_DURATION,
        x: source.x,
        y: source.y,
        vx: 0,
        vy: 0,
        ax: 0,
        ay: 0,
        phase: 'launching',
        phaseTimer: 0,
        repathTimer: 0,
        age: 0,
        waypoints: waypoints.slice(),
        distanceRemaining: dist,
        radius: 11.5 * Math.min(chunk / 100 + 1, 1.5),
        delayRemaining,
      };
      this.units.push(unit);
      this.unitById.set(unit.id, unit);
      if (delayRemaining === 0) {
        source.jiggleAmp = 0.16;
        this.emitLaunchEvents(source.owner, source.x, source.y, source.id, target, chunk);
      }
      waveIndex++;
    }

    if (opts.countMove && source.owner === 'blue') {
      this.bump('moves', 1);
    }
    return totalDispatched;
  }

  private emitLaunchEvents(
    owner: FactionColor,
    x: number,
    y: number,
    sourceId: string,
    target: BuildingEntity,
    amount: number,
  ): void {
    this.events.push({ type: 'shoot', x, y, owner, buildingId: sourceId });
    if (owner !== target.owner && !target.frozen && amount > buildingStrength(target, 5) * 0.9) {
      this.events.push({ type: 'building_help', x: target.x, y: target.y, owner, buildingId: target.id });
    }
  }

  /**
   * Zero-latency follow-up dump: tops up launching bubbles within 22px up to 999
   * and splits any remaining troops into <=999 packets without losing excess jellies.
   */
  public mergeOrSendRemaining(source: BuildingEntity, target: BuildingEntity): number {
    if (source.id === target.id || source.owner === 'neutral' || this.isBusy(source) || (source.type === 'lab' && source.labState !== 'idle')) {
      return 0;
    }
    if (source.n <= 0) {
      return 0;
    }

    let transferred = 0;
    let mergedAny = false;
    let maxPendingDelay = -SPLIT_WAVE_STAGGER;

    for (const u of this.units) {
      if (
        u.owner !== source.owner ||
        u.sourceId !== source.id ||
        u.targetId !== target.id ||
        u.phase === 'arriving' ||
        u.phase === 'bursting' ||
        u.phase === 'dead'
      ) {
        continue;
      }
      if (u.delayRemaining > 0) {
        maxPendingDelay = Math.max(maxPendingDelay, u.delayRemaining);
      }
      const dx = u.x - source.x;
      const dy = u.y - source.y;
      const inLaunchZone = u.delayRemaining > 0 || dx * dx + dy * dy < LAUNCH_RADIUS_SQ;
      if (!inLaunchZone || source.n <= 0) {
        continue;
      }
      const headroom = MAX_BUBBLE_JELLIES - u.n;
      if (headroom <= 0) {
        continue;
      }
      const add = Math.min(source.n, headroom);
      u.n += add;
      u.radius = 11.5 * Math.min(u.n / 100 + 1, 1.5);
      this.setBuildingCount(source, source.n - add);
      source.jiggleAmp = 0.14;
      transferred += add;
      mergedAny = true;
      this.events.push({ type: 'merge', x: u.x, y: u.y, owner: source.owner, buildingId: source.id });
    }

    if (source.n > 0) {
      if (!mergedAny && maxPendingDelay < 0) {
        return this.sendTroops(source, target, 1);
      }
      const initialDelay = Math.max(SPLIT_WAVE_STAGGER, maxPendingDelay + SPLIT_WAVE_STAGGER);
      transferred += this.spawnSplitPackets(source, target, source.n, {
        countMove: !mergedAny,
        initialDelay,
      });
    }
    return transferred;
  }

  private fireLabWeapon(lab: BuildingEntity, target: BuildingEntity, weapon: WeaponType): void {
    const prevOwner = target.owner;
    const labCredit = lab.owner === 'blue' && weapon !== 'infect' ? target.n : 0;
    if (lab.owner === 'blue') {
      if (weapon === 'freeze') this.bump('lab_freezes', 1);
      else if (weapon === 'capture') this.bump('lab_captures', 1);
      else this.bump('lab_infects', 1);
    }
    if (weapon === 'capture') {
      this.captureBuilding(target, lab.owner, lab.hat);
    } else if (weapon === 'freeze') {
      this.captureBuilding(target, 'neutral', '');
      target.frozen = true;
      target.infected = false;
    } else if (weapon === 'infect') {
      target.infected = true;
      target.frozen = false;
    }
    target.jiggleAmp = 0.25;
    this.enemiesKilled += labCredit;
    this.events.push({
      type: 'weapon_fired',
      x: lab.x,
      y: lab.y,
      x2: target.x,
      y2: target.y,
      owner: lab.owner,
      weapon,
      buildingId: target.id,
    });
    if (prevOwner !== 'neutral' && prevOwner !== target.owner) {
      this.checkElimination();
    }
  }

  public update(dt: number): void {
    if (this.status !== 'playing' || dt <= 0 || dt > 1) {
      return;
    }
    this.elapsedTime += dt;

    if (this.elapsedTime >= this.bonusSpawnAt) {
      this.bonusSpawnAt = Infinity;
      if (this.level.tutorialCid == null) {
        this.spawnBonus();
      }
    }
    this.updateBonus(dt);

    // Missiles & units
    this.updateMissiles(dt);
    this.updateUnits(dt);

    // Production tick (0.1s)
    this.prodAccum += dt;
    if (this.prodAccum >= PROD_TICK) {
      this.updateProduction(this.prodAccum);
      this.prodAccum = 0;
    }

    // Overflow & infection decay tick (1.5s)
    this.decayAccum += dt;
    if (this.decayAccum >= DECAY_TICK) {
      this.updateDecay(this.decayAccum);
      this.decayAccum = 0;
    }

    // Forts & Labs & Visual jiggle
    this.updateForts(dt);
    this.updateLabs(dt);
    this.updateBuildingAnimations(dt);

    this.checkWinLoss();
  }

  private updateProduction(dt: number): void {
    for (const b of this.buildings) {
      const prod = this.getEffectiveProduction(b);
      if (b.owner !== 'neutral' && b.n < b.capacity && prod > 0 && !b.infected) {
        b.prodCarryTime += dt;
        const gained = Math.min(Math.floor(b.prodCarryTime * prod), b.capacity - b.n);
        if (gained > 0) {
          this.setBuildingCount(b, b.n + gained);
          if (b.owner === 'blue') this.bump('jellies_produced', gained);
          b.prodCarryTime -= gained / prod;
        }
      }
    }
  }

  private updateDecay(dt: number): void {
    for (const b of this.buildings) {
      if ((b.owner !== 'neutral' && b.n > b.capacity) || b.infected) {
        const cap = b.infected ? 0 : b.capacity;
        const lost = Math.min(Math.floor(DECAY_RATE * dt), Math.max(0, b.n - cap));
        if (lost > 0) {
          this.setBuildingCount(b, b.n - lost);
          this.events.push({ type: 'decay', buildingId: b.id, x: b.x, y: b.y, amount: lost });
        }
      }
    }
  }

  private updateLabs(dt: number): void {
    for (const b of this.buildings) {
      if (b.type === 'lab' && b.labState === 'charging') {
        b.labChargeElapsed += dt;
        if (b.labChargeElapsed >= b.labChargeDuration) {
          b.labChargeElapsed = b.labChargeDuration;
          b.labState = 'loaded';
          this.events.push({ type: 'weapon_loaded', x: b.x, y: b.y, weapon: b.labWeapon ?? undefined, buildingId: b.id });
        }
      }
    }
  }

  private updateForts(dt: number): void {
    for (const fort of this.buildings) {
      if (fort.type !== 'fort' || fort.frozen || fort.firerate <= 0) {
        continue;
      }
      fort.shootCooldown += dt;
      if (fort.shootCooldown < 1 / fort.firerate) {
        continue;
      }

      let headingBest: UnitEntity | null = null;
      let closestBest: UnitEntity | null = null;
      let closestDistSq = Number.MAX_VALUE;

      for (const u of this.units) {
        if (
          u.delayRemaining > 0 ||
          u.owner === fort.owner ||
          u.phase === 'arriving' ||
          u.phase === 'bursting' ||
          u.phase === 'dead' ||
          u.n <= 0
        ) {
          continue;
        }
        const dx = u.x - fort.x;
        const dy = u.y - fort.y;
        const dSq = dx * dx + dy * dy;
        if (dSq >= FORT_RANGE_SQ) {
          continue;
        }
        if (u.targetId === fort.id) {
          if (!headingBest || u.distanceRemaining < headingBest.distanceRemaining) {
            headingBest = u;
          }
        } else if (dSq < closestDistSq) {
          closestBest = u;
          closestDistSq = dSq;
        }
      }
      const chosen = headingBest ?? closestBest;

      if (chosen) {
        fort.shootCooldown = 0;
        fort.jiggleAmp = 0.14;
        this.missiles.push({
          id: this.nextMissileId++,
          owner: fort.owner,
          sourceId: fort.id,
          targetUnitId: chosen.id,
          x: fort.x,
          y: fort.y,
          vx: 0,
          vy: 0,
          distanceTraveled: 0,
          prevDistSq: Number.MAX_VALUE,
          enteredRange: false,
          alpha: 0,
        });
        this.events.push({ type: 'fort_shoot', x: fort.x, y: fort.y, owner: fort.owner, buildingId: fort.id });
      }
    }
  }

  private updateMissiles(dt: number): void {
    let anyRemoved = false;
    for (let i = this.missiles.length - 1; i >= 0; i--) {
      const m = this.missiles[i];
      m.alpha = Math.min(1, m.alpha + dt * 2);
      const target = this.unitById.get(m.targetUnitId);
      const source = this.buildingMap.get(m.sourceId);

      if (!target || target.phase === 'arriving' || target.phase === 'bursting' || target.phase === 'dead' || target.n <= 0) {
        m.targetUnitId = -1;
        anyRemoved = true;
        continue;
      }

      const dx = target.x - m.x;
      const dy = target.y - m.y;
      const len = Math.hypot(dx, dy);
      if (len > 0) {
        m.vx = (dx / len) * MISSILE_SPEED;
        m.vy = (dy / len) * MISSILE_SPEED;
      }
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      m.distanceTraveled += MISSILE_SPEED * dt;

      const tdx = target.x - m.x;
      const tdy = target.y - m.y;
      const curDistSq = tdx * tdx + tdy * tdy;
      let srcDistSq = 0;
      if (source) {
        const sdx = source.x - m.x;
        const sdy = source.y - m.y;
        srcDistSq = sdx * sdx + sdy * sdy;
      }

      let remove = m.distanceTraveled >= FORT_RANGE && srcDistSq >= FORT_RANGE_SQ;
      if (curDistSq < MISSILE_DETECTION_SQ) {
        m.enteredRange = true;
      }
      if (!remove && m.enteredRange && curDistSq > m.prevDistSq) {
        remove = true;
        target.n = Math.max(0, target.n - MISSILE_DAMAGE);
        this.balanceVersion++;
        target.radius = 11.5 * Math.min(target.n / 100 + 1, 1.5);
        if (m.owner === 'blue' && target.owner !== 'blue') {
          this.enemiesKilledFort += MISSILE_DAMAGE;
        }
        if (target.n === 0) {
          target.phase = 'bursting';
          target.phaseTimer = 0;
          this.events.push({ type: 'jelly_burst', x: target.x, y: target.y, owner: target.owner });
        } else {
          this.events.push({ type: 'missile_hit', x: target.x, y: target.y, owner: m.owner });
        }
      }
      m.prevDistSq = curDistSq;

      if (remove) {
        m.targetUnitId = -1;
        anyRemoved = true;
      }
    }
    if (anyRemoved) {
      let w = 0;
      for (let i = 0; i < this.missiles.length; i++) {
        const m = this.missiles[i];
        if (m.targetUnitId >= 0) this.missiles[w++] = m;
      }
      this.missiles.length = w;
    }
  }

  private updateUnits(dt: number): void {
    let anyRemoved = false;
    for (let i = this.units.length - 1; i >= 0; i--) {
      const u = this.units[i];
      const target = this.buildingMap.get(u.targetId);
      if (!target) {
        u.phase = 'dead';
        this.unitById.delete(u.id);
        anyRemoved = true;
        continue;
      }

      if (u.delayRemaining > 0) {
        u.delayRemaining = Math.max(0, u.delayRemaining - dt);
        if (u.delayRemaining > 0) {
          continue;
        }
        const src = this.buildingMap.get(u.sourceId);
        if (src) src.jiggleAmp = Math.max(src.jiggleAmp, 0.14);
        this.emitLaunchEvents(u.owner, u.x, u.y, u.sourceId, target, u.n);
      }

      u.age += dt;
      if (u.phase === 'bursting') {
        u.phaseTimer += dt;
        if (u.phaseTimer >= BURST_DURATION) {
          u.phase = 'dead';
          this.unitById.delete(u.id);
          anyRemoved = true;
        }
        continue;
      }
      if (u.phase === 'launching') {
        u.phaseTimer += dt;
        if (u.phaseTimer >= LAUNCH_DURATION) {
          u.phase = 'moving';
          u.speed = u.maxSpeed;
        }
      }

      if (u.phase !== 'arriving') {
        // Waypoint shortcut advancement (class_51 lines 324-334)
        let aimX = target.x;
        let aimY = target.y;
        if (u.waypoints.length > 0) {
          const wp0 = u.waypoints[0];
          const nextPt = u.waypoints.length > 1 ? u.waypoints[1] : target;
          u.repathTimer += dt;
          const wdx = wp0.x - u.x;
          const wdy = wp0.y - u.y;
          const dWp0Sq = wdx * wdx + wdy * wdy;
          if (
            u.repathTimer >= REPATH_CHECK_INTERVAL &&
            (wp0.isBuilding || dWp0Sq < WAYPOINT_REACH_SQ) &&
            this.pathfinder.isLineClear(u.x, u.y, nextPt.x, nextPt.y)
          ) {
            u.repathTimer = 0;
            u.waypoints.shift();
            const head = u.waypoints[0] ?? target;
            u.distanceRemaining =
              this.pathfinder.getDistanceByNodeId(head.id, target.id) + dist2D(u.x, u.y, head.x, head.y);
          }
          if (u.waypoints.length > 0) {
            aimX = u.waypoints[0].x;
            aimY = u.waypoints[0].y;
          }
        }

        const dx = aimX - u.x;
        const dy = aimY - u.y;
        const len = Math.hypot(dx, dy);
        if (len > 0) {
          u.ax = (dx / len) * u.speed * 10;
          u.ay = (dy / len) * u.speed * 10;
        } else {
          u.ax = 0;
          u.ay = 0;
        }

        this.applyBuildingAvoidance(u);
        u.vx += u.ax * dt;
        u.vy += u.ay * dt;
      } else {
        u.phaseTimer += dt;
        u.vx = target.x - u.x;
        u.vy = target.y - u.y;
      }

      const vLen = Math.hypot(u.vx, u.vy);
      if (vLen > 0) {
        u.vx = (u.vx / vLen) * u.speed;
        u.vy = (u.vy / vLen) * u.speed;
      }
      u.x += u.vx * dt;
      u.y += u.vy * dt;

      if (u.phase === 'arriving') {
        const curDist = dist2D(target.x, target.y, u.x, u.y);
        if (curDist > u.distanceRemaining || curDist < 4 || u.phaseTimer >= ARRIVE_DURATION) {
          u.phase = 'dead';
        }
        u.distanceRemaining = curDist;
      } else {
        u.distanceRemaining = Math.max(0, u.distanceRemaining - u.speed * dt);
        const tdx = target.x - u.x;
        const tdy = target.y - u.y;
        const distToTargetSq = tdx * tdx + tdy * tdy;
        if (distToTargetSq < LAUNCH_RADIUS_SQ) {
          u.phase = 'arriving';
          u.phaseTimer = 0;
          u.speed = LAUNCH_RADIUS / ARRIVE_DURATION;
          u.distanceRemaining = Math.sqrt(distToTargetSq);
        } else if (u.age > UNIT_MAX_AGE && (u.x < -50 || u.y < -50 || u.x > 1000 || u.y > 1000)) {
          u.phase = 'dead';
        } else if (u.age > UNIT_MAX_AGE * 2) {
          u.n = 0;
          u.phase = 'dead';
          this.balanceVersion++;
        }
      }

      if (u.phase === 'dead') {
        this.unitById.delete(u.id);
        anyRemoved = true;
        if (u.n > 0) {
          this.resolveUnitArrival(u, target);
        }
      }
    }
    if (anyRemoved) {
      let w = 0;
      for (let i = 0; i < this.units.length; i++) {
        const u = this.units[i];
        if (u.phase !== 'dead') this.units[w++] = u;
      }
      this.units.length = w;
    }
  }

  /** Steering repulsion around intermediate pedestals (class_51.method_471). */
  private applyBuildingAvoidance(u: UnitEntity): void {
    const rUnit = u.radius;
    for (const b of this.buildings) {
      if (b.id === u.sourceId || b.id === u.targetId) {
        continue;
      }
      const rx = u.x - b.x;
      const ry = u.y - b.y;
      const rBldg = this.getBuildingVisualRadius(b);
      const sumR = rUnit + rBldg;
      if (Math.abs(rx) >= sumR || Math.abs(ry) >= sumR) {
        continue;
      }
      const dSq = rx * rx + ry * ry;
      if (dSq > 0.001 && dSq < sumR * sumR) {
        const rep = (50 * rUnit * rBldg) / dSq;
        u.ax += rep * rx;
        u.ay += rep * ry;

        const vLen = Math.hypot(u.vx, u.vy);
        const rLen = Math.sqrt(dSq);
        if (vLen > 0) {
          const vxNorm = u.vx / vLen;
          const vyNorm = u.vy / vLen;
          const dot = vxNorm * (rx / rLen) + vyNorm * (ry / rLen);
          if (dot < -0.5) {
            const perpScale = rep * Math.abs(dot);
            u.ax += -vyNorm * perpScale;
            u.ay += vxNorm * perpScale;
          }
        }
      }
    }
  }

  private resolveUnitArrival(u: UnitEntity, target: BuildingEntity): void {
    target.jiggleAmp = Math.max(target.jiggleAmp, 0.14);

    if (u.owner === target.owner) {
      this.setBuildingCount(target, target.n + u.n);
      this.events.push({ type: 'reinforce', x: target.x, y: target.y, owner: u.owner, buildingId: target.id, amount: u.n });
      return;
    }

    this.events.push({ type: 'hit', x: target.x, y: target.y, owner: u.owner, buildingId: target.id });

    const def = this.getEffectiveDefense(target);
    if (u.owner === 'blue') {
      if (target.owner !== 'blue') {
        this.enemiesKilled += Math.trunc(Math.min(target.n, u.n / def));
      }
    } else if (target.owner === 'blue') {
      const defenderLoss = Math.ceil(target.n * def);
      this.enemiesKilled += defenderLoss > u.n ? u.n : Math.trunc(u.n - defenderLoss);
    }
    const effective = u.n / def;
    if (effective > target.n || (target.n === 0 && u.n > 0)) {
      const defendersLost = target.n;
      const survivors = Math.max(0, u.n - Math.ceil(def * defendersLost));
      this.setBuildingCount(target, survivors);
      this.captureBuilding(target, u.owner, this.factionHats.get(u.owner) ?? '');
      this.checkElimination();
    } else {
      const lost = Math.floor(effective);
      this.setBuildingCount(target, target.n - lost);
    }
  }

  private captureBuilding(b: BuildingEntity, newOwner: FactionColor, hat: string): void {
    const prevOwner = b.owner;
    b.owner = newOwner;
    this.balanceVersion++;
    b.hat = hat;
    if (b.labState !== 'idle') {
      this.unloadLabWeapon(b);
    }
    if (newOwner !== 'neutral') {
      b.frozen = false;
      b.infected = false;
      b.busyTimer = b.type === 'boss' ? BUSY_CAPTURE_BOSS_SECONDS : BUSY_CAPTURE_SECONDS;
    }
    b.jiggleAmp = 0.28;

    // Update active bonus if bonus owner changed
    if (this.bonus) {
      if (this.bonus.state === 'waiting_capture' && this.bonus.targetBuildingId === b.id && newOwner !== 'neutral') {
        this.activateBonus(newOwner);
      } else if (this.bonus.state === 'active' && this.bonus.activeOwner) {
        if (newOwner === this.bonus.activeOwner) {
          this.applyBonusStat(b, this.bonus.stat, this.bonus.add);
        } else if (prevOwner === this.bonus.activeOwner) {
          this.clearBonusStat(b);
        }
      }
    }

    if (newOwner === 'blue' && prevOwner !== 'blue') {
      if (prevOwner === 'neutral') {
        this.capturedNeutral += 1;
      } else {
        this.bump('captured_total', 1);
      }
    }
    if (newOwner !== 'neutral') {
      this.events.push({ type: 'captured', x: b.x, y: b.y, owner: newOwner, buildingId: b.id });
    }
    this.refreshUpgradable(b);
  }

  private spawnBonus(): void {
    const neutrals = this.buildings
      .filter((b) => b.owner === 'neutral')
      .sort((a, b) => Math.ceil(b.n * this.getEffectiveDefense(b)) - Math.ceil(a.n * this.getEffectiveDefense(a)));
    if (neutrals.length === 0) {
      return;
    }
    const maxDef = Math.ceil(neutrals[0].n * this.getEffectiveDefense(neutrals[0]));
    const topPool = neutrals.filter((b) => Math.ceil(b.n * this.getEffectiveDefense(b)) >= maxDef * 0.9);
    const chosen = topPool[Math.floor(this.rng() * topPool.length)] ?? neutrals[0];
    const spec = BONUS_DEFS[Math.floor(this.rng() * BONUS_DEFS.length)];

    const heightAbove = (chosen.type === 'boss' ? 76 : chosen.type === 'lab' ? 58 : 54) * chosen.baseScale;

    const targetY = Math.max(28, chosen.y - heightAbove);
    this.bonus = {
      stat: spec.stat,
      add: spec.add,
      duration: spec.duration,
      targetBuildingId: chosen.id,
      x: chosen.x,
      y: -50,
      targetY,
      state: 'falling',
      fallElapsed: 0,
      fallDuration: Math.abs(chosen.y + 50) / BONUS_FALL_SPEED,
      landingElapsed: 0,
      activeOwner: null,
      remainingTime: spec.duration,
    };
    this.events.push({ type: 'bonus_created', x: chosen.x, y: chosen.y, stat: spec.stat });
  }

  private updateBonus(dt: number): void {
    if (!this.bonus || this.bonus.state === 'done') {
      return;
    }
    if (this.bonus.state === 'falling') {
      this.bonus.fallElapsed += dt;
      const p = this.bonus.fallDuration > 0 ? Math.min(1, this.bonus.fallElapsed / this.bonus.fallDuration) : 1;
      const easeOut = 1 - (1 - p) * (1 - p);
      this.bonus.y = -50 + (this.bonus.targetY + 50) * easeOut;
      if (p >= 1) {
        this.bonus.y = this.bonus.targetY;
        this.bonus.state = 'landing';
        this.bonus.landingElapsed = 0;
      }
    } else if (this.bonus.state === 'landing') {
      this.bonus.landingElapsed += dt;
      if (this.bonus.landingElapsed >= BONUS_LANDING_SECONDS) {
        const b = this.buildingMap.get(this.bonus.targetBuildingId);
        this.events.push({ type: 'bonus_landed', x: this.bonus.x, y: this.bonus.y, stat: this.bonus.stat });
        if (b && b.owner !== 'neutral') {
          this.activateBonus(b.owner);
        } else {
          this.bonus.state = 'waiting_capture';
        }
      }
    } else if (this.bonus.state === 'active') {
      this.bonus.remainingTime -= dt;
      if (this.bonus.remainingTime <= 0) {
        for (const b of this.buildings) {
          this.clearBonusStat(b);
        }
        this.bonus.state = 'done';
      }
    }
  }

  private activateBonus(owner: FactionColor): void {
    if (!this.bonus) return;
    if (owner === 'blue') this.bump('bonuses', 1);
    this.bonus.state = 'active';
    this.bonus.activeOwner = owner;
    this.bonus.remainingTime = this.bonus.duration;
    for (const b of this.buildings) {
      if (b.owner === owner) {
        this.applyBonusStat(b, this.bonus.stat, this.bonus.add);
      }
    }
    this.events.push({ type: 'bonus_activated', x: this.bonus.x, y: this.bonus.y, owner, stat: this.bonus.stat });
  }

  private applyBonusStat(b: BuildingEntity, stat: BonusStat, add: number): void {
    if (stat === 'production') b.bonusProduction = add;
    else if (stat === 'defense') b.bonusDefense = add;
    else if (stat === 'speed') b.bonusSpeed = add;
  }

  private clearBonusStat(b: BuildingEntity): void {
    b.bonusProduction = 0;
    b.bonusDefense = 0;
    b.bonusSpeed = 0;
  }

  private setBuildingCount(b: BuildingEntity, next: number): void {
    b.n = Math.max(0, Math.min(9999, Math.round(next)));
    this.balanceVersion++;
    if (b.labState !== 'idle' && b.n < b.labWeaponCost) {
      this.unloadLabWeapon(b);
    }
    this.updateBuildingScale(b);
    this.refreshUpgradable(b);
  }

  private refreshUpgradable(b: BuildingEntity): void {
    const upgradable = b.owner === 'blue' && this.canTransformNow(b);
    if (upgradable && !b.wasUpgradable && this.elapsedTime > 0.1) {
      this.events.push({ type: 'upgradable_on', x: b.x, y: b.y, buildingId: b.id });
    }
    b.wasUpgradable = upgradable;
  }

  private applyConfig(b: BuildingEntity, cfg: BuildingLevelConfig): void {
    b.baseProduction = cfg.production;
    b.baseSpeed = cfg.speed;
    b.baseDefense = cfg.defense;
    b.capacity = cfg.capacity;
    b.firerate = cfg.firerate ?? 0;
    b.prodCarryTime = 0;
    this.updateBuildingScale(b);
  }

  private updateBuildingScale(b: BuildingEntity): void {
    const overScale =
      b.n > b.capacity && b.capacity > 0
        ? Math.min(1 + ((b.n - b.capacity) / b.capacity) * 0.1, OVERFLOW_MAX_SCALE)
        : 1;
    b.scale = b.baseScale * overScale;
  }

  private updateBuildingAnimations(dt: number): void {
    for (const b of this.buildings) {
      b.jigglePhase += dt * (b.type === 'boss' ? 4.2 : 6.5);
      b.jiggleAmp = Math.max(0, b.jiggleAmp - dt * 0.9);
      b.busyTimer = Math.max(0, b.busyTimer - dt);
    }
  }

  private checkElimination(): void {
    this.checkWinLoss();
  }

  private checkWinLoss(): void {
    if (this.status !== 'playing') return;

    let blueAlive = false;
    let enemyAlive = false;
    for (const b of this.buildings) {
      if (b.owner === 'blue') blueAlive = true;
      else if (b.owner !== 'neutral') enemyAlive = true;
    }
    for (const u of this.units) {
      if (u.n <= 0) continue;
      if (u.owner === 'blue') blueAlive = true;
      else if (u.owner !== 'neutral') enemyAlive = true;
    }

    if (!blueAlive) {
      this.status = 'defeat';
      this.events.push({ type: 'defeat' });
    } else if (!enemyAlive) {
      this.status = 'victory';
      this.events.push({ type: 'victory' });
    }
  }

  public getSnapshot(): SimSnapshot {
    const totals = this.snapTotals;
    totals.blue = 0;
    totals.neutral = 0;
    totals.red = 0;
    totals.green = 0;
    totals.black = 0;
    totals.orange = 0;

    const activeFactions = this.snapActiveFactions;
    activeFactions.length = 0;
    let seenMask = 0;
    const markSeen = (c: FactionColor) => {
      const bit = c === 'blue' ? 1 : c === 'red' ? 2 : c === 'green' ? 4 : c === 'black' ? 8 : c === 'orange' ? 16 : 0;
      if (bit !== 0 && (seenMask & bit) === 0) {
        seenMask |= bit;
        activeFactions.push(c);
      }
    };

    for (const b of this.buildings) {
      totals[b.owner] += b.n;
      if (b.owner !== 'neutral' && b.n > 0) markSeen(b.owner);
    }
    for (const u of this.units) {
      if (u.n > 0) {
        totals[u.owner] += u.n;
        if (u.owner !== 'neutral') markSeen(u.owner);
      }
    }

    if ((seenMask & 1) === 0 && this.status === 'playing') {
      activeFactions.unshift('blue');
    }

    const idx = Math.max(0, Math.min(75, this.level.index - 1));
    const t = Math.max(1, Math.round(this.elapsedTime));
    const par = LEVEL_PAR_TIMES[idx] ?? 60;
    let mult = par / t;
    if (mult < 1) mult *= mult;
    const raw =
      totals.blue +
      this.enemiesKilled +
      this.upgradesCost +
      this.enemiesKilledFort * 0.5 +
      this.capturedNeutral * 10;
    const score = Math.trunc(raw * mult);
    const target3 = LEVEL_3STAR_SCORES[idx] ?? 50;
    const stars: 1 | 2 | 3 = score >= target3 ? 3 : score >= target3 * 0.7 ? 2 : 1;

    const snap = this.snapObj;
    snap.status = this.status;
    snap.elapsedTime = this.elapsedTime;
    snap.upgrades = this.upgrades;
    snap.upgradesCost = this.upgradesCost;
    snap.enemiesKilled = this.enemiesKilled;
    snap.enemiesKilledFort = this.enemiesKilledFort;
    snap.capturedNeutral = this.capturedNeutral;
    snap.score = score;
    snap.stars = stars;
    return snap;
  }
}
