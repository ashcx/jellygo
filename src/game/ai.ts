import { buildingStrength, dist2D } from './pathfinding';
import { AI_START_DELAY, DECAY_RATE, GameSimulation } from './simulation';
import type { BotType, BuildingEntity, BuildingType, FactionColor, Rng, WeaponType } from './types';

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
    const etaOf = (u: (typeof this.sim.units)[number]): number => (u.distanceRemaining * 0.8) / Math.max(1, u.speed);
    const incoming = this.sim.units
      .filter((u) => u.targetId === b.id && u.phase !== 'dead')
      .sort((a, c) => a.distanceRemaining - c.distanceRemaining);

    if (incoming.length === 0) {
      return { color: b.owner, n: b.n, attackStart: 0 };
    }

    let n = b.n;
    let owner = b.owner;
    for (const u of incoming) {
      n += this.productionDelta(b, etaOf(u));
      if (owner === u.owner) {
        n += u.n;
      } else {
        const eff = Math.floor(u.n / this.sim.getEffectiveDefense(b));
        if (eff > n) {
          owner = u.owner;
        }
        n = Math.abs(n - eff);
      }
    }

    return { color: owner, n, attackStart: etaOf(incoming[0]) };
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
    const keyOf = (b: BuildingEntity): number => dist2D(ref.x, ref.y, b.x, b.y) / 50 + buildingStrength(b);
    const sortedTargets = [...targets].sort((a, b) => Math.trunc(keyOf(a) - keyOf(b) + 0.5));
    const ownAll = this.ownBuildings();
    const pairSources: BuildingEntity[] = [];

    for (const tgt of sortedTargets) {
      const byDist = [...ownAll].sort((a, b) => Math.trunc(dist2D(a.x, a.y, tgt.x, tgt.y) - dist2D(b.x, b.y, tgt.x, tgt.y) + 0.5));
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
      this.sim.events.push({ type: 'boss_idle', x: boss.x, y: boss.y, owner: this.color });
      return;
    }

    const own = [...this.ownBuildings()].sort(
      (a, b) => Math.trunc(dist2D(a.x, a.y, boss.x, boss.y) - dist2D(b.x, b.y, boss.x, boss.y) + 0.5),
    );
    if (own.length === 1 && own[0].id === boss.id) {
      if (this.roarCounter > 15) {
        this.roarCounter = 0;
        this.sim.events.push({ type: 'boss_idle', x: boss.x, y: boss.y, owner: this.color });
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

export class AIManager {
  private readonly sim: GameSimulation;
  private readonly rng: Rng;
  private readonly bots: BaseBot[] = [];
  private voronoiCache: Map<FactionColor, BuildingEntity[]> | null = null;
  private voronoiStamp = Number.NaN;

  public getClosestNeutralBuildings(color: FactionColor): BuildingEntity[] {
    if (!this.voronoiCache || this.voronoiStamp !== this.sim.elapsedTime) {
      this.voronoiCache = voronoiPartition(this.sim.buildings);
      this.voronoiStamp = this.sim.elapsedTime;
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
    }
  }

  public update(dt: number): void {
    if (this.sim.elapsedTime <= AI_START_DELAY) {
      return;
    }
    for (let i = this.bots.length - 1; i >= 0; i--) {
      const bot = this.bots[i];
      const alive =
        this.sim.buildings.some((b) => b.owner === bot.color) ||
        this.sim.units.some((u) => u.owner === bot.color && u.n > 0);
      if (!alive) {
        this.bots.splice(i, 1);
        continue;
      }
      bot.update(dt);
    }
  }
}
