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
] as const;

export type SfxName = (typeof SFX_FILES)[number];

export class SoundManager {
  private ctx: AudioContext | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private musicEl: HTMLAudioElement | null = null;
  private chargingSource: AudioBufferSourceNode | null = null;
  private chargingCount = 0;
  private unlocked = false;

  public sfxEnabled = localStorage.getItem('jg_sfx') !== '0';
  public musicEnabled = localStorage.getItem('jg_music') !== '0';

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
      this.startMusic(1);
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

  public startMusic(trackIndex: 1 | 2 | 3): void {
    if (!this.musicEnabled || !this.unlocked) return;
    const targetSrc = `./assets/sounds/music${trackIndex}.mp3`;
    if (this.musicEl && this.musicEl.dataset.track === String(trackIndex)) {
      if (this.musicEl.paused) {
        void this.musicEl.play().catch(() => {});
      }
      return;
    }
    this.stopMusic();
    const audio = new Audio(targetSrc);
    audio.dataset.track = String(trackIndex);
    audio.loop = true;
    audio.volume = 0.35;
    this.musicEl = audio;
    void audio.play().catch(() => {});
  }

  public stopMusic(): void {
    if (this.musicEl) {
      this.musicEl.pause();
      this.musicEl = null;
    }
  }

  public setSfxEnabled(on: boolean): void {
    this.sfxEnabled = on;
    localStorage.setItem('jg_sfx', on ? '1' : '0');
    if (!on) this.stopChargingLoop();
  }

  public setMusicEnabled(on: boolean): void {
    this.musicEnabled = on;
    localStorage.setItem('jg_music', on ? '1' : '0');
    if (on) this.startMusic(1);
    else this.stopMusic();
  }

  public resetLevelAudio(): void {
    this.chargingCount = 0;
    this.stopChargingLoop();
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
        this.chargingCount++;
        this.startChargingLoop();
        break;
      case 'weapon_loaded':
        this.chargingCount = Math.max(0, this.chargingCount - 1);
        if (this.chargingCount === 0) this.stopChargingLoop();
        this.play('weapon_loaded', 0.7);
        break;
      case 'weapon_unloaded':
        this.chargingCount = Math.max(0, this.chargingCount - 1);
        if (this.chargingCount === 0) this.stopChargingLoop();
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
        this.play('victory', 0.85);
        break;
      case 'defeat':
        this.stopChargingLoop();
        this.play('defeat', 0.85);
        break;
    }
  }
}
