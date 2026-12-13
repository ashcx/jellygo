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

export interface SoundManagerOptions {
  sfxEnabled?: boolean;
  musicEnabled?: boolean;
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
  private buffers = new Map<string, AudioBuffer>();
  private musicEl: HTMLAudioElement | null = null;
  private musicTrack: MusicTrack = 1;
  private musicDucked = false;
  private musicFadingOut = false;
  private musicFadeTimer: number | null = null;
  private musicFadeToken = 0;
  private chargingSource: AudioBufferSourceNode | null = null;
  private chargingStarts = 0;
  private lastPlayAt = new Map<string, number>();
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
  }

  public unlock(): void {
    if (this.unlocked) return;
    this.unlocked = true;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx && !this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    void this.preloadAll();
    if (this.musicEnabled) {
      this.startMusic(this.musicTrack);
    }
  }

  private async preloadAll(): Promise<void> {
    if (!this.ctx) return;
    await Promise.all(
      SFX_FILES.map(async (name) => {
        if (this.buffers.has(name)) return;
        try {
          const res = await fetch(`./assets/sounds/${name}.mp3`);
          if (!res.ok) return;
          const arr = await res.arrayBuffer();
          const buf = await this.ctx!.decodeAudioData(arr);
          this.buffers.set(name, buf);
        } catch {
          // Ignore audio decode issues in restricted/headless contexts
        }
      }),
    );
  }

  public playCounts = new Map<string, number>();

  public play(name: SfxName, volume = 0.65): void {
    if (!this.sfxEnabled) return;
    const now = performance.now();
    const last = this.lastPlayAt.get(name) ?? -Infinity;
    if (now - last < 70) return;
    this.lastPlayAt.set(name, now);
    this.playCounts.set(name, (this.playCounts.get(name) ?? 0) + 1);
    if (!this.ctx) return;
    const buf = this.buffers.get(name);
    if (!buf) return;
    try {
      const src = this.ctx.createBufferSource();
      const gain = this.ctx.createGain();
      gain.gain.value = volume;
      src.buffer = buf;
      src.connect(gain);
      gain.connect(this.ctx.destination);
      src.start();
    } catch {
      // ignore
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
      loadedSounds: this.buffers.size,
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
    if (!this.sfxEnabled || !this.ctx || this.chargingSource) return;
    const buf = this.buffers.get('weapon_charging');
    if (!buf) return;
    try {
      const src = this.ctx.createBufferSource();
      const gain = this.ctx.createGain();
      gain.gain.value = 0.3;
      src.buffer = buf;
      src.loop = true;
      src.connect(gain);
      gain.connect(this.ctx.destination);
      src.start();
      this.chargingSource = src;
      this.chargingStarts++;
    } catch {
      // ignore
    }
  }

  private stopChargingLoop(): void {
    if (this.chargingSource) {
      try {
        this.chargingSource.stop();
      } catch {
        // ignore
      }
      this.chargingSource = null;
    }
  }

  public handleSimEvent(ev: SimEvent): void {
    switch (ev.type) {
      case 'shoot':
        this.play(Math.random() < 0.5 ? 'shoot1' : 'shoot2', 0.45);
        break;
      case 'hit':
        this.play(Math.random() < 0.5 ? 'fight1' : 'fight2', 0.35);
        break;
      case 'captured':
        this.play('captured', 0.7);
        break;
      case 'upgrade':
        this.play('upgrade', 0.7);
        break;
      case 'transform':
        this.play('transform', 0.75);
        break;
      case 'upgradable_on':
        this.play('upgrade_arrow', 0.4);
        break;
      case 'fort_shoot':
        this.play('fort_shoot', 0.35);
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
      case 'building_help':
        this.play(Math.random() < 0.5 ? 'building_help1' : 'building_help2', 0.6);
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
