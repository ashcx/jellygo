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
  private musicEl: HTMLAudioElement | null = null;
  private musicTrack: MusicTrack = 1;
  private musicDucked = false;
  private musicFadingOut = false;
  private musicFadeTimer: number | null = null;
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
        const res = await fetch(`./assets/sounds/${name}.mp3`);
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
    if (firstUnlock && this.musicEnabled) {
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

  private flushPendingPlay(name: SfxName): void {
    const pending = this.pendingPlays.get(name);
    if (!pending) return;
    if (Date.now() > pending.expiresAt) {
      this.pendingPlays.delete(name);
      return;
    }
    if (!this.ctx || this.ctx.state === 'suspended') {
      void this.ctx?.resume().then(() => this.flushAllPendingPlays()).catch(() => {});
      return;
    }
    if (!this.buffers.has(name)) return;
    this.pendingPlays.delete(name);
    this.play(name, pending.volume, pending.playbackRate, 0);
  }

  private flushAllPendingPlays(): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    for (const name of [...this.pendingPlays.keys()]) {
      this.flushPendingPlay(name);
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
        this.pendingPlays.set(name, { volume, playbackRate, expiresAt: Date.now() + 5000 });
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
        this.pendingPlays.set(name, { volume, playbackRate, expiresAt: Date.now() + 5000 });
        void this.decodeAll();
      }
      return;
    }
    const now = performance.now();
    const last = this.lastPlayAt.get(name) ?? -Infinity;
    if (now - last < MIN_SFX_INTERVAL_MS || this.activeVoices >= MAX_ACTIVE_VOICES) {
      this.droppedThrottled++;
      return;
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
        }
      };
      src.start();
      this.lastPlayAt.set(name, now);
      if (!ended) {
        counted = true;
        this.activeVoices++;
      }
      this.playCounts.set(name, (this.playCounts.get(name) ?? 0) + 1);
    } catch {
      if (counted) {
        counted = false;
        this.activeVoices = Math.max(0, this.activeVoices - 1);
      }
    }
  }

  public startMusic(track: MusicTrack): void {
    this.musicTrack = track;
    this.musicFadingOut = false;
    if (!this.musicEnabled || !this.unlocked) return;
    if (this.musicEl && this.musicEl.dataset.track === String(track)) {
      if (this.musicEl.paused) {
        void this.musicEl.play().catch(() => {});
      }
      this.fadeMusicTo(MUSIC_BASE_VOLUME * (this.musicDucked ? 0.5 : 1), 0.4);
      return;
    }
    this.stopMusic();
    const src =
      track === 'story'
        ? './assets/sounds/story_music.mp3'
        : track === 'menu'
          ? './assets/sounds/menu_screen.mp3'
          : `./assets/sounds/music${track}.mp3`;
    const audio = new Audio(src);
    audio.dataset.track = String(track);
    audio.loop = true;
    audio.volume = 0;
    this.musicEl = audio;
    void audio.play().catch(() => {});
    this.fadeMusicTo(MUSIC_BASE_VOLUME * (this.musicDucked ? 0.5 : 1), 1);
  }

  public stopMusic(): void {
    this.musicFadeToken++;
    if (this.musicFadeTimer !== null) {
      window.clearInterval(this.musicFadeTimer);
      this.musicFadeTimer = null;
    }
    this.musicFadingOut = false;
    if (this.musicEl) {
      this.musicEl.pause();
      this.musicEl = null;
    }
  }

  private fadeMusicTo(target: number, seconds: number, onDone?: () => void): void {
    const el = this.musicEl;
    if (!el) return;
    const token = ++this.musicFadeToken;
    if (this.musicFadeTimer !== null) {
      window.clearInterval(this.musicFadeTimer);
      this.musicFadeTimer = null;
    }
    const start = el.volume;
    const steps = Math.max(1, Math.round(seconds / 0.05));
    let step = 0;
    this.musicFadeTimer = window.setInterval(() => {
      if (token !== this.musicFadeToken || this.musicEl !== el) {
        window.clearInterval(this.musicFadeTimer!);
        this.musicFadeTimer = null;
        return;
      }
      step++;
      el.volume = Math.max(0, Math.min(1, start + (target - start) * (step / steps)));
      if (step >= steps) {
        window.clearInterval(this.musicFadeTimer!);
        this.musicFadeTimer = null;
        onDone?.();
      }
    }, 50);
  }

  public setMusicPaused(paused: boolean): void {
    if (this.musicFadingOut) return;
    if (paused === this.musicDucked) return;
    this.musicDucked = paused;
    if (this.musicEl && this.musicEnabled) {
      this.fadeMusicTo(MUSIC_BASE_VOLUME * (paused ? 0.5 : 1), 0.4);
    }
  }

  public fadeOutMusic(seconds: number): void {
    if (!this.musicEl) return;
    this.musicFadingOut = true;
    this.fadeMusicTo(0, seconds, () => this.stopMusic());
  }

  public getDebugState() {
    return {
      sfxEnabled: this.sfxEnabled,
      musicEnabled: this.musicEnabled,
      unlocked: this.unlocked,
      musicTrack: this.musicEl ? this.musicEl.dataset.track : String(this.musicTrack),
      musicVolume: this.musicEl ? this.musicEl.volume : null,
      musicPaused: this.musicEl ? this.musicEl.paused : true,
      musicPlaying: Boolean(this.musicEl && !this.musicEl.paused),
      musicDucked: this.musicDucked,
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
    else this.stopMusic();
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
