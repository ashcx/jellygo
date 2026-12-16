export type FactionColor = 'blue' | 'neutral' | 'red' | 'green' | 'black' | 'orange';
export type BuildingType = 'house' | 'barracks' | 'fort' | 'lab' | 'boss';
export type WeaponType = 'freeze' | 'infect' | 'capture';
export type LabState = 'idle' | 'charging' | 'loaded';
export type BonusStat = 'production' | 'defense' | 'speed';
export type BotType = 'easy' | 'expand' | 'defense' | 'lab' | 'smart' | 'boss' | 'story' | 'hybrid';
export type QualityLevel = 'low' | 'med' | 'high';
export type Rng = () => number;

export const FACTION_HEX: Record<FactionColor, number> = {
  blue: 0x0071e1,
  neutral: 0x666666,
  red: 0xb40000,
  green: 0x008c00,
  black: 0x000000,
  orange: 0xff8a00,
};

export const FACTION_CSS: Record<FactionColor, string> = {
  blue: '#0071e1',
  neutral: '#666666',
  red: '#b40000',
  green: '#008c00',
  black: '#000000',
  orange: '#ff8a00',
};

export const FACTION_ORDER: FactionColor[] = ['blue', 'red', 'green', 'black', 'orange', 'neutral'];

export interface WeaponSpec {
  name: WeaponType;
  cost: number;
  charge: number;
}

export interface BuildingLevelConfig {
  level: number;
  cost: number;
  production: number;
  speed: number;
  defense: number;
  capacity: number;
  firerate?: number;
  weapon?: WeaponSpec;
}

export type BuildingsConfigMap = Record<BuildingType, BuildingLevelConfig[]>;

export interface LevelBuildingDef {
  id: string;
  type: BuildingType;
  level: number;
  count: number;
  owner: FactionColor;
  x: number;
  y: number;
  scale: number;
  depth: number;
}

export interface WallSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface WaypointNode {
  id: string;
  x: number;
  y: number;
  isBuilding: boolean;
}

export interface BotDef {
  color: FactionColor;
  type: BotType;
}

export interface LevelData {
  id: string;
  index: number;
  frame: number;
  backgroundId: number | null;
  buildings: LevelBuildingDef[];
  walls: WallSegment[];
  waypoints: Point2D[];
  bots: BotDef[];
  tutorialCid?: number;
}

export interface BuildingEntity {
  id: string;
  type: BuildingType;
  level: number;
  n: number;
  owner: FactionColor;
  hat: string;
  x: number;
  y: number;
  baseScale: number;
  scale: number;
  // Base stats from XML
  baseProduction: number;
  baseSpeed: number;
  baseDefense: number;
  capacity: number;
  firerate: number;
  // Bonus modifiers
  bonusProduction: number;
  bonusDefense: number;
  bonusSpeed: number;
  // Timers & state
  prodCarryTime: number;
  shootCooldown: number;
  frozen: boolean;
  infected: boolean;
  labState: LabState;
  labWeapon: WeaponType | null;
  labWeaponCost: number;
  labChargeElapsed: number;
  labChargeDuration: number;
  busyTimer: number;
  // Visual animation state
  jiggleAmp: number;
  jigglePhase: number;
  wasUpgradable: boolean;
}

export interface UnitEntity {
  id: number;
  owner: FactionColor;
  sourceId: string;
  targetId: string;
  n: number;
  maxSpeed: number;
  speed: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  ax: number;
  ay: number;
  phase: 'launching' | 'moving' | 'arriving' | 'bursting' | 'dead';
  phaseTimer: number;
  repathTimer: number;
  age: number;
  waypoints: WaypointNode[];
  distanceRemaining: number;
  radius: number;
  delayRemaining: number;
}

export interface MissileEntity {
  id: number;
  owner: FactionColor;
  sourceId: string;
  targetUnitId: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  distanceTraveled: number;
  prevDistSq: number;
  enteredRange: boolean;
  alpha: number;
}

export interface BonusEntity {
  stat: BonusStat;
  add: number;
  duration: number;
  targetBuildingId: string;
  x: number;
  y: number;
  targetY: number;
  state: 'falling' | 'landing' | 'waiting_capture' | 'active' | 'done';
  fallElapsed: number;
  fallDuration: number;
  landingElapsed: number;
  activeOwner: FactionColor | null;
  remainingTime: number;
}

export interface SimEvent {
  type:
    | 'shoot'
    | 'merge'
    | 'reinforce'
    | 'hit'
    | 'captured'
    | 'upgrade'
    | 'transform'
    | 'fort_shoot'
    | 'missile_hit'
    | 'jelly_burst'
    | 'weapon_started'
    | 'weapon_loaded'
    | 'weapon_unloaded'
    | 'weapon_fired'
    | 'bonus_created'
    | 'bonus_landed'
    | 'bonus_activated'
    | 'boss_idle'
    | 'building_help'
    | 'victory'
    | 'defeat'
    | 'decay'
    | 'upgradable_on';
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  owner?: FactionColor;
  weapon?: WeaponType;
  buildingId?: string;
  stat?: BonusStat;
  amount?: number;
}

export interface LevelStats {
  created_barracks: number;
  created_forts: number;
  created_labs: number;
  upgrades: number;
  upgrades_cost: number;
  jellies_produced: number;
  jellies_killed: number;
  jellies_killed_fort: number;
  lab_freezes: number;
  lab_captures: number;
  lab_infects: number;
  bonuses: number;
  captured_neutral: number;
  captured_total: number;
  maxed_barracks: number;
  maxed_forts: number;
  maxed_labs: number;
  moves: number;
}

export interface LifetimeStats {
  created_barracks: number;
  created_forts: number;
  created_labs: number;
  upgrades: number;
  upgrades_cost: number;
  jellies_survived: number;
  jellies_produced: number;
  jellies_killed: number;
  jellies_killed_fort: number;
  lab_captures: number;
  lab_freezes: number;
  lab_infects: number;
  bonuses: number;
  captured_neutral: number;
  captured_total: number;
  maxed_barracks: number;
  maxed_forts: number;
  maxed_labs: number;
  moves: number;
  time: number;
  score: number;
  stars: number;
}

export interface SaveStateV2 {
  version: 2;
  topScores: Record<string, number>;
  bestStars: Record<string, number>;
  lifetime: LifetimeStats;
  achievements: string[];
  hat: string;
  newHats: boolean;
  sandboxUnlock: boolean;
  skipped: string[];
  storySeen: boolean;
  sfx: boolean;
  music: boolean;
  quality?: QualityLevel;
}

export interface SimSnapshot {
  status: 'playing' | 'victory' | 'defeat';
  elapsedTime: number;
  upgrades: number;
  upgradesCost: number;
  enemiesKilled: number;
  enemiesKilledFort: number;
  capturedNeutral: number;
  score: number;
  stars: 1 | 2 | 3;
  factionTotals: Record<FactionColor, number>;
  activeFactions: FactionColor[];
}
