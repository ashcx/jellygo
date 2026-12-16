import type { GameSimulation } from './simulation';
import type { SimEvent } from './types';

const SFX_FILES = [
  'shoot1',
  'shoot2',
  'fight1',
  'fight2',
  'captured',
  'upgrade',
  'transform',
  'upgrade_arrow',
  'fort_shoot',
  'jelly_burst',
  'weapon_started',
  'weapon_charging',
  'weapon_loaded',
  'weapon_unloaded',
  'weapon_freeze',
  'weapon_infect',
  'weapon_capture',
  'bonus_created',
  'bonus_landed',
  'bonus_activated',
  'boss_idle',
  'victory',
  'defeat',
  'error',
  'btn_down',
  'btn_over',
  'scroll_left',
  'scroll_right',
  'building_over',
  'building_rejoice',
  'building_help1',
  'building_help2',
  'dialog_show',
  'dialog_hide',
  'button_error',
  'button_paper_over',
  'button_paper_down',
  'menu_screen',
  'level_screen',
  'restart_message',
  'result_tick',
  'achievement',
  'good',
] as const;

export type SfxName = (typeof SFX_FILES)[number];
export type MusicTrack = 1 | 2 | 3 | 'story' | 'menu';

const MUSIC_BASE_VOLUME = 0.35;
const MIN_SFX_INTERVAL_MS = 28;
const MAX_ACTIVE_VOICES = 14;
const TARGET_SFX_PEAK = 0.72;
const MAX_NORM_GAIN = 6.0;
const MIN_NORM_GAIN = 0.65;
const MUSIC_FETCH_TIMEOUT_MS = 8000;
const PENDING_EXPIRY_MS = 5000;

export interface SoundManagerOptions {
  sfxEnabled?: boolean;
  musicEnabled?: boolean;
  autoPrefetch?: boolean;
  onSfxChange?: (on: boolean) => void;
  onMusicChange?: (on: boolean) => void;
}

function legacyPref(key: string): boolean {
  try {
    return localStorage.getItem(key) !== '0';
  } catch {
    return true;
  }
}

export class SoundManager {
  private ctx: AudioContext | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private rawBuffers = new Map<SfxName, ArrayBuffer>();
  private rawFetches = new Map<SfxName, Promise<ArrayBuffer | null>>();
  private prefetchStarted = false;
  private decodeNeeded = false;
  private decodePromise: Promise<void> | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private normGains = new Map<string, number>();
  private pendingPlays = new Map<SfxName, { volume: number; playbackRate: number; expiresAt: number }>();
  private pendingRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private musicGain: GainNode | null = null;
  private musicSource: AudioBufferSourceNode | null = null;
  private musicBuffer: AudioBuffer | null = null;
  private musicBufferTrack: MusicTrack | null = null;
  private musicTrack: MusicTrack = 'menu';
  private musicActiveTrack: MusicTrack | null = null;
  private musicLoadToken = 0;
  private musicHidden = typeof document !== 'undefined' ? document.hidden : false;
  private musicIntended = false;
  private musicLoads = new Map<MusicTrack, Promise<AudioBuffer | null>>();
  private musicDucked = false;
  private musicFadingOut = false;
  private musicPausedOffset = 0;
  private musicStartedCtxTime = 0;
  private musicPlayingState = false;
  private pausedByVisibility = false;
  private musicVolStart = 0;
  private musicVolTarget = 0;
  private musicFadeStartMs = 0;
  private musicFadeDurMs = 0;
  private musicFadeEndTimer: ReturnType<typeof setTimeout> | null = null;
  private musicFadeToken = 0;
  private chargingSource: AudioBufferSourceNode | null = null;
  private chargingRelease: (() => void) | null = null;
  private chargingStarts = 0;
  private lastPlayAt = new Map<string, number>();
  private activeVoices = 0;
  private droppedUnloaded = 0;
  private droppedSuspended = 0;
  private droppedThrottled = 0;
  private unlocked = false;

  public sfxEnabled: boolean;
  public musicEnabled: boolean;
  private readonly onSfxChange?: (on: boolean) => void;
  private readonly onMusicChange?: (on: boolean) => void;

  constructor(options: SoundManagerOptions = {}) {
    this.sfxEnabled = options.sfxEnabled ?? legacyPref('jg_sfx');
    this.musicEnabled = options.musicEnabled ?? legacyPref('jg_music');
    this.onSfxChange = options.onSfxChange;
    this.onMusicChange = options.onMusicChange;
    if (options.autoPrefetch !== false) {
      void this.prefetchRaw();
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        this.musicHidden = document.hidden;
        if (document.hidden) {
          if (this.musicPlayingState) {
            this.pausedByVisibility = true;
            this.pauseMusicPlayback();
          }
        } else if (this.pausedByVisibility) {
          this.pausedByVisibility = false;
          this.resumeMusicPlayback();
        }
      });
    }
  }

  public startBackgroundPrefetch(): void {
    void this.prefetchRaw();
  }

  private fetchRaw(name: SfxName): Promise<ArrayBuffer | null> {
    const cached = this.rawBuffers.get(name);
    if (cached) return Promise.resolve(cached);
    const inflight = this.rawFetches.get(name);
    if (inflight) return inflight;
    if (typeof fetch !== 'function') return Promise.resolve(null);
    const req = (async () => {
      try {
        const res = await fetch(`./assets/sounds/${name}.opus`);
        if (!res.ok) return null;
        const arr = await res.arrayBuffer();
        this.rawBuffers.set(name, arr);
        return arr;
      } catch {
        return null;
      } finally {
        this.rawFetches.delete(name);
      }
    })();
    this.rawFetches.set(name, req);
    return req;
  }

  private async prefetchRaw(): Promise<void> {
    if (this.prefetchStarted || typeof window === 'undefined' || typeof fetch !== 'function') return;
    this.prefetchStarted = true;
    const BATCH_SIZE = 2;
    for (let i = 0; i < SFX_FILES.length; i += BATCH_SIZE) {
      const batch = SFX_FILES.slice(i, i + BATCH_SIZE);
      await Promise.all(batch.map((name) => this.fetchRaw(name)));
      if (i + BATCH_SIZE < SFX_FILES.length) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    if (this.ctx) {
      void this.decodeAll();
    }
  }

  private ensureAudioGraph(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        const ctx = new AudioCtx();
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -10;
        compressor.knee.value = 12;
        compressor.ratio.value = 6;
        compressor.attack.value = 0.003;
        compressor.release.value = 0.12;
        compressor.connect(ctx.destination);
        this.ctx = ctx;
        this.compressor = compressor;
        ctx.addEventListener?.('statechange', () => {
          if (ctx.state === 'running') {
            this.flushAllPendingPlays();
          }
        });
      } catch {
        this.ctx = null;
        this.compressor = null;
        return null;
      }
    }
    return this.ctx;
  }

  public unlock(): void {
    const ctx = this.ensureAudioGraph();
    if (!ctx) return;
    const firstUnlock = !this.unlocked;
    this.unlocked = true;
    if (ctx.state === 'suspended') {
      void ctx.resume().then(() => this.flushAllPendingPlays()).catch(() => {});
    }
    if (!this.prefetchStarted) {
      void this.prefetchRaw();
    }
    void this.decodeAll();
    if (
      this.musicEnabled &&
      (firstUnlock || this.musicIntended) &&
      !this.musicPlayingState &&
      !this.musicLoads.has(this.musicTrack)
    ) {
      this.startMusic(this.musicTrack);
    }
  }

  private computePeakGain(buf: AudioBuffer): number {
    let maxAbs = 0;
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < data.length; i++) {
        const a = Math.abs(data[i]);
        if (a > maxAbs) maxAbs = a;
      }
    }
    if (maxAbs < 0.01) return 1;
    return Math.max(MIN_NORM_GAIN, Math.min(MAX_NORM_GAIN, TARGET_SFX_PEAK / maxAbs));
  }

  private clearPendingRetryTimer(): void {
    if (this.pendingRetryTimer !== null) {
      clearTimeout(this.pendingRetryTimer);
      this.pendingRetryTimer = null;
    }
  }

  private schedulePendingFlush(): void {
    if (this.pendingPlays.size === 0 || !this.sfxEnabled) {
      this.clearPendingRetryTimer();
      return;
    }
    if (this.pendingRetryTimer !== null) return;
    this.pendingRetryTimer = setTimeout(() => {
      this.pendingRetryTimer = null;
      this.flushAllPendingPlays();
    }, MIN_SFX_INTERVAL_MS);
    if (typeof this.pendingRetryTimer === 'object' && this.pendingRetryTimer && 'unref' in this.pendingRetryTimer) {
      (this.pendingRetryTimer as { unref: () => void }).unref();
    }
  }

  private tryStartSfx(
    name: SfxName,
    volume: number,
    playbackRate: number,
    bypassIntervalThrottle = false,
  ): 'played' | 'throttled' | 'unavailable' | 'threw' {
    if (!this.sfxEnabled) return 'unavailable';
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return 'unavailable';
    const buf = this.buffers.get(name);
    if (!buf) return 'unavailable';

    const now = performance.now();
    const last = this.lastPlayAt.get(name) ?? -Infinity;
    if ((!bypassIntervalThrottle && now - last < MIN_SFX_INTERVAL_MS) || this.activeVoices >= MAX_ACTIVE_VOICES) {
      this.droppedThrottled++;
      return 'throttled';
    }

    let counted = false;
    try {
      const src = ctx.createBufferSource();
      const gain = ctx.createGain();
      const norm = this.normGains.get(name) ?? 1;
      gain.gain.value = Math.min(2.8, volume * norm);
      src.buffer = buf;
      src.playbackRate.value = playbackRate;
      src.connect(gain);
      gain.connect(this.compressor ?? ctx.destination);
      let ended = false;
      src.onended = () => {
        ended = true;
        if (counted) {
          counted = false;
          this.activeVoices = Math.max(0, this.activeVoices - 1);
          if (this.pendingPlays.size > 0) {
            this.flushAllPendingPlays();
          }
        }
      };
      src.start();
      this.lastPlayAt.set(name, now);
      if (!ended) {
        counted = true;
        this.activeVoices++;
      }
      this.playCounts.set(name, (this.playCounts.get(name) ?? 0) + 1);
      return 'played';
    } catch {
      if (counted) {
        counted = false;
        this.activeVoices = Math.max(0, this.activeVoices - 1);
      }
      return 'threw';
    }
  }

  private flushPendingPlay(name: SfxName): void {
    const pending = this.pendingPlays.get(name);
    if (!pending) return;
    if (Date.now() > pending.expiresAt) {
      this.pendingPlays.delete(name);
      return;
    }
    if (!this.sfxEnabled) return;
    if (!this.ctx || this.ctx.state === 'suspended') {
      void this.ctx?.resume().then(() => this.flushAllPendingPlays()).catch(() => {});
      return;
    }
    if (!this.buffers.has(name)) return;
    const outcome = this.tryStartSfx(name, pending.volume, pending.playbackRate, true);
    if (outcome === 'played') {
      this.pendingPlays.delete(name);
      if (this.pendingPlays.size === 0) {
        this.clearPendingRetryTimer();
      }
      return;
    }
    this.schedulePendingFlush();
  }

  private flushAllPendingPlays(): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    for (const name of [...this.pendingPlays.keys()]) {
      this.flushPendingPlay(name);
    }
    if (this.pendingPlays.size > 0 && this.sfxEnabled) {
      this.schedulePendingFlush();
    } else {
      this.clearPendingRetryTimer();
    }
  }

  private decodeAll(): Promise<void> {
    if (!this.ctx) return Promise.resolve();
    if (this.decodePromise) {
      this.decodeNeeded = true;
      return this.decodePromise;
    }
    this.decodePromise = (async () => {
      try {
        do {
          this.decodeNeeded = false;
          const CHUNK_SIZE = 6;
          for (let i = 0; i < SFX_FILES.length; i += CHUNK_SIZE) {
            const chunk = SFX_FILES.slice(i, i + CHUNK_SIZE);
            await Promise.all(
              chunk.map(async (name) => {
                if (!this.ctx) return;
                if (this.buffers.has(name)) {
                  this.flushPendingPlay(name);
                  return;
                }
                const raw = await this.fetchRaw(name);
                if (!raw || !this.ctx) return;
                try {
                  const buf = await this.ctx.decodeAudioData(raw.slice(0));
                  this.buffers.set(name, buf);
                  this.normGains.set(name, this.computePeakGain(buf));
                  this.flushPendingPlay(name);
                } catch {
                  this.pendingPlays.delete(name);
                }
              }),
            );
            if (i + CHUNK_SIZE < SFX_FILES.length) {
              await new Promise<void>((resolve) => setTimeout(resolve, 0));
            }
          }
        } while (this.decodeNeeded);
      } finally {
        this.decodePromise = null;
        const now = Date.now();
        for (const [k, v] of this.pendingPlays) {
          if (now > v.expiresAt) this.pendingPlays.delete(k);
        }
      }
    })();
    return this.decodePromise;
  }

  public playCounts = new Map<string, number>();

  public play(name: SfxName, volume = 0.65, playbackRate = 1, retryLeft = 1): void {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureAudioGraph();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      this.droppedSuspended++;
      if (retryLeft > 0) {
        this.pendingPlays.set(name, { volume, playbackRate, expiresAt: Date.now() + PENDING_EXPIRY_MS });
        if (!this.buffers.has(name)) {
          void this.decodeAll();
        }
      }
      void ctx.resume().then(() => this.flushAllPendingPlays()).catch(() => {});
      return;
    }
    const buf = this.buffers.get(name);
    if (!buf) {
      this.droppedUnloaded++;
      if (retryLeft > 0) {
        this.pendingPlays.set(name, { volume, playbackRate, expiresAt: Date.now() + PENDING_EXPIRY_MS });
        void this.decodeAll();
      }
      return;
    }
    const outcome = this.tryStartSfx(name, volume, playbackRate, false);
    if (outcome === 'threw' && retryLeft > 0) {
      this.pendingPlays.set(name, { volume, playbackRate, expiresAt: Date.now() + PENDING_EXPIRY_MS });
      this.schedulePendingFlush();
    }
  }

  private musicUrl(track: MusicTrack): string {
    return track === 'story'
      ? './assets/sounds/story_music.opus'
      : track === 'menu'
        ? './assets/sounds/menu_screen.opus'
        : `./assets/sounds/music${track}.opus`;
  }

  private async fetchAndDecodeMusic(track: MusicTrack, ctx: AudioContext): Promise<AudioBuffer | null> {
    if (typeof fetch !== 'function') return null;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const url = this.musicUrl(track);
      const load = (async () => {
        const res = await fetch(url, controller ? { signal: controller.signal } : undefined);
        if (!res.ok) return null;
        return await res.arrayBuffer();
      })();
      void load.catch(() => {});
      const raw = await Promise.race([
        load,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => {
            controller?.abort();
            resolve(null);
          }, MUSIC_FETCH_TIMEOUT_MS);
        }),
      ]);
      if (!raw || raw.byteLength === 0) return null;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      return await Promise.race([
        ctx.decodeAudioData(raw.slice(0)),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), MUSIC_FETCH_TIMEOUT_MS);
        }),
      ]);
    } catch {
      return null;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  private loadMusic(track: MusicTrack, ctx: AudioContext): Promise<AudioBuffer | null> {
    const existing = this.musicLoads.get(track);
    if (existing) return existing;
    const req = this.fetchAndDecodeMusic(track, ctx);
    this.musicLoads.set(track, req);
    void req.then(
      () => {
        if (this.musicLoads.get(track) === req) this.musicLoads.delete(track);
      },
      () => {
        if (this.musicLoads.get(track) === req) this.musicLoads.delete(track);
      },
    );
    return req;
  }

  private getLiveMusicOffset(): number {
    if (!this.musicBuffer || this.musicBuffer.duration <= 0) return 0;
    if (!this.musicPlayingState || !this.musicSource || !this.ctx) {
      return this.musicPausedOffset % this.musicBuffer.duration;
    }
    const elapsed = Math.max(0, this.ctx.currentTime - this.musicStartedCtxTime);
    return (this.musicPausedOffset + elapsed) % this.musicBuffer.duration;
  }

  private currentMusicVolume(): number {
    if (!this.musicPlayingState || !this.musicSource) return 0;
    if (this.musicFadeDurMs <= 0) return this.musicVolTarget;
    const t = Math.max(0, Math.min(1, (performance.now() - this.musicFadeStartMs) / this.musicFadeDurMs));
    return this.musicVolStart + (this.musicVolTarget - this.musicVolStart) * t;
  }

  private stopMusicNode(preserveOffset: boolean): void {
    if (this.musicFadeEndTimer !== null) {
      clearTimeout(this.musicFadeEndTimer);
      this.musicFadeEndTimer = null;
    }
    if (this.musicSource) {
      if (preserveOffset && this.ctx && this.musicBuffer && this.musicBuffer.duration > 0) {
        this.musicPausedOffset = this.getLiveMusicOffset();
      } else if (!preserveOffset) {
        this.musicPausedOffset = 0;
      }
      const src = this.musicSource;
      this.musicSource = null;
      src.onended = null;
      try {
        src.stop();
      } catch {
        // Ignore already-stopped source
      }
      try {
        src.disconnect();
      } catch {
        // Ignore disconnect error
      }
    } else if (!preserveOffset) {
      this.musicPausedOffset = 0;
    }
    this.musicPlayingState = false;
    this.musicVolStart = 0;
    this.musicVolTarget = 0;
    this.musicFadeDurMs = 0;
  }

  private beginMusicPlayback(track: MusicTrack, buf: AudioBuffer, fadeSeconds: number): void {
    const ctx = this.ensureAudioGraph();
    if (!ctx || !this.musicEnabled || !this.unlocked || this.musicTrack !== track) return;
    if (this.musicHidden) {
      this.pausedByVisibility = true;
      return;
    }
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    this.stopMusicNode(true);
    if (!this.musicGain) {
      const g = ctx.createGain();
      g.gain.value = 0;
      g.connect(this.compressor ?? ctx.destination);
      this.musicGain = g;
    }

    const dur = buf.duration > 0 ? buf.duration : 0;
    const offset = dur > 0 ? this.musicPausedOffset % dur : 0;
    try {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      src.connect(this.musicGain);
      const t0 = ctx.currentTime;
      this.musicGain.gain.cancelScheduledValues(t0);
      this.musicGain.gain.setValueAtTime(0, t0);
      this.musicSource = src;
      this.musicActiveTrack = track;
      this.musicStartedCtxTime = t0;
      this.musicPlayingState = true;
      this.musicVolStart = 0;
      this.musicVolTarget = 0;
      this.musicFadeDurMs = 0;
      src.start(0, offset);
      this.fadeMusicTo(MUSIC_BASE_VOLUME * (this.musicDucked ? 0.5 : 1), fadeSeconds);
    } catch {
      this.stopMusicNode(false);
    }
  }

  public pauseMusicPlayback(): void {
    this.musicLoadToken++;
    this.musicFadeToken++;
    this.musicFadingOut = false;
    this.stopMusicNode(true);
  }

  public resumeMusicPlayback(): void {
    if (!this.musicEnabled || !this.unlocked || !this.musicIntended || this.musicFadingOut) return;
    this.startMusic(this.musicTrack);
  }

  public startMusic(track: MusicTrack): void {
    this.musicTrack = track;
    this.musicIntended = true;
    this.musicFadingOut = false;
    this.pausedByVisibility = false;
    if (!this.musicEnabled || !this.unlocked) return;
    const ctx = this.ensureAudioGraph();
    if (!ctx) return;

    if (this.musicSource && this.musicActiveTrack === track) {
      this.fadeMusicTo(MUSIC_BASE_VOLUME * (this.musicDucked ? 0.5 : 1), 0.4);
      return;
    }

    if (this.musicBuffer && this.musicBufferTrack === track) {
      this.beginMusicPlayback(track, this.musicBuffer, 0.4);
      return;
    }

    // Keep strictly one decoded track buffer in memory at a time.
    const token = ++this.musicLoadToken;
    this.stopMusicNode(false);
    this.musicBuffer = null;
    this.musicBufferTrack = null;
    this.musicActiveTrack = track;

    void this.loadMusic(track, ctx).then((decoded) => {
      if (token !== this.musicLoadToken || !this.musicEnabled || !this.unlocked || this.musicTrack !== track) {
        return;
      }
      if (!decoded) {
        if (this.musicActiveTrack === track) this.musicActiveTrack = null;
        return;
      }
      this.musicBuffer = decoded;
      this.musicBufferTrack = track;
      this.musicPausedOffset = 0;
      this.beginMusicPlayback(track, decoded, 1.0);
    });
  }

  public stopMusic(clearBuffer = true): void {
    this.musicLoadToken++;
    this.musicFadeToken++;
    this.musicFadingOut = false;
    this.musicIntended = false;
    this.pausedByVisibility = false;
    this.stopMusicNode(!clearBuffer);
    if (clearBuffer) {
      this.musicBuffer = null;
      this.musicBufferTrack = null;
      this.musicActiveTrack = null;
    }
  }

  private fadeMusicTo(target: number, seconds: number, onDone?: () => void): void {
    const token = ++this.musicFadeToken;
    if (this.musicFadeEndTimer !== null) {
      clearTimeout(this.musicFadeEndTimer);
      this.musicFadeEndTimer = null;
    }
    const ctx = this.ctx;
    const gain = this.musicGain;
    if (!ctx || !gain || !this.musicSource || !this.musicPlayingState) return;

    const cur = this.currentMusicVolume();
    const dur = Math.max(0.01, seconds);
    this.musicVolStart = cur;
    this.musicVolTarget = Math.max(0, Math.min(1, target));
    this.musicFadeStartMs = performance.now();
    this.musicFadeDurMs = dur * 1000;

    const t0 = ctx.currentTime;
    gain.gain.cancelScheduledValues(t0);
    gain.gain.setValueAtTime(cur, t0);
    gain.gain.linearRampToValueAtTime(this.musicVolTarget, t0 + dur);

    if (onDone) {
      this.musicFadeEndTimer = setTimeout(() => {
        this.musicFadeEndTimer = null;
        if (token !== this.musicFadeToken) return;
        onDone();
      }, Math.round(dur * 1000) + 16);
      if (typeof this.musicFadeEndTimer === 'object' && this.musicFadeEndTimer && 'unref' in this.musicFadeEndTimer) {
        (this.musicFadeEndTimer as { unref: () => void }).unref();
      }
    }
  }

  public setMusicPaused(paused: boolean): void {
    if (this.musicFadingOut) return;
    if (paused === this.musicDucked) return;
    this.musicDucked = paused;
    if (this.musicPlayingState && this.musicEnabled) {
      this.fadeMusicTo(MUSIC_BASE_VOLUME * (paused ? 0.5 : 1), 0.4);
    }
  }

  public fadeOutMusic(seconds: number): void {
    if (!this.musicPlayingState || !this.musicSource) {
      this.stopMusic();
      return;
    }
    this.musicIntended = false;
    this.musicFadingOut = true;
    this.fadeMusicTo(0, seconds, () => this.stopMusic());
  }

  public getDebugState() {
    return {
      sfxEnabled: this.sfxEnabled,
      musicEnabled: this.musicEnabled,
      unlocked: this.unlocked,
      musicTrack: String(this.musicActiveTrack ?? this.musicTrack),
      musicVolume: this.musicPlayingState && this.musicSource ? Number(this.currentMusicVolume().toFixed(4)) : null,
      musicPaused: !this.musicPlayingState,
      musicPlaying: this.musicPlayingState && Boolean(this.musicSource),
      musicDucked: this.musicDucked,
      musicBufferTrack: this.musicBufferTrack,
      musicOffset: Number(this.getLiveMusicOffset().toFixed(3)),
      charging: Boolean(this.chargingSource),
      chargingSource: this.chargingSource,
      chargingStarts: this.chargingStarts,
      activeVoices: this.activeVoices,
      ctxState: this.ctx?.state ?? 'uninitialized',
      rawLoaded: this.rawBuffers.size,
      loadedSounds: this.buffers.size,
      droppedUnloaded: this.droppedUnloaded,
      droppedSuspended: this.droppedSuspended,
      droppedThrottled: this.droppedThrottled,
      normGains: Object.fromEntries(this.normGains),
      errorPlays: this.playCounts.get('error') ?? 0,
      playCounts: Object.fromEntries(this.playCounts),
    };
  }

  public setSfxEnabled(on: boolean): void {
    this.sfxEnabled = on;
    this.onSfxChange?.(on);
    if (!on) this.stopChargingLoop();
  }

  public setMusicEnabled(on: boolean): void {
    this.musicEnabled = on;
    this.onMusicChange?.(on);
    if (on) this.startMusic(this.musicTrack);
    else this.pauseMusicPlayback();
  }

  public resetLevelAudio(): void {
    this.stopChargingLoop();
  }

  public update(sim: GameSimulation, paused: boolean): void {
    const shouldCharge =
      !paused &&
      sim.status === 'playing' &&
      sim.buildings.some((b) => b.type === 'lab' && b.labState === 'charging');
    if (shouldCharge) {
      this.startChargingLoop();
    } else {
      this.stopChargingLoop();
    }
  }

  private startChargingLoop(): void {
    if (
      !this.sfxEnabled ||
      !this.ctx ||
      this.ctx.state !== 'running' ||
      this.chargingSource ||
      this.activeVoices >= MAX_ACTIVE_VOICES
    ) {
      return;
    }
    const buf = this.buffers.get('weapon_charging');
    if (!buf) return;
    let counted = false;
    try {
      const src = this.ctx.createBufferSource();
      const gain = this.ctx.createGain();
      gain.gain.value = 0.3;
      src.buffer = buf;
      src.loop = true;
      src.connect(gain);
      gain.connect(this.compressor ?? this.ctx.destination);
      const release = () => {
        if (!counted) return;
        counted = false;
        if (this.chargingRelease === release) this.chargingRelease = null;
        if (this.chargingSource === src) this.chargingSource = null;
        this.activeVoices = Math.max(0, this.activeVoices - 1);
      };
      src.onended = release;
      src.start();
      counted = true;
      this.activeVoices++;
      this.chargingRelease = release;
      this.chargingSource = src;
      this.chargingStarts++;
    } catch {
      // ignore
    }
  }

  private stopChargingLoop(): void {
    if (this.chargingSource) {
      const src = this.chargingSource;
      this.chargingSource = null;
      try {
        src.stop();
      } catch {
        // ignore
      }
    }
    if (this.chargingRelease) {
      this.chargingRelease();
    }
  }

  public handleSimEvent(ev: SimEvent): void {
    switch (ev.type) {
      case 'shoot':
      case 'merge':
        this.play(Math.random() < 0.5 ? 'shoot1' : 'shoot2', 0.72);
        break;
      case 'reinforce':
        this.play('building_over', 0.42, 1.12);
        break;
      case 'hit':
        this.play(Math.random() < 0.5 ? 'fight1' : 'fight2', 0.68);
        break;
      case 'building_help':
        this.play(Math.random() < 0.5 ? 'building_help1' : 'building_help2', 0.82);
        break;
      case 'captured':
        this.play('captured', 0.75);
        break;
      case 'upgrade':
        this.play('upgrade', 0.75);
        break;
      case 'transform':
        this.play('transform', 0.75);
        break;
      case 'upgradable_on':
        this.play('upgrade_arrow', 0.55);
        break;
      case 'fort_shoot':
        this.play('fort_shoot', 0.52);
        break;
      case 'jelly_burst':
        this.play('jelly_burst', 0.55);
        break;
      case 'weapon_started':
        this.play('weapon_started', 0.6);
        break;
      case 'weapon_loaded':
        this.play('weapon_loaded', 0.7);
        break;
      case 'weapon_unloaded':
        this.play('weapon_unloaded', 0.5);
        break;
      case 'weapon_fired':
        if (ev.weapon === 'freeze') this.play('weapon_freeze', 0.8);
        else if (ev.weapon === 'infect') this.play('weapon_infect', 0.8);
        else if (ev.weapon === 'capture') this.play('weapon_capture', 0.8);
        break;
      case 'bonus_created':
        this.play('bonus_created', 0.55);
        break;
      case 'bonus_landed':
        this.play('bonus_landed', 0.55);
        break;
      case 'bonus_activated':
        this.play('bonus_activated', 0.7);
        break;
      case 'boss_idle':
        this.play('boss_idle', 0.65);
        break;
      case 'victory':
        this.stopChargingLoop();
        this.fadeOutMusic(0.7);
        this.play('victory', 0.85);
        break;
      case 'defeat':
        this.stopChargingLoop();
        this.stopMusic();
        this.play('defeat', 0.85);
        break;
    }
  }
}
