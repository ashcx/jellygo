import { ACHIEVEMENTS, HAT_ACHIEVEMENT, STANDARD_HATS } from '../game/achievements';
import type { GameSimulation } from '../game/simulation';
import type { SaveStore } from '../game/save';
import {
  FACTION_CSS,
  FACTION_ORDER,
  type BuildingEntity,
  type BuildingType,
  type LevelData,
  type QualityLevel,
  type SimSnapshot,
  type WeaponType,
} from '../game/types';
import type { WorldRenderer } from '../render/worldRenderer';
import type { InputController, InputMode } from './inputController';

export interface HudCallbacks {
  onSelectLevel: (levelId: string) => void;
  onSelectHat: (hat: string) => void;
  onRestart: () => void;
  onTogglePause: () => void;
  onToggleSpeed: () => void;
  onToggleSfx: () => void;
  onToggleMusic: () => void;
  onToggleSandbox: () => void;
  onSkipLevel: () => void;
  onErrorSound?: () => void;
  onSelectAll: () => void;
  onUpgradeBuilding: (b: BuildingEntity) => void;
  onTransformBuilding: (b: BuildingEntity, target: 'barracks' | 'fort' | 'lab') => void;
  onLabWeapon: (b: BuildingEntity, weapon: WeaponType) => void;
  onButtonSound: () => void;
  onRestartConfirmOpen: () => void;
  onRestartConfirmClosed: () => void;
  onRestartConfirmed: () => void;
  onButtonHoverSound: () => void;
  onScrollSound?: (direction: 'left' | 'right') => void;
  onSkipTutorial?: () => void;
  getTutorialTransformTarget?: (buildingId: string) => 'barracks' | 'fort' | 'lab' | null;
  onDomGesture?: () => void;
  onTitlePlay?: () => void;
  onReturnToTitle?: () => void;
  onSkipStory?: () => void;
  onResultTick?: () => void;
  onStarChime?: () => void;
  onQualityChange?: (quality: QualityLevel) => void;
}

export type HudModal =
  | 'none'
  | 'levels'
  | 'hats'
  | 'pause'
  | 'victory'
  | 'defeat'
  | 'restart'
  | 'achievements'
  | 'ending'
  | 'title'
  | 'story';

/**
 * Fixed action-button slots in building-local units, from the SWF panels that the original
 * parents to the building: Upgrade_mc (upgrade_btn 0,-45.4), Transform_mc (fort 0,-44 /
 * barracks -33.5,-28.75 / lab 33.5,-28.75) and Lab_mc (capture 0,-40 / freeze -29,-17 /
 * infect 29,-17). Spread slightly so round touch buttons keep a clear gap.
 * A lab only has an upgrade below max level and capture only at max level, so `top` never collides.
 */
type ActionSlot = 'top' | 'left' | 'right';
type BadgePos = 'tl' | 'tc' | 'tr';
const SLOT_OFFSETS: Record<ActionSlot, { x: number; y: number }> = {
  top: { x: 0, y: -49 },
  left: { x: -40, y: -25 },
  right: { x: 40, y: -25 },
};
const BUTTON_DIAMETER_UNITS = 36;
/** Smallest panel scale, so buttons stay touchable on phones. */
const MIN_PANEL_SCALE = 0.95;
const MIN_RADIAL_BUTTON_PX = 58;
/** Info_mc spans y 24.85..58.8 below the building origin. */
const INFO_CARD_TOP_UNITS = 26;

const VICTORY_BEAT_MS = 700;

const LEVELS_PER_PAGE = 15;
const LEVEL_PAGES = 5;

const HAT_LIST: Array<{ id: string; label: string }> = [
  { id: '', label: 'None' },
  { id: 'fbi', label: 'FBI' },
  { id: 'horns', label: 'Horns' },
  { id: 'angel', label: 'Angel' },
  { id: 'king', label: 'King' },
  { id: 'pirate', label: 'Pirate' },
  { id: 'wizard', label: 'Wizard' },
  { id: 'viking', label: 'Viking' },
  { id: 'napoleon', label: 'Napoleon' },
  { id: 'gentleman', label: 'Top Hat' },
  { id: 'helmet', label: 'Helmet' },
  { id: 'cowboy', label: 'Cowboy' },
  { id: 'america', label: 'USA' },
  { id: 'headband', label: 'Headband' },
  { id: 'comrad', label: 'Comrade' },
  { id: 'student', label: 'Grad' },
  { id: 'emo', label: 'Emo' },
];

export class HudController {
  private readonly root: HTMLElement;
  private readonly renderer: WorldRenderer;
  private readonly input: InputController;
  private readonly cb: HudCallbacks;
  private readonly levels: LevelData[];

  private sim!: GameSimulation;
  private paused = false;
  private sfxEnabled = true;
  private musicEnabled = true;
  private currentHat = '';
  private qualityLevel: QualityLevel = 'high';
  private modalOpen: HudModal = 'none';
  private hatsReturnToVictory = false;
  private hatsReturnToLevels = false;
  private resultShown = false;
  private victoryBeatUntil: number | null = null;
  private resultAnimToken = 0;
  private levelsPage = 0;

  // Cached DOM references
  private levelBtn!: HTMLButtonElement;
  private speedBtn!: HTMLButtonElement;
  private allBtn!: HTMLButtonElement;
  private rightUpgradeBtn!: HTMLButtonElement;
  private powerBarEl!: HTMLElement;
  private radialContainer!: HTMLElement;
  private tooltipEl!: HTMLElement;
  private modalBackdrop!: HTMLElement;
  private bonusCountdownEl!: HTMLElement;
  private bonusCdArc!: SVGCircleElement;
  private bonusCdIcon!: HTMLImageElement;
  private bonusCdOwner!: HTMLElement;
  private portraitGuardEl!: HTMLElement;
  private restartBtnEl!: HTMLButtonElement;
  private restartPopEl!: HTMLElement;
  private achToastEl!: HTMLElement;
  private achToastQueue: string[] = [];
  private achToastTimer: number | null = null;
  private achToastVisible = '';
  private achPage = 0;
  private achievementsReturn: 'pause' | 'levels' | 'none' = 'pause';
  private endingOnNextVictory = false;
  private tutorialStripEl!: HTMLElement;
  private tutorialTextEl!: HTMLElement;
  private tutorialProfEl!: HTMLImageElement;
  private tutorialBubbleEl!: HTMLElement;
  private tutorialHighlightEl!: HTMLElement;
  private tutorialSkipEl!: HTMLButtonElement;
  private profSwapTimer: number | null = null;
  private profRestoreTimer: number | null = null;
  private titleEl!: HTMLElement;
  private creditsEl!: HTMLElement;
  private titleHatsBadgeEl!: HTMLElement;
  private titleSfxBtn!: HTMLButtonElement;
  private titleMusicBtn!: HTMLButtonElement;
  private storyScreenEl!: HTMLElement;
  private storyCardEl!: HTMLElement;
  private hatsReturnToTitle = false;
  private levelsOpenedFromTitle = false;

  private lastRadialKey = '';
  private lastPowerKey = '';
  private lastBonusVisualKey = '';
  private lastBonusTickKey = '';
  private lastRightKey = '';
  private lastTooltipKey = '';
  private previewSpec: { buildingId: string; type: BuildingType; level: number } | null = null;
  private save: SaveStore | null = null;

  constructor(
    mount: HTMLElement,
    levels: LevelData[],
    renderer: WorldRenderer,
    input: InputController,
    cb: HudCallbacks,
  ) {
    this.root = document.createElement('div');
    this.root.className = 'jg-hud';
    mount.appendChild(this.root);

    this.levels = levels;
    this.renderer = renderer;
    this.input = input;
    this.cb = cb;

    this.buildDOM();
  }

  public attachSave(save: SaveStore): void {
    this.save = save;
  }

  public getSave(): SaveStore | null {
    return this.save;
  }

  private bestStarsFor(levelId: string): number {
    return this.save?.state.bestStars[levelId] ?? 0;
  }

  private buildDOM(): void {
    const cdRadius = 23;
    const cdCirc = (2 * Math.PI * cdRadius).toFixed(2);
    this.root.innerHTML = `
      <div class="jg-top-left">
        <button class="jg-flash-pill jg-level-pill" title="Select Level">
          <span class="jg-level-dot"></span>
          <span class="jg-level-label">LVL 1</span>
        </button>
      </div>

      <div class="jg-top-right">
        <button class="jg-top-circle jg-speed-btn" title="Speed (F)">1×</button>
        <button class="jg-top-circle jg-restart-btn" title="Restart (R)" aria-label="Restart">
          <img src="./assets/ui/btn_quick_restart.svg" alt="" />
        </button>
        <button class="jg-top-circle jg-pause-btn" title="Pause (P)" aria-label="Pause">
          <img src="./assets/ui/btn_pause.svg" alt="" />
        </button>
      </div>

      <div class="jg-bonus-countdown hidden" title="Active Power-Up">
        <svg class="jg-cd-svg" viewBox="0 0 56 56" aria-hidden="true">
          <circle class="jg-cd-track" cx="28" cy="28" r="${cdRadius}" />
          <circle class="jg-cd-arc" cx="28" cy="28" r="${cdRadius}" stroke-dasharray="${cdCirc}" stroke-dashoffset="0" />
        </svg>
        <img class="jg-cd-icon" src="./assets/sprites/bonus_icon_production.svg" alt="" />
        <span class="jg-cd-owner"></span>
      </div>

      <div class="jg-left-thumb">
        <button class="jg-thumb-circle jg-all-btn" title="Select all Barracks & Houses (Space)">
          <img src="./assets/sprites/icon_barracks.svg" alt="" />
          <span>ALL</span>
        </button>
      </div>

      <div class="jg-right-thumb">
        <button class="jg-thumb-circle jg-right-upgrade hidden" title="Upgrade Selected (U)">
          <img src="./assets/sprites/icon_upgrade.svg" alt="" />
          <span class="jg-cost-tag">UP</span>
        </button>
      </div>

      <div class="jg-bottom-bar">
        <div class="jg-power-wrap">
          <div class="jg-power-bar"></div>
          <img class="jg-bar-gloss" src="./assets/ui/jellybar_frame.svg" alt="" />
        </div>
      </div>

      <div class="jg-restart-pop hidden" role="dialog" aria-label="Restart level">
        <p>Restart level?</p>
        <div class="jg-restart-pop-btns">
          <button class="jg-rp-yes">Yes</button>
          <button class="jg-rp-no">No</button>
        </div>
      </div>

      <div class="jg-ach-toast hidden" role="status">
        <span class="jg-ach-label">Achievement unlocked</span>
        <strong class="jg-ach-name"></strong>
      </div>
      <div class="jg-radial-layer"></div>
      <div class="jg-tooltip hidden"></div>
      <div class="jg-tutorial-highlight hidden"></div>
      <div class="jg-tutorial-bubble hidden"></div>
      <div class="jg-tutorial-strip hidden">
        <span class="jg-tutorial-text"></span>
        <img class="jg-tutorial-professor" src="./assets/tutorial/professor-1.png" alt="" />
      </div>
      <button class="jg-tutorial-skip hidden">Skip Tutorial</button>
      <div class="jg-title-screen hidden">
        <div class="jg-title-frame">
          <img class="jg-title-bg" src="./assets/ui/menu-screen.jpg" alt="JellyGo!" />
          <button class="jg-title-play jg-hotspot" aria-label="Start">START</button>
          <button class="jg-title-credits-btn jg-hotspot" aria-label="Credits">Credits</button>
          <button class="jg-title-audio jg-hotspot" data-k="sfx" aria-label="Sound FX">SFX</button>
          <button class="jg-title-audio jg-hotspot" data-k="music" aria-label="Music">MUSIC</button>
          <button class="jg-title-hats-btn">Hats<span class="jg-badge-dot jg-badge-inline jg-title-hats-badge hidden"></span></button>
        </div>
        <div class="jg-credits-panel hidden">
          <span class="jg-sr-only">Game was developed by Avox Games</span>
          <div class="jg-credits-frame">
            <img src="./assets/ui/credits-screen.jpg" alt="Game was developed by Avox Games" />
            <button class="jg-credits-close" aria-label="Close credits">Close</button>
          </div>
        </div>
      </div>
      <div class="jg-story-screen hidden">
        <div class="jg-story-card"></div>
        <button class="jg-story-skip">Skip</button>
      </div>
      <div class="jg-modal-backdrop hidden"></div>
      <div class="jg-portrait-guard">
        <div class="jg-pg-card">
          <svg class="jg-pg-icon" viewBox="0 0 80 80" aria-hidden="true">
            <rect x="24" y="10" width="32" height="54" rx="6" fill="rgba(52,168,255,0.22)" stroke="#ffffff" stroke-width="3"/>
            <circle cx="40" cy="57" r="2.6" fill="#ffffff"/>
            <path d="M62 28c6 7 6 19 0 26" fill="none" stroke="#ffd200" stroke-width="3.2" stroke-linecap="round"/>
            <path d="M58 51l4 4 5-3" fill="none" stroke="#ffd200" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <h2>Rotate to Landscape</h2>
          <p>Jelly Go! plays best horizontally across the full battlefield.</p>
          <button class="jg-pg-dismiss">Continue in Portrait</button>
        </div>
      </div>
    `;

    this.levelBtn = this.root.querySelector('.jg-level-pill')!;
    this.speedBtn = this.root.querySelector('.jg-speed-btn')!;
    this.allBtn = this.root.querySelector('.jg-all-btn')!;
    this.rightUpgradeBtn = this.root.querySelector('.jg-right-upgrade')!;
    this.powerBarEl = this.root.querySelector('.jg-power-bar')!;
    this.radialContainer = this.root.querySelector('.jg-radial-layer')!;
    this.tooltipEl = this.root.querySelector('.jg-tooltip')!;
    this.modalBackdrop = this.root.querySelector('.jg-modal-backdrop')!;
    this.bonusCountdownEl = this.root.querySelector('.jg-bonus-countdown')!;
    this.bonusCdArc = this.root.querySelector('.jg-cd-arc')!;
    this.bonusCdIcon = this.root.querySelector('.jg-cd-icon')!;
    this.bonusCdOwner = this.root.querySelector('.jg-cd-owner')!;
    this.portraitGuardEl = this.root.querySelector('.jg-portrait-guard')!;
    this.restartBtnEl = this.root.querySelector('.jg-restart-btn')!;
    this.restartPopEl = this.root.querySelector('.jg-restart-pop')!;
    this.achToastEl = this.root.querySelector('.jg-ach-toast')!;
    this.tutorialStripEl = this.root.querySelector('.jg-tutorial-strip')!;
    this.tutorialStripEl.style.backgroundImage = "url('./assets/tutorial/strip-blueprint.png')";
    this.tutorialTextEl = this.root.querySelector('.jg-tutorial-text')!;
    this.tutorialProfEl = this.root.querySelector('.jg-tutorial-professor') as HTMLImageElement;
    this.tutorialBubbleEl = this.root.querySelector('.jg-tutorial-bubble')!;
    this.tutorialHighlightEl = this.root.querySelector('.jg-tutorial-highlight')!;
    this.tutorialSkipEl = this.root.querySelector('.jg-tutorial-skip') as HTMLButtonElement;
    this.tutorialSkipEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onButtonSound();
      this.cb.onSkipTutorial?.();
    });
    this.titleEl = this.root.querySelector('.jg-title-screen')!;
    this.creditsEl = this.root.querySelector('.jg-credits-panel')!;
    this.titleHatsBadgeEl = this.root.querySelector('.jg-title-hats-badge')!;
    this.titleSfxBtn = this.root.querySelector('.jg-title-audio[data-k="sfx"]') as HTMLButtonElement;
    this.titleMusicBtn = this.root.querySelector('.jg-title-audio[data-k="music"]') as HTMLButtonElement;
    this.storyScreenEl = this.root.querySelector('.jg-story-screen')!;
    this.storyCardEl = this.root.querySelector('.jg-story-card')!;
    this.root.querySelector('.jg-title-play')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onDomGesture?.();
      this.cb.onButtonSound();
      this.cb.onTitlePlay?.();
    });
    this.root.querySelector('.jg-title-credits-btn')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onDomGesture?.();
      this.cb.onButtonSound();
      this.creditsEl.classList.remove('hidden');
    });
    this.root.querySelector('.jg-credits-close')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onButtonSound();
      this.creditsEl.classList.add('hidden');
    });
    this.root.querySelector('.jg-title-hats-btn')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onDomGesture?.();
      this.cb.onButtonSound();
      this.hatsReturnToTitle = true;
      this.hatsReturnToLevels = false;
      this.openHatsModal(false);
    });
    this.titleSfxBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onDomGesture?.();
      this.cb.onToggleSfx();
    });
    this.titleMusicBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onDomGesture?.();
      this.cb.onToggleMusic();
    });
    this.storyCardEl.addEventListener('click', () => {
      this.cb.onDomGesture?.();
    });
    this.root.querySelector('.jg-story-skip')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onDomGesture?.();
      this.cb.onButtonSound();
      this.cb.onSkipStory?.();
    });

    this.portraitGuardEl.querySelector('.jg-pg-dismiss')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onButtonSound();
      this.portraitGuardEl.classList.add('dismissed');
    });

    this.levelBtn.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.openLevelsModal();
    });
    this.speedBtn.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.cb.onToggleSpeed();
    });
    this.restartBtnEl.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.openRestartConfirm();
    });
    this.restartPopEl.querySelector('.jg-rp-yes')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onButtonSound();
      this.closeRestartConfirm(true);
    });
    this.restartPopEl.querySelector('.jg-rp-no')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onButtonSound();
      this.closeRestartConfirm(false);
    });
    this.root.querySelector('.jg-pause-btn')!.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.cb.onTogglePause();
    });

    this.allBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onButtonSound();
      this.cb.onSelectAll();
    });

    this.rightUpgradeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.input.selectedIds.length === 1) {
        const b = this.sim.buildingMap.get(this.input.selectedIds[0]);
        if (b) this.cb.onUpgradeBuilding(b);
      }
    });

    this.root.addEventListener('pointerover', this.onHudPointerOver);
  }

  private onRestartOutside = (e: PointerEvent): void => {
    const t = e.target as Node | null;
    if (t && !this.restartPopEl.contains(t) && !this.restartBtnEl.contains(t)) {
      this.closeRestartConfirm(false);
    }
  };

  public openRestartConfirm(): void {
    if (this.modalOpen !== 'none') return;
    this.modalOpen = 'restart';
    this.restartPopEl.classList.remove('hidden');
    // Bubble phase so canvas pointerdown handlers still see the open modal and stay gated.
    document.addEventListener('pointerdown', this.onRestartOutside);
    this.cb.onRestartConfirmOpen();
  }

  public closeRestartConfirm(confirmed: boolean): void {
    if (this.modalOpen !== 'restart') return;
    this.modalOpen = 'none';
    this.restartPopEl.classList.add('hidden');
    document.removeEventListener('pointerdown', this.onRestartOutside);
    if (confirmed) {
      this.cb.onRestartConfirmed();
    } else {
      this.cb.onRestartConfirmClosed();
    }
  }

  private lastHoverBtn: HTMLElement | null = null;

  private onHudPointerOver = (e: PointerEvent): void => {
    const btn = (e.target as Element | null)?.closest?.('button') as HTMLElement | null;
    if (btn && btn !== this.lastHoverBtn) {
      this.lastHoverBtn = btn;
      this.cb.onButtonHoverSound();
    } else if (!btn) {
      this.lastHoverBtn = null;
    }
  };

  public attachSimulation(sim: GameSimulation): void {
    this.sim = sim;
    this.modalOpen = 'none';
    this.restartPopEl.classList.add('hidden');
    document.removeEventListener('pointerdown', this.onRestartOutside);
    this.resultShown = false;
    this.resultAnimToken++;
    this.victoryBeatUntil = null;
    this.root.classList.remove('jg-beat-lock');
    this.modalBackdrop.classList.add('hidden');
    this.lastRadialKey = '';
    this.lastPowerKey = '';
    this.lastBonusVisualKey = '';
    this.lastBonusTickKey = '';
    this.lastRightKey = '';
    this.lastTooltipKey = '';
    this.previewSpec = null;
    this.radialContainer.innerHTML = '';
    this.tooltipEl.classList.add('hidden');
    this.bonusCountdownEl.classList.add('hidden');
    this.hideTutorial();
    this.levelsOpenedFromTitle = false;
    this.hideTitle();
    this.hideStory();

    const label = sim.level.id === 'story' ? 'STORY' : `LVL ${sim.level.index}`;
    this.levelBtn.querySelector('.jg-level-label')!.textContent = label;
  }

  public setAudioFlags(sfx: boolean, music: boolean): void {
    this.sfxEnabled = sfx;
    this.musicEnabled = music;
    if (this.modalOpen === 'pause') {
      this.syncPauseAudioUI();
    }
    this.titleSfxBtn?.classList.toggle('off', !sfx);
    this.titleMusicBtn?.classList.toggle('off', !music);
  }

  public showTitle(): void {
    this.modalOpen = 'title';
    this.modalBackdrop.classList.add('hidden');
    this.creditsEl.classList.add('hidden');
    this.titleEl.classList.remove('hidden');
    this.titleHatsBadgeEl.classList.toggle('hidden', !(this.save?.state.newHats ?? false));
    this.setAudioFlags(this.sfxEnabled, this.musicEnabled);
  }

  public hideTitle(): void {
    this.titleEl.classList.add('hidden');
    this.creditsEl.classList.add('hidden');
    if (this.modalOpen === 'title') this.modalOpen = 'none';
  }

  public openLevelsFromTitle(): void {
    this.levelsOpenedFromTitle = true;
    this.openLevelsModal();
  }

  public showStoryCard(kind: 0 | 1 | 2 | 3 | 4 | 'after'): void {
    this.modalOpen = 'story';
    this.root.classList.add('story-active');
    this.storyScreenEl.classList.remove('hidden');
    this.storyScreenEl.classList.remove('demo');
    this.storyCardEl.classList.remove('hidden');
    if (kind === 'after') {
      this.storyCardEl.style.backgroundImage = "url('./assets/story/story-after.png')";
      this.storyCardEl.style.backgroundSize = 'contain';
      this.storyCardEl.style.backgroundPosition = 'center';
    } else if (kind === 0) {
      this.storyCardEl.style.backgroundImage = "url('./assets/story/story-before-1.png')";
      this.storyCardEl.style.backgroundSize = 'contain';
      this.storyCardEl.style.backgroundPosition = 'center';
    } else {
      this.storyCardEl.style.backgroundImage = "url('./assets/story/story-before.png')";
      this.storyCardEl.style.backgroundSize = '200% 200%';
      this.storyCardEl.style.backgroundPosition =
        kind === 1 ? '0% 0%' : kind === 2 ? '100% 0%' : kind === 3 ? '0% 100%' : '100% 100%';
    }
  }

  public showStoryDemo(): void {
    this.modalOpen = 'story';
    this.root.classList.add('story-active');
    this.storyScreenEl.classList.remove('hidden');
    this.storyScreenEl.classList.add('demo');
    this.storyCardEl.classList.add('hidden');
  }

  public hideStory(): void {
    this.root.classList.remove('story-active');
    this.storyScreenEl.classList.add('hidden');
    if (this.modalOpen === 'story') this.modalOpen = 'none';
  }

  public setSpeed(speed: number): void {
    this.speedBtn.textContent = `${speed}×`;
    this.speedBtn.classList.toggle('active', speed > 1);
  }

  public getModalOpen(): HudModal {
    return this.modalOpen;
  }

  public isModalOpen(): boolean {
    return this.modalOpen !== 'none';
  }

  public isVictoryBeatPending(): boolean {
    return this.victoryBeatUntil !== null;
  }

  public closeTopModal(): boolean {
    switch (this.modalOpen) {
      case 'pause':
        this.cb.onTogglePause();
        return true;
      case 'levels':
        this.closeLevelsBack();
        return true;
      case 'hats':
        this.finishHats();
        return true;
      case 'achievements':
        this.closeAchievements();
        return true;
      case 'ending':
        this.openLevelsModal();
        return true;
      case 'restart':
        this.closeRestartConfirm(false);
        return true;
      case 'story':
        this.cb.onSkipStory?.();
        return true;
      case 'title':
        return false;
      default:
        return false;
    }
  }

  private closeLevelsBack(): void {
    this.closeModal();
    if (this.levelsOpenedFromTitle) {
      this.levelsOpenedFromTitle = false;
      this.cb.onReturnToTitle?.();
      return;
    }
    if (this.sim && this.sim.status !== 'playing') {
      this.openResultModal(this.sim.status === 'victory', this.sim.getSnapshot());
    }
  }

  private finishHats(): void {
    if (this.hatsReturnToTitle) {
      this.hatsReturnToTitle = false;
      this.closeModal();
      this.showTitle();
      return;
    }
    if (this.hatsReturnToVictory && this.sim && this.sim.status !== 'playing') {
      this.openResultModal(this.sim.status === 'victory', this.sim.getSnapshot());
    } else if (this.hatsReturnToLevels) {
      this.openLevelsModal();
    } else {
      this.closeModal();
    }
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused && this.modalOpen === 'none') {
      this.openPauseModal();
    } else if (!paused && this.modalOpen === 'pause') {
      this.closeModal();
    }
  }

  public setCurrentHat(hat: string): void {
    this.currentHat = hat;
  }

  public showAchievementToast(name: string): void {
    this.achToastQueue.push(name);
    if (!this.achToastVisible) this.showNextToast();
  }

  private showNextToast(): void {
    const name = this.achToastQueue.shift();
    if (!name) return;
    this.achToastVisible = name;
    this.achToastEl.querySelector('.jg-ach-name')!.textContent = name;
    this.achToastEl.classList.remove('hidden');
    this.achToastEl.style.opacity = '';
    window.addEventListener('mousemove', this.onToastMouseMove);
    if (this.achToastTimer !== null) window.clearTimeout(this.achToastTimer);
    this.achToastTimer = window.setTimeout(() => this.hideToast(), 6000);
  }

  private hideToast(): void {
    this.achToastVisible = '';
    this.achToastEl.classList.add('hidden');
    window.removeEventListener('mousemove', this.onToastMouseMove);
    if (this.achToastTimer !== null) {
      window.clearTimeout(this.achToastTimer);
      this.achToastTimer = null;
    }
    this.showNextToast();
  }

  private onToastMouseMove = (e: MouseEvent): void => {
    const rect = this.achToastEl.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const near = (e.clientX - cx) ** 2 + (e.clientY - cy) ** 2 < 100 * 100;
    this.achToastEl.style.opacity = near ? '0.1' : '';
  };

  public openAchievementsModal(returnTo: 'pause' | 'levels' = 'pause'): void {
    this.achToastQueue.length = 0;
    this.hideToast();
    this.achievementsReturn = returnTo;
    this.modalOpen = 'achievements';
    this.modalBackdrop.classList.remove('hidden');
    const unlocked = new Set(this.save?.state.achievements ?? []);
    const medal = `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 2l2.9 6.26 6.6.57-5 4.36 1.5 6.44L12 16.9l-6 2.73 1.5-6.44-5-4.36 6.6-.57z" fill="currentColor"/>
      </svg>`;
    const render = () => {
      const pageItems = ACHIEVEMENTS.slice(this.achPage * 9, this.achPage * 9 + 9);
      this.modalBackdrop.innerHTML = `
        <div class="jg-modal jg-modal-wide jg-ach-modal">
          <div class="jg-modal-head">
            <h2>Achievements</h2>
            <button class="jg-close-btn" data-act="ach-close">✕</button>
          </div>
          <div class="jg-ach-grid">
            ${pageItems
              .map((def) => {
                const got = unlocked.has(def.id);
                return `
                  <div class="jg-ach-card ${got ? 'unlocked' : 'locked'}" data-ach="${def.id}">
                    <span class="jg-ach-medal">${medal}</span>
                    <strong>${def.id}</strong>
                    <span class="jg-ach-req">${def.requirement}</span>
                  </div>`;
              })
              .join('')}
          </div>
          <div class="jg-ach-foot">
            <button class="jg-tab" data-act="ach-prev" ${this.achPage === 0 ? 'disabled' : ''}>‹</button>
            <button class="jg-ach-dot ${this.achPage === 0 ? 'active' : ''}" data-act="ach-page0" aria-label="Page 1"></button>
            <button class="jg-ach-dot ${this.achPage === 1 ? 'active' : ''}" data-act="ach-page1" aria-label="Page 2"></button>
            <button class="jg-tab" data-act="ach-next" ${this.achPage === 1 ? 'disabled' : ''}>›</button>
          </div>
        </div>
      `;
      const close = () => this.closeAchievements();
      this.modalBackdrop.querySelector('[data-act="ach-close"]')!.addEventListener('click', () => {
        this.cb.onButtonSound();
        close();
      });
      const goPage = (page: number, dir: 'left' | 'right') => {
        this.achPage = page;
        this.cb.onScrollSound?.(dir);
        render();
      };
      this.modalBackdrop.querySelector('[data-act="ach-prev"]')?.addEventListener('click', () => goPage(0, 'left'));
      this.modalBackdrop.querySelector('[data-act="ach-next"]')?.addEventListener('click', () => goPage(1, 'right'));
      this.modalBackdrop.querySelector('[data-act="ach-page0"]')?.addEventListener('click', () => {
        if (this.achPage !== 0) goPage(0, 'left');
      });
      this.modalBackdrop.querySelector('[data-act="ach-page1"]')?.addEventListener('click', () => {
        if (this.achPage !== 1) goPage(1, 'right');
      });
    };
    render();
  }

  private closeAchievements(): void {
    if (this.achievementsReturn === 'pause' && this.paused) {
      this.openPauseModal();
    } else if (this.achievementsReturn === 'levels') {
      this.openLevelsModal();
    } else {
      this.closeModal();
    }
  }

  public updateHint(_mode: InputMode): void {
    // Original canvas keeps the upper sky uncluttered
  }

  public showTutorialStrip(text: string | null): void {
    this.tutorialSkipEl.classList.remove('hidden');
    if (text === null) {
      this.tutorialStripEl.classList.add('hidden');
      this.root.classList.remove('has-tutorial');
      this.root.style.setProperty('--jg-tut-h', '0px');
      this.stopProfSwap();
      return;
    }
    if (this.tutorialTextEl.textContent !== text) this.tutorialTextEl.textContent = text;
    this.root.style.removeProperty('--jg-tut-h');
    this.tutorialStripEl.classList.remove('hidden');
    const stripH = this.tutorialStripEl.getBoundingClientRect().height;
    this.root.style.setProperty('--jg-tut-h', `${stripH}px`);
    this.root.classList.add('has-tutorial');
    this.startProfSwap();
  }

  public hideTutorial(): void {
    this.tutorialStripEl.classList.add('hidden');
    this.tutorialBubbleEl.classList.add('hidden');
    this.tutorialHighlightEl.classList.add('hidden');
    this.tutorialSkipEl.classList.add('hidden');
    this.root.classList.remove('has-tutorial');
    this.root.style.removeProperty('--jg-tut-h');
    this.stopProfSwap();
  }

  public setTutorialBubble(text: string, target: BuildingEntity | null): void {
    const bubble = this.tutorialBubbleEl;
    if (!target) {
      this.tutorialHighlightEl.classList.add('hidden');
      if (!text) {
        bubble.classList.add('hidden');
        return;
      }
      bubble.classList.remove('below');
      bubble.classList.add('banner');
      bubble.classList.remove('hidden');
      if (bubble.textContent !== text) bubble.textContent = text;
      bubble.style.left = '';
      bubble.style.top = '';
      return;
    }
    bubble.classList.remove('banner');
    const screen = this.renderer.worldToScreen(target.x, target.y);
    const ringSize = Math.max(76, Math.min(122, this.renderer.worldScale * Math.max(0.85, target.baseScale) * 96));
    const ring = this.tutorialHighlightEl;
    ring.classList.remove('hidden');
    ring.style.left = `${screen.x}px`;
    ring.style.top = `${screen.y}px`;
    ring.style.width = `${ringSize}px`;
    ring.style.height = `${ringSize}px`;
    if (!text) {
      bubble.classList.add('hidden');
      return;
    }
    bubble.classList.remove('hidden');
    if (bubble.textContent !== text) bubble.textContent = text;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const halfW = Math.min(120, bubble.offsetWidth / 2 || 110);
    const bubbleH = bubble.offsetHeight || 44;
    const radialOpen = this.input.radialTargetId === target.id;
    const clearance = radialOpen ? 132 : 0;
    let by = screen.y - ringSize / 2 - 34 - clearance;
    let below = false;
    if (by - bubbleH < 64) {
      by = screen.y + ringSize / 2 + 34;
      below = true;
      if (by + bubbleH > vh - 8) {
        by = Math.max(72, vh - bubbleH - 8);
        below = false;
      }
    }
    bubble.classList.toggle('below', below);
    const bx = Math.max(halfW + 8, Math.min(vw - halfW - 8, screen.x));
    bubble.style.left = `${bx}px`;
    bubble.style.top = `${by}px`;
  }

  private startProfSwap(): void {
    if (this.profSwapTimer !== null) return;
    this.profSwapTimer = window.setInterval(() => {
      if (this.tutorialStripEl.classList.contains('hidden')) return;
      this.tutorialProfEl.src = Math.random() < 0.5 ? './assets/tutorial/professor-2.png' : './assets/tutorial/professor-3.png';
      this.profRestoreTimer = window.setTimeout(() => {
        this.tutorialProfEl.src = './assets/tutorial/professor-1.png';
      }, 1400);
    }, 6500);
  }

  private stopProfSwap(): void {
    if (this.profSwapTimer !== null) {
      window.clearInterval(this.profSwapTimer);
      this.profSwapTimer = null;
    }
    if (this.profRestoreTimer !== null) {
      window.clearTimeout(this.profRestoreTimer);
      this.profRestoreTimer = null;
    }
    this.tutorialProfEl.src = './assets/tutorial/professor-1.png';
  }

  /** Screen pixels per building-local unit for the action panel and info card. */
  private panelScale(b: BuildingEntity): number {
    return Math.max(MIN_PANEL_SCALE, this.renderer.worldScale * b.scale);
  }

  /**
   * Original-style action panel: every button sits in a fixed slot above the building, the same
   * shape for every building. Near a screen edge the whole group slides as one; it never rotates.
   */
  private computeActionLayout(b: BuildingEntity) {
    const actions = this.getActionsForBuilding(b);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const screen = this.renderer.worldToScreen(b.x, b.y);
    const k = this.panelScale(b);
    const btnSize = Math.max(
      MIN_RADIAL_BUTTON_PX,
      Math.round(BUTTON_DIAMETER_UNITS * Math.max(MIN_PANEL_SCALE, this.renderer.worldScale)),
    );
    const slotScale = Math.max(k, btnSize / BUTTON_DIAMETER_UNITS);

    const items = actions.map((act) => ({
      act,
      absX: screen.x + SLOT_OFFSETS[act.slot].x * slotScale,
      absY: screen.y + SLOT_OFFSETS[act.slot].y * slotScale,
    }));

    if (items.length > 0) {
      const pad = btnSize / 2 + 8;
      const minX = Math.min(...items.map((i) => i.absX));
      const maxX = Math.max(...items.map((i) => i.absX));
      const minY = Math.min(...items.map((i) => i.absY));
      const shiftX = minX < pad ? pad - minX : maxX > vw - pad ? vw - pad - maxX : 0;
      const shiftY = minY < pad ? pad - minY : 0;
      for (const it of items) {
        it.absX += shiftX;
        it.absY += shiftY;
      }
    }

    return { actions, vw, vh, screen, btnSize, items };
  }

  public updateTooltip(hovered: BuildingEntity | null, fromTouchRadial = false): void {
    const previewTarget =
      !hovered && this.previewSpec && this.sim
        ? this.sim.buildingMap.get(this.previewSpec.buildingId) ?? null
        : hovered;
    if (
      !previewTarget ||
      this.modalOpen !== 'none' ||
      !this.sim ||
      this.sim.status !== 'playing' ||
      (previewTarget.type === 'lab' && previewTarget.labState !== 'idle')
    ) {
      if (this.lastTooltipKey !== '') {
        this.lastTooltipKey = '';
        this.tooltipEl.classList.add('hidden');
      }
      return;
    }
    if (
      this.input.lastInputMode === 'touch' &&
      !fromTouchRadial &&
      this.input.peekTargetId !== previewTarget.id &&
      this.previewSpec?.buildingId !== previewTarget.id
    ) {
      if (this.lastTooltipKey !== '') {
        this.lastTooltipKey = '';
        this.tooltipEl.classList.add('hidden');
      }
      return;
    }

    // Info_mc is parented to the building: always centred directly below it, never beside it.
    const pos = this.renderer.worldToScreen(previewTarget.x, previewTarget.y);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const cardScale = Math.max(0.85, this.renderer.worldScale);
    const halfW = (114 * cardScale) / 2;
    const cardH = 63 * cardScale;
    const cardLeft = Math.max(halfW + 6, Math.min(vw - halfW - 6, pos.x));
    const selected = this.input.selectedIds.includes(previewTarget.id);
    const topUnits = INFO_CARD_TOP_UNITS + (selected ? 12 : 0);
    const cardTop = Math.min(vh - cardH - 6, pos.y + topUnits * this.panelScale(previewTarget));

    const activePreview = this.previewSpec && this.previewSpec.buildingId === previewTarget.id ? this.previewSpec : null;
    const diffCol = (cur: number, next: number) => (cur === next ? '#ffffff' : cur < next ? '#00ff00' : '#ff0000');

    let prod: number;
    let cap: number;
    let def: number;
    let spd: number;
    let prodCol = '#ffffff';
    let capCol = '#ffffff';
    let defCol = '#ffffff';
    let spdCol = '#ffffff';

    if (activePreview) {
      const curCfg = this.sim.getConfig(previewTarget.type, previewTarget.level);
      const nextCfg = this.sim.getConfig(activePreview.type, activePreview.level);
      prod = Number(nextCfg.production.toFixed(1));
      cap = nextCfg.capacity;
      def = Number(nextCfg.defense.toFixed(1));
      spd = Math.round(nextCfg.speed);
      prodCol = diffCol(curCfg.production, nextCfg.production);
      capCol = diffCol(curCfg.capacity, nextCfg.capacity);
      defCol = diffCol(curCfg.defense, nextCfg.defense);
      spdCol = diffCol(curCfg.speed, nextCfg.speed);
    } else {
      prod = Number(this.sim.getEffectiveProduction(previewTarget).toFixed(1));
      cap = previewTarget.capacity;
      def = Number(this.sim.getEffectiveDefense(previewTarget).toFixed(1));
      spd = Math.round(this.sim.getEffectiveSpeed(previewTarget));
      if (previewTarget.bonusProduction > 0) prodCol = '#ffcc00';
      if (previewTarget.bonusDefense > 0) defCol = '#ffcc00';
      if (previewTarget.bonusSpeed > 0) spdCol = '#ffcc00';
    }

    const tipKey = `${previewTarget.id}|${prod}:${prodCol}|${cap}:${capCol}|${def}:${defCol}|${spd}:${spdCol}|${Math.round(cardLeft)}|${Math.round(cardTop)}|${cardScale}`;
    if (tipKey === this.lastTooltipKey) return;
    this.lastTooltipKey = tipKey;

    this.tooltipEl.innerHTML = `
      <div class="jg-info-card">
        <img src="./assets/ui/info_card.svg" alt="" />
        <span class="jg-info-val prod" style="color:${prodCol}">${prod}</span>
        <span class="jg-info-val cap" style="color:${capCol}">${cap}</span>
        <span class="jg-info-val def" style="color:${defCol}">${def}</span>
        <span class="jg-info-val spd" style="color:${spdCol}">${spd}</span>
      </div>
    `;
    this.tooltipEl.style.left = `${cardLeft}px`;
    this.tooltipEl.style.top = `${cardTop}px`;
    this.tooltipEl.style.transform = `translateX(-50%) scale(${cardScale})`;
    this.tooltipEl.classList.remove('hidden');
  }

  public updateTouchPeek(peekTarget: BuildingEntity | null, radialTarget: BuildingEntity | null): void {
    const target = peekTarget ?? radialTarget;
    if (!target) {
      this.updateTooltip(null, false);
      return;
    }
    this.updateTooltip(target, Boolean(radialTarget && target.id === radialTarget.id));
  }

  private lastUiScale = -1;

  public updateFrame(snap: SimSnapshot): void {
    if (!this.sim) return;

    const uiScale = Math.max(0.75, Math.min(2.0, this.renderer.worldScale * 0.92));
    if (Math.abs(uiScale - this.lastUiScale) > 0.001) {
      this.lastUiScale = uiScale;
      this.root.style.setProperty('--jg-ui-scale', uiScale.toFixed(3));
    }

    // 1. Original JellyBar_mc segments (memoized so DOM updates only when totals change)
    const factions = FACTION_ORDER.filter((f) => f !== 'neutral' && snap.factionTotals[f] > 0);
    const total = factions.reduce((acc, f) => acc + snap.factionTotals[f], 0);
    const powerKey =
      total > 0
        ? factions.map((f) => `${f}:${snap.factionTotals[f]}`).join('|')
        : snap.status === 'victory'
          ? 'victory'
          : 'empty';
    if (powerKey !== this.lastPowerKey) {
      this.lastPowerKey = powerKey;
      if (total > 0) {
        this.powerBarEl.innerHTML = factions
          .map((f) => {
            const val = snap.factionTotals[f];
            const pct = (val / total) * 100;
            return `<div class="jg-power-seg" style="width:${pct.toFixed(2)}%;background:${FACTION_CSS[f]}"><span>${val}</span></div>`;
          })
          .join('');
      } else if (snap.status === 'victory') {
        this.powerBarEl.innerHTML = `<div class="jg-power-seg jg-power-win" style="width:100%;background:${FACTION_CSS.blue}"><span>WIN</span></div>`;
      } else {
        this.powerBarEl.innerHTML = '';
      }
    }

    // 2. Original-style Circular Power-Up Countdown (smooth draining SVG arc around centered icon)
    const bonus = this.sim.bonus;
    const activeBonus = Boolean(bonus && bonus.state === 'active' && bonus.activeOwner && bonus.duration > 0);
    const bonusVisualKey = activeBonus && bonus ? `${bonus.activeOwner}:${bonus.stat}` : 'none';
    if (bonusVisualKey !== this.lastBonusVisualKey) {
      this.lastBonusVisualKey = bonusVisualKey;
      if (activeBonus && bonus && bonus.activeOwner) {
        const col = FACTION_CSS[bonus.activeOwner];
        this.bonusCdIcon.src = `./assets/sprites/bonus_icon_${bonus.stat}.svg`;
        this.bonusCdOwner.style.background = col;
        this.bonusCountdownEl.style.boxShadow = `0 0 14px ${col}99`;
        this.bonusCountdownEl.classList.remove('hidden');
      } else {
        this.bonusCountdownEl.classList.add('hidden');
      }
    }
    if (activeBonus && bonus) {
      const tickKey = `${Math.round(bonus.remainingTime * 10)}`;
      if (tickKey !== this.lastBonusTickKey) {
        this.lastBonusTickKey = tickKey;
        const frac = Math.max(0, Math.min(1, bonus.remainingTime / bonus.duration));
        const circ = 2 * Math.PI * 23;
        this.bonusCdArc.style.strokeDashoffset = `${(circ * (1 - frac)).toFixed(2)}`;
      }
    } else {
      this.lastBonusTickKey = '';
    }

    // 3. Right thumb contextual Upgrade button (tap empty space clears selection)
    const sel = this.input.selectedIds;
    const selBldg = sel.length === 1 ? this.sim.buildingMap.get(sel[0]) : undefined;
    const showUpg = Boolean(
      selBldg &&
        selBldg.owner === 'blue' &&
        this.sim.upgradeExists(selBldg) &&
        this.sim.getUpgradeCost(selBldg.type, selBldg.level + 1) < 10000 &&
        this.modalOpen === 'none',
    );
    const upgCost = showUpg && selBldg ? this.sim.getUpgradeCost(selBldg.type, selBldg.level + 1) : 0;
    const upgCan = showUpg && selBldg ? this.sim.canUpgrade(selBldg) : false;
    const rightKey = `${showUpg ? `${upgCost}:${upgCan}` : 'no'}`;

    if (rightKey !== this.lastRightKey) {
      this.lastRightKey = rightKey;
      if (showUpg) {
        this.rightUpgradeBtn.classList.remove('hidden');
        this.rightUpgradeBtn.classList.toggle('disabled', !upgCan);
        this.rightUpgradeBtn.classList.toggle('ready', upgCan);
        this.rightUpgradeBtn.querySelector('.jg-cost-tag')!.textContent = String(upgCost);
      } else {
        this.rightUpgradeBtn.classList.add('hidden');
      }
    }

    // 4. Keep touch peek card live while open
    if (this.input.lastInputMode === 'touch' && this.lastTooltipKey !== '') {
      const peek = this.input.peekTargetId ? this.sim.buildingMap.get(this.input.peekTargetId) ?? null : null;
      const rad = this.input.radialTargetId ? this.sim.buildingMap.get(this.input.radialTargetId) ?? null : null;
      this.updateTouchPeek(peek, rad);
    }

    // 5. Radial Action Ring around tapped/selected single friendly building
    this.syncRadialMenu();

    if (!this.resultShown) {
      if (snap.status === 'victory' && (this.modalOpen === 'none' || this.modalOpen === 'victory')) {
        if (this.victoryBeatUntil === null) {
          this.victoryBeatUntil = performance.now() + VICTORY_BEAT_MS;
          this.modalOpen = 'victory';
          this.root.classList.add('jg-beat-lock');
          const fallen =
            this.renderer.lastCapturedBuildingId ??
            this.sim.buildings
              .filter((b) => b.owner === 'blue')
              .reduce((best, b) => (!best || b.n > best.n ? b : best), undefined as BuildingEntity | undefined)?.id;
          if (fallen) {
            this.renderer.cueBuildingFight(fallen);
            this.renderer.setBeatImpact(fallen);
          }
        } else if (performance.now() >= this.victoryBeatUntil) {
          this.victoryBeatUntil = null;
          this.renderer.setBeatImpact(null);
          this.root.classList.remove('jg-beat-lock');
          this.resultShown = true;
          this.openResultModal(true, snap);
        }
      } else if (snap.status === 'defeat' && this.modalOpen === 'none') {
        this.resultShown = true;
        this.openResultModal(false, snap);
      }
    }
  }

  private syncRadialMenu(): void {
    const tid = this.input.radialTargetId;
    const b = tid ? this.sim.buildingMap.get(tid) : undefined;
    if (!b || b.owner !== 'blue' || this.modalOpen !== 'none' || this.sim.status !== 'playing') {
      if (this.lastRadialKey !== '') {
        this.lastRadialKey = '';
        this.radialContainer.innerHTML = '';
      }
      if (this.previewSpec) {
        this.previewSpec = null;
        this.updateTooltip(null);
      }
      return;
    }

    const { actions, vw, vh, screen, btnSize, items } = this.computeActionLayout(b);
    if (actions.length === 0) {
      this.lastRadialKey = '';
      this.radialContainer.innerHTML = '';
      return;
    }

    const key = `${b.id}|${b.type}|${b.level}|${b.labState}|${b.labWeapon}|${vw}x${vh}|${btnSize}|${Math.round(screen.x)}|${Math.round(screen.y)}|${actions.map((a) => `${a.id}:${a.enabled}:${a.active}`).join(',')}`;

    if (key !== this.lastRadialKey) {
      this.lastRadialKey = key;
      this.radialContainer.innerHTML = '';

      items.forEach(({ act, absX, absY }) => {
        const btn = document.createElement('button');
        btn.className = `jg-radial-btn ${act.enabled ? '' : 'disabled'} ${act.active ? 'active' : ''}`;
        btn.style.left = `${absX - screen.x}px`;
        btn.style.top = `${absY - screen.y}px`;
        btn.style.width = btn.style.height = `${btnSize}px`;
        btn.style.marginLeft = btn.style.marginTop = `${-btnSize / 2}px`;
        btn.innerHTML = `
          <img src="./assets/sprites/${act.icon}.svg" alt="${act.label}" />
          <span class="jg-radial-badge badge-${act.badgePos}">${act.costText}</span>
        `;
        btn.title = act.label;
        if (act.previewTarget) {
          const target = act.previewTarget;
          btn.addEventListener('pointerenter', () => {
            this.previewSpec = { buildingId: b.id, ...target };
            this.updateTooltip(b);
          });
          btn.addEventListener('pointerleave', () => {
            if (this.previewSpec?.buildingId === b.id) {
              this.previewSpec = null;
              this.updateTooltip(this.input.getPreviewState().hoveredTarget);
            }
          });
        }
        btn.addEventListener('pointerdown', (e) => e.stopPropagation());
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.previewSpec = null;
          act.onClick();
        });
        this.radialContainer.appendChild(btn);
      });
    }

    this.radialContainer.style.left = `${screen.x}px`;
    this.radialContainer.style.top = `${screen.y}px`;
  }

  private getActionsForBuilding(b: BuildingEntity): Array<{
    id: string;
    label: string;
    icon: string;
    slot: ActionSlot;
    badgePos: BadgePos;
    costText: string;
    enabled: boolean;
    active: boolean;
    previewTarget?: { type: BuildingType; level: number };
    onClick: () => void;
  }> {
    const out: ReturnType<HudController['getActionsForBuilding']> = [];

    if (b.type === 'house') {
      const specs: Array<{ type: 'barracks' | 'fort' | 'lab'; label: string; icon: string; slot: ActionSlot; badgePos: BadgePos }> = [
        { type: 'barracks', label: 'Convert to Barracks', icon: 'icon_barracks', slot: 'left', badgePos: 'tl' },
        { type: 'fort', label: 'Convert to Fort', icon: 'icon_fort', slot: 'top', badgePos: 'tc' },
        { type: 'lab', label: 'Convert to Lab', icon: 'icon_lab', slot: 'right', badgePos: 'tr' },
      ];
      const allowedTransform = this.cb.getTutorialTransformTarget?.(b.id) ?? null;
      const offeredSpecs = allowedTransform ? specs.filter((s) => s.type === allowedTransform) : specs;
      for (const s of offeredSpecs) {
        const cost = this.sim.getUpgradeCost(s.type, 0);
        if (cost >= 10000) continue;
        out.push({
          id: s.type,
          label: `${s.label} (${cost})`,
          icon: s.icon,
          slot: s.slot,
          badgePos: s.badgePos,
          costText: String(cost),
          enabled: b.n >= cost && !this.sim.isBusy(b),
          active: false,
          previewTarget: { type: s.type, level: 0 },
          onClick: () => this.cb.onTransformBuilding(b, s.type),
        });
      }
      return out;
    }

    if (this.sim.upgradeExists(b)) {
      const cost = this.sim.getUpgradeCost(b.type, b.level + 1);
      if (cost < 10000) out.push({
        id: 'upgrade',
        label: `Upgrade (${cost})`,
        icon: 'icon_upgrade',
        slot: 'top',
        badgePos: 'tl',
        costText: String(cost),
        enabled: this.sim.canTransformNow(b),
        active: false,
        previewTarget: { type: b.type, level: b.level + 1 },
        onClick: () => this.cb.onUpgradeBuilding(b),
      });
    }

    if (b.type === 'lab') {
      const weapons: Array<{ w: WeaponType; label: string; icon: string; slot: ActionSlot; badgePos: BadgePos }> = [
        { w: 'freeze', label: 'Freeze Lab Weapon', icon: 'icon_freeze', slot: 'left', badgePos: 'tl' },
        { w: 'infect', label: 'Infect Lab Weapon', icon: 'icon_infect', slot: 'right', badgePos: 'tr' },
        { w: 'capture', label: 'Capture Lab Weapon', icon: 'icon_capture', slot: 'top', badgePos: 'tc' },
      ];
      for (const item of weapons) {
        if (!this.sim.isWeaponAvailable(b, item.w)) continue;
        const spec = this.sim.getWeaponSpec(item.w);
        const isCurrent = b.labWeapon === item.w && b.labState !== 'idle';
        out.push({
          id: item.w,
          label: `${item.label} (${spec.cost})`,
          icon: item.icon,
          slot: item.slot,
          badgePos: item.badgePos,
          costText: String(spec.cost),
          enabled: isCurrent || (b.n >= spec.cost && b.labState === 'idle' && !this.sim.isBusy(b)),
          active: isCurrent,
          onClick: () => this.cb.onLabWeapon(b, item.w),
        });
      }
    }

    return out;
  }

  private drawLevelPreview(levelId: string): void {
    const canvas = this.modalBackdrop.querySelector<HTMLCanvasElement>('.jg-minimap');
    const label = this.modalBackdrop.querySelector('.jg-ls-preview-label');
    const level = this.levels.find((l) => l.id === levelId);
    if (!canvas || !level) return;
    if (label) label.textContent = `Level ${level.index}`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const W = canvas.width;
    const H = canvas.height;
    ctx.fillStyle = '#101736';
    ctx.fillRect(0, 0, W, H);
    const xs = level.buildings.map((b) => b.x);
    const ys = level.buildings.map((b) => b.y);
    for (const w of level.walls) {
      xs.push(w.x1, w.x2);
      ys.push(w.y1, w.y2);
    }
    const minX = (xs.length ? Math.min(...xs) : 0) - 30;
    const maxX = (xs.length ? Math.max(...xs) : 800) + 30;
    const minY = (ys.length ? Math.min(...ys) : 0) - 30;
    const maxY = (ys.length ? Math.max(...ys) : 600) + 30;
    const px = (x: number) => ((x - minX) / Math.max(1, maxX - minX)) * W;
    const py = (y: number) => ((y - minY) / Math.max(1, maxY - minY)) * H;
    ctx.strokeStyle = '#8b93ad';
    ctx.lineWidth = 2;
    for (const w of level.walls) {
      ctx.beginPath();
      ctx.moveTo(px(w.x1), py(w.y1));
      ctx.lineTo(px(w.x2), py(w.y2));
      ctx.stroke();
    }
    const locked = this.save ? !this.save.isUnlocked(levelId) : false;
    for (const b of level.buildings) {
      ctx.beginPath();
      ctx.arc(px(b.x), py(b.y), b.type === 'boss' ? 7 : 4, 0, Math.PI * 2);
      ctx.fillStyle = locked ? '#555b70' : FACTION_CSS[b.owner];
      ctx.fill();
    }
    if (locked) {
      ctx.fillStyle = 'rgba(255,210,0,0.9)';
      ctx.font = 'bold 13px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('LOCKED', W / 2, H / 2);
    }
  }

  public openLevelsModal(): void {
    if (this.victoryBeatUntil !== null) return;
    this.resultAnimToken++;
    this.modalOpen = 'levels';
    this.modalBackdrop.classList.remove('hidden');

    const all = this.levels.filter((l) => l.id !== 'story').sort((a, b) => a.index - b.index);
    const marker = this.save?.markerLevel() ?? this.sim.level.id;
    const markerNum = Number.parseInt(marker.slice(1), 10);
    this.levelsPage = Number.isFinite(markerNum)
      ? Math.max(0, Math.min(LEVEL_PAGES - 1, Math.floor((markerNum - 1) / LEVELS_PER_PAGE)))
      : 0;

    const render = () => {
      const list = all.slice(this.levelsPage * LEVELS_PER_PAGE, this.levelsPage * LEVELS_PER_PAGE + LEVELS_PER_PAGE);
      const total = this.save?.totalScore() ?? 0;
      const newHats = this.save?.state.newHats ?? false;

      this.modalBackdrop.innerHTML = `
        <div class="jg-modal jg-modal-wide jg-levels-modal">
          <div class="jg-modal-head">
            <h2>Select Level</h2>
            <span class="jg-total-score">Total Score: ${total}</span>
            <button class="jg-tab" data-act="ls-achievements" title="Achievements">Achievements</button>
            <button class="jg-tab jg-ls-hats-btn" data-act="ls-hats" title="Choose Hat">
              Hats${newHats ? '<span class="jg-badge-dot jg-badge-inline"></span>' : ''}
            </button>
            <button class="jg-close-btn">✕</button>
          </div>
          <div class="jg-level-grid">
            ${list
              .map((l) => {
                const locked = this.save ? !this.save.isUnlocked(l.id) : false;
                const skipped = this.save?.isSkipped(l.id) ?? false;
                const stars = skipped ? 0 : this.bestStarsFor(l.id);
                const starHtml =
                  stars > 0
                    ? `<span class="stars">${'★'.repeat(stars)}${'☆'.repeat(3 - stars)}</span>`
                    : skipped
                      ? '<span class="tag">SKIPPED</span>'
                      : locked
                        ? '<span class="tag lock-tag">🔒</span>'
                        : '';
                const cur = l.id === marker ? 'current' : '';
                return `
                  <button class="jg-lvl-card ${cur} ${locked ? 'locked' : ''} ${skipped ? 'skipped' : ''}" data-lid="${l.id}" ${locked ? 'aria-disabled="true"' : ''}>
                    <span class="num">${l.index}</span>
                    ${starHtml}
                  </button>
                `;
              })
              .join('')}
          </div>
          <div class="jg-ls-preview">
            <canvas class="jg-minimap" width="320" height="150"></canvas>
            <span class="jg-ls-preview-label">Level ${markerNum || 1}</span>
          </div>
          <div class="jg-ach-foot">
            <button class="jg-tab" data-act="ls-prev" ${this.levelsPage === 0 ? 'disabled' : ''}>‹</button>
            ${Array.from({ length: LEVEL_PAGES }, (_, i) => `<button class="jg-ach-dot ${i === this.levelsPage ? 'active' : ''}" data-act="ls-page" data-page="${i}" aria-label="Page ${i + 1}"></button>`).join('')}
            <button class="jg-tab" data-act="ls-next" ${this.levelsPage === LEVEL_PAGES - 1 ? 'disabled' : ''}>›</button>
          </div>
        </div>
      `;

      this.modalBackdrop.querySelector('.jg-close-btn')!.addEventListener('click', () => {
        this.closeLevelsBack();
      });
      this.modalBackdrop.querySelector('[data-act="ls-achievements"]')!.addEventListener('click', () => {
        this.cb.onButtonSound();
        this.openAchievementsModal('levels');
      });
      this.modalBackdrop.querySelector('[data-act="ls-hats"]')!.addEventListener('click', () => {
        this.cb.onButtonSound();
        this.hatsReturnToLevels = true;
        this.openHatsModal(false);
      });
      const go = (page: number, dir: 'left' | 'right') => {
        this.levelsPage = Math.max(0, Math.min(LEVEL_PAGES - 1, page));
        this.cb.onScrollSound?.(dir);
        render();
      };
      this.modalBackdrop.querySelector('[data-act="ls-prev"]')?.addEventListener('click', () => go(this.levelsPage - 1, 'left'));
      this.modalBackdrop.querySelector('[data-act="ls-next"]')?.addEventListener('click', () => go(this.levelsPage + 1, 'right'));
      this.modalBackdrop.querySelectorAll('[data-act="ls-page"]').forEach((el) => {
        el.addEventListener('click', () => {
          const p = Number((el as HTMLElement).dataset.page);
          if (p !== this.levelsPage) go(p, p < this.levelsPage ? 'left' : 'right');
        });
      });
      const grid = this.modalBackdrop.querySelector('.jg-level-grid')!;
      grid.addEventListener('mouseover', (e) => {
        const card = (e.target as Element | null)?.closest?.('.jg-lvl-card') as HTMLElement | null;
        if (card?.dataset.lid) this.drawLevelPreview(card.dataset.lid);
      });
      grid.addEventListener('focusin', (e) => {
        const card = (e.target as Element | null)?.closest?.('.jg-lvl-card') as HTMLElement | null;
        if (card?.dataset.lid) this.drawLevelPreview(card.dataset.lid);
      });
      this.modalBackdrop.querySelectorAll('.jg-lvl-card').forEach((el) => {
        el.addEventListener('click', () => {
          const lid = (el as HTMLElement).dataset.lid!;
          if (this.save && !this.save.isUnlocked(lid)) {
            this.cb.onErrorSound?.();
            return;
          }
          this.cb.onButtonSound();
          this.closeModal();
          this.cb.onSelectLevel(lid);
        });
      });
      this.drawLevelPreview(marker);
    };

    render();
  }

  private hatRequirementText(hatId: string): string {
    if (!hatId) return 'No hat.';
    if (STANDARD_HATS.includes(hatId)) return 'Standard hat.';
    const achievement = HAT_ACHIEVEMENT[hatId];
    if (!achievement) return 'Standard hat.';
    return this.save?.hasAchievement(achievement)
      ? `The achievement '${achievement}' is unlocked.`
      : `Please, unlock the '${achievement}' achievement.`;
  }

  private hatLocked(hatId: string): boolean {
    if (!hatId || STANDARD_HATS.includes(hatId) || !HAT_ACHIEVEMENT[hatId]) return false;
    if (this.save?.hasAchievement(HAT_ACHIEVEMENT[hatId])) return false;
    return this.save?.state.sandboxUnlock === false;
  }

  public openHatsModal(returnToVictory: boolean): void {
    this.resultAnimToken++;
    this.hatsReturnToVictory = returnToVictory;
    if (returnToVictory) this.hatsReturnToLevels = false;
    this.modalOpen = 'hats';
    this.modalBackdrop.classList.remove('hidden');
    if (this.save?.state.newHats) this.save.setNewHats(false);

    this.modalBackdrop.innerHTML = `
      <div class="jg-modal jg-modal-wide">
        <div class="jg-modal-head">
          <h2>Choose Hat</h2>
          <button class="jg-close-btn">✕</button>
        </div>
        <div class="jg-hat-grid">
          ${HAT_LIST.map((h) => {
            const cur = this.currentHat === h.id ? 'current' : '';
            const locked = this.hatLocked(h.id) ? 'locked' : '';
            const preview = h.id
              ? `<img src="./assets/hats/${h.id}.svg" alt="${h.label}" />`
              : `<span class="no-hat">—</span>`;
            return `
              <button class="jg-hat-card ${cur} ${locked}" data-hat="${h.id}" ${locked ? 'aria-disabled="true"' : ''}>
                ${preview}
                <span>${h.label}</span>
                <span class="jg-hat-req">${this.hatRequirementText(h.id)}</span>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;

    const finish = () => this.finishHats();

    this.modalBackdrop.querySelector('.jg-close-btn')!.addEventListener('click', () => {
      this.cb.onButtonSound();
      finish();
    });
    this.modalBackdrop.querySelectorAll('.jg-hat-card').forEach((el) => {
      el.addEventListener('click', () => {
        const hat = (el as HTMLElement).dataset.hat ?? '';
        if (this.hatLocked(hat)) {
          this.cb.onErrorSound?.();
          return;
        }
        this.currentHat = hat;
        this.cb.onButtonSound();
        this.cb.onSelectHat(hat);
        finish();
      });
    });
  }

  private openPauseModal(): void {
    if (this.victoryBeatUntil !== null) return;
    this.modalOpen = 'pause';
    this.modalBackdrop.classList.remove('hidden');
    this.modalBackdrop.innerHTML = `
      <div class="jg-flash-card jg-pause-card">
        <img class="jg-panel-bg" src="./assets/ui/pause_panel.svg" alt="Paused" />
        <button class="jg-swf-btn jg-p-resume" data-act="resume" title="Resume">
          <img src="./assets/ui/btn_resume.svg" alt="Resume" />
        </button>
        <button class="jg-swf-btn jg-p-restart" data-act="restart" title="Restart">
          <img src="./assets/ui/btn_restart.svg" alt="Restart" />
        </button>
        <button class="jg-swf-btn jg-p-levels" data-act="levels" title="Level Select">
          <img src="./assets/ui/btn_quit.svg" alt="Levels" />
        </button>
        ${this.save?.canSkip(this.sim.level.id) ? `<button class="jg-p-skip-btn" data-act="skip-level" title="Skip this level">Skip Level (${this.save.skipTokens()} left)</button>` : ''}
        <div class="jg-quality-row">
          <span class="jg-quality-label">Quality</span>
          <button class="jg-quality-btn" data-q="low" title="Low quality">Low</button>
          <button class="jg-quality-btn" data-q="med" title="Medium quality">Med</button>
          <button class="jg-quality-btn" data-q="high" title="High quality">High</button>
        </div>
        <div class="jg-p-audio-row">
          <button class="jg-audio-toggle" data-act="toggle-sfx" title="Toggle Sound Effects">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" fill="currentColor"/>
            </svg>
            <span class="jg-audio-label">SFX ON</span>
          </button>
          <button class="jg-audio-toggle" data-act="toggle-music" title="Toggle Background Music">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" fill="currentColor"/>
            </svg>
            <span class="jg-audio-label">MUSIC ON</span>
          </button>
        </div>
        <div class="jg-pause-foot-row">
          <button class="jg-pause-foot-btn" data-act="achievements" title="Achievements">Achievements</button>
          <button class="jg-pause-foot-btn" data-act="toggle-sandbox" title="Unlock All (sandbox)"><span class="jg-foot-label">Unlock All ON</span></button>
        </div>
      </div>
    `;
    this.syncPauseAudioUI();
    this.syncQualityUI();
    this.modalBackdrop.querySelectorAll('.jg-quality-btn').forEach((el) => {
      el.addEventListener('click', () => {
        this.cb.onButtonSound();
        this.cb.onQualityChange?.(el.getAttribute('data-q') as QualityLevel);
      });
    });
    this.modalBackdrop.querySelector('[data-act="resume"]')!.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.cb.onTogglePause();
    });
    this.modalBackdrop.querySelector('[data-act="restart"]')!.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.closeModal();
      this.cb.onRestart();
    });
    this.modalBackdrop.querySelector('[data-act="levels"]')!.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.openLevelsModal();
    });
    this.modalBackdrop.querySelector('[data-act="toggle-sfx"]')!.addEventListener('click', () => {
      this.cb.onToggleSfx();
      this.cb.onButtonSound();
    });
    this.modalBackdrop.querySelector('[data-act="toggle-music"]')!.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.cb.onToggleMusic();
    });
    this.modalBackdrop.querySelector('[data-act="achievements"]')!.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.openAchievementsModal('pause');
    });
    this.modalBackdrop.querySelector('[data-act="skip-level"]')?.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.cb.onSkipLevel();
    });
    this.modalBackdrop.querySelector('[data-act="toggle-sandbox"]')!.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.cb.onToggleSandbox();
    });
    this.syncPauseSandboxUI();
  }

  public setQuality(quality: QualityLevel): void {
    this.qualityLevel = quality;
    if (this.modalOpen === 'pause') this.syncQualityUI();
  }

  private syncQualityUI(): void {
    const current = this.save?.state.quality ?? this.qualityLevel;
    this.modalBackdrop.querySelectorAll('.jg-quality-btn').forEach((el) => {
      el.classList.toggle('active', el.getAttribute('data-q') === current);
    });
  }

  public setSandboxUnlock(on: boolean): void {
    if (this.modalOpen === 'pause') this.syncPauseSandboxUI(on);
  }

  private syncPauseSandboxUI(override?: boolean): void {
    const el = this.modalBackdrop.querySelector('[data-act="toggle-sandbox"]');
    if (!el) return;
    const on = override ?? this.save?.state.sandboxUnlock ?? true;
    el.classList.toggle('active', on);
    el.querySelector('.jg-foot-label')!.textContent = on ? 'UNLOCK ALL ON' : 'UNLOCK ALL OFF';
  }

  private syncPauseAudioUI(): void {
    const sfxEl = this.modalBackdrop.querySelector('[data-act="toggle-sfx"]');
    const musicEl = this.modalBackdrop.querySelector('[data-act="toggle-music"]');
    if (sfxEl) {
      sfxEl.classList.toggle('active', this.sfxEnabled);
      sfxEl.classList.toggle('muted', !this.sfxEnabled);
      sfxEl.querySelector('.jg-audio-label')!.textContent = this.sfxEnabled ? 'SFX ON' : 'SFX OFF';
    }
    if (musicEl) {
      musicEl.classList.toggle('active', this.musicEnabled);
      musicEl.classList.toggle('muted', !this.musicEnabled);
      musicEl.querySelector('.jg-audio-label')!.textContent = this.musicEnabled ? 'MUSIC ON' : 'MUSIC OFF';
    }
  }

  public setEndingOnNextVictory(on: boolean): void {
    this.endingOnNextVictory = on;
  }

  private openEndingModal(): void {
    this.achToastQueue.length = 0;
    this.hideToast();
    this.modalOpen = 'ending';
    this.modalBackdrop.classList.remove('hidden');
    const lt = this.save?.state.lifetime;
    const starTotal = Object.values(this.save?.state.bestStars ?? {}).reduce((acc, v) => acc + v, 0);
    const fmtTime = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    const rows: Array<[string, string]> = lt
      ? [
          ['Barracks created', String(lt.created_barracks)],
          ['Forts created', String(lt.created_forts)],
          ['Labs created', String(lt.created_labs)],
          ['Upgrades', String(lt.upgrades)],
          ['Upgrades cost', String(lt.upgrades_cost)],
          ['Jellies produced', String(lt.jellies_produced)],
          ['Jellies killed', String(lt.jellies_killed)],
          ['Killed by forts', String(lt.jellies_killed_fort)],
          ['Lab freezes', String(lt.lab_freezes)],
          ['Lab captures', String(lt.lab_captures)],
          ['Lab infects', String(lt.lab_infects)],
          ['Bonuses', String(lt.bonuses)],
          ['Neutrals captured', String(lt.captured_neutral)],
          ['Buildings captured', String(lt.captured_total)],
          ['Maxed barracks', String(lt.maxed_barracks)],
          ['Maxed forts', String(lt.maxed_forts)],
          ['Maxed labs', String(lt.maxed_labs)],
          ['Moves', String(lt.moves)],
          ['Jellies survived', String(lt.jellies_survived)],
          ['Time', fmtTime(lt.time)],
          ['Score', String(lt.score)],
          ['Stars', String(starTotal)],
        ]
      : [];
    this.modalBackdrop.innerHTML = `
      <div class="jg-modal jg-modal-wide jg-ending-modal">
        <div class="jg-modal-head">
          <h2>The End!</h2>
          <button class="jg-close-btn" data-act="ending-close">✕</button>
        </div>
        <p class="jg-ending-sub">Lifetime statistics after beating ${this.sim.level.id.toUpperCase()}</p>
        <div class="jg-ending-grid">
          ${rows.map(([label, value]) => `<div class="jg-ending-row"><span>${label}</span><strong>${value}</strong></div>`).join('')}
        </div>
        <button class="jg-tab jg-ending-btn" data-act="ending-close">Level Select</button>
      </div>
    `;
    this.modalBackdrop.querySelectorAll('[data-act="ending-close"]').forEach((el) => {
      el.addEventListener('click', () => {
        this.cb.onButtonSound();
        this.openLevelsModal();
      });
    });
  }

  private openResultModal(victory: boolean, snap: SimSnapshot): void {
    this.resultAnimToken++;
    if (victory && this.endingOnNextVictory) {
      this.endingOnNextVictory = false;
      this.openEndingModal();
      return;
    }
    this.modalOpen = victory ? 'victory' : 'defeat';
    this.modalBackdrop.classList.remove('hidden');

    const mins = Math.floor(snap.elapsedTime / 60);
    const secs = Math.floor(snap.elapsedTime % 60);
    const timeStr = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    const nextIdx = this.sim.level.index + 1;
    const hasNext = victory && nextIdx <= 75;

    if (victory) {
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const starEls = [1, 2, 3]
        .map(
          (i) =>
            `<img class="jg-v-star ${snap.stars >= i && reducedMotion ? 'earned' : 'dim'}"${snap.stars >= i ? ' data-earned="1"' : ''} src="./assets/ui/star.svg" alt="" />`,
        )
        .join('');
      const shown = (final: number) => (reducedMotion ? final : 0);

      this.modalBackdrop.innerHTML = `
        <div class="jg-flash-card jg-victory-card">
          <img class="jg-panel-bg" src="./assets/ui/victory_panel.svg" alt="Victory" />
          <div class="jg-v-stat jg-v-left">${shown(snap.factionTotals.blue)}</div>
          <div class="jg-v-stat jg-v-upgrades">${shown(snap.upgradesCost)}</div>
          <div class="jg-v-stat jg-v-killed">${shown(snap.enemiesKilled + snap.enemiesKilledFort)}</div>
          <div class="jg-v-stat jg-v-time">${timeStr}</div>
          <div class="jg-v-score">${shown(snap.score)}</div>
          <div class="jg-v-stars">${starEls}</div>

          <button class="jg-swf-btn jg-v-hats ${this.save?.state.newHats ? 'has-badge' : ''}" data-act="hats" title="Choose Hat">
            <img src="./assets/ui/btn_hats.svg" alt="Hats" />
            ${this.save?.state.newHats ? '<span class="jg-badge-dot jg-badge-inline"></span>' : ''}
          </button>
          ${
            hasNext
              ? `<button class="jg-swf-btn jg-v-next" data-act="next" title="Play Next (${nextIdx})">
                   <img src="./assets/ui/btn_play_next.svg" alt="Play Next" />
                 </button>`
              : ''
          }
          <button class="jg-swf-btn jg-v-replay" data-act="replay" title="Replay">
            <img src="./assets/ui/btn_restart.svg" alt="Restart" />
          </button>
          <button class="jg-swf-btn jg-v-levels" data-act="levels" title="Level Select">
            <img src="./assets/ui/btn_quit.svg" alt="Quit to Levels" />
          </button>
        </div>
      `;

      const hatsBtn = this.modalBackdrop.querySelector('[data-act="hats"]');
      if (hatsBtn) {
        hatsBtn.addEventListener('click', () => {
          this.cb.onButtonSound();
          this.openHatsModal(true);
        });
      }
      const nextBtn = this.modalBackdrop.querySelector('[data-act="next"]');
      if (nextBtn) {
        nextBtn.addEventListener('click', () => {
          this.cb.onButtonSound();
          this.closeModal();
          this.cb.onSelectLevel(`l${nextIdx}`);
        });
      }
      this.modalBackdrop.querySelector('[data-act="replay"]')!.addEventListener('click', () => {
        this.cb.onButtonSound();
        this.closeModal();
        this.cb.onRestart();
      });
      this.modalBackdrop.querySelector('[data-act="levels"]')!.addEventListener('click', () => {
        this.cb.onButtonSound();
        this.openLevelsModal();
      });

      if (!reducedMotion) {
        const token = ++this.resultAnimToken;
        const fields = [
          { el: this.modalBackdrop.querySelector('.jg-v-left')!, final: snap.factionTotals.blue, delay: 0, dur: 200, prev: 0 },
          { el: this.modalBackdrop.querySelector('.jg-v-upgrades')!, final: snap.upgradesCost, delay: 200, dur: 200, prev: 0 },
          {
            el: this.modalBackdrop.querySelector('.jg-v-killed')!,
            final: snap.enemiesKilled + snap.enemiesKilledFort,
            delay: 400,
            dur: 200,
            prev: 0,
          },
          { el: this.modalBackdrop.querySelector('.jg-v-score')!, final: snap.score, delay: 600, dur: 600, prev: 0 },
        ];
        const starImgs = [...this.modalBackdrop.querySelectorAll('.jg-v-star')];
        const earnedIdx = starImgs.flatMap((el, i) => (el.hasAttribute('data-earned') ? [i] : []));
        const t0 = performance.now();
        let lastTickAt = 0;
        const step = (now: number) => {
          if (token !== this.resultAnimToken) return;
          const elapsed = now - t0;
          let done = true;
          let counting = false;
          for (const f of fields) {
            const t = Math.max(0, Math.min(1, (elapsed - f.delay) / f.dur));
            if (t < 1) done = false;
            const shownNum = Math.round(f.final * t);
            if (shownNum !== f.prev) {
              if (shownNum !== f.final) counting = true;
              f.prev = shownNum;
            }
            f.el.textContent = String(shownNum);
          }
          earnedIdx.forEach((starIdx, pos) => {
            const img = starImgs[starIdx];
            if (elapsed >= 1300 + pos * 220) {
              if (img.classList.contains('dim')) {
                img.classList.remove('dim');
                img.classList.add('earned');
                this.cb.onStarChime?.();
              }
            } else {
              done = false;
            }
          });
          if (counting && now - lastTickAt >= 90) {
            lastTickAt = now;
            this.cb.onResultTick?.();
          }
          if (!done) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }
      return;
    }

    // Defeat panel (1:1 DefeatMenu_mc); compact crop when Skip Level is unavailable
    const canSkipDefeat = Boolean(this.save?.canSkip(this.sim.level.id));
    this.modalBackdrop.innerHTML = `
      <div class="jg-flash-card jg-defeat-card ${canSkipDefeat ? '' : 'jg-defeat-compact'}">
        <img class="jg-panel-bg" src="./assets/ui/defeat_panel.svg" alt="Defeat" />
        <button class="jg-swf-btn jg-d-restart" data-act="replay" title="Restart">
          <img src="./assets/ui/btn_restart.svg" alt="Restart" />
        </button>
        ${this.save?.canSkip(this.sim.level.id) ? `<button class="jg-d-skip-btn" data-act="skip-level" title="Skip this level">Skip Level (${this.save.skipTokens()} left)</button>` : ''}
        <button class="jg-swf-btn jg-d-levels" data-act="levels" title="Level Select">
          <img src="./assets/ui/btn_quit.svg" alt="Levels" />
        </button>
      </div>
    `;
    this.modalBackdrop.querySelector('[data-act="skip-level"]')?.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.cb.onSkipLevel();
    });

    this.modalBackdrop.querySelector('[data-act="replay"]')!.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.closeModal();
      this.cb.onRestart();
    });
    this.modalBackdrop.querySelector('[data-act="levels"]')!.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.openLevelsModal();
    });
  }

  public closeModal(): void {
    this.modalOpen = 'none';
    this.modalBackdrop.classList.add('hidden');
    if (this.paused) {
      this.cb.onTogglePause();
    }
  }
}
