import { buildingStrength, dist2D } from './pathfinding';
import { AI_START_DELAY, DECAY_RATE, GameSimulation } from './simulation';
import type { BotType, BuildingEntity, BuildingType, FactionColor, Rng, UnitEntity, WeaponType } from './types';

function aiFactionBit(c: FactionColor): number {
  return c === 'red' ? 1 : c === 'green' ? 2 : c === 'black' ? 4 : c === 'orange' ? 8 : c === 'blue' ? 16 : 0;
}

const ZERO_ATTRITION = { other: 0, tgt: 0 };

type VoronoiProvider = (color: FactionColor) => BuildingEntity[];

function voronoiPartition(buildings: BuildingEntity[]): Map<FactionColor, BuildingEntity[]> {
  const buckets = new Map<FactionColor, BuildingEntity[]>();
  const leaders = buildings.filter((b) => b.owner !== 'neutral');
  for (const neutral of buildings) {
    if (neutral.owner !== 'neutral') continue;
    let best: BuildingEntity | null = null;
    let bestDist = Number.MAX_VALUE;
    for (const leader of leaders) {
      const d = dist2D(neutral.x, neutral.y, leader.x, leader.y);
      if (d < bestDist) {
        bestDist = d;
        best = leader;
      }
    }
    if (!best) continue;
    const bucket = buckets.get(best.owner) ?? [];
    bucket.push(neutral);
    buckets.set(best.owner, bucket);
  }
  return buckets;
}

interface IncomingPrediction {
  color: FactionColor;
  n: number;
  attackStart: number;
}

abstract class BaseBot {
  protected readonly sim: GameSimulation;
  protected readonly rng: Rng;
  public readonly color: FactionColor;
  protected timer = 0;
  protected interval = 0.5;
  protected state: 'evaluate' | 'think' | 'expand' | 'baseExpand' | 'regenerate' | 'attack' | 'rage' = 'evaluate';
  private stateDuration = 0;
  private readonly voronoi: VoronoiProvider;
  private territory: BuildingEntity[] | null = null;
  private cachedSumsTime = -1;
  private cachedSumsBalanceVer = -1;
  private cachedSums: Record<FactionColor, number> | null = null;
  private readonly incomingScratch: UnitEntity[] = [];

  constructor(sim: GameSimulation, color: FactionColor, rng: Rng = Math.random, voronoi?: VoronoiProvider) {
    this.sim = sim;
    this.rng = rng;
    this.color = color;
    this.interval = 0.5 + (this.rng() - 0.5) * 0.25;
    this.voronoi = voronoi ?? ((c) => voronoiPartition(sim.buildings).get(c) ?? []);
  }

  public update(dt: number): void {
    this.timer += dt;
    if (this.timer < this.interval) {
      return;
    }
    const step = this.timer;
    this.timer = 0;

    if (this.state === 'evaluate') this.evaluate();
    else if (this.state === 'think') this.think();
    else if (this.state === 'expand') this.expand();
    else if (this.state === 'baseExpand') this.baseExpand();
    else if (this.state === 'regenerate') this.regenerate();
    else if (this.state === 'attack') this.attack();
    else if (this.state === 'rage') this.rage();

    if (this.stateDuration <= 0) {
      this.state = 'evaluate';
    } else {
      this.stateDuration -= step;
    }
  }

  protected setState(
    next: 'evaluate' | 'think' | 'expand' | 'baseExpand' | 'regenerate' | 'attack' | 'rage',
    dur: number,
  ): void {
    this.state = next;
    this.stateDuration = dur;
  }

  protected ownBuildings(): BuildingEntity[] {
    return this.sim.buildings.filter((b) => b.owner === this.color);
  }

  protected otherBuildings(): BuildingEntity[] {
    return this.sim.buildings.filter((b) => b.owner !== this.color);
  }

  protected nonNeutralEnemies(): BuildingEntity[] {
    return this.sim.buildings.filter((b) => b.owner !== this.color && b.owner !== 'neutral');
  }

  protected ownProduction(): number {
    return this.productionSum(this.excludeInfected(this.ownBuildings()));
  }

  protected productionSum(list: BuildingEntity[]): number {
    return list.reduce((acc, b) => acc + this.sim.getEffectiveProduction(b), 0);
  }

  protected excludeInfected(list: BuildingEntity[]): BuildingEntity[] {
    return list.filter((b) => !b.infected);
  }

  protected largerThan(list: BuildingEntity[], k: number): BuildingEntity[] {
    return list.filter((b) => b.n >= k);
  }

  protected fullBuildings(list: BuildingEntity[], ratio: number): BuildingEntity[] {
    return list.filter((b) => b.n >= b.capacity * ratio);
  }

  protected emptyBuildings(list: BuildingEntity[], ratio: number): BuildingEntity[] {
    return list.filter((b) => b.n < b.capacity * ratio);
  }

  protected byType(list: BuildingEntity[], type: BuildingType): BuildingEntity[] {
    return list.filter((b) => b.type === type);
  }

  protected byTypes(list: BuildingEntity[], types: BuildingType[]): BuildingEntity[] {
    return list.filter((b) => types.includes(b.type));
  }

  protected homeTerritory(): BuildingEntity[] {
    if (!this.territory) {
      const merged = [...this.ownBuildings()];
      for (const b of this.voronoi(this.color)) {
        if (!merged.includes(b)) merged.push(b);
      }
      this.territory = this.sim.pathfinder.sortByCentrality(merged);
    }
    return this.territory;
  }

  protected getFactionSums(): Record<FactionColor, number> {
    if (
      this.cachedSums &&
      this.cachedSumsTime === this.sim.elapsedTime &&
      this.cachedSumsBalanceVer === this.sim.balanceVersion
    ) {
      return this.cachedSums;
    }
    const sums: Record<FactionColor, number> = {
      blue: 0,
      neutral: 0,
      red: 0,
      green: 0,
      black: 0,
      orange: 0,
    };
    for (const b of this.sim.buildings) sums[b.owner] += b.n;
    for (const u of this.sim.units) sums[u.owner] += u.n;
    this.cachedSums = sums;
    this.cachedSumsTime = this.sim.elapsedTime;
    this.cachedSumsBalanceVer = this.sim.balanceVersion;
    return sums;
  }

  protected largest(list: BuildingEntity[]): BuildingEntity | null {
    if (list.length === 0) return null;
    return list.reduce((a, b) => (b.n > a.n ? b : a));
  }

  protected smallest(list: BuildingEntity[]): BuildingEntity | null {
    if (list.length === 0) return null;
    return list.reduce((a, b) => (b.n < a.n ? b : a));
  }

  protected strongest(list: BuildingEntity[]): BuildingEntity | null {
    if (list.length === 0) return null;
    return list.reduce((a, b) => (buildingStrength(b) > buildingStrength(a) ? b : a));
  }

  protected weakest(list: BuildingEntity[]): BuildingEntity | null {
    if (list.length === 0) return null;
    return list.reduce((a, b) => (buildingStrength(b) < buildingStrength(a) ? b : a));
  }

  protected closestTo(list: BuildingEntity[], ref: BuildingEntity): BuildingEntity | null {
    let best: BuildingEntity | null = null;
    let bestDist = Number.MAX_VALUE;
    for (const b of list) {
      if (b === ref) continue;
      const d = dist2D(b.x, b.y, ref.x, ref.y);
      if (d < bestDist) {
        bestDist = d;
        best = b;
      }
    }
    return best;
  }

  private productionGain(b: BuildingEntity, secs: number, uncapped = false): number {
    if (b.infected) return 0;
    const prod = this.sim.getEffectiveProduction(b);
    return Math.trunc(Math.min(secs * prod, uncapped ? Number.MAX_VALUE : b.capacity - b.n));
  }

  private productionDelta(b: BuildingEntity, secs: number): number {
    if (b.owner === 'neutral') return 0;
    if (b.n < b.capacity && this.sim.getEffectiveProduction(b) > 0) {
      return this.productionGain(b, secs);
    }
    if (b.n > b.capacity) {
      const cap = b.infected ? 0 : b.capacity;
      return -Math.min(Math.trunc(DECAY_RATE * secs), b.n - cap);
    }
    return 0;
  }

  protected predictedNetAfterEta(b: BuildingEntity): IncomingPrediction {
    const incoming = this.incomingScratch;
    incoming.length = 0;
    for (let i = 0; i < this.sim.units.length; i++) {
      const u = this.sim.units[i];
      if (u.targetId === b.id && u.phase !== 'dead') {
        incoming.push(u);
      }
    }

    if (incoming.length === 0) {
      return { color: b.owner, n: b.n, attackStart: 0 };
    }
    if (incoming.length > 1) {
      incoming.sort((a, c) => a.distanceRemaining - c.distanceRemaining);
    }

    let n = b.n;
    let owner = b.owner;
    const def = this.sim.getEffectiveDefense(b);
    for (let i = 0; i < incoming.length; i++) {
      const u = incoming[i];
      const eta = (u.distanceRemaining * 0.8) / Math.max(1, u.speed);
      n += this.productionDelta(b, eta);
      if (owner === u.owner) {
        n += u.n;
      } else {
        const eff = Math.floor(u.n / def);
        if (eff > n) {
          owner = u.owner;
        }
        n = Math.abs(n - eff);
      }
    }

    const attackStart = (incoming[0].distanceRemaining * 0.8) / Math.max(1, incoming[0].speed);
    incoming.length = 0;
    return { color: owner, n, attackStart };
  }

  protected troopsNeededToCapture(target: BuildingEntity): number {
    const pred = this.predictedNetAfterEta(target);
    if (pred.color === this.color) return 0;
    return Math.ceil(Math.max(pred.n, 1) * this.sim.getEffectiveDefense(target));
  }

  protected safeSourceStrength(src: BuildingEntity): number {
    const pred = this.predictedNetAfterEta(src);
    if (pred.color !== this.color) return 0;
    return pred.n + this.productionGain(src, pred.attackStart, true);
  }

  protected safeSend(src: BuildingEntity | null, target: BuildingEntity | null, fraction: number): boolean {
    if (!src || !target || src.id === target.id) return false;
    if (src.type === 'lab' && src.labState !== 'idle' && src.labWeapon !== 'capture') {
      const sums = this.getFactionSums();
      if (sums[this.color] < src.n * 1.6 || this.ownProduction() < 1) {
        this.sim.unloadLabWeapon(src);
      }
    }
    if (this.safeSourceStrength(src) <= src.n * fraction && !src.infected) {
      return false;
    }
    return this.sim.sendTroops(src, target, fraction) > 0;
  }

  protected safeUpgrade(b: BuildingEntity): boolean {
    if (!this.sim.upgradeExists(b) || b.infected) return false;
    const cost = this.sim.getUpgradeCost(b.type, b.level + 1);
    if (this.safeSourceStrength(b) - cost < 3) return false;
    return this.sim.upgradeBuilding(b);
  }

  protected scoreAndPickTarget(src: BuildingEntity, candidates: BuildingEntity[], maxBudget: number): BuildingEntity | null {
    if (!src || candidates.length === 0) return null;
    let best: BuildingEntity | null = null;
    let bestScore = Number.MAX_VALUE;
    for (const c of candidates) {
      const need = this.troopsNeededToCapture(c);
      if (need === 0) continue;
      const dist = dist2D(src.x, src.y, c.x, c.y);
      const prod = this.sim.getEffectiveProduction(c);
      const score = need + dist / 50 + this.productionDelta(c, 5) - 10 - prod * 3;
      if (score < bestScore && score < maxBudget) {
        bestScore = score;
        best = c;
      }
    }
    return best;
  }

  protected tryUpgradeList(
    list: BuildingEntity[],
    transformTo: 'barracks' | 'fort' | 'lab' | null,
    threshold = 0.9,
    allowTransform = true,
  ): void {
    for (const b of list) {
      if (b.n >= b.capacity * threshold && !b.infected) {
        if (b.type === 'house' && transformTo && allowTransform) {
          this.sim.transformBuilding(b, transformTo);
        } else if (!transformTo || b.type === transformTo) {
          this.safeUpgrade(b);
        }
      }
    }
  }

  protected reinforceList(sources: BuildingEntity[], targets: BuildingEntity[], ratio: number): void {
    if (sources.length === 0 || targets.length === 0) return;
    const sortedTargets = [...targets].sort((a, b) => Math.trunc(buildingStrength(a) - buildingStrength(b) + 0.5));
    for (const tgt of sortedTargets) {
      this.reinforceSingle(sources, tgt, ratio);
    }
  }

  protected reinforceSingle(sources: BuildingEntity[], target: BuildingEntity, ratio: number): void {
    if (sources.length === 0 || !target) return;
    const pred = this.predictedNetAfterEta(target);
    if (pred.color !== this.color || pred.n < target.capacity * ratio) {
      let added = 0;
      while (pred.n + added < target.capacity * ratio && sources.length > 0) {
        const src = sources.pop()!;
        const frac = src.infected ? 1 : 0.5;
        if (src.n >= 10 && this.safeSend(src, target, frac)) {
          added += src.n * frac;
        }
      }
    }
  }

  protected coordinateWave(
    sources: BuildingEntity[],
    targets: BuildingEntity[],
    minKeep: number,
    forceLimit: number,
  ): void {
    if (sources.length === 0 || targets.length === 0) return;
    const ref = this.largest(sources);
    if (!ref) return;
    const targetKey = new Map<string, number>();
    for (const t of targets) {
      targetKey.set(t.id, dist2D(ref.x, ref.y, t.x, t.y) / 50 + buildingStrength(t));
    }
    const sortedTargets = [...targets].sort((a, b) => Math.trunc(targetKey.get(a.id)! - targetKey.get(b.id)! + 0.5));
    const ownAll = this.ownBuildings();
    const pairSources: BuildingEntity[] = [];

    const ownDist = new Map<string, number>();
    for (const tgt of sortedTargets) {
      for (const a of ownAll) ownDist.set(a.id, dist2D(a.x, a.y, tgt.x, tgt.y));
      const byDist = [...ownAll].sort((a, b) => Math.trunc(ownDist.get(a.id)! - ownDist.get(b.id)! + 0.5));
      for (const cand of byDist) {
        if (cand.type !== 'fort' && (!cand.infected || this.excludeInfected(sources).length === 0)) {
          if (cand.n < tgt.n || cand.n < minKeep) {
            this.reinforceSingle(sources, cand, 1);
          }
          pairSources.push(cand);
          const idx = sources.indexOf(cand);
          if (idx >= 0) sources.splice(idx, 1);
          break;
        }
      }
    }

    for (let i = 0; i < sortedTargets.length && i < pairSources.length; i++) {
      const src = pairSources[i];
      const tgt = sortedTargets[i];
      const hasIncoming = this.sim.units.some((u) => u.targetId === src.id);
      if ((!hasIncoming && src.n > minKeep) || src.n > forceLimit) {
        this.sim.sendTroops(src, tgt, 0.8);
      }
    }
  }

  protected isFallingBehind(ratio = 0.8): boolean {
    const sums = this.getFactionSums();
    const topOther = this.pickTopEnemyColor(true);
    return sums[this.color] < (sums[topOther] ?? 0) * ratio;
  }

  protected pickTopEnemyColor(excludeSelf: boolean): FactionColor {
    const sums = this.getFactionSums();
    let bestColor: FactionColor = 'blue';
    let bestScore = 0;
    const colors: FactionColor[] = ['blue', 'red', 'green', 'black', 'orange'];
    for (const c of colors) {
      if (excludeSelf && c === this.color) continue;
      const prod = this.productionSum(this.excludeInfected(this.sim.buildings.filter((b) => b.owner === c)));
      const score = sums[c] + prod * 20;
      if (score > bestScore) {
        bestScore = score;
        bestColor = c;
      }
    }
    return bestColor;
  }

  protected pickLabWeapon(lab: BuildingEntity): WeaponType {
    const largestAny = this.largest(this.sim.buildings);
    let w: WeaponType = 'freeze';
    if (this.isFallingBehind(0.6)) {
      w = 'capture';
    } else if (largestAny && largestAny.n >= 40) {
      w = this.rng() < 0.5 ? 'capture' : 'infect';
    } else {
      const all: WeaponType[] = ['freeze', 'infect', 'capture'];
      w = all[Math.floor(this.rng() * all.length)];
    }
    if (this.isFallingBehind(1) && !this.sim.isWeaponAvailable(lab, w)) {
      if (w === 'capture' && this.sim.isWeaponAvailable(lab, 'infect')) return 'infect';
      return 'freeze';
    }
    return w;
  }

  protected pickWeaponTarget(weapon: WeaponType, pool: BuildingEntity[]): BuildingEntity | null {
    const minVal = Math.trunc(this.sim.getWeaponSpec(weapon).cost * 0.5);
    if (weapon === 'freeze') {
      const cands = this.excludeInfected(pool.filter((b) => b.owner !== 'neutral'));
      let pick = this.isFallingBehind(1) ? this.largest(cands) : this.strongest(cands);
      if (pick && pick.n * this.sim.getEffectiveDefense(pick) < minVal) pick = null;
      return pick;
    }
    const base =
      weapon === 'infect'
        ? this.excludeInfected(pool.filter((b) => b.owner !== 'neutral')).filter((b) => b.type === 'lab' || b.type === 'barracks')
        : pool;
    const cands = this.largerThan(base, minVal);
    if (cands.length === 0) return null;
    const activeLab = cands.find((b) => b.type === 'lab' && b.labState !== 'idle');
    return activeLab ?? this.largest(cands);
  }

  protected operateLab(lab: BuildingEntity): boolean {
    if (this.sim.isBusy(lab)) return true;
    if (lab.labState === 'idle') {
      const w = this.pickLabWeapon(lab);
      if (!this.pickWeaponTarget(w, this.nonNeutralEnemies())) return false;
      if (this.sim.isWeaponAvailable(lab, w)) {
        if (this.sim.getWeaponSpec(w).cost <= lab.n) this.sim.startLabWeapon(lab, w);
      } else if (this.sim.canUpgrade(lab)) {
        this.sim.upgradeBuilding(lab);
      }
    } else if (lab.labState === 'loaded' && lab.labWeapon) {
      const topEnemy = this.pickTopEnemyColor(false);
      const pool =
        topEnemy === this.color ? this.otherBuildings() : this.sim.buildings.filter((b) => b.owner === topEnemy);
      const tgt = this.pickWeaponTarget(lab.labWeapon, pool);
      if (tgt) {
        this.sim.sendTroops(lab, tgt, 1);
      } else {
        return false;
      }
    }
    return true;
  }

  protected evaluate(): void {
    if (this.ownBuildings().length < 3 && this.expansionIsPossible()) {
      this.setState('expand', 10);
    } else {
      this.setState('think', 30);
    }
  }

  protected think(): void {
    // Override in subclasses
  }

  protected expand(): void {
    this.baseExpand();
  }

  protected baseExpand(): void {
    const own = this.ownBuildings();
    const src = this.largest(own);
    if (!src || (src.n < src.capacity * 0.5 && !src.infected && this.sim.getEffectiveProduction(src) > 0)) return;
    if (src.n < 10 && src.n < src.capacity * 0.2 && this.sim.units.some((u) => u.owner === this.color)) return;

    const neutrals = this.voronoi(this.color);
    const budget = this.getFactionSums()[this.color] * 0.5;
    const tgt = this.scoreAndPickTarget(src, neutrals, budget) ?? this.scoreAndPickTarget(src, this.otherBuildings(), budget);
    if (!tgt) {
      this.setState('evaluate', 1);
      return;
    }
    this.safeSend(src, tgt, 0.5);
  }

  protected regenerate(): void {
    const own = this.ownBuildings();
    const full = this.fullBuildings(own, 0.6);
    if (full.length === 0 || this.sim.units.some((u) => u.owner === this.color)) return;
    const empty = this.emptyBuildings(own, 0.3);
    let upgradable = 0;
    for (let i = 0; i < full.length; i++) {
      const b = full[i];
      if (b.type === 'barracks' && this.sim.upgradeExists(b)) upgradable++;
      if (b.type === 'barracks' && this.sim.canUpgrade(b)) {
        this.safeUpgrade(b);
      } else if (i < empty.length) {
        const e = empty[i];
        if (b.n > e.n && !e.infected) {
          this.safeSend(b, e, 0.5);
        }
      }
    }
    if (upgradable === 0 && empty.length === 0 && full.length > 2) {
      this.setState('evaluate', 1);
    }
  }

  protected attack(): void {
    const full = this.fullBuildings(this.ownBuildings(), 0.8);
    const activeWaves = this.sim.units.filter((u) => u.owner === this.color).length;
    if (activeWaves >= full.length * 0.8) return;
    const src = this.largest(this.ownBuildings());
    if (!src) return;
    const tgt = this.weakest(this.otherBuildings());
    if (src && tgt) this.sim.sendTroops(src, tgt, 0.5);
  }

  protected rage(): void {
    const enemies = this.nonNeutralEnemies().filter((b) => b.type === 'barracks');
    for (const b of this.ownBuildings()) {
      if (b.n < this.sim.getEffectiveProduction(b) * 10 || b.n < 5) continue;
      const tgt = this.closestTo(enemies, b);
      if (tgt) this.safeSend(b, tgt, 0.9);
    }
  }

  protected expansionIsPossible(): boolean {
    return this.sim.buildings.some(
      (b) => b.owner === 'neutral' && (b.type === 'house' || b.type === 'barracks'),
    );
  }

  protected hasType(list: BuildingEntity[], type: BuildingType): boolean {
    return list.some((b) => b.type === type);
  }

  protected isThreatened(src: BuildingEntity): boolean {
    const largestOwn = this.largest(this.ownBuildings());
    const radius = !largestOwn || largestOwn === src ? 100 : dist2D(largestOwn.x, largestOwn.y, src.x, src.y);
    const within = this.nonNeutralEnemies().filter(
      (b) => b !== src && dist2D(src.x, src.y, b.x, b.y) < Math.trunc(radius * 1.5),
    );
    return this.largerThan(within, src.n * 0.5).length > 0;
  }
}

class EasyBot extends BaseBot {
  private readyLabTimer = 0;

  protected override evaluate(): void {
    this.setState('think', 10);
  }

  protected override think(): void {
    const own = this.ownBuildings();
    if (own.length === 0) return;
    if (this.rng() < 0.8) return;
    if (this.sim.units.some((u) => u.owner === this.color)) return;

    const producers = own.filter((b) => b.type === 'barracks' || b.type === 'house');
    const src = this.largest(producers);
    if (!src) return;

    if (this.rng() < 0.2) {
      if (src.type === 'house') this.sim.transformBuilding(src, 'barracks');
      else this.sim.upgradeBuilding(src);
      return;
    }

    const lab = this.largest(own.filter((b) => b.type === 'lab'));
    if (lab) {
      if (lab.labState === 'idle') {
        const ws: WeaponType[] = ['freeze', 'infect', 'capture'];
        this.sim.startLabWeapon(lab, ws[Math.floor(this.rng() * ws.length)]);
      } else if (lab.labState === 'loaded') {
        if (this.readyLabTimer === 0) this.readyLabTimer = this.sim.elapsedTime;
        if (this.sim.elapsedTime - this.readyLabTimer > 30) {
          const neutrals = this.sim.buildings.filter((b) => b.owner === 'neutral');
          const tgt = this.largest(neutrals) ?? this.smallest(this.nonNeutralEnemies());
          if (tgt) this.sim.sendTroops(lab, tgt, 1);
          this.readyLabTimer = 0;
        }
      }
      this.reinforceList(this.fullBuildings(this.byType(own, 'barracks'), 0.5), [lab], 0.8);
    }

    const tgt = this.scoreAndPickTarget(src, this.otherBuildings(), src.n);
    if (tgt) this.safeSend(src, tgt, 0.5);
  }
}

class ExpandBot extends BaseBot {
  private noGrowthCount = 0;
  private prevBuildingCount = 0;

  protected override evaluate(): void {
    if (this.noGrowthCount >= 5) {
      this.setState('regenerate', 15);
    } else {
      this.setState('think', 10);
    }
  }

  protected override think(): void {
    const count = this.ownBuildings().length;
    if (count > this.prevBuildingCount) {
      this.prevBuildingCount = count;
      this.noGrowthCount = 0;
    } else {
      this.noGrowthCount++;
    }
    if (this.rng() < 0.3) {
      this.tryUpgradeList(this.ownBuildings(), 'barracks');
    } else {
      this.baseExpand();
    }
  }

  protected override regenerate(): void {
    this.noGrowthCount = 0;
    this.tryUpgradeList(this.ownBuildings(), 'barracks');
  }
}

class DefenseBot extends BaseBot {
  private focusEnemy: FactionColor = 'neutral';
  private revengeTargets: BuildingEntity[] = [];
  private prevOwn: BuildingEntity[] = [];

  private focusOn(color: FactionColor): void {
    if (this.focusEnemy === 'neutral' || this.getFactionSums()[color] > this.getFactionSums()[this.focusEnemy]) {
      this.focusEnemy = color;
    }
  }

  private addTarget(b: BuildingEntity): void {
    if (!this.revengeTargets.includes(b)) this.revengeTargets.push(b);
  }

  protected override evaluate(): void {
    this.homeTerritory();
    const own = this.ownBuildings();
    const territoryHouse = this.homeTerritory().some((b) => b.owner !== this.color && b.type === 'house');
    if ((this.byType(own, 'barracks').length < 3 && this.ownProduction() < 3) || territoryHouse) {
      this.setState('expand', 5);
    } else {
      this.setState('think', 10);
    }
  }

  protected override expand(): void {
    const own = this.ownBuildings();
    const src = this.largest(own);
    if (!src || (src.n < src.capacity * 0.5 && this.sim.getEffectiveProduction(src) > 0 && !src.infected)) {
      return;
    }
    this.tryUpgradeList(own, 'barracks', 0.8, false);
    if (this.byType(own, 'barracks').length >= 3) {
      this.baseExpand();
      return;
    }
    const avg = this.getFactionSums()[this.color] / Math.max(1, own.length);
    const territory = this.homeTerritory();
    const territoryBarracks = this.byType(territory, 'barracks');
    let tgt = this.scoreAndPickTarget(src, territoryBarracks, avg);
    if (!tgt) {
      const need = 3 - territoryBarracks.length;
      const houses = this.byType(territory, 'house');
      const peripheral = need <= 0 ? [] : houses.length <= need ? houses : houses.slice(-need);
      tgt = this.scoreAndPickTarget(src, peripheral, avg);
      if (!tgt) {
        this.tryUpgradeList(own, 'barracks', 0.6);
      }
    }
    if (!tgt && !this.sim.units.some((u) => u.owner === this.color)) {
      this.setState('think', 10);
    } else {
      this.safeSend(src, tgt, 0.5);
    }
  }

  protected override think(): void {
    const own = this.ownBuildings();
    const prod = this.ownProduction();
    const sum = this.getFactionSums()[this.color];
    const avg = Math.trunc(sum / Math.max(1, own.length));
    const needReinforce: BuildingEntity[] = [];
    const attackers: BuildingEntity[] = [];

    for (const b of own) {
      if (b.infected && b.n > 0) {
        attackers.push(b);
        continue;
      }
      if (b.type === 'house') {
        if (this.sim.getUpgradeCost('fort', 0) <= b.n) {
          this.sim.transformBuilding(b, 'fort');
        }
        needReinforce.push(b);
      } else if (b.type === 'barracks') {
        if ((prod < 3 || b.n >= b.capacity * 0.8 || sum > 100) && this.sim.upgradeExists(b)) {
          if (this.sim.getUpgradeCost('barracks', b.level + 1) < b.n) {
            this.safeUpgrade(b);
          }
        } else if (b.n > 10) {
          attackers.push(b);
        }
      } else if (b.type === 'lab') {
        if (b.n > 10) attackers.push(b);
      } else if (b.type === 'fort') {
        if (this.sim.upgradeExists(b) && prod > 3) {
          if (this.sim.getUpgradeCost('fort', b.level + 1) < b.n - 3) {
            this.safeUpgrade(b);
          }
        }
        if (b.n < avg && !b.infected) needReinforce.push(b);
      }
    }

    if (attackers.length > 0) {
      this.reinforceList(attackers, needReinforce, this.revengeTargets.length === 0 ? 1 : 0.3);
    }
    while (attackers.length > 0 && this.safeUpgrade(attackers[attackers.length - 1])) {
      attackers.pop();
    }

    if (own.length < this.prevOwn.length) {
      for (const b of this.prevOwn) {
        if (b.owner !== this.color && (b.type === 'fort' || b.type === 'barracks')) {
          this.focusOn(b.owner);
          this.addTarget(b);
        }
      }
    }
    this.prevOwn = own;

    if (this.revengeTargets.length > 0) {
      for (let i = 0; i < this.revengeTargets.length; i++) {
        const b = this.revengeTargets[i];
        if (b.owner === this.color) {
          this.revengeTargets.splice(i, 1);
          i--;
        } else if (this.focusEnemy === 'neutral') {
          this.focusOn(b.owner);
        }
      }
    }

    const aliveColors = new Set<FactionColor>();
    for (const b of this.sim.buildings) if (b.owner !== 'neutral') aliveColors.add(b.owner);
    for (const u of this.sim.units) if (u.owner !== 'neutral' && u.n > 0) aliveColors.add(u.owner);
    const exactlyTwoAlive = aliveColors.size === 2;

    if (!this.isFallingBehind(0.7) || exactlyTwoAlive) {
      for (const lab of this.byType(this.nonNeutralEnemies(), 'lab')) {
        if (lab.labState !== 'idle') {
          this.addTarget(lab);
          if (exactlyTwoAlive) this.focusOn(lab.owner);
        }
      }
    }

    this.pressureWave(attackers);
  }

  private pressureWave(attackers: BuildingEntity[]): void {
    if (attackers.length === 0) return;
    const largestAttacker = this.largest(attackers);
    if (!largestAttacker) return;
    for (const b of this.homeTerritory()) {
      if (b.owner !== this.color) this.addTarget(b);
    }
    if (this.revengeTargets.length === 0 || this.focusEnemy === 'neutral') {
      let focusBuildings = this.sim.buildings.filter((b) => b.owner === this.focusEnemy);
      if (this.focusEnemy !== 'neutral' && this.hasType(focusBuildings, 'barracks')) {
        focusBuildings = this.byType(focusBuildings, 'barracks');
      }
      if (focusBuildings.length === 0) {
        this.focusEnemy = 'neutral';
        return;
      }
      const closest = this.closestTo(focusBuildings, largestAttacker);
      if (closest) this.addTarget(closest);
    }
    this.coordinateWave(attackers, this.revengeTargets, 20, 150);
  }
}

class LabBot extends BaseBot {
  private needExpandFallback = false;

  protected override evaluate(): void {
    const own = this.ownBuildings();
    let prod = this.ownProduction();
    const sum = this.getFactionSums()[this.color];
    const hasAnyLab = own.some((b) => b.type === 'lab');
    const hasHealthyLab = own.some((b) => b.type === 'lab' && !b.infected);
    const infectedOnlyLab = hasAnyLab && !hasHealthyLab;
    let hasLab = hasAnyLab;
    if (infectedOnlyLab) {
      prod -= 1;
      hasLab = true;
    }
    const needed = this.sim.getWeaponSpec('capture').cost + this.sim.getUpgradeCost('lab', 2);

    if (this.needExpandFallback) {
      this.needExpandFallback = false;
      this.setState('baseExpand', 5);
      return;
    }
    if (hasLab && (sum >= needed || prod >= 3)) {
      if (sum >= needed) {
        this.setState('think', 15);
      } else {
        this.setState('regenerate', 10);
      }
    } else if (this.expansionIsPossible() || own.some((b) => b.type === 'house') || this.byType(own, 'barracks').length >= 2) {
      this.setState('expand', 10);
    } else if (prod >= 3 && sum < 40) {
      this.setState('regenerate', 5);
    } else if (infectedOnlyLab || this.isFallingBehind()) {
      this.setState('rage', 10);
    } else {
      this.setState('attack', 10);
    }
  }

  protected override think(): void {
    const own = this.ownBuildings();
    const labs = this.byType(own, 'lab');
    if (labs.length === 0) {
      this.setState('evaluate', 1);
      return;
    }
    this.needExpandFallback = false;
    let infectedLabs = 0;
    for (const lab of labs) {
      this.needExpandFallback = !this.operateLab(lab) || this.needExpandFallback;
      if (lab.infected) infectedLabs++;
    }
    let feeders = this.fullBuildings(this.byTypes(own, ['barracks', 'fort']), 0.6);
    const needed = this.sim.getWeaponSpec('capture').cost + this.sim.getUpgradeCost('lab', 2);
    if (feeders.length === 0 && this.ownProduction() < 3 && this.getFactionSums()[this.color] >= needed) {
      feeders = this.largerThan(own, 20);
    }
    if (!this.needExpandFallback) {
      if (!this.isFallingBehind(0.9) && labs.length > 1) {
        const targets = infectedLabs !== 0 && infectedLabs < labs.length ? this.excludeInfected(labs) : labs;
        this.reinforceList(feeders, targets, 1);
      } else {
        const largestLab = this.largest(labs);
        if (largestLab) this.reinforceSingle(feeders, largestLab, 1);
      }
    }
    this.tryUpgradeList(own, 'barracks', 0.7);
    if ((feeders.length > 0 && this.fullBuildings(feeders, 0.7).length > 0) || this.needExpandFallback) {
      this.attack();
    }
  }

  protected override expand(): void {
    const own = this.ownBuildings();
    this.tryUpgradeList(own, 'barracks', 0.8, false);
    if (this.ownProduction() < 3) {
      const pool = this.byTypes(own, ['barracks', 'house']);
      const halfFull: BuildingEntity[] = [];
      const low: BuildingEntity[] = [];
      for (const b of pool) {
        if (this.sim.canTransformNow(b)) {
          if (b.type === 'barracks') {
            this.sim.upgradeBuilding(b);
          } else if (this.byType(own, 'barracks').length < 2 || own.some((x) => x.type === 'lab')) {
            this.sim.transformBuilding(b, 'barracks');
          }
        } else if (b.n >= b.capacity * 0.5) {
          halfFull.push(b);
        } else {
          low.push(b);
        }
      }
      this.reinforceList(halfFull, low, 0.5);
      if (low.length === 0 || halfFull.length === 0) {
        this.baseExpand();
      }
      return;
    }
    const healthyLabs = this.excludeInfected(this.byType(own, 'lab'));
    if (healthyLabs.length > 0) return;
    const healthyHouses = this.excludeInfected(this.byType(own, 'house'));
    if (healthyHouses.length === 0) {
      const targets = this.byTypes(this.sim.buildings, ['house', 'lab']);
      if (targets.length > 0) {
        this.coordinateWave(this.fullBuildings(own, 0.5), targets, 40, 100);
      } else {
        this.baseExpand();
      }
      return;
    }
    const feeder = this.strongest(this.byType(own, 'barracks'));
    if (!feeder) return;
    const bestHouse = this.closestTo(healthyHouses, feeder);
    if (!bestHouse) return;
    if (this.sim.getUpgradeCost('lab', 0) <= bestHouse.n) {
      this.sim.transformBuilding(bestHouse, 'lab');
    } else {
      this.reinforceSingle(this.fullBuildings(own, 0.5), bestHouse, 1.5);
    }
  }
}

class SmartBot extends BaseBot {
  protected override evaluate(): void {
    this.homeTerritory();
    this.setState(this.expansionIsPossible() ? 'expand' : 'think', 10);
  }

  protected override expansionIsPossible(): boolean {
    const own = this.ownBuildings();
    const avg = this.getFactionSums()[this.color] / Math.max(1, own.length);
    const src = this.largest(own);
    const pick = src ? this.scoreAndPickTarget(src, this.homeTerritory(), avg) : null;
    return pick !== null || this.hasType(own, 'house');
  }

  private pickExpandSource(list: BuildingEntity[]): BuildingEntity | null {
    const src = this.largest(list);
    if (!src || (src.n < src.capacity * 0.5 && this.sim.getEffectiveProduction(src) > 0 && !src.infected)) {
      return null;
    }
    return src;
  }

  private desiredBuildType(): 'barracks' | 'fort' | 'lab' {
    const own = this.ownBuildings();
    if (this.byType(own, 'barracks').length < 3 && this.ownProduction() < 3) return 'barracks';
    if (!this.hasType(own, 'lab')) return 'lab';
    if (!this.hasType(own, 'fort')) return 'fort';
    return 'barracks';
  }

  protected override expand(): void {
    const own = this.ownBuildings();
    this.tryUpgradeList(own, 'barracks', 0.5, false);
    const src =
      this.pickExpandSource(this.byType(own, 'barracks')) ??
      this.pickExpandSource(this.byTypes(own, ['barracks', 'fort', 'lab']));
    if (!src) return;
    const prod = this.sim.getEffectiveProduction(src);
    if (prod > 0 && prod < 0.5) return;
    const desired = this.desiredBuildType();
    const avg = this.getFactionSums()[this.color] / Math.max(1, own.length);
    const territory = this.homeTerritory();
    const tgt =
      this.scoreAndPickTarget(src, this.byTypes(territory, [desired, 'house']), avg) ??
      this.scoreAndPickTarget(src, territory, avg);
    if (tgt) {
      this.safeSend(src, tgt, this.isThreatened(src) ? 0.4 : 0.9);
    } else if (!this.hasType(own, 'house')) {
      this.setState('evaluate', 1);
    }
    this.tryUpgradeList(own, desired, 0.8);
  }

  protected override think(): void {
    const own = this.ownBuildings();
    const full = this.fullBuildings(own, 0.6);
    for (const lab of this.byType(own, 'lab')) {
      this.operateLab(lab);
    }
    if (full.length === 0) {
      this.setState('regenerate', 5);
      return;
    }
    this.tryUpgradeList(full, 'barracks', 0.5);
    this.reinforceList(full, this.byType(own, 'lab'), 0.9);
    this.reinforceList(full, this.byType(own, 'fort'), 0.3);
    const avg = this.getFactionSums()[this.color] / Math.max(1, own.length);
    const first = full[0];
    const tgt = first ? this.scoreAndPickTarget(first, this.otherBuildings(), avg) : null;
    let src = full.pop();
    while (src) {
      if (tgt) this.safeSend(src, tgt, this.isThreatened(src) ? 0.4 : 0.9);
      src = full.pop();
    }
  }
}

class BossBot extends BaseBot {
  private bossId: string | null = null;
  private roared = false;
  private roarCounter = 15;

  protected override evaluate(): void {
    if (!this.bossId) {
      const b = this.sim.buildings.find((x) => x.type === 'boss');
      this.bossId = b ? b.id : null;
    }
    const boss = this.bossId ? this.sim.buildingMap.get(this.bossId) : null;
    if (boss && boss.owner === this.color) {
      this.setState('think', 15);
    } else {
      this.setState('rage', 10);
    }
  }

  protected override think(): void {
    const boss = this.bossId ? this.sim.buildingMap.get(this.bossId) : null;
    if (!boss || boss.owner !== this.color) {
      this.setState('rage', 10);
      return;
    }
    if (!this.roared) {
      this.roared = true;
      this.sim.events.push({ type: 'boss_idle', x: boss.x, y: boss.y, owner: this.color, buildingId: boss.id });
      return;
    }

    const ownRaw = this.ownBuildings();
    const distBoss = new Map<string, number>();
    for (const a of ownRaw) distBoss.set(a.id, dist2D(a.x, a.y, boss.x, boss.y));
    const own = [...ownRaw].sort(
      (a, b) => Math.trunc(distBoss.get(a.id)! - distBoss.get(b.id)! + 0.5),
    );
    if (own.length === 1 && own[0].id === boss.id) {
      if (this.roarCounter > 15) {
        this.roarCounter = 0;
        this.sim.events.push({ type: 'boss_idle', x: boss.x, y: boss.y, owner: this.color, buildingId: boss.id });
      } else {
        this.roarCounter++;
      }
    }
    for (const l of this.byType(own, 'lab')) {
      this.operateLab(l);
    }
    for (const b of own) {
      if (b.id === boss.id || b.infected || b.n >= b.capacity) continue;
      const pred = this.predictedNetAfterEta(b);
      if (pred.color !== this.color || pred.n < b.capacity) {
        const need = Math.max(0, b.capacity - b.n);
        this.safeSend(boss, b, need / Math.max(1, boss.n));
      }
      if (boss.n < boss.capacity * 0.3) break;
    }
    if (boss.n > boss.capacity * 0.3) {
      this.setState('expand', 10);
    }
  }
}

class StoryBot extends BaseBot {
  constructor(sim: GameSimulation, color: FactionColor, rng: Rng = Math.random, voronoi?: VoronoiProvider) {
    super(sim, color, rng, voronoi);
    this.interval = 1;
    this.timer = 1;
  }

  protected override evaluate(): void {
    this.setState('think', 10);
  }

  protected override think(): void {
    const own = this.ownBuildings();
    if (own.length === 0) return;
    const firstEnemy = this.nonNeutralEnemies()[0] ?? null;
    if (firstEnemy) {
      for (const b of this.fullBuildings(this.byType(own, 'barracks'), 0.9)) {
        this.sim.sendTroops(b, firstEnemy, 1);
      }
    }
    for (const lab of this.byType(own, 'lab')) {
      if (lab.labState === 'idle') {
        this.sim.startLabWeapon(lab, this.sim.isWeaponAvailable(lab, 'capture') ? 'capture' : 'freeze');
      } else if (lab.labState === 'loaded') {
        const fort = this.closestTo(this.byType(this.nonNeutralEnemies(), 'fort'), lab);
        if (fort) this.sim.sendTroops(lab, fort, 1);
        break;
      }
    }
  }
}

const HYBRID_PARAMS = {
  // ---- snipe (proven candidate-snipe defaults) ----
  startDelay: 1.3,
  tickInterval: 0.5,
  bossCountMax: 150,
  outgoingMin: 60,
  overshoot: 1.05,
  syncFactor: 1,
  keepAbs: 0,
  upgradeMode: 0,
  fallbackDeadline: 120,
  defenseBudgetFrac: 0.25,
  fortLossFactor: 0.4,
  earliestStrike: 0,
  minPool: 200,
  labBaitCap: 45,
  cadenceFactor: 1,
  etaScale: 1.1,
  desperateMargin: 0.3,
  desperateStrike: 1,
  earlyLabGrab: 0,
  includeFortSource: true,
  bossHoldTarget: 160,
  bossKeep: 60,
  fallbackOvershoot: 1.3,
  profileAdapt: true,
  // ---- classifier / handoff (this family) ----
  classifyAt: 12,
  reclassifyAt: 30,
  whiffDelay: 25,
  earlyStrike: 1,
  earlyHoard: 1,
  burstMinSize: 40,
  dribbleMinCount: 2,
  dribbleMaxMean: 42,
  hoardBossN: 145,
  hoardMaxOut: 2,
  hoardSlope: 2.0,
  hoardInTotal: 55,
  hoardInBossN: 75,
  hoardQuietFortMax: 25,
  hoardQuietLabMax: 25,
  earlyInMax: 30,
  earlyBossNMax: 115,
  hoardSlopeBossN: 80,
  marginBurst: 1.05,
  marginDribble: 1.0,
  marginUnknown: 1.05,
  foldShared: 1,
  stallSwitchAt: 150,
  swarm: {},  desperateUntilS: 10,

};

const HYBRID_SWARM_PARAMS = {
  tick: 0.129,
  startDelay: 1.3,
  reserveAbs: 7.276,
  reserveFrac: 0.028,
  overshootLab: 1.104,
  overshootFort: 1.087,
  overshootBoss: 1.032,
  overshootBarracks: 1.007,
  overshootAbs: 4.382,
  fortAttrScale: 1.09,
  wNeed: 0.881,
  wEta: 2.014,
  wSpread: 0.888,
  simultWindow: 0.994,
  simultBonus: 21.793,
  labBase: 86.597,
  labPerLevel: 12.491,
  labChargingBonus: 27.293,
  labLoadedBonus: 69.934,
  labFedBonus: 17.073,
  bossBase: 82.356,
  fortBase: 46.287,
  fortPerLevel: 8.23,
  barracksBase: 46.641,
  counterBonus: 8.231,
  spentWindow: 2.701,
  pokeRatio: 0.919,
  pokeFraction: 0.724,
  pokeMinSend: 8.443,
  bossPokePenalty: 46.104,
  pokeRegenPenalty: 11.353,
  pokeMinScore: -26.641,
  assemblyMaxWait: 4,
  garrisonFrac: 0.056,
  upgradeFrac: 0.949,
  upgradeReserve: 4.645,
  defenseMargin: 4.769,
  defenseReserveAbs: 2.545,
  alignMaxDelay: 0.502,
  useLabs: 1,
  stageEnabled: 0.855,
  stageFrac: 0.9,
  stageLabCap: 150,
  stageStagingCount: 4,
  baitN: 35.845,
  stagePrimaryCap: 476.39,
  tieNoise: 0.3,
  minScore: -10000,
  debug: 0,
};

const FORT_RANGE = 159;
const LAUNCH_S = 0.9;
const LAUNCH_TIME = 0.9;
const LAUNCH_SPEED = 22 / 0.9;

interface SwarmPacket {
  owner: FactionColor;
  eta: number;
  n: number;
  attrOther?: number;
  attrTgt?: number;
  srcId?: string;
  existing?: boolean;
  scheduled?: boolean;
  snipePending?: boolean;
}
interface SwarmState {
  owner: FactionColor;
  n: number;
  t: number;
  infected: boolean;
  frozen: boolean;
}
interface SwarmFlip {
  eta: number;
  from: FactionColor;
  to: FactionColor;
  nAfter: number;
  adj: number;
}
interface SwarmSimResult {
  owner: FactionColor;
  n: number;
  flips: SwarmFlip[];
  state: SwarmState;
}
interface SwarmPlan {
  target: BuildingEntity;
  already?: boolean;
  feasible?: boolean;
  planned: Array<{ src: BuildingEntity; amount: number; eta: number }>;
  troopsSent: number;
  needFull: number;
  flipEta: number;
  spread: number;
  value: number;
  score?: number;
  endN?: number;
  endOwner?: FactionColor;
}
interface HybridSignals {
  t: number; nOut: number; maxOut: number; meanOut: number; totalOut: number;
  bossN: number; bossN0: number; slope: number;
  inCnt: number; inTot: number; inMax: number;
  fortOutTotal: number; fortOutCount: number; labFeedTotal: number; labNMax: number;
  bossOwner: FactionColor | null;
}
function hybridChordLength(x1: number, y1: number, x2: number, y2: number, cx: number, cy: number, r: number): number {
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 0) return 0;
  const fx = x1 - cx, fy = y1 - cy;
  const a = len2;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - r * r;
  const disc = b * b - 4 * a * c;
  if (disc <= 0) return 0;
  const sq = Math.sqrt(disc);
  let t1 = (-b - sq) / (2 * a);
  let t2 = (-b + sq) / (2 * a);
  t1 = Math.max(0, Math.min(1, t1));
  t2 = Math.max(0, Math.min(1, t2));
  if (t2 <= t1) return 0;
  return (t2 - t1) * Math.sqrt(len2);
}

class HybridBot extends BaseBot {
  private readonly P = { ...HYBRID_PARAMS };
  private readonly p = { ...HYBRID_SWARM_PARAMS };
  private snipeTimer = 0;
  private swarmTimer = 0;
  private observeTimer = 0;
  private swarmInterval: number;
  private tickCount = 0;
  private pending: Array<{ srcId: string; targetId: string; at: number; amount?: number; travelEta?: number }> = [];
  private schedule: Array<{ sendAt: number; srcId: string; tgtId: string; amount: number }> = [];
  private _reserved = new Map<string, number>();
  private _scheduledAmt = new Map<string, number>();
  private seenEnemyUnits = new Set<number>();
  private bossSends: Array<{ t: number; n: number; frac: number }> = [];
  private inflowEvents: Array<{ t: number; n: number }> = [];
  private lastStrikeAt = -99;
  private lastFallbackAt = -99;
  private everHeldBoss = false;
  private fallbackEntered = false;
  private windowWasOpen = false;
  private lastDefenseAt = new Map<string, number>();
  private labGrabAt = new Map<string, number>();
  private lastLabFeedAt = new Map<string, number>();
  private profile = 'unknown';
  private bossId: string | null = null;
  private spentUntil = new Map<string, number>();
  private prevN = new Map<string, number>();
  private prevOwner = new Map<string, FactionColor>();
  private debugLog: Array<Record<string, unknown>> = [];
  private _assemblySince = -1;
  private _assemblyTargetId: string | null = null;
  private _assemblyCooldownUntil = -1;
  private _chordCache = new Map<number, number>();
  private readonly buildingIndex = new Map<string, number>();
  private readonly buildingCount: number;
  private _swarmPktCache: Map<string, SwarmPacket[]> | null = null;
  private _baitId: string | null = null;
  private engine: 'observe' | 'snipe' | 'swarm' = 'observe';
  private commitAt: number | null = null;
  private reclassified = false;
  private handoffs: Array<{ t: number; from: string; to: string; profile: string; reason: string }> = [];
  private snipeTicks = 0;
  private swarmTicks = 0;
  private observeTicks = 0;
  private lastEarlyAt = -99;
  private classify12Done = false;
  private _strikeMarginOverride: number | null = null;
  private _requireCertified = false;
  private bossSamples: Array<{ t: number; n: number; owner: FactionColor }> = [];
  private fortOutTotal = 0;
  private fortOutCount = 0;
  private labFeedTotal = 0;
  private labNMax = 0;
  private diagnostics: Record<string, any> = {
    windowsSeen: 0, windowsUsed: 0, strikesLaunched: 0, fallbackAt: null,
    upgrades: 0, defenseSends: 0, labGrabs: 0, bossOutEvents: 0,
    strikesSentTroops: 0, firstStrikeAt: null,
    engine: 'observe', profile: 'unknown', classifyProfile: null, classifyAt: null, classifyAt12: null, signalsAt12: null,
    commitAt: null, commitReason: null, handoffs: 0, reclassified: false,
    signalsAtClassify: null, signalsFinal: null,
  };

  constructor(sim: GameSimulation, color: FactionColor, rng: Rng = Math.random, voronoi?: VoronoiProvider) {
    super(sim, color, rng, voronoi);
    this.swarmInterval = this.p.tick * (0.85 + 0.3 * this.rng());
    this.buildingCount = sim.buildings.length;
    for (let i = 0; i < sim.buildings.length; i++) {
      this.buildingIndex.set(sim.buildings[i].id, i);
    }
  }

  private enemyBuildings() { return this.sim.buildings.filter((b) => b.owner !== this.color && b.owner !== 'neutral'); }

  private swarmScheduledAmtFor(srcId: string): number {
    let s = 0;
    for (const e of this.schedule) if (e.srcId === srcId) s += e.amount;
    return s;
  }

  pendingAmount(srcId: string): number {
    let s = 0;
    for (const p of this.pending) if (p.srcId === srcId) s += p.amount ?? 0;
    return s;
  }

  private sampleBoss() {
    const boss = this.boss(); if (!boss) return;
    this.bossSamples.push({ t: this.sim.elapsedTime, n: boss.n, owner: boss.owner });
    if (this.bossSamples.length > 600) this.bossSamples.shift();
  }

  private signals(now: number): HybridSignals {
    const sends = this.bossSends.filter((s) => s.t <= now);
    const sizes = sends.map((s) => s.n);
    const boss = this.boss();
    const bossN = boss ? boss.n : 0;
    const s0 = this.bossSamples.find((s) => s.t >= 0.8) || this.bossSamples[0] || { t: 0, n: bossN };
    const slope = (bossN - s0.n) / Math.max(1, now - s0.t);
    const inflow = this.inflowEvents.filter((s) => s.t <= now);
    const inTot = inflow.reduce((a, s) => a + s.n, 0);
    return {
      t: Math.round(now * 10) / 10,
      nOut: sends.length,
      maxOut: sizes.length ? Math.max(...sizes) : 0,
      meanOut: sizes.length ? Math.round((sizes.reduce((a, x) => a + x, 0) / sizes.length) * 10) / 10 : 0,
      totalOut: sizes.reduce((a, x) => a + x, 0),
      bossN, bossN0: s0.n, slope: Math.round(slope * 100) / 100,
      inCnt: inflow.length, inTot, inMax: inflow.length ? Math.max(...inflow.map((s) => s.n)) : 0,
      fortOutTotal: this.fortOutTotal, fortOutCount: this.fortOutCount,
      labFeedTotal: this.labFeedTotal, labNMax: this.labNMax,
      bossOwner: boss ? boss.owner : null,
    };
  }

  private classifyProfile(now: number): string {
    const P = this.P;
    const sg = this.signals(now);
    const quiet = sg.fortOutTotal <= P.hoardQuietFortMax && sg.labFeedTotal <= P.hoardQuietLabMax;
    const hoarded =
      (sg.bossN >= P.hoardBossN && sg.nOut <= P.hoardMaxOut && quiet) ||
      (sg.inTot >= P.hoardInTotal && sg.bossN >= P.hoardInBossN) ||
      (sg.slope >= P.hoardSlope && sg.nOut <= P.hoardMaxOut && sg.bossN >= P.hoardSlopeBossN && quiet);
    if (hoarded) return 'hoarded';
    if (sg.maxOut >= P.burstMinSize) return 'burst';
    if (sg.nOut >= P.dribbleMinCount && sg.meanOut <= P.dribbleMaxMean) return 'dribble';
    return 'unknown';
  }

  private marginFor(profile: string): number {
    if (profile === 'burst') return this.P.marginBurst;
    if (profile === 'dribble') return this.P.marginDribble;
    return this.P.marginUnknown;
  }

  private commitEngine(engine: 'snipe' | 'swarm', profile: string, reason: string, now: number) {
    const from = this.engine;
    this.engine = engine;
    if (this.commitAt === null) this.commitAt = now;
    this.profile = profile;
    this._strikeMarginOverride = engine === 'snipe' ? this.marginFor(profile) : null;
    this.handoffs.push({ t: Math.round(now * 10) / 10, from, to: engine, profile, reason });
    this.diagnostics.engine = engine;
    this.diagnostics.profile = profile;
    this.diagnostics.commitAt = Math.round((this.commitAt ?? now) * 10) / 10;
    this.diagnostics.commitReason = reason;
    this.diagnostics.handoffs = this.handoffs.length;
    if (engine === 'swarm') this.swarmTimer = 1e9; // fire swarm immediately next update
  }

  private maybeEarlyHoard(now: number) {
    const P = this.P;
    if (!P.earlyHoard || this.engine !== 'observe') return;
    const sg = this.signals(now);
    if (sg.inTot >= P.hoardInTotal && sg.bossN >= P.hoardInBossN) {
        this.diagnostics.classifyProfile = 'hoarded';
      this.diagnostics.classifyAt = Math.round(now * 10) / 10;
      this.diagnostics.signalsAtClassify = sg;
      this.commitEngine('swarm', 'hoarded', 'early-hoard-inflow', now);
    }
  }

  private maybeEarlyStrike(now: number) {
    const P = this.P;
    if (!P.earlyStrike || this.engine !== 'observe') return;
    if (now - this.lastEarlyAt < 0.5) return;
    this.lastEarlyAt = now;
    const boss = this.boss();
    if (!boss || boss.owner === this.color) return;
    const sg = this.signals(now);
    const hoardEvidence = sg.inTot >= P.earlyInMax || sg.bossN >= P.earlyBossNMax ||
      (sg.slope >= P.hoardSlope && sg.bossN >= P.hoardSlopeBossN);
    if (hoardEvidence) return;
    const prov = this.classifyProfile(now);
    if (prov === 'hoarded') return;
    let branch = prov === 'burst' || prov === 'dribble' ? prov : 'unknown';
    // parent-snipe dribble refinement (same conditions as candidate-snipe decide):
    // many small boss outflows by 12s with low boss.n => dribble strike tuning
    if (this.P.profileAdapt && branch === 'unknown' && this.diagnostics.bossOutEvents >= 3 && boss.n <= 45 && now <= 12) {
      branch = 'dribble';
      this.profile = 'dribble';
    }
    this._strikeMarginOverride = this.marginFor(branch);
    const ok = this.snipeTryStrike(boss);
    if (ok) {
        this.diagnostics.classifyProfile = branch;
      this.diagnostics.classifyAt = Math.round(now * 10) / 10;
      this.diagnostics.signalsAtClassify = sg;
      this.commitEngine('snipe', branch, 'early-fold-' + branch, now);
    } else {
      this._strikeMarginOverride = null;
    }
  }

  private commitAtClassification(now: number) {
    const prof = this.classifyProfile(now);
    const sg = this.signals(now);
    this.diagnostics.classifyProfile = prof;
    this.diagnostics.classifyAt = Math.round(now * 10) / 10;
    this.diagnostics.signalsAtClassify = sg;
    const boss = this.boss();
    if (prof === 'burst' || prof === 'dribble') {
      this.commitEngine('snipe', prof, 'classify-' + prof, now);
    } else if (prof === 'hoarded') {
      this.commitEngine('swarm', prof, 'classify-hoarded', now);
    } else {
      this._strikeMarginOverride = this.P.marginUnknown;
      this._requireCertified = true;
      const ok = boss && boss.owner !== this.color ? this.snipeTryStrike(boss) : false;
      this._requireCertified = false;
      if (ok) this.commitEngine('snipe', 'unknown', 'unknown-fold-flip', now);
      else { this._strikeMarginOverride = null; this.commitEngine('swarm', 'unknown', 'unknown-noflip', now); }
    }
  }

  private maybeReclassify(now: number) {
    if (this.reclassified) return;
    const boss = this.boss();
    if (!boss) return;
    // stall switch (one-way, once): boss held for a long time but the snipe
    // grind has not converted (e.g. mode3 masswave lab churn) -> let the
    // swarm tempo engine finish from the dominant position.
    if (this.engine === 'snipe' && this.everHeldBoss && boss.owner === this.color &&
        this.P.stallSwitchAt > 0 && now >= this.P.stallSwitchAt) {
      this.reclassified = true;
      this.diagnostics.reclassified = true;
      this.commitEngine('swarm', this.profile, 'stall-switch-snipe-to-swarm', now);
      return;
    }
    // Whiff graft (ungated): first strike launched, boss never held, deadline passed -> swarm.
    if (this.engine === 'snipe' && !this.everHeldBoss && boss.owner !== this.color && this.diagnostics.firstStrikeAt !== null && now >= (this.diagnostics.firstStrikeAt as number) + 18) {
      this.reclassified = true;
      this.diagnostics.reclassified = true;
      this.commitEngine('swarm', this.profile, 'whiff-deadline-graft', now);
      return;
    }
    if (boss.owner === this.color || this.everHeldBoss) return;
    const whiffDue = this.engine === 'snipe' &&
      ((this.diagnostics.firstStrikeAt !== null && now - this.diagnostics.firstStrikeAt >= this.P.whiffDelay) ||
       (this.commitAt !== null && now - this.commitAt >= this.P.whiffDelay));
    const due = now >= this.P.reclassifyAt || whiffDue;
    if (!due) return;
    if (this.engine !== 'snipe') { this.reclassified = true; this.diagnostics.reclassified = false; return; }
    const prof = this.classifyProfile(now);
    if (prof === 'hoarded') {
      this.reclassified = true;
      this.diagnostics.reclassified = true;
      this.diagnostics.reclassifyProfile = prof;
      this.commitEngine('swarm', prof, 'reclassify-hoarded', now);
    } else if (now >= this.P.reclassifyAt) {
      this.reclassified = true;
      this.diagnostics.reclassifyCheckedAt = Math.round(now * 10) / 10;
      this.diagnostics.reclassifyProfile = prof;
    }
  }


  // ---- snipe engine methods (prefixed snipe*) ----
  private snipeProductionGain(b: BuildingEntity, secs: number, uncapped: any = false): number {
    if (b.infected) return 0;
    const prod = this.sim.getEffectiveProduction(b);
    return Math.trunc(Math.min(secs * prod, uncapped ? Number.MAX_VALUE : b.capacity - b.n));
  }

  private snipeProductionDelta(b: BuildingEntity, secs: number): number {
    if (b.owner === 'neutral') return 0;
    if (b.n < b.capacity && this.sim.getEffectiveProduction(b) > 0) return this.snipeProductionGain(b, secs);
    if (b.n > b.capacity) {
      const cap = b.infected ? 0 : b.capacity;
      return -Math.min(Math.trunc(1 * secs), b.n - cap); // DECAY_RATE=1
    }
    return 0;
  }

  private snipeEtaOfUnit(u: UnitEntity): number { return (u.distanceRemaining * 0.8) / Math.max(1, u.speed); }

  private snipePredictedNetAfterEta(b: BuildingEntity): { color: FactionColor; n: number; attackStart: number } {
    const incoming = this.sim.units
      .filter((u) => u.targetId === b.id && u.phase !== 'dead')
      .sort((a, c) => a.distanceRemaining - c.distanceRemaining);
    if (incoming.length === 0) return { color: b.owner, n: b.n, attackStart: 0 };
    let n = b.n; let owner = b.owner;
    for (const u of incoming) {
      n += this.snipeProductionDelta(b, this.snipeEtaOfUnit(u));
      if (owner === u.owner) n += u.n;
      else {
        const eff = Math.floor(u.n / this.sim.getEffectiveDefense(b));
        if (eff > n) owner = u.owner;
        n = Math.abs(n - eff);
      }
    }
    return { color: owner, n, attackStart: this.snipeEtaOfUnit(incoming[0]) };
  }


  private snipeSafeSourceStrength(src: BuildingEntity): number {
    const pred = this.snipePredictedNetAfterEta(src);
    if (pred.color !== this.color) return 0;
    return pred.n + this.snipeProductionGain(src, pred.attackStart, true);
  }

  // ---------- small utilities ----------

  private boss(): BuildingEntity | null {
    if (!this.bossId) { const b = this.sim.buildings.find((x) => x.type === 'boss'); this.bossId = b ? b.id : null; }
    return this.bossId ? (this.sim.buildingMap.get(this.bossId) ?? null) : null;
  }

  private snipeDist(a: BuildingEntity, b: BuildingEntity) { return this.sim.pathfinder.getDistance(a, b); }

  private snipeEta(src: BuildingEntity, tgt: BuildingEntity) { return (this.snipeDist(src, tgt) / Math.max(1, this.sim.getEffectiveSpeed(src)) + LAUNCH_S) * (this.P.etaScale ?? 1.1); }

  private snipeSegClosest(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy || 1;
    let t = ((px - ax) * dx + (py - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    return { d: Math.hypot(px - (ax + t * dx), py - (ay + t * dy)), t };
  }

  // Plan-level fort-fire losses. A fort engages whichever waves are in range;
  // clustered waves share its fire rate, so loss is computed from the UNION of
  // in-range intervals per fort (not per wave), then shared pro-rata by raw size.
  // items: [{src, delay, raw}] -> Map srcId -> estimated loss (troops).

  private enemyForts(): BuildingEntity[] {
    return this.sim.buildings.filter(
      (f) => f.type === 'fort' && f.owner !== this.color && f.owner !== 'neutral' && !f.frozen && f.firerate > 0,
    );
  }

  private snipeFortBaseWindow(
    f: BuildingEntity,
    src: BuildingEntity,
    target: BuildingEntity,
  ): { baseEnter: number; baseExit: number } | null {
    if (src.id === f.id) return null;
    const routeLen = this.snipeDist(src, target);
    const { d, t: tc } = this.snipeSegClosest(f.x, f.y, src.x, src.y, target.x, target.y);
    if (d >= FORT_RANGE) return null;
    const h = Math.sqrt(FORT_RANGE * FORT_RANGE - d * d);
    const center = tc * routeLen;
    const enter = Math.max(0, center - h);
    let exit = Math.min(routeLen, center + h);
    if (f.id === target.id) exit = routeLen; // target fort shoots the final approach
    const speed = Math.max(1, this.sim.getEffectiveSpeed(src));
    const timeAt = (s: number) => (s <= 22 ? s / 24.4 : LAUNCH_S + (s - 22) / speed);
    return { baseEnter: timeAt(enter), baseExit: timeAt(exit) };
  }

  private snipeUnionFortLosses(
    items: Array<{ src: BuildingEntity; delay: number; raw: number }>,
    target: BuildingEntity,
    forts: BuildingEntity[],
    candWindows?: Map<string, Array<{ baseEnter: number; baseExit: number } | null>>,
  ): Map<string, number> {
    const losses = new Map(items.map((i) => [i.src.id, 0]));
    for (let fi = 0; fi < forts.length; fi++) {
      const f = forts[fi];
      const intervals: Array<[number, number]> = [];
      const members: Array<{ src: BuildingEntity; delay: number; raw: number }> = [];
      for (const it of items) {
        if (it.src.id === f.id) continue;
        const win = candWindows ? candWindows.get(it.src.id)![fi] : this.snipeFortBaseWindow(f, it.src, target);
        if (!win) continue;
        intervals.push([it.delay + win.baseEnter, it.delay + win.baseExit]);
        members.push(it);
      }
      if (!intervals.length) continue;
      intervals.sort((a, b) => a[0] - b[0]);
      let union = 0, curS = intervals[0][0], curE = intervals[0][1];
      for (let i = 1; i < intervals.length; i++) {
        if (intervals[i][0] > curE) { union += curE - curS; curS = intervals[i][0]; curE = intervals[i][1]; }
        else curE = Math.max(curE, intervals[i][1]);
      }
      union += curE - curS;
      const totalLoss = union * f.firerate * 2 * this.P.fortLossFactor; // missile dmg 2
      const totRaw = members.reduce((s, m) => s + m.raw, 0) || 1;
      for (const m of members) losses.set(m.src.id, (losses.get(m.src.id) ?? 0) + (totalLoss * m.raw) / totRaw);
    }
    return losses;
  }

  private snipeHasPending(srcId: string) { return this.pending.some((p) => p.srcId === srcId) || this.schedule.some((s) => s.srcId === srcId); }

  private snipeSendAmount(src: BuildingEntity, tgt: BuildingEntity, amount: number): number {
    if (!src || !tgt || src.id === tgt.id || src.owner !== this.color) return 0;
    if (this.sim.isBusy(src)) return 0;
    if (src.type === 'lab' && src.labState !== 'idle') return 0;
    if (this.snipeHasPending(src.id) && tgt.id !== this.pending.find((p) => p.srcId === src.id)?.targetId) return 0;
    amount = Math.floor(Math.min(amount, src.n - this.swarmScheduledAmtFor(src.id)));
    if (amount <= 0) return 0;
    const sent = this.sim.sendTroops(src, tgt, amount / Math.max(1, src.n));
    return sent > 0 ? amount : 0;
  }

  // ---------- sequential fold prediction ----------
  // waves: [{eta, raw}] attacker arrivals (raw pre-fort-loss). Returns flip info.

  snipeFoldAttack(target: BuildingEntity, waves: Array<{ eta: number; raw: number; fortLoss?: number }>, opts: { cadence?: boolean } = {}): { flip: boolean; flipEta: number | null; survivors: number; margin: number; finalOwner: FactionColor; finalN: number } {
    const cadence = opts.cadence ?? false;
    const def = this.sim.getEffectiveDefense(target);
    const prod = target.infected ? 0 : this.sim.getEffectiveProduction(target);
    const events = [];
    for (const u of this.sim.units) {
      if (u.targetId !== target.id || u.phase === 'dead') continue;
      events.push({ eta: this.snipeEtaOfUnit(u) + 0.3, owner: u.owner, raw: u.n });
    }
    if (this.P.foldShared !== 0) { const nowT = this.sim.elapsedTime;
      for (const p of this.pending) { const srcB = this.sim.buildingMap.get(p.srcId); const tgtB = this.sim.buildingMap.get(p.targetId); if (!srcB || !tgtB || tgtB.id !== target.id) continue; events.push({ eta: Math.max(0, p.at - nowT) + (p.travelEta ?? this.snipeEta(srcB, tgtB)), owner: this.color, raw: p.amount ?? srcB.n }); }
      for (const s of this.schedule) { if (s.tgtId !== target.id) continue; const srcB = this.sim.buildingMap.get(s.srcId); if (!srcB) continue; events.push({ eta: Math.max(0, s.sendAt - nowT) + this.swarmEtaFromTo(srcB, target), owner: this.color, raw: s.amount }); }
    }
    for (const w of waves) events.push({ eta: w.eta, owner: this.color, raw: Math.max(0, w.raw - (w.fortLoss ?? 0)) });
    if (cadence && this.P.cadenceFactor > 0) {
      let horizon = 5;
      if (this.boss() === target) {
        for (const e of events) if (e.eta > horizon) horizon = e.eta;
      }
      const evs = this.snipeCadenceEvents(horizon);
      for (const e of evs) events.push({ eta: e.eta, owner: target.owner, raw: -(e.n * this.P.cadenceFactor), frac: e.frac });
    }
    events.sort((a, b) => a.eta - b.eta);
    let n = target.n, owner = target.owner, tPrev = 0;
    let flip = false, flipEta = null, survivors = 0, margin = 0;
    let atkEff = 0;
    let needEff = target.n; // defender health that must be absorbed to flip (count units)
    const applyProd = (dt: number) => {
      if (dt <= 0 || owner === 'neutral') return;
      const before = n;
      if (n < target.capacity) n = Math.min(target.capacity, n + prod * dt);
      else if (n > target.capacity) n = Math.max(target.capacity, n - dt * 1);
      if (!flip) needEff += n - before;
    };
    for (const e of events) {
      applyProd(e.eta - tPrev); tPrev = e.eta;
      if (e.raw < 0) { // predicted boss outflow (only meaningful pre-flip)
        if (!flip) { const before = n; n = Math.max(0, n + e.raw); needEff -= before - n; }
        continue;
      }
      if (owner === e.owner) { n += e.raw; if (!flip && e.owner === target.owner) needEff += e.raw; continue; }
      const eff = e.raw / def;
      if (e.owner === this.color) atkEff += eff;
      if (!flip && e.owner === this.color && eff > n) {
        flip = true; flipEta = e.eta; survivors = eff - n;
        margin = atkEff / Math.max(1, needEff);
        owner = e.owner; n = eff - n;
      } else if (e.owner === this.color) {
        n = Math.max(0, n - eff);
      } else {
        // hostile-to-current-owner third party: approximate as whittling current owner
        const prevN = n;
        n = Math.abs(prevN - eff);
        if (eff > prevN) owner = e.owner;
      }
    }
    if (!flip) margin = atkEff / Math.max(1, needEff); // continuous progress measure for desperate strikes
    return { flip, flipEta, survivors: Math.round(survivors), margin, finalOwner: owner, finalN: Math.round(n) };
  }
  // Observed enemy boss outflow cadence -> predicted future outflow events (relative eta).

  private snipeCadenceEvents(horizon: number): Array<{ eta: number; n: number; frac: number }> {
    const hist = this.bossSends;
    if (hist.length < 2) return [];
    const intervals = [];
    for (let i = 1; i < hist.length; i++) intervals.push(hist[i].t - hist[i - 1].t);
    const period = intervals.slice(-5).sort((a, b) => a - b)[Math.floor(intervals.length / 2)] || intervals[intervals.length - 1];
    if (!period || period <= 0.1) return [];
    const sizes = hist.slice(-5).map((h) => h.n).sort((a, b) => a - b);
    const size = sizes[Math.floor(sizes.length / 2)];
    const fracs = hist.slice(-5).map((h) => h.frac ?? 0.5).sort((a, b) => a - b);
    const frac = fracs[Math.floor(fracs.length / 2)];
    const now = this.sim.elapsedTime;
    const events = [];
    let t = hist[hist.length - 1].t + period;
    while (t - now <= horizon && events.length < 40) { events.push({ eta: t - now, n: size, frac }); t += period; }
    return events;
  }

  private snipeObserveBossSends() {
    const boss = this.boss(); if (!boss) return;
    for (const u of this.sim.units) {
      if (u.owner === this.color || u.phase === 'dead') continue;
      if (this.seenEnemyUnits.has(u.id)) continue;
      this.seenEnemyUnits.add(u.id);
      if (u.age > 2) continue;
      const t = this.sim.elapsedTime - u.age;
      if (u.sourceId === boss.id) {
        const fracEst = Math.max(0.1, Math.min(0.95, u.n / Math.max(1, u.n + boss.n)));
        const last = this.bossSends[this.bossSends.length - 1];
        if (last && t - last.t < 1.5) { last.n += u.n; last.frac = Math.max(last.frac ?? 0, fracEst); }
        else this.bossSends.push({ t, n: u.n, frac: fracEst });
        this.diagnostics.bossOutEvents++;
      } else {
        if (u.targetId === boss.id) {
          const lastI = this.inflowEvents[this.inflowEvents.length - 1];
          if (lastI && t - lastI.t < 1.5) lastI.n += u.n;
          else this.inflowEvents.push({ t, n: u.n });
        }
        const srcB = this.sim.buildingMap.get(u.sourceId);
        const tgtB = this.sim.buildingMap.get(u.targetId);
        if (srcB && srcB.type === 'fort') { this.fortOutCount++; this.fortOutTotal += u.n; }
        if (tgtB && tgtB.type === 'lab' && tgtB.owner !== this.color && tgtB.owner !== 'neutral') this.labFeedTotal += u.n;
      }
    }
    for (const b of this.sim.buildings) if (b.type === 'lab' && b.owner !== this.color && b.owner !== 'neutral' && b.n > this.labNMax) this.labNMax = b.n;
    if (this.seenEnemyUnits.size > 6000) this.seenEnemyUnits.clear();
    if (this.bossSends.length > 80) this.bossSends.splice(0, this.bossSends.length - 80);
    if (this.inflowEvents.length > 80) this.inflowEvents.splice(0, this.inflowEvents.length - 80);
  }

  // ---------- wave planning (generic) ----------

  snipeStrikeSources(target: BuildingEntity, opts: { keepAbs?: number; excludeIds?: Set<string> } = {}): Array<{ src: BuildingEntity; eta: number; raw: number; delay: number }> {
    const keepAbs = opts.keepAbs ?? this.P.keepAbs;
    const excludeIds = opts.excludeIds ?? new Set<string>();
    const out = [];
    for (const b of this.ownBuildings()) {
      if (b.id === target.id || excludeIds.has(b.id)) continue;
      if (this.sim.isBusy(b)) continue;
      if (this.snipeHasPending(b.id)) continue;
      if (b.type === 'lab' && b.labState !== 'idle') continue;
      if (b.type === 'lab' && this.profile === 'expandLike' && b.n >= 20) continue; // preserve lab weapon investment
      if (b.type === 'fort' && !this.P.includeFortSource) continue;
      if (!['barracks', 'fort', 'lab', 'boss'].includes(b.type)) continue;
      const keep = b.type === 'boss' ? Math.max(keepAbs, this.P.bossKeep ?? 60) : keepAbs;
      const sendable = b.n - (b.infected ? 0 : keep);
      if (sendable < 4) continue;
      out.push({ src: b, eta: this.snipeEta(b, target), raw: sendable, delay: 0 });
    }
    out.sort((a, b) => a.eta - b.eta);
    return out;
  }
  // Select waves (ETA order) + sync delays until fold predicts flip with margin.

  snipePlanAttack(target: BuildingEntity, opts: { marginNeeded: number; cadence?: boolean; sync?: number; maxDelay?: number; pool?: Array<{ src: BuildingEntity; eta: number; raw: number; delay: number }> | null }): { selected: Array<{ src: BuildingEntity; eta: number; raw: number; delay: number }>; etaMax: number; fold: ReturnType<HybridBot['snipeFoldAttack']>; losses: Map<string, number> } {
    const marginNeeded = opts.marginNeeded;
    const cadence = opts.cadence ?? false;
    const sync = opts.sync ?? this.P.syncFactor;
    const maxDelay = opts.maxDelay ?? 9;
    const pool = opts.pool ?? null;
    const cands = pool ?? this.snipeStrikeSources(target);
    const forts = cands.length > 0 ? this.enemyForts() : [];
    const candWindows = new Map<string, Array<{ baseEnter: number; baseExit: number } | null>>();
    if (forts.length > 0) {
      for (const c of cands) {
        candWindows.set(c.src.id, forts.map((f) => this.snipeFortBaseWindow(f, c.src, target)));
      }
    }
    const selected: Array<{ src: BuildingEntity; eta: number; raw: number; delay: number }> = [];
    let etaMax = 0;
    let fold = null;
    let losses = new Map<string, number>();
    const waves: Array<{ eta: number; raw: number; fortLoss: number }> = [];
    for (const c of cands) {
      selected.push(c);
      // Sync anchor excludes slow fort/boss sources so clustering targets barracks ETAs.
      if (c.src.type === 'barracks' || c.src.type === 'lab') etaMax = Math.max(etaMax, c.eta);
      else if (etaMax === 0) etaMax = Math.max(etaMax, c.eta);
      for (const s of selected) s.delay = Math.max(0, Math.min(maxDelay, sync * (etaMax - s.eta)));
      if (forts.length > 0) {
        losses = this.snipeUnionFortLosses(selected, target, forts, candWindows);
      }
      waves.length = 0;
      for (let i = 0; i < selected.length; i++) {
        const s = selected[i];
        waves.push({ eta: s.eta + s.delay, raw: s.raw, fortLoss: forts.length > 0 ? (losses.get(s.src.id) ?? 0) : 0 });
      }
      fold = this.snipeFoldAttack(target, waves, { cadence });
      if (fold.flip && fold.margin >= marginNeeded) break;
    }
    if (!fold) {
      fold = this.snipeFoldAttack(target, [], { cadence });
      return { selected, etaMax, fold, losses };
    }
    return { selected, etaMax, fold, losses };
  }

  private snipeLaunchPlan(plan: { selected: Array<{ src: BuildingEntity; eta: number; raw: number; delay: number }> }, target: BuildingEntity): number {
    const now = this.sim.elapsedTime;
    let sent = 0;
    for (const s of plan.selected) {
      const delay = s.delay ?? 0;
      if (delay <= 0.05) {
        sent += this.snipeSendAmount(s.src, target, s.raw);
      } else {
        this.pending.push({ srcId: s.src.id, targetId: target.id, at: now + delay, amount: s.raw, travelEta: s.eta });
        sent += s.raw; // committed (troops will leave at scheduled time; sources cannot be double-spent because sendable was computed now, production only adds)
      }
    }
    return sent;
  }

  private snipeExecutePending() {
    if (!this.pending.length) return;
    const now = this.sim.elapsedTime;
    const keep = [];
    for (const p of this.pending) {
      if (now < p.at) { keep.push(p); continue; }
      const src = this.sim.buildingMap.get(p.srcId);
      const tgt = this.sim.buildingMap.get(p.targetId);
      if (!src || !tgt || src.owner !== this.color || tgt.owner === this.color) continue;
      const amt = src.n - (src.infected ? 0 : this.P.keepAbs);
      if (amt >= 4) this.snipeSendAmount(src, tgt, amt);
    }
    this.pending = keep;
  }

  // ---------- windows ----------

  private snipeBossWindow(boss: BuildingEntity): { open: boolean; recentOut: number; totalOut: number; countOK: boolean; outOK: boolean; busyOK: boolean } {
    let recentOut = 0, totalOut = 0;
    for (const u of this.sim.units) {
      if (u.owner === this.color || u.sourceId !== boss.id || u.phase === 'dead') continue;
      totalOut += u.n;
      if (u.age < 3) recentOut += u.n;
    }
    const countGate = this.P.bossCountMax * (this.fallbackEntered ? 2 : 1);
    const countOK = boss.n <= countGate;
    const outOK = this.P.outgoingMin > 0 && recentOut >= this.P.outgoingMin;
    const busyOK = boss.busyTimer > 0 && boss.n <= countGate * 1.5;
    return { open: countOK || outOK || busyOK, recentOut, totalOut, countOK, outOK, busyOK };
  }

  private snipeTryStrike(boss: BuildingEntity): boolean {
    const P = this.P, now = this.sim.elapsedTime;
    if (now < P.earliestStrike) return false;
    if (now - this.lastStrikeAt < 3) return false;
    const win = this.snipeBossWindow(boss);
    if (win.open && !this.windowWasOpen) this.diagnostics.windowsSeen++;
    this.windowWasOpen = win.open;
    if (!win.open) return false;
    // already predicted to flip with en-route waves?
    const pred = this.snipePredictedNetAfterEta(boss);
    if (pred.color === this.color) return false;
    const dribble = P.profileAdapt && this.profile === 'dribble';
    const keepEff = dribble ? Math.max(P.keepAbs, 5) : P.keepAbs;
    const syncEff = dribble ? Math.min(P.syncFactor, 0.5) : P.syncFactor;
    const cands = this.snipeStrikeSources(boss, { keepAbs: keepEff });
    const pool = cands.reduce((s, c) => s + c.raw, 0);
    if (pool < P.minPool) return false;
    const plan = this.snipePlanAttack(boss, { marginNeeded: (this._strikeMarginOverride ?? P.overshoot), cadence: true, pool: cands, sync: syncEff });
    this.diagnostics.bestFoldMargin = Math.max(this.diagnostics.bestFoldMargin ?? 0, Math.round(plan.fold.margin * 100) / 100);
    this.diagnostics.lastFoldMargin = Math.round(plan.fold.margin * 100) / 100;
    this.diagnostics.lastPool = pool;
    const ok = plan.fold.flip && plan.fold.margin >= (this._strikeMarginOverride ?? P.overshoot);
    const desperate = !this._requireCertified && P.desperateStrike === 1 && now <= this.P.desperateUntilS && plan.fold.margin >= (P.desperateMargin ?? 0.75);
    if (!ok && !desperate) return false;
    const sent = this.snipeLaunchPlan(plan, boss);
    if (sent <= 0 && this.pending.length === 0) return false;
    this.lastStrikeAt = now;
    this.diagnostics.windowsUsed++;
    this.diagnostics.strikesLaunched++;
    this.diagnostics.strikesSentTroops += sent;
    if (this.diagnostics.firstStrikeAt === null) this.diagnostics.firstStrikeAt = Math.round(now * 10) / 10;
    return true;
  }

  // ---------- phase 1 ----------

  private snipeTryUpgrades() {
    const P = this.P;
    if (P.upgradeMode === 0 && !this.everHeldBoss && !this.fallbackEntered) return;
    for (const b of this.ownBuildings()) {
      if (b.type !== 'barracks' || b.infected || this.sim.isBusy(b) || this.snipeHasPending(b.id)) continue;
      if (!this.sim.upgradeExists(b)) continue;
      const full = b.n >= b.capacity * 0.9;
      const reserve = this.everHeldBoss || this.fallbackEntered ? 8 : 10;
      const afford = b.n >= this.sim.getUpgradeCost(b.type, b.level + 1) + reserve;
      if (P.upgradeMode === 1 && !afford) continue;
      if (P.upgradeMode === 2 && !full) continue;
      if (this.snipeSafeSourceStrength(b) > 0 && this.sim.upgradeBuilding(b)) this.diagnostics.upgrades++;
    }
  }
  // Minimal defense: restore predicted flips on valuable buildings, budgeted.

  private snipeDefend() {
    const P = this.P;
    const own = this.ownBuildings();
    let budget = Math.max(10, this.snipeOwnSendable() * P.defenseBudgetFrac);
    const bossId = this.boss()?.id;
    const now = this.sim.elapsedTime;
    const valued: BuildingEntity[] = [];
    for (let i = 0; i < own.length; i++) {
      const b = own[i];
      if (b.id === bossId || b.infected) continue;
      if (now - (this.lastDefenseAt.get(b.id) ?? -99) < 4) continue;
      valued.push(b);
    }
    if (valued.length > 1) {
      const rank = (x: BuildingEntity) => (x.type === 'barracks' ? 0 : x.type === 'lab' ? 1 : x.type === 'fort' ? 2 : 3);
      valued.sort((a, b) => rank(a) - rank(b) || this.sim.getEffectiveProduction(b) - this.sim.getEffectiveProduction(a));
    }
    const cands: Array<{ s: BuildingEntity; eta: number; avail: number }> = [];
    for (const b of valued) {
      if (budget <= 0) break;
      const pred = this.snipePredictedNetAfterEta(b);
      if (pred.color === this.color || pred.color === 'neutral') continue;
      // Troops needed for a reinforcement arriving just before the decisive
      // enemy wave to keep the building ours: roughly pred.n*def + margin.
      const deficit = Math.ceil(pred.n * this.sim.getEffectiveDefense(b)) + 3;
      if (deficit <= 0) continue;
      cands.length = 0;
      let totalAvail = 0;
      const maxEta = pred.attackStart + 2.5;
      for (let i = 0; i < own.length; i++) {
        const s = own[i];
        if (s.id === b.id || this.sim.isBusy(s) || s.type === 'boss' || (s.type === 'lab' && s.labState !== 'idle')) {
          continue;
        }
        const avail = s.n - (s.infected ? 0 : P.keepAbs);
        if (avail < 5) continue;
        const eta = this.snipeEta(s, b);
        if (eta > maxEta) continue;
        if (this.snipeSafeSourceStrength(s) <= (s.infected ? 0 : P.keepAbs)) continue;
        cands.push({ s, eta, avail });
        totalAvail += avail;
      }
      if (!cands.length || deficit > totalAvail * 1.1) continue; // unsavable: don't feed the grinder
      if (cands.length > 1) cands.sort((x, y) => x.eta - y.eta);
      let sentHere = 0;
      for (const c of cands) {
        if (sentHere >= deficit || budget <= 0) break;
        const give = Math.min(deficit - sentHere, c.avail, budget);
        const did = this.snipeSendAmount(c.s, b, give);
        if (did > 0) { sentHere += did; budget -= did; this.diagnostics.defenseSends++; }
      }
      if (sentHere > 0) this.lastDefenseAt.set(b.id, now);
    }
  }

  private snipeOwnSendable() {
    let s = 0;
    for (const b of this.ownBuildings()) {
      if (b.type === 'boss') continue;
      if (b.type === 'lab' && b.labState !== 'idle') continue;
      s += Math.max(0, b.n - this.P.keepAbs);
    }
    return s;
  }
  // Disperse bait: if an enemy lab looks fed (n>=40) keep largest building <= labBaitCap.

  private snipeLabBait() {
    const P = this.P;
    if (!P.labBaitCap) return;
    const fedLab = this.sim.buildings.some((b) => b.owner !== this.color && b.owner !== 'neutral' && b.type === 'lab' && b.n >= 40);
    if (!fedLab) return;
    const boss = this.boss();
    const largest = this.ownBuildings().filter((b) => b.id !== boss?.id && !this.sim.isBusy(b)).sort((a, b) => b.n - a.n)[0];
    if (!largest || largest.n <= P.labBaitCap) return;
    const surplus = largest.n - P.labBaitCap;
    if (boss && boss.owner === this.color) {
      // boss is lab-immune: concentrate bait surplus there instead of spreading it
      if (surplus > 0) this.snipeSendAmount(largest, boss, surplus);
      return;
    }
    const sinks = this.ownBuildings()
      .filter((b) => b.id !== largest.id && b.type === 'barracks' && b.n < b.capacity && !this.sim.isBusy(b))
      .sort((a, b) => a.n - b.n);
    for (const s of sinks) {
      if (surplus <= 0) break;
      const give = Math.min(surplus, s.capacity - s.n);
      if (give > 0 && this.snipeSendAmount(largest, s, give) > 0) break;
    }
  }
  // Early cheap lab grab(s): nearest source sends full surplus at a lab whose
  // fold-need is small. Only in phase 1.

  private snipeEarlyLabGrab() {
    const P = this.P;
    if (P.earlyLabGrab === 0 && this.profile !== 'expandLike') return;
    const now = this.sim.elapsedTime;
    if (P.earlyLabGrab === 1 && now > 20 && this.profile !== 'expandLike') return;
    const labs = this.enemyBuildings().filter((b) => b.type === 'lab' && b.n <= 30);
    for (const lab of labs) {
      if (now - (this.labGrabAt.get(lab.id) ?? -99) < 12) continue;
      const plan = this.snipePlanAttack(lab, { marginNeeded: 1.3, cadence: false, sync: 0 });
      const raw = plan.selected.reduce((s, x) => s + x.raw, 0);
      if (plan.fold.flip && plan.selected.length <= 2 && raw <= 90) {
        const sent = this.snipeLaunchPlan(plan, lab);
        if (sent > 0) { this.diagnostics.labGrabs++; this.labGrabAt.set(lab.id, now); return; }
      }
    }
  }

  private snipeFeedLabs() {
    const now = this.sim.elapsedTime;
    for (const lab of this.ownBuildings().filter((b) => b.type === 'lab' && b.labState === 'idle' && !b.infected)) {
      if (now - (this.lastLabFeedAt.get(lab.id) ?? -99) < 4) continue;
      let want;
      if (this.sim.canUpgrade(lab)) want = this.sim.getUpgradeCost('lab', lab.level + 1) + 8;
      else if (this.sim.isWeaponAvailable(lab, 'capture')) want = this.sim.getWeaponSpec('capture').cost;
      else continue;
      if (lab.n >= want) continue;
      const need = want - lab.n;
      const srcs = this.ownBuildings()
        .filter((s) => s.id !== lab.id && s.type !== 'lab' && !this.sim.isBusy(s) && !this.snipeHasPending(s.id) && s.n >= 18)
        .map((s) => ({ s, dist: this.snipeDist(s, lab) }))
        .sort((a, b) => a.dist - b.dist);
      const s = srcs[0]?.s;
      if (s && this.snipeSendAmount(s, lab, Math.min(need, s.n - 8)) > 0) this.lastLabFeedAt.set(lab.id, now);
    }
  }

  private snipeOperateLabs() {
    const boss = this.boss();
    const phase1 = boss && boss.owner !== this.color && !this.fallbackEntered && this.profile !== 'expandLike';
    for (const lab of this.ownBuildings().filter((b) => b.type === 'lab')) {
      if (this.sim.isBusy(lab) || lab.infected || this.snipeHasPending(lab.id)) continue;
      if (lab.labState === 'idle') {
        if (phase1) continue; // captured labs are fast strike sources in phase 1; don't lock them into charges
        // upgrade toward lvl2 capture when we can pay and keep a reserve
        const reserve = this.profile === 'expandLike' ? 5 : 20;
        if (this.sim.canUpgrade(lab) && lab.n >= this.sim.getUpgradeCost('lab', lab.level + 1) + reserve) { this.sim.upgradeBuilding(lab); continue; }
        let weapon: WeaponType | null = null;
        if (this.sim.isWeaponAvailable(lab, 'capture') && lab.n >= this.sim.getWeaponSpec('capture').cost) weapon = 'capture';
        else if (this.sim.isWeaponAvailable(lab, 'freeze') && lab.n >= this.sim.getWeaponSpec('freeze').cost) {
          const richLab = this.enemyBuildings().filter((b) => b.type === 'lab' && b.n >= 40 && !b.frozen).sort((a, b) => b.n - a.n)[0];
          if (richLab) weapon = 'freeze';
        }
        if (weapon) {
          const tgt = this.snipePickWeaponTarget(lab, weapon);
          if (tgt) this.sim.startLabWeapon(lab, weapon);
        }
      } else if (lab.labState === 'loaded' && lab.labWeapon) {
        const tgt = this.snipePickWeaponTarget(lab, lab.labWeapon);
        if (tgt) this.sim.sendTroops(lab, tgt, 1);
      }
    }
  }

  private snipePickWeaponTarget(lab: BuildingEntity, weapon: WeaponType): BuildingEntity | null {
    const foes = this.enemyBuildings().filter((b) => b.type !== 'boss' && b.id !== lab.id);
    if (!foes.length) return null;
    if (weapon === 'freeze') {
      const pool = foes.filter((b) => !b.frozen);
      if (!pool.length) return null;
      return pool
        .map((b) => ({ b, val: (b.type === 'lab' ? 10000 : 0) + b.n * this.sim.getEffectiveDefense(b) }))
        .sort((a, b) => b.val - a.val)[0]?.b ?? null;
    }
    if (weapon === 'capture') {
      return foes
        .map((b) => ({ b, val: (b.type === 'fort' ? 10000 : b.type === 'lab' ? 5000 : 0) + b.n * this.sim.getEffectiveDefense(b) }))
        .sort((a, b) => b.val - a.val)[0]?.b ?? null;
    }
    return foes.sort((a, b) => b.n - a.n)[0] ?? null;
  }

  // ---------- boss-held / fallback attacks ----------

  private snipeAttackCheapest() {
    const now = this.sim.elapsedTime;
    if (now - this.lastFallbackAt < 2) return;
    const targets = this.sim.buildings.filter((b) => b.owner !== this.color && b.type !== 'boss');
    if (!targets.length) return;
    let best = null;
    for (const t of targets) {
      // quick need estimate from nearest producer
      const srcs = this.snipeStrikeSources(t);
      if (!srcs.length) continue;
      const plan = this.snipePlanAttack(t, { marginNeeded: this.P.fallbackOvershoot, cadence: false, pool: srcs });
      const needRaw = plan.selected.reduce((s, x) => s + x.raw, 0);
      const value = (t.type === 'lab' ? 120 : 0) + this.sim.getEffectiveProduction(t) * 15 + (t.frozen ? 30 : 0);
      const score = needRaw - value + (plan.fold.flip ? 0 : 10000);
      if (!best || score < best.score) best = { t, plan, score };
    }
    if (best && best.plan.fold.flip) {
      const sent = this.snipeLaunchPlan(best.plan, best.t);
      if (sent > 0 || this.pending.length) this.lastFallbackAt = now;
      return;
    }
    // Desperate whittling: when predicted fold does not flip but we hold the
    // production edge (boss ours, or fallback), attrition is permanent because
    // the enemy cannot refill these buildings. Spend surplus on the cheapest
    // high-value target (labs first) to grind its count down.
    const bossOurs = this.boss()?.owner === this.color;
    if ((bossOurs || this.P.desperateStrike === 1) && best) {
      const poolRaw = best.plan.selected.reduce((s, x) => s + x.raw, 0);
      if (poolRaw >= 120 && (bossOurs || best.plan.fold.margin >= 0.6)) {
        const sent = this.snipeLaunchPlan(best.plan, best.t);
        if (sent > 0 || this.pending.length) { this.lastFallbackAt = now; this.diagnostics.fallbackLaunches = (this.diagnostics.fallbackLaunches ?? 0) + 1; }
      }
    }
  }

  private snipeReinforceBoss(boss: BuildingEntity) {
    const P = this.P;
    if (boss.n >= P.bossHoldTarget) return;
    const deficit = P.bossHoldTarget - boss.n;
    const srcs = this.snipeStrikeSources(boss).sort((a, b) => a.eta - b.eta);
    let sent = 0;
    for (const s of srcs) {
      if (sent >= deficit) break;
      if (s.raw < 15 && boss.n >= 50) continue; // no trickle: let sources accumulate for attacks
      const give = Math.min(s.raw, deficit - sent);
      const did = this.snipeSendAmount(s.src, boss, give);
      sent += did;
    }
  }

  // ---------- decision tick (BaseBot evaluate/think analogue) ----------

  private snipeDecide() {
    const now = this.sim.elapsedTime;
    const boss = this.boss();
    if (!boss) return;
    // observation + profiling handled by hybrid update() tick (classifier);
    // parent-snipe dribble refinement for later strikes in the snipe branch:
    if (this.P.profileAdapt && (this.profile === 'burst' || this.profile === 'unknown') && this.diagnostics.bossOutEvents >= 3 && boss.n <= 45 && now <= 12 && boss.owner !== this.color) {
      this.profile = 'dribble';
      this._strikeMarginOverride = this.marginFor('dribble');
    }
    const bossOurs = boss.owner === this.color;
    if (bossOurs) this.everHeldBoss = true;
    if (!this.fallbackEntered && !bossOurs && now >= this.P.fallbackDeadline) {
      this.fallbackEntered = true;
      this.diagnostics.fallbackAt = Math.round(now * 10) / 10;
    }

    this.snipeTryUpgrades();
    this.snipeOperateLabs();
    if (this.profile === 'expandLike') this.snipeFeedLabs();

    if (bossOurs) {
      this.snipeAttackCheapest();
      this.snipeReinforceBoss(boss);
      this.snipeDefend();
      this.snipeLabBait();
      return;
    }
    // boss is enemy (or neutral/frozen: still strike it if enemy-count low)
    if (boss.owner !== this.color) {
      this.snipeTryStrike(boss);
    }
    this.snipeDefend();
    // Phase-1 opportunism + fallback
    if (!this.fallbackEntered) {
      this.snipeEarlyLabGrab();
      this.snipeLabBait();
    } else {
      this.snipeAttackCheapest();
      this.snipeLabBait();
    }
  }

  // ---- swarm engine methods (prefixed swarm*) ----



  // ---- geometry / ETA ----

  private swarmRawDist(a: BuildingEntity, b: BuildingEntity) {
    try { return this.sim.pathfinder.getDistance(a, b); } catch { return dist2D(a.x, a.y, b.x, b.y); }
  }

  private swarmEtaFromTo(src: BuildingEntity, tgt: BuildingEntity): number {
    const d = this.swarmRawDist(src, tgt);
    const sp = Math.max(1, this.sim.getEffectiveSpeed(src));
    // launch 0.9s covering ~22px, then cruise until within 22px, then arrive burst
    return LAUNCH_TIME + Math.max(0, d - 44) / sp + 0.25;
  }

  private swarmEtaOfUnit(u: UnitEntity): number {
    let t = Math.max(0, u.delayRemaining || 0);
    const d = Math.max(0, (u.distanceRemaining || 0) - 22);
    if (u.phase === 'launching') {
      const remain = Math.max(0, LAUNCH_TIME - (u.phaseTimer || 0));
      const covered = remain * LAUNCH_SPEED;
      t += remain + Math.max(0, d - covered) / Math.max(1, u.maxSpeed) + 0.2;
    } else if (u.phase === 'arriving') {
      t += 0.15;
    } else {
      t += d / Math.max(1, u.maxSpeed || u.speed || 50) + 0.2;
    }
    return t;
  }

  private swarmChordStatic(srcId: string, tgtId: string, fortId: string): number {
    const si = this.buildingIndex.get(srcId);
    const ti = this.buildingIndex.get(tgtId);
    const fi = this.buildingIndex.get(fortId);
    if (si === undefined || ti === undefined || fi === undefined) return 0;
    const n = this.buildingCount;
    const k = (si * n + ti) * n + fi;
    let v = this._chordCache.get(k);
    if (v === undefined) {
      const s = this.sim.buildingMap.get(srcId);
      const t = this.sim.buildingMap.get(tgtId);
      const f = this.sim.buildingMap.get(fortId);
      v = (s && t && f) ? hybridChordLength(s.x, s.y, t.x, t.y, f.x, f.y, FORT_RANGE) : 0;
      this._chordCache.set(k, v);
    }
    return v;
  }

  // Expected fort-fire damage (raw troops) on a packet travelling (x1,y1)->target.
  // staticPair: when travelling building->building use cached chords.

  private swarmAttrition(owner: FactionColor, x1: number, y1: number, target: BuildingEntity, speed: number, srcId /*nullable*/: any): { other: number; tgt: number } {
    const scale = this.p.fortAttrScale;
    if (scale <= 0) return ZERO_ATTRITION;
    let other = 0, tgt = 0;
    for (const f of this.sim.buildings) {
      if (f.type !== 'fort' || f.firerate <= 0 || f.frozen) continue;
      if (f.owner === owner) continue;
      let chord;
      if (srcId && f.id !== target.id) chord = this.swarmChordStatic(srcId, target.id, f.id);
      else chord = hybridChordLength(x1, y1, target.x, target.y, f.x, f.y, FORT_RANGE);
      if (chord <= 0) continue;
      const dmg = (chord / Math.max(1, speed)) * f.firerate * 2 * scale;
      if (f.id === target.id) tgt += dmg; else other += dmg;
    }
    return { other, tgt };
  }

  // ---- chronological predicted-net simulation ----
  // state: {owner,n,t,infected,frozen}

  private swarmNewState(b: BuildingEntity): SwarmState {
    return { owner: b.owner, n: b.n + (b.owner !== 'neutral' && !b.infected ? (b.prodCarryTime || 0) * this.sim.getEffectiveProduction(b) : 0), t: 0, infected: b.infected, frozen: b.frozen };
  }

  private swarmApplyProd(st: SwarmState, b: BuildingEntity, toT: number) {
    const dt = Math.max(0, toT - st.t);
    st.t = toT;
    if (dt <= 0) return;
    if (st.infected) {
      st.n = Math.max(0, st.n - dt * 0.67);
      return;
    }
    if (st.owner === 'neutral') return;
    const prod = this.sim.getEffectiveProduction(b);
    if (st.n > b.capacity) {
      st.n = Math.max(b.capacity, st.n - dt * 0.67);
    } else if (prod > 0 && st.n < b.capacity) {
      st.n = Math.min(b.capacity, st.n + dt * prod);
    }
  }

  // returns flip record if captured, else null

  private swarmApplyPacket(st: SwarmState, b: BuildingEntity, pkt: SwarmPacket): SwarmFlip | null {
    const def = this.sim.getEffectiveDefense(b);
    let adj = pkt.n;
    adj -= pkt.attrOther || 0;
    if (pkt.owner !== st.owner && b.type === 'fort' && !st.frozen) adj -= pkt.attrTgt || 0;
    adj = Math.max(0, adj);
    if (pkt.owner === st.owner) {
      st.n += adj;
      return null;
    }
    const eff = adj / Math.max(0.01, def);
    if (eff > st.n || (st.n <= 0 && adj > 0)) {
      const survivors = Math.max(0, adj - Math.ceil(def * Math.max(0, st.n)));
      const from = st.owner;
      st.owner = pkt.owner;
      st.infected = false;
      st.frozen = false;
      st.n = survivors;
      return { eta: pkt.eta, from, to: pkt.owner, nAfter: survivors, adj };
    }
    st.n -= Math.floor(eff);
    if (st.n < 0) st.n = 0;
    return null;
  }

  private swarmSimulate(b: BuildingEntity, packets: SwarmPacket[], alreadySorted = false): SwarmSimResult {
    const st = this.swarmNewState(b);
    const flips = [];
    const sorted = alreadySorted ? packets : [...packets].sort((x, y) => x.eta - y.eta);
    for (const pkt of sorted) {
      if (pkt.n <= 0) continue;
      this.swarmApplyProd(st, b, pkt.eta);
      const f = this.swarmApplyPacket(st, b, pkt);
      if (f) flips.push(f);
    }
    return { owner: st.owner, n: st.n, flips, state: st };
  }

  // simulate `packets` starting from a copied state (for remaining-flight checks)

  private swarmSimulateFrom(st0: SwarmState, b: BuildingEntity, packets: SwarmPacket[], alreadySorted = false): SwarmSimResult {
    const st = { ...st0 };
    const flips = [];
    const sorted = alreadySorted ? packets : [...packets].sort((x, y) => x.eta - y.eta);
    for (const pkt of sorted) {
      if (pkt.n <= 0) continue;
      this.swarmApplyProd(st, b, pkt.eta);
      const f = this.swarmApplyPacket(st, b, pkt);
      if (f) flips.push(f);
    }
    return { owner: st.owner, n: st.n, flips, state: st };
  }

  private buildSwarmPacketMap(): Map<string, SwarmPacket[]> {
    const map = new Map<string, SwarmPacket[]>();
    for (const b of this.sim.buildings) {
      map.set(b.id, []);
    }
    for (const u of this.sim.units) {
      if (u.phase === 'dead' || u.phase === 'bursting' || u.n <= 0) continue;
      const target = this.sim.buildingMap.get(u.targetId);
      if (!target) continue;
      const sp = u.maxSpeed || 50;
      const a = this.swarmAttrition(u.owner, u.x, u.y, target, sp, null);
      map.get(target.id)!.push({ owner: u.owner, eta: this.swarmEtaOfUnit(u), n: u.n, attrOther: a.other, attrTgt: a.tgt, srcId: u.sourceId, existing: true });
    }
    const now = this.sim.elapsedTime;
    for (const p of this.pending) {
      const srcP = this.sim.buildingMap.get(p.srcId);
      const tgtP = this.sim.buildingMap.get(p.targetId);
      if (!srcP || !tgtP) continue;
      const spP = this.sim.getEffectiveSpeed(srcP);
      const aP = this.swarmAttrition(this.color, srcP.x, srcP.y, tgtP, spP, srcP.id);
      map.get(tgtP.id)!.push({ owner: this.color, eta: Math.max(0, p.at - now) + (p.travelEta ?? this.swarmEtaFromTo(srcP, tgtP)), n: p.amount ?? srcP.n, attrOther: aP.other, attrTgt: aP.tgt, srcId: srcP.id, snipePending: true });
    }
    for (const s of this.schedule) {
      const src = this.sim.buildingMap.get(s.srcId);
      const target = this.sim.buildingMap.get(s.tgtId);
      if (!src || !target) continue;
      const sp = this.sim.getEffectiveSpeed(src);
      const a = this.swarmAttrition(this.color, src.x, src.y, target, sp, src.id);
      map.get(target.id)!.push({ owner: this.color, eta: Math.max(0, s.sendAt - now) + this.swarmEtaFromTo(src, target), n: s.amount, attrOther: a.other, attrTgt: a.tgt, srcId: src.id, scheduled: true });
    }
    for (const arr of map.values()) {
      if (arr.length > 1) arr.sort((x, y) => x.eta - y.eta);
    }
    return map;
  }

  private computeSwarmPacketsFor(target: BuildingEntity): SwarmPacket[] {
    const out: SwarmPacket[] = [];
    for (const u of this.sim.units) {
      if (u.targetId !== target.id || u.phase === 'dead' || u.phase === 'bursting' || u.n <= 0) continue;
      const sp = u.maxSpeed || 50;
      const a = this.swarmAttrition(u.owner, u.x, u.y, target, sp, null);
      out.push({ owner: u.owner, eta: this.swarmEtaOfUnit(u), n: u.n, attrOther: a.other, attrTgt: a.tgt, srcId: u.sourceId, existing: true });
    }
    const now = this.sim.elapsedTime;
    for (const p of this.pending) { const srcP = this.sim.buildingMap.get(p.srcId); const tgtP = this.sim.buildingMap.get(p.targetId); if (!srcP || !tgtP || tgtP.id !== target.id) continue; const spP = this.sim.getEffectiveSpeed(srcP); const aP = this.swarmAttrition(this.color, srcP.x, srcP.y, target, spP, srcP.id); out.push({ owner: this.color, eta: Math.max(0, p.at - now) + (p.travelEta ?? this.swarmEtaFromTo(srcP, target)), n: p.amount ?? srcP.n, attrOther: aP.other, attrTgt: aP.tgt, srcId: srcP.id, snipePending: true }); }
    for (const s of this.schedule) {
      if (s.tgtId !== target.id) continue;
      const src = this.sim.buildingMap.get(s.srcId);
      if (!src) continue;
      const sp = this.sim.getEffectiveSpeed(src);
      const a = this.swarmAttrition(this.color, src.x, src.y, target, sp, src.id);
      out.push({ owner: this.color, eta: Math.max(0, s.sendAt - now) + this.swarmEtaFromTo(src, target), n: s.amount, attrOther: a.other, attrTgt: a.tgt, srcId: src.id, scheduled: true });
    }
    if (out.length > 1) out.sort((x, y) => x.eta - y.eta);
    return out;
  }

  private swarmExistingPackets(target: BuildingEntity): SwarmPacket[] {
    if (this._swarmPktCache) {
      let cached = this._swarmPktCache.get(target.id);
      if (!cached) {
        cached = this.computeSwarmPacketsFor(target);
        this._swarmPktCache.set(target.id, cached);
      }
      return cached;
    }
    return this.computeSwarmPacketsFor(target);
  }

  private swarmPredictedNetAfterEta(b: BuildingEntity): { color: FactionColor; n: number; attackStart: number } {
    const pk = this.swarmExistingPackets(b);
    if (pk.length === 0) return { color: b.owner, n: b.n, attackStart: 0 };
    const r = this.swarmSimulate(b, pk, true);
    return { color: r.owner, n: Math.floor(Math.max(0, r.n)), attackStart: pk[0].eta };
  }




  // ---- bookkeeping ----

  private swarmReserveOf(b: BuildingEntity): number {
    if (b.type === 'boss') return this.p.reserveAbs;
    return this.p.reserveAbs + this.p.reserveFrac * b.capacity + (b.type === 'fort' ? this.p.reserveAbs * 0.5 : 0);
  }

  private swarmAvailOf(src: BuildingEntity, reserveOverride?: number): number {
    const res = reserveOverride !== undefined ? reserveOverride : this.swarmReserveOf(src);
    const committed = (this._reserved.get(src.id) || 0) + (this._scheduledAmt.get(src.id) || 0) + this.pendingAmount(src.id);
    return Math.max(0, src.n - res - committed);
  }

  private swarmAddReserved(id: string, amt: number) { this._reserved.set(id, (this._reserved.get(id) || 0) + amt); }

  private swarmExecuteSend(src: BuildingEntity, tgt: BuildingEntity, amount: number): number {
    if (!src || !tgt || src.id === tgt.id || this.sim.isBusy(src)) return 0;
    if (this.pending.some((p) => p.srcId === src.id)) return 0;
    let amt = Math.min(Math.floor(amount), src.n - this.pendingAmount(src.id));
    if (amt < 2 || amt <= 0) return 0;
    const sent = this.sim.sendTroops(src, tgt, amt / src.n);
    if (sent > 0) {
      this.swarmAddReserved(src.id, sent);
      this._swarmPktCache?.delete(tgt.id);
    }
    return sent;
  }

  private swarmScheduleSend(src: BuildingEntity, tgt: BuildingEntity, amount: number, delay: number) {
    const sendAt = this.sim.elapsedTime + Math.max(0, delay);
    this.schedule.push({ sendAt, srcId: src.id, tgtId: tgt.id, amount: Math.floor(amount) });
    this._scheduledAmt.set(src.id, (this._scheduledAmt.get(src.id) || 0) + Math.floor(amount));
    this._swarmPktCache?.delete(tgt.id);
  }

  private swarmProcessSchedule() {
    if (this.schedule.length === 0) return;
    const now = this.sim.elapsedTime;
    const keep = [];
    for (const s of this.schedule) {
      const src = this.sim.buildingMap.get(s.srcId);
      const tgt = this.sim.buildingMap.get(s.tgtId);
      if (!src || !tgt || src.owner !== this.color || tgt.owner === this.color) continue;
      // drop if already predicted to fall without anything new and a long wait remains
      if (s.sendAt > now) { keep.push(s); continue; }
      if (this.sim.isBusy(src)) { keep.push(s); continue; }
      // revalidate need: simulate existing real units only; if they suffice, drop
      const realUnits = this.swarmExistingPackets(tgt).filter((p) => p.existing);
      const simReal = this.swarmSimulate(tgt, realUnits, true);
      if (simReal.owner === this.color) continue;
      if (this.pending.some((p) => p.srcId === src.id)) { keep.push(s); continue; }
      if (src.n < 3) continue;
      const amt = Math.min(s.amount, src.n - this.pendingAmount(src.id));
      const sent = this.sim.sendTroops(src, tgt, amt / src.n);
      if (sent > 0) {
        this.swarmAddReserved(src.id, sent);
        this._swarmPktCache?.delete(tgt.id);
      } else keep.push(s);
    }
    this.schedule = keep;
    this._scheduledAmt = new Map();
    for (const s of this.schedule) this._scheduledAmt.set(s.srcId, (this._scheduledAmt.get(s.srcId) || 0) + s.amount);
  }

  private swarmUpdateSpentTracking() {
    const now = this.sim.elapsedTime;
    const outgoing = new Map();
    for (const u of this.sim.units) {
      if (u.owner === this.color || u.owner === 'neutral') continue;
      if ((u.age || 0) < 1.5 && u.phase !== 'dead' && u.phase !== 'bursting') {
        outgoing.set(u.sourceId, (outgoing.get(u.sourceId) || 0) + u.n);
      }
    }
    for (const b of this.sim.buildings) {
      const prev = this.prevN.get(b.id);
      if (b.owner !== this.color && b.owner !== 'neutral') {
        if ((outgoing.get(b.id) || 0) >= 12) this.spentUntil.set(b.id, now + this.p.spentWindow);
        if (prev !== undefined && prev - b.n >= 10) this.spentUntil.set(b.id, now + this.p.spentWindow);
      }
      this.prevN.set(b.id, b.n);
      this.prevOwner.set(b.id, b.owner);
    }
    for (const [k, v] of this.spentUntil) if (v < now) this.spentUntil.delete(k);
  }

  private swarmIsSpent(b: BuildingEntity): boolean { return (this.spentUntil.get(b.id) || 0) >= this.sim.elapsedTime; }

  // ---- target value / scoring ----

  private swarmOvershootFor(t: BuildingEntity): number {
    const m = t.type === 'lab' ? this.p.overshootLab
      : t.type === 'fort' ? this.p.overshootFort
      : t.type === 'boss' ? this.p.overshootBoss
      : t.type === 'barracks' ? this.p.overshootBarracks : 1.08;
    return m;
  }

  private swarmTargetValue(t: BuildingEntity): number {
    const p = this.p;
    let v = 0;
    if (t.type === 'lab') {
      v = p.labBase + p.labPerLevel * t.level;
      if (t.labState === 'charging') v += p.labChargingBonus;
      if (t.labState === 'loaded') v += p.labLoadedBonus;
      // fed enough to (re)start its best weapon
      const wcost = t.level >= 2 ? 50 : t.level >= 1 ? 30 : 25;
      if (t.n >= wcost) v += p.labFedBonus;
    } else if (t.type === 'boss') {
      v = p.bossBase + this.sim.getEffectiveProduction(t) * 2;
    } else if (t.type === 'fort') {
      v = p.fortBase + p.fortPerLevel * t.level;
    } else if (t.type === 'barracks') {
      v = p.barracksBase + this.sim.getEffectiveProduction(t) * 15;
    } else {
      v = 20;
    }
    if (t.busyTimer > 0) v += p.counterBonus * 0.7;
    if (this.swarmIsSpent(t)) v += p.counterBonus;
    return v;
  }

  // ---- wave planning (single chronological sweep) ----

  private swarmPlanWave(target: BuildingEntity, sources: BuildingEntity[]): SwarmPlan {
    const existing = this.swarmExistingPackets(target);
    const baseSim = this.swarmSimulate(target, existing, true);
    if (baseSim.owner === this.color && baseSim.flips.some((f) => f.to === this.color)) {
      return { target, already: true, feasible: false, planned: [], troopsSent: 0, needFull: 0, flipEta: 0, spread: 0, value: this.swarmTargetValue(target) };
    }
    const def = this.sim.getEffectiveDefense(target);
    const cands = [];
    for (const src of sources) {
      if (src.id === target.id) continue;
      if (src.type === 'lab' && src.labState !== 'idle') continue;
      if (this.sim.isBusy(src)) continue;
      const avail = this.swarmAvailOf(src);
      if (avail < 2) continue;
      const eta = this.swarmEtaFromTo(src, target);
      const sp = this.sim.getEffectiveSpeed(src);
      const a = this.swarmAttrition(this.color, src.x, src.y, target, sp, src.id);
      cands.push({ src, avail, eta, attrOther: a.other, attrTgt: a.tgt });
    }
    cands.sort((x, y) => x.eta - y.eta || y.avail - x.avail);

    const st = this.swarmNewState(target);
    const flips = [];
    const planned: Array<{ src: BuildingEntity; amount: number; eta: number }> = [];
    let eidx = 0;
    const advanceExistingTo = (toT: number) => {
      while (eidx < existing.length && existing[eidx].eta <= toT) {
        const pkt = existing[eidx++];
        this.swarmApplyProd(st, target, pkt.eta);
        const f = this.swarmApplyPacket(st, target, pkt);
        if (f) flips.push(f);
      }
      this.swarmApplyProd(st, target, toT);
    };

    for (const c of cands) {
      advanceExistingTo(c.eta);
      if (st.owner === this.color) {
        // already flipped by earlier packets; stop only if the rest of the
        // existing traffic cannot flip it back
        const rest = this.swarmSimulateFrom(st, target, existing.slice(eidx), true);
        if (rest.owner === this.color) break;
        continue; // reinforcement opportunity missed; later candidates may re-attack after flip-back
      }
      const attr = c.attrOther + (target.type === 'fort' && !st.frozen ? c.attrTgt : 0);
      const needAdj = Math.floor(Math.max(0, st.n) * def) + 1;
      const needRaw = needAdj + Math.ceil(attr);
      let amount;
      if (c.avail >= needRaw) {
        amount = Math.min(c.avail, Math.ceil(needRaw * this.swarmOvershootFor(target)) + this.p.overshootAbs);
      } else {
        amount = c.avail;
      }
      amount = Math.floor(amount);
      if (amount < 2) continue;
      const pkt = { owner: this.color, eta: c.eta, n: amount, attrOther: c.attrOther, attrTgt: c.attrTgt, srcId: c.src.id };
      planned.push({ src: c.src, amount, eta: c.eta });
      const beforeOwner = st.owner;
      const f = this.swarmApplyPacket(st, target, pkt);
      if (f) flips.push(f);
      void beforeOwner;
      if (st.owner === this.color) {
        const rest = this.swarmSimulateFrom(st, target, existing.slice(eidx), true);
        if (rest.owner === this.color) break;
      }
    }
    // finish existing traffic (only up to the last relevant arrival; advancing
    // to +inf would wrongly fill producers to capacity in the model)
    let tEnd = 0;
    for (let i = 0; i < existing.length; i++) if (existing[i].eta > tEnd) tEnd = existing[i].eta;
    for (let i = 0; i < planned.length; i++) if (planned[i].eta > tEnd) tEnd = planned[i].eta;
    advanceExistingTo(tEnd);
    let lastFlip: SwarmFlip | null = null;
    for (let i = 0; i < flips.length; i++) {
      if (flips[i].to === this.color) lastFlip = flips[i];
    }
    const feasible = st.owner === this.color && lastFlip !== null;
    let flipEta = 0, spread = 0, troopsSent = 0;
    if (feasible) {
      flipEta = lastFlip!.eta;
      let writeIdx = 0;
      let minEta = Infinity;
      let maxEta = -Infinity;
      for (let i = 0; i < planned.length; i++) {
        const pl = planned[i];
        if (pl.eta <= flipEta + 1e-9) {
          planned[writeIdx++] = pl;
          troopsSent += pl.amount;
          if (pl.eta < minEta) minEta = pl.eta;
          if (pl.eta > maxEta) maxEta = pl.eta;
        }
      }
      planned.length = writeIdx;
      if (writeIdx > 0) spread = maxEta - minEta;
    } else {
      for (let i = 0; i < planned.length; i++) troopsSent += planned[i].amount;
    }
    // raw troops an all-in wave would need (for assembly-hold decisions)
    const needFull = feasible ? troopsSent : troopsSent + Math.ceil(Math.max(0, st.n) * def) + 10;
    return { target, already: false, feasible, planned, troopsSent, needFull, flipEta, spread, value: this.swarmTargetValue(target), endN: st.n, endOwner: st.owner };
  }

  private swarmScorePlan(plan: SwarmPlan): number {
    const p = this.p;
    let s = plan.value - p.wNeed * plan.troopsSent - p.wEta * plan.flipEta;
    s -= p.wSpread * Math.max(0, plan.spread - p.simultWindow);
    if (plan.spread <= p.simultWindow) s += p.simultBonus;
    s += (this.rng() - 0.5) * p.tieNoise * 2;
    return s;
  }

  // ---- defense ----

  private swarmPlanDefense(own: BuildingEntity[], sources: BuildingEntity[]): boolean {
    let acted = false;
    for (const b of own) {
      if (b.type !== 'barracks' && b.type !== 'boss' && b.type !== 'fort' && b.type !== 'lab') continue;
      if (b.id === this._baitId) continue; // let the boss spend itself on the bait
      const existing = this.swarmExistingPackets(b); // both owners: friendly reinforcements already count
      if (!existing.some((pk) => pk.owner !== this.color)) continue;
      const sim = this.swarmSimulate(b, existing, true);
      const flip = sim.flips.find((f) => f.to !== this.color);
      if (!flip) continue;
      // sweep all traffic; find the decisive enemy packet and own n before it
      const st = this.swarmNewState(b);
      const def = this.sim.getEffectiveDefense(b);
      let decisive = null;
      for (const pkt of existing) {
        this.swarmApplyProd(st, b, pkt.eta);
        if (pkt.owner !== this.color && st.owner === this.color) {
          let adj = pkt.n - (pkt.attrOther || 0);
          if (b.type === 'fort' && !st.frozen) adj -= pkt.attrTgt || 0;
          const eff = Math.max(0, adj) / Math.max(0.01, def);
          if (eff > st.n || st.n <= 0) { decisive = { eta: pkt.eta, eff, nBefore: st.n }; break; }
        }
        this.swarmApplyPacket(st, b, pkt);
      }
      if (!decisive) continue;
      let shortfall = Math.ceil(decisive.eff + this.p.defenseMargin - decisive.nBefore);
      if (shortfall <= 0) continue;
      const cands = sources
        .filter((s) => s.id !== b.id && !this.sim.isBusy(s) && !(s.type === 'lab' && s.labState !== 'idle'))
        .map((s) => ({ s, eta: this.swarmEtaFromTo(s, b), avail: this.swarmAvailOf(s, this.p.defenseReserveAbs) }))
        .filter((c) => c.avail >= 2 && c.eta < decisive.eta - 0.05)
        .sort((x, y) => x.eta - y.eta);
      let sentAny = false;
      for (const c of cands) {
        if (shortfall <= 0) break;
        const amt = Math.min(c.avail, shortfall);
        const sent = this.swarmExecuteSend(c.s, b, amt);
        if (sent > 0) { shortfall -= sent; sentAny = true; acted = true; }
      }
      if (this.p.debug && sentAny) this.debugLog.push({ t: this.sim.elapsedTime, kind: 'defend', b: b.id, flipEta: Math.round(decisive.eta * 10) / 10 });
    }
    return acted;
  }

  // ---- labs (own) ----

  private swarmFireLoadedLabs() {
    if (!this.p.useLabs) return;
    for (const lab of this.ownBuildings()) {
      if (lab.type !== 'lab' || lab.labState !== 'loaded' || !lab.labWeapon || this.sim.isBusy(lab)) continue;
      const foes = this.enemyBuildings().filter((b) => b.type !== 'boss');
      if (foes.length === 0) continue;
      let pool = foes;
      if (lab.labWeapon === 'infect') pool = foes.filter((b) => (b.type === 'barracks' || b.type === 'lab') && !b.infected);
      if (lab.labWeapon === 'freeze') pool = foes.filter((b) => !b.frozen);
      if (pool.length === 0) continue;
      const tgt = pool.reduce((best, cur) => (cur.n * this.sim.getEffectiveDefense(cur) > best.n * this.sim.getEffectiveDefense(best) ? cur : best));
      this.sim.sendTroops(lab, tgt, 1);
    }
  }

  private swarmStartIdleLabs(usedSources: Set<string>) {
    if (!this.p.useLabs) return;
    // lab weapons cannot target a boss; do not trap staged troops in a charging lab
    if (!this.enemyBuildings().some((b) => b.type !== 'boss')) return;
    for (const lab of this.ownBuildings()) {
      if (lab.type !== 'lab' || lab.labState !== 'idle' || this.sim.isBusy(lab) || lab.infected) continue;
      if (usedSources.has(lab.id)) continue;
      const weapon = lab.level >= 2 ? 'capture' : lab.level >= 1 ? 'infect' : 'freeze';
      const spec = this.sim.getWeaponSpec(weapon);
      if (lab.n >= spec.cost + 20 && this.swarmPredictedNetAfterEta(lab).color === this.color) {
        this.sim.startLabWeapon(lab, weapon);
      }
    }
  }

  // ---- boss endgame staging ----
  // When only the enemy boss remains, poking it is futile (it refills at
  // prod*defense per second between staggered packets). Instead flow all
  // surplus forward into the own buildings closest to the boss (fast labs
  // and nearby forts) and hold them there; planWave then fires a.s.a.p.
  // when the boss has just spent its troops (low n, seen via spent tracking).
  // Returns true if boss-only staging mode is engaged (suppresses poking).

  private swarmPickBait(own: BuildingEntity[], boss: BuildingEntity) {
    // Bait for the boss-only endgame: the closest own fort (high defense means
    // the boss's wave barely captures it, leaving few survivors to recapture).
    // Held deliberately weak so boss bots that only spend against affordable
    // targets (need < budget) actually empty themselves against it.
    const forts = own.filter((b) => b.type === 'fort');
    const pool = forts.length > 0 ? forts : own;
    let best = null, bestEta = Infinity;
    for (const b of pool) { const e = this.swarmEtaFromTo(b, boss); if (e < bestEta) { bestEta = e; best = b; } }
    return best;
  }

  private swarmStageBossFinish(own: BuildingEntity[], enemies: BuildingEntity[]): boolean {
    if (!this.p.stageEnabled || enemies.length !== 1 || enemies[0].type !== 'boss') return false;
    const boss = enemies[0];
    const bait = this.swarmPickBait(own, boss);
    const etaToBoss = new Map<string, number>();
    for (const b of own) etaToBoss.set(b.id, this.swarmEtaFromTo(b, boss));
    const byEtaToBoss = [...own].sort((a, b) => etaToBoss.get(a.id)! - etaToBoss.get(b.id)!);
    const staging = byEtaToBoss.filter((b) => !bait || b.id !== bait.id).slice(0, Math.max(1, Math.floor(this.p.stageStagingCount || 4)));
    const stagingIds = new Set(staging.map((b) => b.id));
    const primaryId = staging.length > 0 ? staging[0].id : null;
    // Primary staging building (closest to boss) may accumulate far over
    // capacity: a single huge packet from it beats a full-cap boss, whereas
    // a dispersed wave loses troops to the boss's production refill en route.
    const stageCapOf = (b: BuildingEntity) => (b.id === primaryId ? this.p.stagePrimaryCap : b.type === 'lab' ? Math.min(b.capacity, this.p.stageLabCap) : Math.floor(b.capacity * this.p.stageFrac));
    const incomingTo = (b: BuildingEntity) => this.swarmExistingPackets(b).filter((pk) => pk.owner === this.color).reduce((s, pk) => s + pk.n, 0);
    const filled = new Map();
    for (const stg of staging) filled.set(stg.id, stg.n + incomingTo(stg));
    // far sources first
    const srcOrder = [...own].sort((a, b) => etaToBoss.get(b.id)! - etaToBoss.get(a.id)!);
    for (const src of srcOrder) {
      if (this.sim.isBusy(src) || (src.type === 'lab' && src.labState !== 'idle')) continue;
      const isStaging = stagingIds.has(src.id);
      const srcEtaBoss = etaToBoss.get(src.id)!;
      let surplus = this.swarmAvailOf(src);
      if (bait && src.id === bait.id) surplus = this.swarmAvailOf(src, this.p.baitN); // hold bait weak
      if (isStaging) {
        // staging buildings hold their troops; only excess above the staging
        // cap may funnel strictly closer to the boss (prevents shuttling loops)
        if (src.n <= stageCapOf(src)) continue;
        surplus = Math.min(surplus, src.n - stageCapOf(src));
      }
      if (surplus < this.p.pokeMinSend) continue;
      let best = null, bestCost = Infinity;
      for (const stg of staging) {
        if (stg.id === src.id) continue;
        if (filled.get(stg.id) >= stageCapOf(stg)) continue;
        const stgEtaBoss = etaToBoss.get(stg.id)!;
        const closer = stgEtaBoss < srcEtaBoss - 0.5;
        const overflow = isStaging && src.id === primaryId && src.n > stageCapOf(src);
        if (!closer && !overflow) continue; // must funnel closer to boss (or primary overflow)
        const cost = this.swarmEtaFromTo(src, stg) + 0.5 * stgEtaBoss;
        if (cost < bestCost) { bestCost = cost; best = stg; }
      }
      if (!best) continue; // everything staged: hold and wait for the boss-spend window
      const sent = this.swarmExecuteSend(src, best, surplus);
      if (sent > 0) {
        filled.set(best.id, filled.get(best.id) + sent);
        if (this.p.debug) this.debugLog.push({ t: this.sim.elapsedTime, kind: 'stage', from: src.id, to: best.id, amt: sent });
      }
    }
    return true;
  }

  private swarmStateAtTime(b: BuildingEntity, packets: SwarmPacket[], t: number): SwarmState {
    const upto = packets.filter((pk) => pk.eta <= t);
    const sim = this.swarmSimulate(b, upto, true);
    const st = { ...sim.state };
    this.swarmApplyProd(st, b, t);
    return st;
  }

  // ---- garrison captured forts/labs ----
  // Captured forts/labs start with only attack survivors; left weak they are
  // cheap recapture targets (expand/boss bots hunt weakest-score buildings).
  // Top them up from producer surplus before poking.

  private swarmGarrisonWeak(own: BuildingEntity[], sources: BuildingEntity[]) {
    const p = this.p;
    const targets = own
      .filter((b) => (b.type === 'fort' || b.type === 'lab') && b.id !== this._baitId && !b.infected)
      .map((b) => ({ b, filled: b.n + this.swarmExistingPackets(b).filter((pk) => pk.owner === this.color).reduce((s, pk) => s + pk.n, 0) }))
      .filter((x) => x.filled < x.b.capacity * p.garrisonFrac)
      .sort((x, y) => (x.filled / x.b.capacity) - (y.filled / y.b.capacity));
    for (const { b, filled } of targets) {
      let need = Math.ceil(b.capacity * p.garrisonFrac - filled);
      if (need <= 0) continue;
      const cands = sources
        .filter((s) => s.id !== b.id && !this.sim.isBusy(s) && !(s.type === 'lab' && s.labState !== 'idle'))
        .map((s) => ({ s, eta: this.swarmEtaFromTo(s, b), avail: this.swarmAvailOf(s) }))
        .filter((c) => c.avail >= 3)
        .sort((x, y) => x.eta - y.eta);
      for (const c of cands) {
        if (need <= 0) break;
        const sent = this.swarmExecuteSend(c.s, b, Math.min(c.avail, need));
        if (sent > 0) need -= sent;
      }
    }
  }

  // ---- poke / dump ----

  private swarmPokeFullSources(own: BuildingEntity[], enemies: BuildingEntity[]) {
    const p = this.p;
    const sources = own
      .filter((b) => !this.sim.isBusy(b) && !(b.type === 'lab' && b.labState !== 'idle'))
      .filter((b) => b.n >= b.capacity * p.pokeRatio)
      .sort((a, b) => (b.n - b.capacity * p.pokeRatio) - (a.n - a.capacity * p.pokeRatio));
    for (const src of sources) {
      const surplus = this.swarmAvailOf(src);
      if (surplus < p.pokeMinSend) continue;
      const amount = Math.max(p.pokeMinSend, Math.floor(surplus * p.pokeFraction));
      // choose poke target by predicted defender strength at our arrival,
      // penalising targets currently being reinforced by the enemy
      let best = null, bestScore = -Infinity;
      for (const t of enemies) {
        const eta = this.swarmEtaFromTo(src, t);
        const pkts = this.swarmExistingPackets(t);
        const st = this.swarmStateAtTime(t, pkts, eta);
        if (st.owner === this.color) continue;
        const needEst = Math.max(0, st.n) * this.sim.getEffectiveDefense(t);
        const inflow = pkts.filter((pk) => pk.owner !== this.color).reduce((s, pk) => s + pk.n, 0);
        let sc = this.swarmTargetValue(t) - p.wNeed * needEst * 0.3 - p.wEta * eta;
        if (t.type === 'boss' && !this.swarmIsSpent(t) && t.busyTimer <= 0) sc -= p.bossPokePenalty;
        if (inflow > amount * 0.6) sc -= p.pokeRegenPenalty;
        if (sc > bestScore) { bestScore = sc; best = t; }
      }
      if (!best) continue;
      if (bestScore >= p.pokeMinScore) {
        const sent = this.swarmExecuteSend(src, best, amount);
        if (p.debug && sent > 0) this.debugLog.push({ t: this.sim.elapsedTime, kind: 'poke', from: src.id, to: best.id, amt: sent, score: Math.round(bestScore) });
        continue;
      }
      // poke looks futile (e.g. boss refills faster than packets arrive):
      // flow the surplus forward to the own building closest to that target
      // instead of wasting it, unless this source is over capacity (decaying).
      let staged = 0;
      const stageCapOf = (b: BuildingEntity) => (b.type === 'lab' ? Math.min(b.capacity, p.stageLabCap) : Math.floor(b.capacity * p.stageFrac));
      const cands = own
        .filter((b) => b.id !== src.id && b.n + this.swarmExistingPackets(b).filter((pk) => pk.owner === this.color).reduce((s, pk) => s + pk.n, 0) < stageCapOf(b))
        .map((b) => ({ b, cost: this.swarmEtaFromTo(src, b) + 0.5 * this.swarmEtaFromTo(b, best) }))
        .sort((x, y) => x.cost - y.cost);
      if (cands.length > 0 && (src.n <= src.capacity || cands[0].cost < this.swarmEtaFromTo(src, best))) {
        staged = this.swarmExecuteSend(src, cands[0].b, Math.floor(surplus));
        if (p.debug && staged > 0) this.debugLog.push({ t: this.sim.elapsedTime, kind: 'forward', from: src.id, to: cands[0].b.id, amt: staged, toward: best.id });
      }
      if (!staged && src.n > src.capacity) {
        const sent = this.swarmExecuteSend(src, best, amount);
        if (p.debug && sent > 0) this.debugLog.push({ t: this.sim.elapsedTime, kind: 'poke', from: src.id, to: best.id, amt: sent, score: Math.round(bestScore) });
      }
    }
  }

  // ---- upgrades ----

  private swarmTryUpgrades() {
    const p = this.p;
    for (const b of this.ownBuildings()) {
      if (b.infected || this.sim.isBusy(b)) continue;
      if (b.type !== 'barracks' && b.type !== 'fort' && b.type !== 'lab') continue;
      if (!this.sim.upgradeExists(b)) continue;
      if (b.n < b.capacity * p.upgradeFrac) continue;
      const cost = this.sim.getUpgradeCost(b.type, b.level + 1);
      if (!Number.isFinite(cost) || cost <= 0) continue;
      const committed = (this._reserved.get(b.id) || 0) + (this._scheduledAmt.get(b.id) || 0);
      if (b.n - committed < cost + p.upgradeReserve) continue;
      if (this.swarmPredictedNetAfterEta(b).color !== this.color) continue;
      this.sim.upgradeBuilding(b);
    }
  }

  // ---- main decision tick ----

  private swarmThink() {
    this.tickCount++;
    this._reserved = new Map();
    const now = this.sim.elapsedTime;
    this.swarmUpdateSpentTracking();
    this.swarmProcessSchedule();

    const own = this.ownBuildings();
    if (own.length === 0) return;
    const enemies = this.enemyBuildings();
    const sources = own.filter((b) => !b.infected);

    this._swarmPktCache = this.buildSwarmPacketMap();
    try {
      // infected buildings: dump everything toward the nearest enemy building
      for (const b of own) {
        if (!b.infected || this.sim.isBusy(b)) continue;
        if (b.type === 'lab' && b.labState !== 'idle') continue;
        let best = null, bestEta = Infinity;
        for (const t of enemies) { const e = this.swarmEtaFromTo(b, t); if (e < bestEta) { bestEta = e; best = t; } }
        if (best && b.n >= 3) this.swarmExecuteSend(b, best, b.n);
      }

      this.swarmFireLoadedLabs();
      this._baitId = (this.p.stageEnabled && enemies.length === 1 && enemies[0].type === 'boss') ? (this.swarmPickBait(own, enemies[0])?.id ?? null) : null;
      this.swarmPlanDefense(own, sources);

      const usedSources = new Set(this._reserved.keys());
      let executedWave = false;
      let assemblyHold = false;
      if (enemies.length > 0) {
        const plans = [];
        for (const t of enemies) {
          const plan = this.swarmPlanWave(t, sources);
          if (plan.already) continue;
          plan.score = plan.feasible ? this.swarmScorePlan(plan) : -Infinity;
          plans.push(plan);
        }
        const feasible = plans.filter((pl) => pl.feasible).sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity));
        if (feasible.length > 0 && (feasible[0].score ?? -Infinity) >= this.p.minScore) {
          const plan = feasible[0];
          const sentNow = new Set();
          for (const pl of plan.planned) {
            const delay = Math.max(0, plan.flipEta - pl.eta - this.p.simultWindow * 0.5);
            const useDelay = Math.min(delay, this.p.alignMaxDelay);
            if (useDelay >= this.p.tick * 1.5) {
              this.swarmScheduleSend(pl.src, plan.target, pl.amount, useDelay);
              sentNow.add(pl.src.id);
            } else {
              const sent = this.swarmExecuteSend(pl.src, plan.target, pl.amount);
              if (sent > 0) sentNow.add(pl.src.id);
            }
          }
          // refresh _scheduledAmt with newly added schedules
          this._scheduledAmt = new Map();
          for (const s of this.schedule) this._scheduledAmt.set(s.srcId, (this._scheduledAmt.get(s.srcId) || 0) + s.amount);
          executedWave = sentNow.size > 0 || this.schedule.length > 0;
          if (this.p.debug) this.debugLog.push({ t: now, kind: 'wave', target: plan.target.id, score: Math.round(plan.score ?? 0), sent: plan.troopsSent, flipEta: Math.round(plan.flipEta * 10) / 10, spread: Math.round(plan.spread * 10) / 10 });
        }
        if (!executedWave) {
          // Assembly hold: if some target would become feasible within
          // assemblyMaxWait seconds of production, hold every source (no drip
          // pokes) so the burst can be launched together. Guard against the
          // cap deadlock: if sources are already (near) maximally stocked and
          // the wave still is not feasible, holding gains nothing.
          const totalAvail = sources.reduce((s, src) => s + this.swarmAvailOf(src), 0);
          const maxAvail = sources.reduce((s, src) => s + Math.max(0, src.capacity - this.swarmReserveOf(src)), 0);
          const prodRate = Math.max(1, own.filter((b) => !b.infected).reduce((s, b) => s + this.sim.getEffectiveProduction(b), 0));
          if (totalAvail < 0.97 * Math.max(1, maxAvail) && now >= this._assemblyCooldownUntil) {
            let bestAsmScore = -Infinity;
            let bestAsm = null;
            for (const plan of plans) {
              if (plan.already || !plan.needFull) continue;
              const waitEst = (plan.needFull - totalAvail) / prodRate;
              if (waitEst > this.p.assemblyMaxWait) continue;
              const sc = plan.value - this.p.wNeed * plan.needFull * 0.5;
              if (sc > bestAsmScore) { bestAsmScore = sc; bestAsm = plan; }
            }
            if (bestAsm) {
              if (this._assemblyTargetId !== bestAsm.target.id) { this._assemblyTargetId = bestAsm.target.id; this._assemblySince = now; }
              if (now - this._assemblySince > this.p.assemblyMaxWait * 1.2) {
                // holding too long (e.g. sources pinned at capacity): release and cool down
                this._assemblySince = -1; this._assemblyTargetId = null;
                this._assemblyCooldownUntil = now + 5;
              } else {
                assemblyHold = true;
              }
            } else { this._assemblySince = -1; this._assemblyTargetId = null; }
          }
        }
      }

      for (const id of this._reserved.keys()) usedSources.add(id);
      for (const s of this.schedule) usedSources.add(s.srcId);

      if (!executedWave) {
        const stagedBoss = this.swarmStageBossFinish(own, enemies); // staging always allowed (it is forward accumulation)
        if (!stagedBoss) this.swarmGarrisonWeak(own, sources);
        if (!assemblyHold && !stagedBoss) this.swarmPokeFullSources(own, enemies);
      }
      this.swarmStartIdleLabs(usedSources);
      this.swarmTryUpgrades();
      this.setState('evaluate', 0);
    } finally {
      this._swarmPktCache = null;
    }
  }

  update(dt: number) {
    this.snipeExecutePending();
    this.observeTimer += dt;
    if (this.observeTimer >= 0.4) {
      this.observeTimer = 0;
      this.snipeObserveBossSends();
      this.sampleBoss();
      if (this.engine === 'observe' && this.sim.elapsedTime > this.P.startDelay && this.sim.elapsedTime < this.P.classifyAt) {
        this.maybeEarlyHoard(this.sim.elapsedTime);
      }
    }
    if (this.sim.elapsedTime <= this.P.startDelay) { this.snipeTimer += dt; return; }
    const now = this.sim.elapsedTime;
    if (!this.classify12Done && now >= this.P.classifyAt) {
      this.classify12Done = true;
      this.diagnostics.classifyAt12 = this.classifyProfile(now);
      this.diagnostics.signalsAt12 = this.signals(now);
    }
    if (this.engine === 'observe') {
      this.observeTicks++;
      if (now >= this.P.classifyAt) {
        this.commitAtClassification(now);
      } else {
        this.maybeEarlyStrike(now);
      }
    }
    if (this.engine === 'observe') {
      this.snipeTimer += dt;
      if (this.snipeTimer >= this.P.tickInterval) { this.snipeTimer = 0; this.snipeDefend(); }
      return;
    }
    this.maybeReclassify(now);
    if (this.engine === 'snipe') {
      this.snipeTimer += dt;
      if (this.snipeTimer >= this.P.tickInterval) {
        this.snipeTimer = 0;
        this.snipeTicks++;
        this.snipeDecide();
      }
      if (this.schedule.length) {
        this.swarmTimer += dt;
        if (this.swarmTimer >= this.swarmInterval) { this.swarmTimer = 0; this.swarmProcessSchedule(); }
      }
    } else if (this.engine === 'swarm') {
      this.swarmTimer += dt;
      if (this.swarmTimer >= this.swarmInterval) {
        this.swarmTimer = 0;
        this.swarmTicks++;
        this.swarmThink();
      }
    }
  }
}

export class AIManager {
  private readonly sim: GameSimulation;
  private readonly rng: Rng;
  private readonly bots: BaseBot[] = [];
  private voronoiCache: Map<FactionColor, BuildingEntity[]> | null = null;

  public getClosestNeutralBuildings(color: FactionColor): BuildingEntity[] {
    if (!this.voronoiCache) {
      this.voronoiCache = voronoiPartition(this.sim.buildings);
    }
    return [...(this.voronoiCache.get(color) ?? [])];
  }

  constructor(sim: GameSimulation, rng: Rng = Math.random) {
    this.sim = sim;
    this.rng = rng;
    for (const def of sim.level.bots) {
      this.bots.push(this.createBot(def.type, def.color));
    }
  }

  private createBot(type: BotType, color: FactionColor): BaseBot {
    const voronoi: VoronoiProvider = (c) => this.getClosestNeutralBuildings(c);
    switch (type) {
      case 'easy':
        return new EasyBot(this.sim, color, this.rng, voronoi);
      case 'expand':
        return new ExpandBot(this.sim, color, this.rng, voronoi);
      case 'defense':
        return new DefenseBot(this.sim, color, this.rng, voronoi);
      case 'lab':
        return new LabBot(this.sim, color, this.rng, voronoi);
      case 'smart':
        return new SmartBot(this.sim, color, this.rng, voronoi);
      case 'boss':
        return new BossBot(this.sim, color, this.rng, voronoi);
      case 'story':
        return new StoryBot(this.sim, color, this.rng, voronoi);
      case 'hybrid':
        return new HybridBot(this.sim, color, this.rng, voronoi);
    }
  }

  public update(dt: number): void {
    if (this.sim.elapsedTime <= AI_START_DELAY || this.bots.length === 0) {
      return;
    }
    let aliveMask = 0;
    let neededMask = 0;
    for (const bot of this.bots) neededMask |= aiFactionBit(bot.color);
    for (const b of this.sim.buildings) {
      aliveMask |= aiFactionBit(b.owner);
    }
    if ((aliveMask & neededMask) !== neededMask) {
      for (const u of this.sim.units) {
        if (u.n > 0) {
          aliveMask |= aiFactionBit(u.owner);
          if ((aliveMask & neededMask) === neededMask) break;
        }
      }
    }
    for (let i = this.bots.length - 1; i >= 0; i--) {
      const bot = this.bots[i];
      if ((aliveMask & aiFactionBit(bot.color)) === 0) {
        this.bots.splice(i, 1);
        continue;
      }
      bot.update(dt);
    }
  }
}
