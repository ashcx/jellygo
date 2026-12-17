import type { LifetimeStats, QualityLevel, SaveStateV2 } from './types';

export interface StorageAdapter {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export const SAVE_KEY_V2 = 'jellygo_save_v2';
export const LEGACY_STARS_KEY = 'jellygo_stars_v1';
export const LEGACY_SFX_KEY = 'jg_sfx';
export const LEGACY_MUSIC_KEY = 'jg_music';
export const MAX_LEVEL = 76;
export const MAX_SKIP_TOKENS = 5;

const LIFETIME_FIELDS: Array<keyof LifetimeStats> = [
  'created_barracks',
  'created_forts',
  'created_labs',
  'upgrades',
  'upgrades_cost',
  'jellies_survived',
  'jellies_produced',
  'jellies_killed',
  'jellies_killed_fort',
  'lab_captures',
  'lab_freezes',
  'lab_infects',
  'bonuses',
  'captured_neutral',
  'captured_total',
  'maxed_barracks',
  'maxed_forts',
  'maxed_labs',
  'moves',
  'time',
  'score',
  'stars',
];

export function defaultLifetime(): LifetimeStats {
  return {
    created_barracks: 0,
    created_forts: 0,
    created_labs: 0,
    upgrades: 0,
    upgrades_cost: 0,
    jellies_survived: 0,
    jellies_produced: 0,
    jellies_killed: 0,
    jellies_killed_fort: 0,
    lab_captures: 0,
    lab_freezes: 0,
    lab_infects: 0,
    bonuses: 0,
    captured_neutral: 0,
    captured_total: 0,
    maxed_barracks: 0,
    maxed_forts: 0,
    maxed_labs: 0,
    moves: 0,
    time: 0,
    score: 0,
    stars: 0,
  };
}

function isUnlockAllQuery(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('unlockAll') === '1';
  } catch {
    return false;
  }
}

export function defaultSaveState(): SaveStateV2 {
  return {
    version: 2,
    topScores: {},
    bestStars: {},
    lifetime: defaultLifetime(),
    achievements: [],
    hat: '',
    newHats: false,
    sandboxUnlock: false,
    skipped: [],
    storySeen: false,
    sfx: true,
    music: true,
    quality: 'high',
  };
}

export function sanitizeQuality(value: unknown): QualityLevel {
  return value === 'low' || value === 'med' ? value : 'high';
}

function num(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback;
}

function isRecordableLevelId(levelId: string): boolean {
  return levelId === 'story' || levelId === 'b1' || (/^l[1-9]\d*$/.test(levelId) && levelNumber(levelId) <= MAX_LEVEL);
}

function sanitizeRecord(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!isRecordableLevelId(k)) continue;
    const n = num(v, -1);
    if (n >= 0) out[k] = n;
  }
  return out;
}

function sanitizeStars(value: unknown): Record<string, number> {
  const rec = sanitizeRecord(value);
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(rec)) out[k] = Math.min(3, v);
  return out;
}

function sanitizeStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of value) {
    if (typeof v === 'string' && v && !seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

export function levelNumber(levelId: string): number {
  return Number.parseInt(levelId.slice(1), 10);
}

function isCampaignLevelId(levelId: string): boolean {
  return levelId === 'l1' || levelId === 'b1' || (/^l[1-9]\d*$/.test(levelId) && levelNumber(levelId) <= MAX_LEVEL);
}

export interface SaveStoreOptions {
  storage?: StorageAdapter;
  onError?: (error: unknown) => void;
  lifetimeFlushMs?: number;
  /** Live sandbox override (dev mode). Defaults to the legacy `?unlockAll=1` query check. */
  isUnlockAll?: () => boolean;
}

const browserStorage: StorageAdapter = {
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
};

export class SaveStore {
  public state: SaveStateV2 = defaultSaveState();
  public errorCount = 0;
  private readonly storage: StorageAdapter;
  private readonly onError?: (error: unknown) => void;
  private readonly lifetimeFlushMs: number;
  private readonly isUnlockAllOverride?: () => boolean;
  private futureVersionBlocked = false;
  private legacyReadFailed = false;
  private sfxChoice: boolean | null = null;
  private musicChoice: boolean | null = null;
  private adoptedRaw: string | null = null;
  private adoptedOnLastSave = false;
  private mutating = false;
  private lifetimeDirty = false;
  private lifetimeRetryCount = 0;
  private pendingLifetime: LifetimeStats = defaultLifetime();
  private lifetimeSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private lastWrittenSave: string | null = null;
  private saveTokenUnsynced = false;

  constructor(options: SaveStoreOptions = {}) {
    this.storage = options.storage ?? browserStorage;
    this.onError = options.onError;
    this.lifetimeFlushMs = Math.max(0, options.lifetimeFlushMs ?? 10000);
    this.isUnlockAllOverride = options.isUnlockAll;
    const legacyReadFailed = this.load();
    const v2Raw = this.safeGet(SAVE_KEY_V2);
    if (!this.futureVersionBlocked && !legacyReadFailed && v2Raw === null) {
      this.persistBootSave();
    }
    if (!options.storage && typeof window !== 'undefined') {
      const flush = () => {
        this.flushLifetimeSave();
      };
      window.addEventListener('pagehide', flush);
      window.addEventListener('beforeunload', flush);
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          if (document.hidden) flush();
        });
      }
    }
  }

  private reportError(error: unknown): void {
    this.errorCount += 1;
    this.onError?.(error);
  }

  // undefined = read failed, null = absent
  private safeGet(key: string): string | null | undefined {
    try {
      return this.storage.getItem(key);
    } catch (error) {
      this.reportError(error);
      return undefined;
    }
  }

  private load(prefetched?: string | null): boolean {
    this.adoptedRaw = null;
    const raw = prefetched !== undefined ? prefetched : this.safeGet(SAVE_KEY_V2);
    if (raw !== undefined) this.futureVersionBlocked = false;
    if (typeof raw === 'string') {
      this.adoptedRaw = raw;
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object' && parsed.version === 2) {
          this.state = this.sanitize(parsed);
          this.lastWrittenSave = raw;
          this.legacyReadFailed = false;
          this.sfxChoice = null;
          this.musicChoice = null;
          this.lifetimeRetryCount = 0;
          return false;
        }
        if (parsed && typeof parsed === 'object' && typeof parsed.version === 'number' && parsed.version > 2) {
          this.futureVersionBlocked = true;
          this.legacyReadFailed = false;
          this.sfxChoice = null;
          this.musicChoice = null;
          this.lastWrittenSave = raw;
          this.state = defaultSaveState();
          this.reportError(new Error('unsupported save version'));
          return false;
        }
        this.reportError(new Error('unsupported save version'));
      } catch (error) {
        this.reportError(error);
      }
    }
    this.state = defaultSaveState();
    if (this.sfxChoice !== null) this.state.sfx = this.sfxChoice;
    if (this.musicChoice !== null) this.state.music = this.musicChoice;
    const legacyFailed = this.migrateLegacy();
    this.legacyReadFailed = legacyFailed;
    return legacyFailed;
  }

  private persistBootSave(): void {
    const serialized = JSON.stringify(this.state);
    try {
      this.storage.setItem(SAVE_KEY_V2, serialized);
    } catch (error) {
      this.reportError(error);
      if (this.safeGet(SAVE_KEY_V2) !== serialized) {
        this.saveTokenUnsynced = true;
        return;
      }
    }
    this.lastWrittenSave = serialized;
  }

  private sanitize(parsed: Record<string, unknown>): SaveStateV2 {
    const lifetime = defaultLifetime();
    const rawLifetime = parsed.lifetime;
    if (rawLifetime && typeof rawLifetime === 'object') {
      const src = rawLifetime as Record<string, unknown>;
      for (const field of LIFETIME_FIELDS) lifetime[field] = num(src[field], 0);
    }
    return {
      version: 2,
      topScores: sanitizeRecord(parsed.topScores),
      bestStars: sanitizeStars(parsed.bestStars),
      lifetime,
      achievements: sanitizeStrings(parsed.achievements),
      hat: typeof parsed.hat === 'string' ? parsed.hat : '',
      newHats: parsed.newHats === true,
      sandboxUnlock: parsed.sandboxUnlock === true,
      skipped: sanitizeStrings(parsed.skipped).filter((id) => id !== 'l76' && /^l[1-9]\d*$/.test(id) && levelNumber(id) <= MAX_LEVEL),
      storySeen: parsed.storySeen === true,
      sfx: parsed.sfx !== false,
      music: parsed.music !== false,
      quality: sanitizeQuality(parsed.quality),
    };
  }

  private migrateLegacy(): boolean {
    let failed = false;
    const starsRaw = this.safeGet(LEGACY_STARS_KEY);
    if (starsRaw === undefined) failed = true;
    if (typeof starsRaw === 'string') {
      try {
        const legacyStars = sanitizeStars(JSON.parse(starsRaw) as unknown);
        for (const [lvl, stars] of Object.entries(legacyStars)) {
          const cur = this.state.bestStars[lvl];
          if (cur === undefined || stars > cur) this.state.bestStars[lvl] = stars;
        }
      } catch (error) {
        this.reportError(error);
      }
    }
    const sfxRaw = this.safeGet(LEGACY_SFX_KEY);
    if (sfxRaw === undefined) failed = true;
    if (typeof sfxRaw === 'string' && this.sfxChoice === null) this.state.sfx = sfxRaw !== '0';
    const musicRaw = this.safeGet(LEGACY_MUSIC_KEY);
    if (musicRaw === undefined) failed = true;
    if (typeof musicRaw === 'string' && this.musicChoice === null) this.state.music = musicRaw !== '0';
    return failed;
  }

  private clearLifetimeSaveTimer(): void {
    if (this.lifetimeSaveTimer !== null) {
      clearTimeout(this.lifetimeSaveTimer);
      this.lifetimeSaveTimer = null;
    }
  }

  private scheduleLifetimeSave(): void {
    if (this.lifetimeSaveTimer !== null) return;
    this.lifetimeSaveTimer = setTimeout(() => {
      this.lifetimeSaveTimer = null;
      this.flushLifetimeSave();
    }, this.lifetimeFlushMs);
    const maybeTimer = this.lifetimeSaveTimer as { unref?: () => void };
    if (typeof maybeTimer?.unref === 'function') {
      maybeTimer.unref();
    }
  }

  private failSave(): boolean {
    if (this.lifetimeDirty && !this.futureVersionBlocked && this.lifetimeRetryCount < 5) {
      this.lifetimeRetryCount += 1;
      this.scheduleLifetimeSave();
    }
    return false;
  }

  public flushLifetimeSave(): boolean {
    this.clearLifetimeSaveTimer();
    if (!this.lifetimeDirty) return false;
    return this.save();
  }

  private adoptBlob(raw: string | null): boolean {
    this.adoptedOnLastSave = true;
    if (raw === null) {
      this.sfxChoice = null;
      this.musicChoice = null;
    }
    this.load(raw);
    this.lastWrittenSave = this.adoptedRaw ?? raw;
    if (raw === null && !this.mutating) {
      this.lifetimeDirty = false;
      this.pendingLifetime = defaultLifetime();
      this.lifetimeRetryCount = 0;
      return false;
    }
    if (this.lifetimeDirty) {
      for (const field of LIFETIME_FIELDS) this.state.lifetime[field] += this.pendingLifetime[field];
      return this.failSave();
    }
    this.lifetimeRetryCount = 0;
    return false;
  }

  public save(): boolean {
    this.clearLifetimeSaveTimer();
    this.adoptedOnLastSave = false;
    if (this.saveTokenUnsynced) {
      this.saveTokenUnsynced = false;
      const unsyncedRaw = this.safeGet(SAVE_KEY_V2);
      if (unsyncedRaw === undefined) {
        this.saveTokenUnsynced = true;
        return this.failSave();
      }
      if (typeof unsyncedRaw === 'string') return this.adoptBlob(unsyncedRaw);
      this.lastWrittenSave = null;
    }
    const current = this.safeGet(SAVE_KEY_V2);
    if (current === undefined) return this.failSave();
    if (current !== this.lastWrittenSave) return this.adoptBlob(current);
    if (this.futureVersionBlocked) return false;
    if (this.legacyReadFailed) {
      if (this.migrateLegacy()) return this.failSave();
      this.legacyReadFailed = false;
      const confirm = this.safeGet(SAVE_KEY_V2);
      if (confirm === undefined) return this.failSave();
      if (confirm !== this.lastWrittenSave) return this.adoptBlob(confirm);
    }
    const serialized = JSON.stringify(this.state);
    try {
      this.storage.setItem(SAVE_KEY_V2, serialized);
    } catch (error) {
      this.reportError(error);
      if (this.safeGet(SAVE_KEY_V2) !== serialized) return this.failSave();
    }
    this.lastWrittenSave = serialized;
    this.lifetimeDirty = false;
    this.lifetimeRetryCount = 0;
    this.pendingLifetime = defaultLifetime();
    this.sfxChoice = null;
    this.musicChoice = null;
    return true;
  }

  private mutateAndSave(apply: () => void): boolean {
    this.mutating = true;
    try {
      apply();
      const ok = this.save();
      if (!ok && this.adoptedOnLastSave && !this.futureVersionBlocked) {
        apply();
        return this.save();
      }
      return ok;
    } finally {
      this.mutating = false;
    }
  }

  public resetProgress(): void {
    this.clearLifetimeSaveTimer();
    this.lifetimeDirty = false;
    this.pendingLifetime = defaultLifetime();
    const { sfx, music, quality } = this.state;
    this.futureVersionBlocked = false;
    this.legacyReadFailed = false;
    this.lifetimeRetryCount = 0;
    this.state = defaultSaveState();
    this.state.sfx = sfx;
    this.state.music = music;
    this.state.quality = quality;
    this.sfxChoice = sfx;
    this.musicChoice = music;
    this.lastWrittenSave = this.safeGet(SAVE_KEY_V2) ?? null;
    this.saveTokenUnsynced = false;
    this.save();
  }

  public setQuality(quality: QualityLevel): void {
    this.mutateAndSave(() => {
      this.state.quality = sanitizeQuality(quality);
    });
  }

  public setHat(hat: string): void {
    this.mutateAndSave(() => {
      this.state.hat = hat;
    });
  }

  public setSandboxUnlock(on: boolean): void {
    this.mutateAndSave(() => {
      this.state.sandboxUnlock = on;
    });
  }

  public setAudioPrefs(prefs: { sfx?: boolean; music?: boolean }): void {
    this.mutateAndSave(() => {
      if (prefs.sfx !== undefined) {
        this.state.sfx = prefs.sfx;
        this.sfxChoice = prefs.sfx;
      }
      if (prefs.music !== undefined) {
        this.state.music = prefs.music;
        this.musicChoice = prefs.music;
      }
    });
  }

  public setNewHats(on: boolean): void {
    this.mutateAndSave(() => {
      this.state.newHats = on;
    });
  }

  public setStorySeen(seen = true): void {
    this.mutateAndSave(() => {
      this.state.storySeen = seen;
    });
  }

  public hasAchievement(name: string): boolean {
    return this.state.achievements.includes(name);
  }

  public unlockAchievement(name: string, opts: { mappedHat?: boolean } = {}): boolean {
    if (this.hasAchievement(name)) return false;
    return this.mutateAndSave(() => {
      if (!this.state.achievements.includes(name)) {
        this.state.achievements.push(name);
      }
      if (opts.mappedHat) this.state.newHats = true;
    });
  }

  public addLifetimeDelta(delta: Partial<LifetimeStats>): void {
    let changed = false;
    for (const field of LIFETIME_FIELDS) {
      const amount = delta[field];
      if (amount !== undefined && Number.isFinite(amount) && amount !== 0) {
        const inc = Math.trunc(amount);
        if (inc !== 0) {
          this.state.lifetime[field] += inc;
          this.pendingLifetime[field] += inc;
          changed = true;
        }
      }
    }
    if (changed) {
      this.lifetimeDirty = true;
      if (this.lifetimeRetryCount < 5) {
        this.scheduleLifetimeSave();
      }
    }
  }

  public completed(levelId: string): boolean {
    return this.isSkipped(levelId) || Object.prototype.hasOwnProperty.call(this.state.topScores, levelId) || (this.state.bestStars[levelId] ?? 0) > 0;
  }

  public isSkipped(levelId: string): boolean {
    return this.state.skipped.includes(levelId);
  }

  public recordVictory(levelId: string, score: number, stars: number, timeSec: number, survived: number): void {
    if (!isRecordableLevelId(levelId)) return;
    const cleanScore = num(score, 0);
    const cleanStars = Math.min(3, num(stars, 0));
    const cleanTime = num(timeSec, 0);
    const cleanSurvived = num(survived, 0);
    let appliedDelta = false;
    this.mutateAndSave(() => {
      const prevTop = this.state.topScores[levelId];
      if (prevTop === undefined || cleanScore > prevTop) this.state.topScores[levelId] = cleanScore;
      if (cleanStars > (this.state.bestStars[levelId] ?? 0)) this.state.bestStars[levelId] = cleanStars;
      const skipIndex = this.state.skipped.indexOf(levelId);
      if (skipIndex !== -1) this.state.skipped.splice(skipIndex, 1);
      if (!appliedDelta) {
        this.pendingLifetime.score += cleanScore;
        this.pendingLifetime.time += cleanTime;
        this.pendingLifetime.jellies_survived += cleanSurvived;
        this.lifetimeDirty = true;
        this.state.lifetime.score += cleanScore;
        this.state.lifetime.time += cleanTime;
        this.state.lifetime.jellies_survived += cleanSurvived;
        appliedDelta = true;
      }
    });
  }

  public recordDefeat(timeSec: number, survived: number): void {
    const cleanTime = num(timeSec, 0);
    const cleanSurvived = num(survived, 0);
    let appliedDelta = false;
    this.mutateAndSave(() => {
      if (!appliedDelta) {
        this.pendingLifetime.time += cleanTime;
        this.pendingLifetime.jellies_survived += cleanSurvived;
        this.lifetimeDirty = true;
        this.state.lifetime.time += cleanTime;
        this.state.lifetime.jellies_survived += cleanSurvived;
        appliedDelta = true;
      }
    });
  }

  public totalScore(): number {
    return Object.values(this.state.topScores).reduce((acc, v) => acc + v, 0);
  }

  public canSkip(levelId: string): boolean {
    if (this.state.skipped.length >= MAX_SKIP_TOKENS) return false;
    if (levelId === 'story' || levelId === 'b1' || levelId === 'l45' || levelId === 'l75' || levelId === 'l76') return false;
    if (!/^l[1-9]\d*$/.test(levelId) || levelNumber(levelId) > MAX_LEVEL) return false;
    return !this.completed(levelId);
  }

  public skipTokens(): number {
    return MAX_SKIP_TOKENS - this.state.skipped.length;
  }

  public skipLevel(levelId: string): boolean {
    if (!this.canSkip(levelId)) return false;
    return this.mutateAndSave(() => {
      if (!this.state.skipped.includes(levelId)) {
        this.state.skipped.push(levelId);
      }
    });
  }

  public isSandboxActive(): boolean {
    if (this.state.sandboxUnlock) return true;
    return this.isUnlockAllOverride ? this.isUnlockAllOverride() : isUnlockAllQuery();
  }

  public isUnlocked(levelId: string): boolean {
    if (!isCampaignLevelId(levelId)) return false;
    if (this.isSandboxActive()) return true;
    if (levelId === 'l1' || levelId === 'b1') return true;
    if (this.completed(levelId)) return true;
    const n = levelNumber(levelId);
    return n > 1 && this.completed(`l${n - 1}`);
  }

  public firstUncompleted(): string {
    for (let i = 1; i <= MAX_LEVEL; i++) {
      if (!this.completed(`l${i}`)) return `l${i}`;
    }
    return `l${MAX_LEVEL}`;
  }

  public markerLevel(): string {
    if (this.completed(`l${MAX_LEVEL}`) && this.state.skipped.length > 0) return this.state.skipped[0];
    return this.firstUncompleted();
  }

  public nextSuggestedLevel(currentId: string | null, won: boolean): string {
    if (currentId && !won && currentId !== 'b1') return currentId;
    if (currentId) {
      const prefix = currentId.charAt(0);
      const next = `${prefix}${levelNumber(currentId) + 1}`;
      if (this.isUnlocked(next)) return next;
    }
    if (this.completed(`l${MAX_LEVEL}`) && this.state.skipped.length > 0) return this.state.skipped[0];
    return this.firstUncompleted();
  }
}
