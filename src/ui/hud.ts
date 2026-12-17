import { ACHIEVEMENTS, HAT_ACHIEVEMENT, STANDARD_HATS, achievementById, endingForVictory } from '../game/achievements';
import type { DevFlag, DevState } from '../dev/devMode';
import { findDevMenuPlacement } from './devMenuPlacement';
import { FORT_RANGE, type DevBulkBuildingType, type GameSimulation } from '../game/simulation';
import type { SaveStore } from '../game/save';
import {
  FACTION_CSS,
  FACTION_ORDER,
  type BuildingEntity,
  type BuildingType,
  type LevelData,
  type SimSnapshot,
  type WeaponType,
} from '../game/types';
import type { WorldRenderer } from '../render/worldRenderer';
import {
  DEFAULT_IMG_TIMEOUT_MS,
  areElementImagesReady,
  awaitImgElement,
  ensureElementImagesReady,
  preloadImages,
} from './assetPreloader';
import {
  hydrateDeferredContainerImages,
  PORTRAIT_GUARD_MARKUP,
  TITLE_AND_CREDITS_MARKUP,
  TITLE_SHELL_ASSETS,
} from './titleShellMarkup';
import type { InputController, InputMode } from './inputController';
import type { ViewportNormalizer } from './viewport';

export type UpgradeScope = 'barracks' | 'fort' | 'lab';

export interface HudCallbacks {
  onSelectLevel: (levelId: string) => void;
  onSelectHat: (hat: string) => void;
  onRestart: () => void;
  onTogglePause: () => void;
  onToggleSpeed: () => void;
  onToggleSfx: () => void;
  onToggleMusic: () => void;
  onSkipLevel: () => void;
  onErrorSound?: () => void;
  onSelectAll: () => void;
  onUpgradeBuilding: (b: BuildingEntity) => void;
  onUpgradeAllDown?: (scope: UpgradeScope) => void;
  onUpgradeAllUp?: () => void;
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
  shouldGlowTutorialUpgrade?: (b: BuildingEntity) => boolean;
  getTutorialLockedInfoTarget?: () => BuildingEntity | null;
  onDomGesture?: () => void;
  onTitlePlay?: () => void;
  onReturnToTitle?: () => void;
  onSkipStory?: () => void;
  onAdvanceStory?: () => void;
  onResultTick?: () => void;
  onStarChime?: () => void;
  onModalChange?: (modal: HudModal) => void;
  onPortraitGuardChange?: (active: boolean) => void;
  onPreviewLevel?: (levelId: string) => void;
  /** Live dev state for the overlay and cheat UI. Absent when dev mode is off. */
  getDevState?: () => DevState;
  onDevFlagToggle?: (flag: DevFlag) => void;
  onDevConvertBuilding?: (b: BuildingEntity, target: BuildingType) => void;
  onDevConvertAllBuildings?: (target: DevBulkBuildingType) => void;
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
/** Info_mc spans y 24.85..58.8 below the building origin. */
const INFO_CARD_TOP_UNITS = 34;

const VICTORY_BEAT_MS = 700;
const STORY_ART_DEADLINE_MS = DEFAULT_IMG_TIMEOUT_MS * 2;

const DEV_CONVERT_TYPES = [
  { type: 'house', label: 'House', icon: 'icon_house.svg', bulk: false },
  { type: 'barracks', label: 'Barracks', icon: 'icon_barracks.svg', bulk: false },
  { type: 'fort', label: 'Fort', icon: 'icon_fort.svg', bulk: true },
  { type: 'lab', label: 'Lab', icon: 'icon_lab.svg', bulk: true },
  { type: 'boss', label: 'Giant', icon: 'icon_boss.svg', bulk: true },
] as const satisfies ReadonlyArray<{
  type: BuildingType;
  label: string;
  icon: string;
  bulk: boolean;
}>;

type DevBulkChoice = Extract<(typeof DEV_CONVERT_TYPES)[number], { bulk: true }>;
const DEV_BULK_TYPES: ReadonlyArray<DevBulkChoice> = DEV_CONVERT_TYPES.filter(
  (choice): choice is DevBulkChoice => choice.bulk,
);

const DEV_TOGGLES: ReadonlyArray<{ flag: DevFlag; label: string }> = [
  { flag: 'fps', label: 'FPS' },
  { flag: 'unlockAll', label: 'Unlock All' },
  { flag: 'cheat', label: 'Cheat' },
];

const LEVELS_PER_PAGE = 15;

const ACHIEVEMENT_DISPLAY_ORDER = [
  'Student',
  'Lucky',
  'Marksman',
  'Ice age',
  'Pandemic',
  'Capturer',
  'Factory',
  'Stronghold',
  'Mass destruction',
  'Builder',
  'Scientist',
  'Defender',
  'Architect',
  'Conqueror',
  'Commander',
  'Warrior',
  'King',
  'Hero',
] as const;

const LEVEL_DIFFICULTY_BY_PAGE = ['Easy', 'Easy', 'Medium', 'Medium', 'Hard', 'Bonus'] as const;

const TITLE_ASSETS = TITLE_SHELL_ASSETS;

const GAMEPLAY_HUD_ASSETS = [
  './assets/ui/btn_quick_restart.svg',
  './assets/ui/btn_pause.svg',
  './assets/sprites/icon_barracks.svg',
  './assets/sprites/icon_upgrade.svg',
  './assets/sprites/icon_upgrade_all.svg',
  './assets/ui/jellybar_frame.svg',
  './assets/sprites/bonus_icon_production.svg',
  './assets/sprites/bonus_icon_defense.svg',
  './assets/sprites/bonus_icon_speed.svg',
  './assets/ui/info_card.svg',
  './assets/sprites/icon_fort.svg',
  './assets/sprites/icon_lab.svg',
  './assets/sprites/icon_freeze.svg',
  './assets/sprites/icon_infect.svg',
  './assets/sprites/icon_capture.svg',
] as const;

const PAUSE_ASSETS = [
  './assets/ui/pause_panel.svg',
  './assets/ui/btn_resume.svg',
  './assets/ui/btn_pause_skip.svg',
  './assets/ui/btn_pause_next.svg',
  './assets/ui/btn_pause_achievements.svg',
  './assets/ui/btn_quit.svg',
] as const;

const LEVELS_ASSETS = [
  './assets/ui/level_screen_bg.webp',
  './assets/ui/btn_ls_sound.svg',
  './assets/ui/btn_ls_music.svg',
  './assets/ui/btn_scroll_left.svg',
  './assets/ui/btn_scroll_right.svg',
  './assets/ui/btn_ls_ach.svg',
  './assets/ui/btn_ls_hats.svg',
  './assets/ui/btn_ls_menu.svg',
  './assets/ui/btn_ls_play.svg',
  './assets/ui/star.svg',
  './assets/ui/ls_lock.svg',
  './assets/ui/ls_new_badge.svg',
] as const;

const CREDITS_ASSETS = ['./assets/ui/credits_panel.svg', './assets/ui/btn_close.svg'] as const;

const RESULT_HATS_CHROME_ASSETS = [
  './assets/ui/victory_panel.svg',
  './assets/ui/defeat_panel.svg',
  './assets/ui/btn_hats.svg',
  './assets/ui/btn_play_next.svg',
  './assets/ui/btn_restart.svg',
  './assets/ui/hats_polaroid.svg',
  './assets/ui/hats_jelly.svg',
  './assets/ui/btn_hats_left.svg',
  './assets/ui/btn_hats_right.svg',
  './assets/ui/btn_hats_select.svg',
] as const;

const TUTORIAL_ASSETS_BY_LEVEL: Record<string, readonly string[]> = {
  l1: ['./assets/tutorial/strip-blueprint.webp', './assets/tutorial/professor-1.webp', './assets/tutorial/good_badge.svg'],
  l2: ['./assets/tutorial/strip-blueprint.webp', './assets/tutorial/professor-1.webp', './assets/tutorial/good_badge.svg'],
  l3: [
    './assets/tutorial/strip-blueprint.webp',
    './assets/tutorial/professor-1.webp',
    './assets/tutorial/good_badge.svg',
    './assets/tutorial/l3_polaroids.svg',
    './assets/tutorial/l3_price_pill.svg',
    './assets/tutorial/l3_production_pill.svg',
    './assets/tutorial/l3_upgrades_banner.svg',
  ],
  l5: [
    './assets/tutorial/strip-blueprint.webp',
    './assets/tutorial/professor-1.webp',
    './assets/tutorial/good_badge.svg',
    './assets/tutorial/l5_polaroids.svg',
    './assets/tutorial/l5_range_pill.svg',
    './assets/tutorial/l5_strong_defense_card.svg',
    './assets/tutorial/l5_fort_pills.svg',
  ],
  l8: [
    './assets/tutorial/strip-blueprint.webp',
    './assets/tutorial/professor-1.webp',
    './assets/tutorial/good_badge.svg',
    './assets/tutorial/l8_polaroids.svg',
    './assets/tutorial/l8_weapons.svg',
  ],
  l9: ['./assets/tutorial/good_badge.svg'],
  l10: [
    './assets/tutorial/strip-blueprint.webp',
    './assets/tutorial/professor-1.webp',
    './assets/tutorial/good_badge.svg',
    './assets/tutorial/l10_polaroids.svg',
  ],
};

const RED_FLAG_SVG = `<svg viewBox="0 0 24 28" aria-hidden="true">
  <rect x="3" y="2" width="3" height="24" rx="1.5" fill="#ffffff" stroke="#5c1111" stroke-width="1"/>
  <path d="M6 3 L22 7.5 L6 14 Z" fill="#ff2e2e" stroke="#ffffff" stroke-width="1.2" stroke-linejoin="round"/>
</svg>`;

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
  private readonly viewport: ViewportNormalizer;
  private readonly cb: HudCallbacks;
  private readonly levels: LevelData[];

  private sim!: GameSimulation;
  private paused = false;
  private sfxEnabled = true;
  private musicEnabled = true;
  private currentHat = '';
  private modalOpen: HudModal = 'none';
  private lastPrefetchedPreviewId = '';
  private hatsReturnToVictory = false;
  private hatsReturnToLevels = false;
  private resultShown = false;
  private victoryBeatUntil: number | null = null;
  private resultAnimToken = 0;
  private levelsPage = 0;

  private levelBtn!: HTMLButtonElement;
  private speedBtn!: HTMLButtonElement;
  private allBtn!: HTMLButtonElement;
  private upgradeAllBtn!: HTMLButtonElement;
  private upgradeAllIconEl!: HTMLImageElement;
  private upgradeAllHoldScope: UpgradeScope | null = null;
  private upgradeAllPointerIds = new Set<number>();
  private upgradeAllKeyHeld = false;
  private upgradeAllLastPointerUpAt = -Infinity;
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
  private achievementsReturn: 'pause' | 'levels' = 'pause';
  private pendingEndingAfterVictory = false;
  private unlockedAtLevelStart: readonly string[] = [];
  private endingTimer: number | null = null;
  private previewRevertTimer: number | null = null;
  private levelsOpenedFromTitle = false;
  private pauseOptionsOpen = false;
  private tutorialStripEl!: HTMLElement;
  private tutorialPhotoEl!: HTMLElement;
  private tutorialTextEl!: HTMLElement;
  private tutorialStrengthPillsEl!: HTMLElement;
  private tutorialWeaponsEl!: HTMLElement;
  private tutorialProfEl!: HTMLImageElement;
  private tutorialBubbleEl!: HTMLElement;
  private tutorialInsetEl!: HTMLElement;
  private tutorialGoodEl!: HTMLElement;
  private tutorialHighlightEl!: HTMLElement;
  private tutorialSkipEl!: HTMLButtonElement;
  private profSwapTimer: number | null = null;
  private profRestoreTimer: number | null = null;
  private goodHideTimer: number | null = null;
  private lastTutActualH = 0;
  private lastTutStripKey = '';
  private lastTutBubbleKey = '';
  private lastTutInsetKey = '';
  private lastTutInsetFastKey = '';
  private lastTooltipVpW = 0;
  private lastTooltipVpH = 0;
  private readonly activePowerFactions: Array<'blue' | 'red' | 'green' | 'black' | 'orange'> = [];
  private showingLockedInfo = false;
  private goodAnchorCx = 0;
  private goodAnchorBottom = 0;
  private topLeftEl!: HTMLElement;
  private topRightEl!: HTMLElement;
  private leftThumbEl!: HTMLElement;
  private rightThumbEl!: HTMLElement;
  private tipProdEl!: HTMLElement;
  private tipCapEl!: HTMLElement;
  private tipDefEl!: HTMLElement;
  private tipSpdEl!: HTMLElement;
  private lastPowerFactionsKey = '';
  private powerSegNodes = new Map<'blue' | 'red' | 'green' | 'black' | 'orange', { seg: HTMLDivElement; span: HTMLSpanElement }>();
  private powerWinNode: { seg: HTMLDivElement; span: HTMLSpanElement } | null = null;
  private lastRadialStructKey = '';
  private radialBtnEntries: Array<{
    btn: HTMLButtonElement;
    img: HTMLImageElement;
    badge: HTMLElement;
    action: {
      id: string;
      label: string;
      costText: string;
      enabled: boolean;
      active: boolean;
      previewTarget?: { type: BuildingType; level: number };
      onClick: () => void;
    };
  }> = [];
  private pickerBgEl: HTMLImageElement | null = null;
  private pickerScrimEl: HTMLDivElement | null = null;
  private toastRect: DOMRect | null = null;
  private lastPortraitGuardActive = false;
  private titleEl!: HTMLElement;
  private titlePlayBtn!: HTMLButtonElement;
  private creditsEl!: HTMLElement;
  private titleSfxBtn!: HTMLButtonElement;
  private titleMusicBtn!: HTMLButtonElement;
  private storyScreenEl!: HTMLElement;
  private storyStageEl!: HTMLElement;
  private storyCardEl!: HTMLElement;
  private storyArtEl!: HTMLImageElement;
  private transitionVeilEl!: HTMLElement;

  private lastRadialKey = '';
  private bottomBarEl!: HTMLElement;
  private devMenuEl: HTMLDetailsElement | null = null;
  private devToggleBtns: HTMLButtonElement[] = [];
  private lastDevMenuLayoutKey = '';
  private lastDevMenuTriggerKey = '';
  private devConvertEl: HTMLElement | null = null;
  private devConvertBtns: HTMLButtonElement[] = [];
  private devBulkConvertEl: HTMLElement | null = null;
  private devConvertBaseWidth = 0;
  private lastDevConvertKey = '';
  private lastPowerKey = '';
  private lastBonusVisualKey = '';
  private lastBonusTickKey = '';
  private lastRightKey = '';
  private lastAllKey = '';
  private lastTooltipKey = '';
  private lastTutPhotoLevel = '';
  private previewSpec: { buildingId: string; type: BuildingType; level: number } | null = null;
  private save: SaveStore | null = null;
  private modalRevealToken = 0;

  private pauseViewEl: HTMLElement | null = null;
  private pauseBtnStackEl!: HTMLElement;
  private pauseResumeBtn!: HTMLButtonElement;
  private pauseSkipBtn!: HTMLButtonElement;
  private pauseSkipCountEl!: HTMLElement;
  private pauseNextBtn!: HTMLButtonElement;
  private pauseAchBtn!: HTMLButtonElement;
  private pauseLevelsBtn!: HTMLButtonElement;
  private pauseDrawerEl: HTMLElement | null = null;
  private pauseOptionsTabBtn!: HTMLButtonElement;
  private pauseNextLevelId = 'l2';

  private levelsViewEl: HTMLElement | null = null;
  private lsMobileScoreEl!: HTMLElement;
  private lsTotalScoreEl!: HTMLElement;
  private lsSfxBtn!: HTMLButtonElement;
  private lsMusicBtn!: HTMLButtonElement;
  private lsCardSlots: HTMLButtonElement[] = [];
  private lsPrevBtn!: HTMLButtonElement;
  private lsNextBtn!: HTMLButtonElement;
  private lsPageDots: HTMLButtonElement[] = [];
  private lsDifficultyEl!: HTMLElement;
  private lsNewBadgeEl!: HTMLImageElement;
  private lsPreviewImg!: HTMLImageElement;
  private lsPreviewLockEl!: HTMLElement;
  private lsPreviewLabelEl!: HTMLElement;
  private lsPreviewHintEl!: HTMLElement;
  private lsPreviewBoxEl!: HTMLElement;
  private lsPlayBtn!: HTMLButtonElement;
  private lsPlayTagEl!: HTMLElement;
  private lsAllLevels: LevelData[] = [];
  private lsSelectedLevelId = 'l1';
  private lsMarkerLevelId = 'l1';
  private lsTouchArmed = false;
  private lsLastPointerType = '';

  constructor(
    mount: HTMLElement,
    levels: LevelData[],
    renderer: WorldRenderer,
    input: InputController,
    viewport: ViewportNormalizer,
    cb: HudCallbacks,
    adoptedRoot?: HTMLElement,
  ) {
    if (adoptedRoot) {
      this.root = adoptedRoot;
    } else {
      this.root = document.createElement('div');
      this.root.className = 'jg-hud';
      mount.appendChild(this.root);
    }

    this.levels = levels;
    this.renderer = renderer;
    this.input = input;
    this.viewport = viewport;
    this.cb = cb;

    this.buildDOM(Boolean(adoptedRoot));
    this.viewport.onChange(() => {
      if (this.achToastVisible) {
        this.toastRect = this.achToastEl.getBoundingClientRect();
      }
      this.syncPortraitGuard();
    });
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

  private buildDOM(adoptShell = false): void {
    const cdRadius = 23;
    const cdCirc = (2 * Math.PI * cdRadius).toFixed(2);
    const devOn = Boolean(this.cb.getDevState?.().dev);
    const devOverlayHtml = devOn
      ? `<details class="jg-dev-menu"><summary>DEV</summary><div class="jg-dev-controls" role="group" aria-label="Dev options">${DEV_TOGGLES.map(
          (t) =>
            `<button type="button" class="jg-dev-toggle" data-dev-flag="${t.flag}" aria-pressed="false">${t.label}</button>`,
        ).join('')}</div></details>`
      : '';
    const gameplayMarkup = `
      <div class="jg-top-left${devOn ? ' jg-top-left-dev' : ''}">
        <button class="jg-flash-pill jg-level-pill" title="Select Level">
          <span class="jg-level-dot"></span>
          <span class="jg-level-label">LVL 1</span>
        </button>
        ${devOverlayHtml}
      </div>

      <div class="jg-top-right">
        <button class="jg-top-circle jg-speed-btn" title="Speed (F)">1×</button>
        <button class="jg-top-circle jg-icon-btn jg-restart-btn" title="Restart (R)" aria-label="Restart">
          <img data-src="./assets/ui/btn_quick_restart.svg" alt="Restart" />
        </button>
        <button class="jg-top-circle jg-icon-btn jg-pause-btn" title="Pause / Settings (P)" aria-label="Pause and Settings">
          <img data-src="./assets/ui/btn_pause.svg" alt="Pause" />
        </button>
      </div>

      <div class="jg-bonus-countdown hidden" title="Active Power-Up">
        <svg class="jg-cd-svg" viewBox="0 0 56 56" aria-hidden="true">
          <circle class="jg-cd-track" cx="28" cy="28" r="${cdRadius}" />
          <circle class="jg-cd-arc" cx="28" cy="28" r="${cdRadius}" stroke-dasharray="${cdCirc}" stroke-dashoffset="0" />
        </svg>
        <img class="jg-cd-icon" data-src="./assets/sprites/bonus_icon_production.svg" alt="" />
        <span class="jg-cd-owner"></span>
      </div>

      <div class="jg-left-thumb">
        <button
          class="jg-thumb-circle jg-all-btn"
          type="button"
          title="Select all Barracks & Houses (Space)"
          aria-label="Select All"
        >
          <img data-src="./assets/sprites/icon_barracks.svg" alt="" />
          <span class="jg-thumb-label">Select All</span>
        </button>
      </div>

      <div class="jg-right-thumb">
        ${devOn ? `<div class="jg-dev-bulk hidden" role="group" aria-label="Convert all player buildings">${DEV_BULK_TYPES.map(
          (t) =>
            `<button type="button" class="jg-thumb-circle jg-dev-bulk-btn ready" data-dev-bulk-type="${t.type}" aria-label="Convert all player buildings to ${t.label}"><img class="jg-upgrade-all-icon" src="./assets/sprites/${t.icon}" alt="" /><span class="jg-thumb-label jg-upgrade-all-label">${t.label}</span></button>`,
        ).join('')}</div>` : ''}
        <button
          class="jg-thumb-circle jg-upgrade-all-btn"
          type="button"
          data-scope="barracks"
          title="Upgrade All Barracks"
          aria-label="Upgrade All Barracks"
        >
          <img class="jg-upgrade-all-icon" data-src="./assets/sprites/icon_upgrade_all.svg" alt="" />
          <span class="jg-thumb-label jg-upgrade-all-label">Upgrade All</span>
        </button>
      </div>

      <div class="jg-bottom-bar">
        <div class="jg-power-wrap">
          <div class="jg-power-bar"></div>
          <img class="jg-bar-gloss" data-src="./assets/ui/jellybar_frame.svg" alt="" />
        </div>
      </div>

      <div class="jg-restart-pop hidden" role="dialog" aria-modal="true" aria-label="Restart level">
        <h3>Restart Level?</h3>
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
      ${devOn ? `<div class="jg-dev-convert hidden" role="group" aria-label="Change selected building">${DEV_CONVERT_TYPES.map(
        (t) =>
          `<button type="button" class="jg-dev-convert-btn" data-convert-type="${t.type}" aria-label="Change to ${t.label}" title="${t.label}" aria-pressed="false"><img src="./assets/sprites/${t.icon}" alt="" /></button>`,
      ).join('')}</div>` : ''}
      <div class="jg-tooltip hidden">
        <div class="jg-info-card">
          <img data-src="./assets/ui/info_card.svg" alt="" />
          <span class="jg-info-val prod"></span>
          <span class="jg-info-val cap"></span>
          <span class="jg-info-val def"></span>
          <span class="jg-info-val spd"></span>
        </div>
      </div>
      <div class="jg-tutorial-highlight hidden"></div>
      <div class="jg-tutorial-inset hidden" aria-hidden="true"></div>
      <div class="jg-tutorial-bubble hidden"></div>
      <div class="jg-tutorial-good hidden" aria-hidden="true">
        <img data-src="./assets/tutorial/good_badge.svg" alt="Good!" />
      </div>
      <div class="jg-tutorial-strip hidden">
        <div class="jg-tut-photo hidden" aria-hidden="true"></div>
        <div class="jg-tutorial-body">
          <span class="jg-tutorial-text"></span>
          <div class="jg-tut-strength-pills hidden"></div>
          <div class="jg-tut-weapons-row hidden" aria-hidden="true"></div>
        </div>
        <img class="jg-tutorial-professor" data-src="./assets/tutorial/professor-1.webp" alt="" />
      </div>
      <button class="jg-tutorial-skip hidden">Skip Tutorial</button>`;
    const postTitleMarkup = `
      <div class="jg-story-screen hidden">
        <div class="jg-story-stage">
          <div class="jg-story-card">
            <img class="jg-story-art" alt="Jelly Go! story" />
          </div>
        </div>
        <button class="jg-story-skip">Skip</button>
      </div>
      <div class="jg-modal-backdrop hidden"></div>
      <div class="jg-transition-veil hidden" aria-hidden="true"></div>`;

    const existingTitle = adoptShell ? this.root.querySelector('.jg-title-screen') : null;
    if (existingTitle) {
      existingTitle.insertAdjacentHTML('beforebegin', gameplayMarkup);
      existingTitle.insertAdjacentHTML('afterend', postTitleMarkup);
    } else {
      this.root.innerHTML = `${gameplayMarkup}${TITLE_AND_CREDITS_MARKUP}${postTitleMarkup}${PORTRAIT_GUARD_MARKUP}`;
    }

    this.topLeftEl = this.root.querySelector('.jg-top-left')!;
    this.topRightEl = this.root.querySelector('.jg-top-right')!;
    this.leftThumbEl = this.root.querySelector('.jg-left-thumb')!;
    this.rightThumbEl = this.root.querySelector('.jg-right-thumb')!;
    this.levelBtn = this.root.querySelector('.jg-level-pill')!;
    this.speedBtn = this.root.querySelector('.jg-speed-btn')!;
    this.allBtn = this.root.querySelector('.jg-all-btn')!;
    this.upgradeAllBtn = this.root.querySelector('.jg-upgrade-all-btn')!;
    this.upgradeAllIconEl = this.upgradeAllBtn.querySelector('.jg-upgrade-all-icon')!;
    this.powerBarEl = this.root.querySelector('.jg-power-bar')!;
    this.bottomBarEl = this.root.querySelector('.jg-bottom-bar')!;
    this.radialContainer = this.root.querySelector('.jg-radial-layer')!;
    this.devMenuEl = this.root.querySelector('.jg-dev-menu');
    this.devMenuEl?.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.devMenuEl?.addEventListener('toggle', () => {
      this.lastDevMenuTriggerKey = '';
      this.lastDevMenuLayoutKey = '';
      this.syncDevMenuPosition();
    });
    this.devToggleBtns = [...(this.devMenuEl?.querySelectorAll<HTMLButtonElement>('[data-dev-flag]') ?? [])];
    for (const btn of this.devToggleBtns) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.cb.onDevFlagToggle?.(btn.dataset.devFlag as DevFlag);
      });
    }
    this.devConvertEl = this.root.querySelector('.jg-dev-convert');
    this.devConvertBtns = [...(this.devConvertEl?.querySelectorAll<HTMLButtonElement>('[data-convert-type]') ?? [])];
    for (const btn of this.devConvertBtns) {
      btn.addEventListener('pointerdown', (e) => e.stopPropagation());
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.triggerDevConvert(btn.dataset.convertType as BuildingType);
      });
    }
    this.devBulkConvertEl = this.root.querySelector('.jg-dev-bulk');
    for (const btn of this.devBulkConvertEl?.querySelectorAll<HTMLButtonElement>('[data-dev-bulk-type]') ?? []) {
      btn.addEventListener('pointerdown', (e) => e.stopPropagation());
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const choice = DEV_BULK_TYPES.find((candidate) => candidate.type === btn.dataset.devBulkType);
        if (choice) this.cb.onDevConvertAllBuildings?.(choice.type);
      });
    }
    this.syncDevMenu();
    this.tooltipEl = this.root.querySelector('.jg-tooltip')!;
    this.tipProdEl = this.tooltipEl.querySelector('.jg-info-val.prod')!;
    this.tipCapEl = this.tooltipEl.querySelector('.jg-info-val.cap')!;
    this.tipDefEl = this.tooltipEl.querySelector('.jg-info-val.def')!;
    this.tipSpdEl = this.tooltipEl.querySelector('.jg-info-val.spd')!;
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
    this.tutorialPhotoEl = this.root.querySelector('.jg-tut-photo')!;
    this.tutorialTextEl = this.root.querySelector('.jg-tutorial-text')!;
    this.tutorialStrengthPillsEl = this.root.querySelector('.jg-tut-strength-pills')!;
    this.tutorialWeaponsEl = this.root.querySelector('.jg-tut-weapons-row')!;
    this.tutorialProfEl = this.root.querySelector('.jg-tutorial-professor') as HTMLImageElement;
    this.tutorialBubbleEl = this.root.querySelector('.jg-tutorial-bubble')!;
    this.tutorialInsetEl = this.root.querySelector('.jg-tutorial-inset')!;
    this.tutorialGoodEl = this.root.querySelector('.jg-tutorial-good')!;
    this.tutorialHighlightEl = this.root.querySelector('.jg-tutorial-highlight')!;
    this.tutorialSkipEl = this.root.querySelector('.jg-tutorial-skip') as HTMLButtonElement;
    this.tutorialSkipEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onButtonSound();
      this.cb.onSkipTutorial?.();
    });
    this.titleEl = this.root.querySelector('.jg-title-screen')!;
    this.titlePlayBtn = this.root.querySelector('.jg-title-play') as HTMLButtonElement;
    this.creditsEl = this.root.querySelector('.jg-credits-panel')!;
    this.titleSfxBtn = this.root.querySelector('.jg-title-audio[data-k="sfx"]') as HTMLButtonElement;
    this.titleMusicBtn = this.root.querySelector('.jg-title-audio[data-k="music"]') as HTMLButtonElement;
    this.storyScreenEl = this.root.querySelector('.jg-story-screen')!;
    this.storyStageEl = this.root.querySelector('.jg-story-stage')!;
    this.storyCardEl = this.root.querySelector('.jg-story-card')!;
    this.storyArtEl = this.root.querySelector<HTMLImageElement>('.jg-story-art')!;
    this.transitionVeilEl = this.root.querySelector('.jg-transition-veil')!;
    this.titlePlayBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onDomGesture?.();
      this.cb.onButtonSound();
      this.cb.onTitlePlay?.();
    });
    let creditsRevealToken = 0;
    this.root.querySelector('.jg-title-credits-btn')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onDomGesture?.();
      this.cb.onButtonSound();
      this.hydrateDeferredImages(this.creditsEl);
      if (areElementImagesReady(this.creditsEl)) {
        this.creditsEl.classList.remove('hidden');
      } else {
        const token = ++creditsRevealToken;
        void ensureElementImagesReady(this.creditsEl).then(() => {
          if (token !== creditsRevealToken || this.modalOpen !== 'title') return;
          this.creditsEl.classList.remove('hidden');
        });
      }
    });
    this.root.querySelector('.jg-credits-close')!.addEventListener('click', (e) => {
      e.stopPropagation();
      creditsRevealToken++;
      this.cb.onButtonSound();
      this.creditsEl.classList.add('hidden');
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
    this.storyScreenEl.addEventListener('click', () => {
      this.cb.onDomGesture?.();
      this.cb.onAdvanceStory?.();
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
      this.syncPortraitGuard();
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
      if (this.input.getTutorialLock().active) return;
      this.cb.onButtonSound();
      this.cb.onSelectAll();
    });

    const startUpgradeAllHold = () => {
      if (!this.canActivateUpgradeAll()) return;
      this.cb.onDomGesture?.();
      const scope = this.resolveUpgradeAllScope();
      this.upgradeAllHoldScope = scope;
      this.upgradeAllBtn.classList.add('holding');
      this.syncUpgradeAllButton();
      this.cb.onUpgradeAllDown?.(scope);
    };
    const maybeEndHold = () => {
      if (this.upgradeAllPointerIds.size === 0 && !this.upgradeAllKeyHeld) {
        this.stopUpgradeAllHold();
      }
    };
    const onPointerEnd = (e: PointerEvent) => {
      if (!this.upgradeAllPointerIds.delete(e.pointerId)) return;
      this.upgradeAllLastPointerUpAt = performance.now();
      maybeEndHold();
    };
    this.upgradeAllBtn.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.stopPropagation();
      if (!this.canActivateUpgradeAll()) return;
      this.upgradeAllBtn.focus({ preventScroll: true });
      e.preventDefault();
      const wasEmpty = this.upgradeAllPointerIds.size === 0 && !this.upgradeAllKeyHeld;
      this.upgradeAllPointerIds.add(e.pointerId);
      try {
        this.upgradeAllBtn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic events without active pointer capture
      }
      if (wasEmpty) startUpgradeAllHold();
    });
    this.upgradeAllBtn.addEventListener('pointerup', onPointerEnd);
    this.upgradeAllBtn.addEventListener('pointercancel', onPointerEnd);
    this.upgradeAllBtn.addEventListener('lostpointercapture', onPointerEnd);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    this.upgradeAllBtn.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat || !this.canActivateUpgradeAll()) return;
      const wasEmpty = this.upgradeAllPointerIds.size === 0 && !this.upgradeAllKeyHeld;
      this.upgradeAllKeyHeld = true;
      if (wasEmpty) startUpgradeAllHold();
    });
    const onKeyRelease = (e: KeyboardEvent) => {
      if (!this.upgradeAllKeyHeld) return;
      if (e.key !== 'Enter') return;
      this.upgradeAllKeyHeld = false;
      maybeEndHold();
    };
    this.upgradeAllBtn.addEventListener('keyup', onKeyRelease);
    window.addEventListener('keyup', onKeyRelease);
    this.upgradeAllBtn.addEventListener('blur', () => {
      if (!this.upgradeAllKeyHeld) return;
      this.upgradeAllKeyHeld = false;
      maybeEndHold();
    });
    this.upgradeAllBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (performance.now() - this.upgradeAllLastPointerUpAt < 350) return;
      if (!this.canActivateUpgradeAll()) return;
      this.cb.onDomGesture?.();
      const scope = this.resolveUpgradeAllScope();
      this.cb.onUpgradeAllDown?.(scope);
      this.cb.onUpgradeAllUp?.();
    });
    window.addEventListener('blur', () => this.stopUpgradeAllHold());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.stopUpgradeAllHold();
    });

    this.root.addEventListener('pointerover', this.onHudPointerOver);
  }

  private hydrateDeferredImages(container: ParentNode = this.root): void {
    hydrateDeferredContainerImages(container);
    if (
      container === this.root &&
      this.tutorialStripEl &&
      !this.tutorialStripEl.style.backgroundImage
    ) {
      this.tutorialStripEl.style.backgroundImage = "url('./assets/tutorial/strip-blueprint.webp')";
    }
  }

  public async preloadTitleAssets(): Promise<void> {
    await preloadImages(TITLE_ASSETS, 5, { pin: true });
    await ensureElementImagesReady(this.titleEl);
  }

  public async preloadGameplayHudAssets(_levelId = 'l1'): Promise<void> {
    this.hydrateDeferredImages(this.root);
    await preloadImages(GAMEPLAY_HUD_ASSETS, 6, { pin: true });
  }

  public async preloadTutorialAssetsForLevel(levelId: string): Promise<void> {
    if (levelId === 'story') {
      const firstCard = './assets/ui/story_0.svg';
      if (this.storyArtEl.getAttribute('src') !== firstCard) {
        this.storyArtEl.src = firstCard;
      }
      await preloadImages(
        [
          firstCard,
          './assets/ui/story_1.webp',
          './assets/ui/story_2.webp',
          './assets/ui/story_3.webp',
          './assets/ui/story_4.webp',
          './assets/ui/story_after.webp',
        ],
        3,
      );
      return;
    }
    const tutUrls = TUTORIAL_ASSETS_BY_LEVEL[levelId];
    if (tutUrls && tutUrls.length > 0) {
      await preloadImages(tutUrls, 4, { pin: true });
    }
  }

  public async preloadUiShell(includeMarkerPreview = false): Promise<void> {
    this.hydrateDeferredImages(this.root);
    const marker = includeMarkerPreview ? (this.save?.markerLevel() ?? this.sim?.level.id ?? 'l1') : 'l1';
    const previewUrl = marker !== 'story' ? `./assets/previews/${marker}.avif` : './assets/previews/l1.avif';
    await Promise.all([
      preloadImages([...GAMEPLAY_HUD_ASSETS, ...PAUSE_ASSETS], 6, { pin: true }),
      preloadImages([...LEVELS_ASSETS, previewUrl, ...CREDITS_ASSETS, ...RESULT_HATS_CHROME_ASSETS], 6),
    ]);
    this.ensurePauseView();
    this.ensureLevelsView();
  }

  public async preloadLevelPreview(levelId: string): Promise<void> {
    if (!levelId || levelId === 'story') return;
    await preloadImages([`./assets/previews/${levelId}.avif`], 2);
  }

  public async preloadSecondaryAssets(opts?: { skipStory?: boolean; skipEnding?: boolean }): Promise<void> {
    const achUrls = ACHIEVEMENT_DISPLAY_ORDER.map(
      (id) => `./assets/ui/ach/${id.toLowerCase().replace(/ /g, '_')}.svg`,
    );
    const hatUrls = HAT_LIST.filter((h) => h.id).map((h) => `./assets/hats/${h.id}.svg`);
    const tutUrls = Object.values(TUTORIAL_ASSETS_BY_LEVEL).flat();
    const list: string[] = [
      './assets/tutorial/professor-2.webp',
      './assets/tutorial/professor-3.webp',
      ...tutUrls,
      ...achUrls,
      ...hatUrls,
    ];
    if (!opts?.skipStory) {
      list.push(
        './assets/ui/story_0.svg',
        './assets/ui/story_1.webp',
        './assets/ui/story_2.webp',
        './assets/ui/story_3.webp',
        './assets/ui/story_4.webp',
        './assets/ui/story_after.webp',
      );
    }
    if (!opts?.skipEnding) {
      list.push('./assets/ui/end_splash.webp', './assets/ui/end_stats_panel.svg');
    }
    await preloadImages(list, 1);
  }

  private makePickerBackdropLayers(): HTMLElement[] {
    if (!this.pickerBgEl) {
      const bg = document.createElement('img');
      bg.className = 'jg-picker-sub-bg';
      bg.src = './assets/ui/menu_bg.webp';
      bg.decoding = 'async';
      bg.alt = '';
      this.pickerBgEl = bg;
    }
    if (!this.pickerScrimEl) {
      const scrim = document.createElement('div');
      scrim.className = 'jg-picker-blur-scrim';
      scrim.setAttribute('aria-hidden', 'true');
      this.pickerScrimEl = scrim;
    }
    return [this.pickerBgEl, this.pickerScrimEl];
  }

  private revealBackdrop(contentEl: HTMLElement, expectedModal: HudModal, onRevealed?: () => void): void {
    const token = ++this.modalRevealToken;
    const nodes: HTMLElement[] = this.isPickerBackdrop(expectedModal)
      ? [...this.makePickerBackdropLayers(), contentEl]
      : [contentEl];
    if (nodes.every((n) => areElementImagesReady(n))) {
      this.modalBackdrop.replaceChildren(...nodes);
      this.modalBackdrop.classList.remove('hidden');
      onRevealed?.();
      return;
    }
    this.modalBackdrop.classList.add('hidden');
    this.modalBackdrop.replaceChildren(...nodes);
    void ensureElementImagesReady(this.modalBackdrop).then(() => {
      if (token !== this.modalRevealToken || this.modalOpen !== expectedModal) return;
      this.modalBackdrop.classList.remove('hidden');
      onRevealed?.();
    });
  }

  private ensurePauseView(): HTMLElement {
    if (!this.pauseViewEl) this.buildPauseView();
    return this.pauseViewEl!;
  }

  private ensureLevelsView(): HTMLElement {
    if (!this.levelsViewEl) this.buildLevelsView();
    return this.levelsViewEl!;
  }

  private buildPauseView(): void {
    const wrap = document.createElement('div');
    wrap.className = 'jg-pause-wrap';
    wrap.innerHTML = `
      <div class="jg-flash-card jg-pause-card" role="dialog" aria-modal="true" aria-label="Paused">
        <img class="jg-panel-bg" src="./assets/ui/pause_panel.svg" alt="Paused" />
        <div class="jg-pause-btn-stack">
          <button class="jg-swf-btn jg-p-item" data-act="resume" title="Resume">
            <img src="./assets/ui/btn_resume.svg" alt="Resume" />
          </button>
          <button class="jg-swf-btn jg-p-item" data-act="achievements" title="Achievements">
            <img src="./assets/ui/btn_pause_achievements.svg" alt="Achievements" />
          </button>
          <button class="jg-swf-btn jg-p-item" data-act="levels" title="Quit to Levels">
            <img src="./assets/ui/btn_quit.svg" alt="Quit" />
          </button>
        </div>
      </div>
      <div class="jg-options-drawer">
        <div class="jg-options-body">
          <div class="jg-options-row">
            <span class="jg-opt-label">music</span>
            <button class="jg-opt-pill" data-act="toggle-music" title="Toggle Background Music">
              <span class="jg-audio-label">on</span>
            </button>
            <span class="jg-opt-label">sound</span>
            <button class="jg-opt-pill" data-act="toggle-sfx" title="Toggle Sound Effects">
              <span class="jg-audio-label">on</span>
            </button>
          </div>
        </div>
        <button class="jg-options-tab" data-act="toggle-options">options</button>
      </div>
    `;

    const skipBtn = document.createElement('button');
    skipBtn.className = 'jg-swf-btn jg-p-item jg-p-skip-item';
    skipBtn.dataset.act = 'skip-level';
    skipBtn.title = 'Skip this level';
    skipBtn.innerHTML = '<img src="./assets/ui/btn_pause_skip.svg" alt="Skip level" /><span class="jg-skip-count">5</span>';

    const nextBtn = document.createElement('button');
    nextBtn.className = 'jg-swf-btn jg-p-item';
    nextBtn.dataset.act = 'next-level';
    nextBtn.title = 'Next level';
    nextBtn.innerHTML = '<img src="./assets/ui/btn_pause_next.svg" alt="Next level" />';

    this.pauseViewEl = wrap;
    this.pauseBtnStackEl = wrap.querySelector('.jg-pause-btn-stack')!;
    this.pauseResumeBtn = wrap.querySelector('[data-act="resume"]')!;
    this.pauseAchBtn = wrap.querySelector('[data-act="achievements"]')!;
    this.pauseLevelsBtn = wrap.querySelector('[data-act="levels"]')!;
    this.pauseSkipBtn = skipBtn;
    this.pauseSkipCountEl = skipBtn.querySelector('.jg-skip-count')!;
    this.pauseNextBtn = nextBtn;
    this.pauseDrawerEl = wrap.querySelector('.jg-options-drawer')!;
    this.pauseOptionsTabBtn = wrap.querySelector('[data-act="toggle-options"]')!;

    this.pauseResumeBtn.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.cb.onTogglePause();
    });
    this.pauseNextBtn.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.cb.onSelectLevel(this.pauseNextLevelId);
    });
    this.pauseSkipBtn.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.cb.onSkipLevel();
    });
    this.pauseAchBtn.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.openAchievementsModal('pause');
    });
    this.pauseLevelsBtn.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.openLevelsModal();
    });
    wrap.querySelector('[data-act="toggle-sfx"]')!.addEventListener('click', () => {
      this.cb.onToggleSfx();
      this.cb.onButtonSound();
    });
    wrap.querySelector('[data-act="toggle-music"]')!.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.cb.onToggleMusic();
    });
    this.pauseOptionsTabBtn.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.pauseOptionsOpen = !this.pauseOptionsOpen;
      this.pauseDrawerEl?.classList.toggle('open', this.pauseOptionsOpen);
      this.pauseOptionsTabBtn.textContent = this.pauseOptionsOpen ? 'close ×' : 'options';
    });
  }

  private levelPageCount(): number {
    return Math.max(1, Math.ceil(this.levels.filter((l) => l.id !== 'story').length / LEVELS_PER_PAGE));
  }

  private levelTileLabel(level: LevelData): string {
    return level.id === 'l76' ? 'A' : String(level.index);
  }

  private buildLevelsView(): void {
    this.lsAllLevels = this.levels.filter((l) => l.id !== 'story').sort((a, b) => a.index - b.index);
    const card = document.createElement('div');
    card.className = 'jg-flash-card jg-levels-modal';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', 'Select Level');
    card.innerHTML = `
      <img class="jg-ls-bg" src="./assets/ui/level_screen_bg.webp" alt="" />
      <div class="jg-ls-mobile-head">
        <h2>Select Level</h2>
        <span class="jg-ls-mobile-score">Score: 0</span>
      </div>
      <button class="jg-swf-btn jg-ls-sfx" data-act="ls-sfx" aria-label="Toggle Sound">
        <img src="./assets/ui/btn_ls_sound.svg" alt="Sound" />
      </button>
      <button class="jg-swf-btn jg-ls-music" data-act="ls-music" aria-label="Toggle Music">
        <img src="./assets/ui/btn_ls_music.svg" alt="Music" />
      </button>
      <div class="jg-total-score">0</div>
      <div class="jg-ls-left-panel">
        <div class="jg-level-grid">
          ${Array.from({ length: LEVELS_PER_PAGE }, () => `
            <button class="jg-lvl-card">
              <span class="jg-lvl-flag hidden" aria-label="Current level">${RED_FLAG_SVG}</span>
              <span class="num"></span>
              <span class="tag hidden">SKIP</span>
              <span class="jg-lvl-stars hidden">
                <img class="dim" src="./assets/ui/star.svg" alt="" />
                <img class="dim" src="./assets/ui/star.svg" alt="" />
                <img class="dim" src="./assets/ui/star.svg" alt="" />
              </span>
              <span class="jg-lvl-lock hidden"><img src="./assets/ui/ls_lock.svg" alt="Locked" /></span>
            </button>
          `).join('')}
        </div>
        <div class="jg-ls-pager">
          <button class="jg-swf-btn jg-ls-arrow" data-act="ls-prev" aria-label="Previous page">
            <img src="./assets/ui/btn_scroll_left.svg" alt="Previous" />
          </button>
          <div class="jg-ls-dots">
            ${Array.from({ length: this.levelPageCount() }, (_, i) => `<button class="jg-ach-dot" data-act="ls-page" data-page="${i}" aria-label="Page ${i + 1}"></button>`).join('')}
          </div>
          <span class="jg-ls-difficulty diff-easy">Easy</span>
          <button class="jg-swf-btn jg-ls-arrow" data-act="ls-next" aria-label="Next page">
            <img src="./assets/ui/btn_scroll_right.svg" alt="Next" />
          </button>
        </div>
      </div>
      <div class="jg-ls-preview" role="button" tabindex="0" aria-label="Level preview">
        <div class="jg-ls-preview-stage">
          <img class="jg-ls-preview-img" src="./assets/previews/l1.avif" alt="Level preview" decoding="async" />
          <div class="jg-ls-preview-lock hidden">
            <img src="./assets/ui/ls_lock.svg" alt="Locked" />
          </div>
        </div>
        <div class="jg-ls-preview-meta">
          <span class="jg-ls-preview-label">Level 1</span>
          <span class="jg-ls-preview-hint hidden"></span>
        </div>
      </div>
      <div class="jg-ls-right-actions">
        <button class="jg-swf-btn jg-ls-ach-btn" data-act="ls-achievements" aria-label="Achievements">
          <img src="./assets/ui/btn_ls_ach.svg" alt="Achievements" />
        </button>
        <button class="jg-swf-btn jg-ls-hats-btn" data-act="ls-hats" aria-label="Choose Hat">
          <img src="./assets/ui/btn_ls_hats.svg" alt="Hats" />
          <img class="jg-ls-new-badge hidden" src="./assets/ui/ls_new_badge.svg" alt="New!" />
        </button>
      </div>
      <div class="jg-ls-footer">
        <button class="jg-swf-btn jg-close-btn jg-ls-menu-btn" data-act="ls-menu" aria-label="Menu">
          <img src="./assets/ui/btn_ls_menu.svg" alt="Menu" />
        </button>
        <button class="jg-swf-btn jg-ls-play-btn" data-act="ls-play" data-play-id="l1" aria-label="Play Lvl 1">
          <img src="./assets/ui/btn_ls_play.svg" alt="Play" />
          <span class="jg-ls-play-tag">Play Lvl 1</span>
        </button>
      </div>
    `;

    this.levelsViewEl = card;
    this.lsMobileScoreEl = card.querySelector('.jg-ls-mobile-score')!;
    this.lsTotalScoreEl = card.querySelector('.jg-total-score')!;
    this.lsSfxBtn = card.querySelector('[data-act="ls-sfx"]')!;
    this.lsMusicBtn = card.querySelector('[data-act="ls-music"]')!;
    this.lsCardSlots = [...card.querySelectorAll<HTMLButtonElement>('.jg-lvl-card')];
    this.lsPrevBtn = card.querySelector('[data-act="ls-prev"]')!;
    this.lsNextBtn = card.querySelector('[data-act="ls-next"]')!;
    this.lsPageDots = [...card.querySelectorAll<HTMLButtonElement>('[data-act="ls-page"]')];
    this.lsDifficultyEl = card.querySelector('.jg-ls-difficulty')!;
    this.lsNewBadgeEl = card.querySelector('.jg-ls-new-badge')!;
    this.lsPreviewImg = card.querySelector('.jg-ls-preview-img')!;
    this.lsPreviewLockEl = card.querySelector('.jg-ls-preview-lock')!;
    this.lsPreviewLabelEl = card.querySelector('.jg-ls-preview-label')!;
    this.lsPreviewHintEl = card.querySelector('.jg-ls-preview-hint')!;
    this.lsPreviewBoxEl = card.querySelector('.jg-ls-preview')!;
    this.lsPlayBtn = card.querySelector('[data-act="ls-play"]')!;
    this.lsPlayTagEl = this.lsPlayBtn.querySelector('.jg-ls-play-tag')!;

    const launchLevel = (lid: string) => {
      if (this.save && !this.save.isUnlocked(lid)) {
        this.cb.onErrorSound?.();
        return;
      }
      this.cb.onButtonSound();
      this.levelsOpenedFromTitle = false;
      this.cb.onSelectLevel(lid);
    };

    const syncSelectedCard = (lid: string) => {
      this.lsSelectedLevelId = lid;
      for (const cardEl of this.lsCardSlots) {
        cardEl.classList.toggle('selected', cardEl.dataset.lid === lid);
      }
    };

    const go = (page: number, dir: 'left' | 'right') => {
      this.levelsPage = Math.max(0, Math.min(this.levelPageCount() - 1, page));
      this.cb.onScrollSound?.(dir);
      this.renderLevelsView();
    };

    this.lsSfxBtn.addEventListener('click', () => {
      this.cb.onDomGesture?.();
      this.cb.onToggleSfx();
    });
    this.lsMusicBtn.addEventListener('click', () => {
      this.cb.onDomGesture?.();
      this.cb.onToggleMusic();
    });
    card.querySelector('.jg-close-btn')!.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.returnToTitleFromLevels();
    });
    this.lsPlayBtn.addEventListener('click', () => {
      const targetId = this.lsPlayBtn.getAttribute('data-play-id') || this.lsSelectedLevelId;
      launchLevel(targetId);
    });
    this.lsPreviewBoxEl.addEventListener('click', () => {
      const targetId = this.lsPreviewBoxEl.getAttribute('data-preview-id') || this.lsSelectedLevelId;
      launchLevel(targetId);
    });
    this.lsPreviewBoxEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      const targetId = this.lsPreviewBoxEl.getAttribute('data-preview-id') || this.lsSelectedLevelId;
      launchLevel(targetId);
    });
    card.querySelector('[data-act="ls-achievements"]')!.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.openAchievementsModal('levels');
    });
    card.querySelector('[data-act="ls-hats"]')!.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.hatsReturnToLevels = true;
      this.openHatsModal(false);
    });
    this.lsPrevBtn.addEventListener('click', () => {
      if (this.levelsPage > 0) go(this.levelsPage - 1, 'left');
    });
    this.lsNextBtn.addEventListener('click', () => {
      if (this.levelsPage < this.levelPageCount() - 1) go(this.levelsPage + 1, 'right');
    });
    this.lsPageDots.forEach((el) => {
      el.addEventListener('click', () => {
        const p = Number(el.dataset.page);
        if (p !== this.levelsPage) go(p, p < this.levelsPage ? 'left' : 'right');
      });
    });

    const grid = card.querySelector<HTMLElement>('.jg-level-grid')!;
    grid.addEventListener('pointerdown', (e) => {
      this.lsLastPointerType = e.pointerType || '';
    });
    grid.addEventListener('pointerover', (e) => {
      if (e.pointerType) this.lsLastPointerType = e.pointerType;
      if (e.pointerType !== 'mouse') return;
      const hitCard = e.target instanceof Element ? e.target.closest<HTMLElement>('.jg-lvl-card') : null;
      if (!hitCard?.dataset.lid) return;
      if (this.previewRevertTimer !== null) {
        window.clearTimeout(this.previewRevertTimer);
        this.previewRevertTimer = null;
      }
      this.setLevelPreview(hitCard.dataset.lid);
    });
    grid.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'mouse') return;
      if (this.previewRevertTimer !== null) window.clearTimeout(this.previewRevertTimer);
      this.previewRevertTimer = window.setTimeout(() => {
        this.previewRevertTimer = null;
        this.setLevelPreview(this.lsSelectedLevelId);
      }, 1000);
    });
    grid.addEventListener('focusin', (e) => {
      const hitCard = e.target instanceof Element ? e.target.closest<HTMLElement>('.jg-lvl-card') : null;
      if (hitCard?.dataset.lid) this.setLevelPreview(hitCard.dataset.lid);
    });

    for (const slotEl of this.lsCardSlots) {
      slotEl.addEventListener('click', () => {
        const lid = slotEl.dataset.lid;
        if (!lid) return;
        const locked = Boolean(this.save && !this.save.isUnlocked(lid));
        const isTouch =
          this.lsLastPointerType === 'touch' ||
          this.lsLastPointerType === 'pen' ||
          (window.matchMedia('(pointer: coarse)').matches && this.lsLastPointerType !== 'mouse');
        if (locked) {
          syncSelectedCard(lid);
          this.lsTouchArmed = false;
          this.setLevelPreview(lid);
          this.cb.onErrorSound?.();
          return;
        }
        if (isTouch) {
          if (this.lsSelectedLevelId !== lid || !this.lsTouchArmed) {
            syncSelectedCard(lid);
            this.lsTouchArmed = true;
            this.setLevelPreview(lid, { armedTouch: true });
            this.cb.onButtonHoverSound();
            return;
          }
        }
        syncSelectedCard(lid);
        this.setLevelPreview(lid);
        launchLevel(lid);
      });
    }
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
    if (confirmed) {
      this.showTransitionVeil();
    }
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
    if (e.pointerType !== 'mouse') return;
    const btn = (e.target as Element | null)?.closest?.('button') as HTMLElement | null;
    if (btn && btn !== this.lastHoverBtn) {
      this.lastHoverBtn = btn;
      this.cb.onButtonHoverSound();
    } else if (!btn) {
      this.lastHoverBtn = null;
    }
  };

  private clearModalTimers(): void {
    if (this.previewRevertTimer !== null) {
      window.clearTimeout(this.previewRevertTimer);
      this.previewRevertTimer = null;
    }
    if (this.endingTimer !== null) {
      window.clearTimeout(this.endingTimer);
      this.endingTimer = null;
    }
  }

  private isPickerBackdrop(modal: HudModal): boolean {
    return modal === 'levels' || modal === 'achievements' || modal === 'hats';
  }

  private resolveUpgradeAllScope(): UpgradeScope {
    if (!this.sim) return 'barracks';
    for (let i = this.input.selectedIds.length - 1; i >= 0; i--) {
      const b = this.sim.buildingMap.get(this.input.selectedIds[i]);
      if (b && b.owner === 'blue') {
        if (b.type === 'fort') return 'fort';
        if (b.type === 'lab') return 'lab';
        if (b.type === 'barracks') return 'barracks';
      }
    }
    return 'barracks';
  }

  private canActivateUpgradeAll(): boolean {
    return (
      this.modalOpen === 'none' &&
      Boolean(this.sim) &&
      this.sim.status === 'playing' &&
      !this.paused &&
      !this.input.getTutorialLock().active &&
      !this.upgradeAllBtn.classList.contains('disabled')
    );
  }

  private stopUpgradeAllHold(): void {
    const wasHolding = this.upgradeAllHoldScope !== null;
    this.upgradeAllPointerIds.clear();
    this.upgradeAllKeyHeld = false;
    if (!wasHolding) return;
    this.upgradeAllHoldScope = null;
    this.upgradeAllBtn?.classList.remove('holding');
    this.cb.onUpgradeAllUp?.();
    if (this.sim) this.syncUpgradeAllButton();
  }

  private syncUpgradeAllButton(): void {
    if (!this.sim) return;
    const tutorialLocked = this.input.getTutorialLock().active;
    if (tutorialLocked && this.upgradeAllHoldScope !== null) {
      this.stopUpgradeAllHold();
    }
    const scope = this.upgradeAllHoldScope ?? this.resolveUpgradeAllScope();
    let anyReady = false;
    let anyEligible = false;
    if (!tutorialLocked) {
      const buildings = this.sim.buildings;
      for (let i = 0; i < buildings.length; i++) {
        const b = buildings[i];
        if (b.owner !== 'blue' || b.type !== scope) continue;
        if (!anyReady && this.sim.canUpgrade(b)) anyReady = true;
        if (!anyEligible && this.sim.isUpgradeAllowed(b)) anyEligible = true;
        if (anyReady && anyEligible) break;
      }
    }
    const holding = !tutorialLocked && this.upgradeAllHoldScope !== null;
    const disabled = tutorialLocked || (!anyReady && !anyEligible && !holding);
    const rightKey = `${scope}:${tutorialLocked}:${anyReady}:${anyEligible}:${holding}:${disabled}`;
    if (rightKey === this.lastRightKey) return;
    this.lastRightKey = rightKey;

    const titleByScope: Record<UpgradeScope, string> = {
      barracks: 'Upgrade All Barracks',
      fort: 'Upgrade All Forts',
      lab: 'Upgrade All Labs',
    };
    const nextIcon = './assets/sprites/icon_upgrade_all.svg';
    if (this.modalOpen !== 'title' && this.upgradeAllIconEl.getAttribute('src') !== nextIcon) {
      this.upgradeAllIconEl.src = nextIcon;
    }
    if (this.upgradeAllBtn.dataset.scope !== scope) {
      this.upgradeAllBtn.dataset.scope = scope;
      this.upgradeAllBtn.title = titleByScope[scope];
      this.upgradeAllBtn.setAttribute('aria-label', titleByScope[scope]);
    }
    this.upgradeAllBtn.classList.toggle('ready', anyReady);
    this.upgradeAllBtn.classList.toggle('disabled', disabled);
    this.upgradeAllBtn.setAttribute('aria-disabled', String(disabled));
    this.upgradeAllBtn.classList.toggle('holding', holding);
  }

  private syncSelectAllButton(): void {
    const disabled = this.input.getTutorialLock().active;
    const key = String(disabled);
    if (key === this.lastAllKey) return;
    this.lastAllKey = key;
    this.allBtn.classList.toggle('disabled', disabled);
    this.allBtn.setAttribute('aria-disabled', String(disabled));
  }

  public isPortraitGuardActive(): boolean {
    if (typeof document === 'undefined' || !this.portraitGuardEl) return false;
    return (
      document.documentElement.classList.contains('jg-portrait') &&
      !this.portraitGuardEl.classList.contains('dismissed') &&
      this.modalOpen === 'none'
    );
  }

  private syncPortraitGuard(): void {
    const active = this.isPortraitGuardActive();
    if (active !== this.lastPortraitGuardActive) {
      this.lastPortraitGuardActive = active;
      this.cb.onPortraitGuardChange?.(active);
    }
  }

  private setModalState(modal: HudModal): void {
    if (this.modalOpen !== modal) this.clearModalTimers();
    if (modal !== 'none') this.stopUpgradeAllHold();
    this.modalOpen = modal;
    const hideHud = modal === 'levels' || modal === 'ending' || modal === 'title';
    this.root.classList.toggle('levels-active', modal === 'levels');
    this.root.classList.toggle('ending-active', modal === 'ending');
    this.root.classList.toggle('title-active', modal === 'title');
    this.root.classList.toggle('achievements-active', modal === 'achievements');
    this.root.classList.toggle('hats-active', modal === 'hats');
    this.root.classList.toggle('modal-active', modal !== 'none');
    this.modalBackdrop.classList.toggle('jg-backdrop-levels', this.isPickerBackdrop(modal));
    this.modalBackdrop.classList.toggle('jg-backdrop-ending', modal === 'ending');
    if (hideHud) {
      this.tooltipEl.classList.add('hidden');
      this.radialContainer.replaceChildren();
      this.radialBtnEntries.length = 0;
      this.lastRadialStructKey = '';
      this.lastRadialKey = '';
      this.lastTooltipKey = '';
    }
    if (modal !== 'none') {
      this.devConvertEl?.classList.add('hidden');
      this.stopProfSwap();
    } else if (!this.tutorialStripEl.classList.contains('hidden')) {
      this.startProfSwap();
    }
    this.syncPortraitGuard();
    this.cb.onModalChange?.(modal);
  }

  private storyRevealToken = 0;

  public attachSimulation(sim: GameSimulation): void {
    this.sim = sim;
    this.modalRevealToken++;
    this.storyRevealToken++;
    this.stopUpgradeAllHold();
    this.attachLevelResetOrigins();
    this.setModalState('none');
    this.restartPopEl.classList.add('hidden');
    document.removeEventListener('pointerdown', this.onRestartOutside);
    this.resultShown = false;
    this.pendingEndingAfterVictory = false;
    // Snapshot before level-end grants King/Hero; the result modal opens after that grant.
    this.unlockedAtLevelStart = [...(this.save?.state.achievements ?? [])];
    this.pauseOptionsOpen = false;
    this.paused = false;
    this.resultAnimToken++;
    this.victoryBeatUntil = null;
    this.root.classList.remove('jg-beat-lock');
    this.modalBackdrop.classList.add('hidden');
    this.modalBackdrop.replaceChildren();
    this.lastRadialKey = '';
    this.lastRadialStructKey = '';
    this.radialBtnEntries.length = 0;
    this.lastPowerKey = '';
    this.lastPowerFactionsKey = '';
    this.lastBonusVisualKey = '';
    this.lastBonusTickKey = '';
    this.lastRightKey = '';
    this.lastAllKey = '';
    this.syncSelectAllButton();
    this.lastTooltipKey = '';
    this.previewSpec = null;
    this.radialContainer.replaceChildren();
    this.devConvertEl?.classList.add('hidden');
    this.lastDevConvertKey = '';
    this.lastDevMenuTriggerKey = '';
    this.lastDevMenuLayoutKey = '';
    this.syncDevMenu();
    this.tooltipEl.classList.add('hidden');
    this.bonusCountdownEl.classList.add('hidden');
    this.hideTutorial();
    this.levelsOpenedFromTitle = false;
    this.hideTitle();
    this.hideStory();
    this.syncPortraitGuard();

    const label = sim.level.id === 'story' ? 'STORY' : sim.level.id === 'l76' ? 'LVL A' : `LVL ${sim.level.index}`;
    this.levelBtn.querySelector('.jg-level-label')!.textContent = label;
  }

  public setAudioFlags(sfx: boolean, music: boolean): void {
    this.sfxEnabled = sfx;
    this.musicEnabled = music;
    if (this.modalOpen === 'pause') {
      this.syncPauseAudioUI();
    } else if (this.modalOpen === 'levels') {
      this.syncLevelsAudioUI();
    }
    this.titleSfxBtn?.classList.toggle('off', !sfx);
    this.titleMusicBtn?.classList.toggle('off', !music);
    this.titleSfxBtn?.setAttribute('aria-pressed', String(sfx));
    this.titleMusicBtn?.setAttribute('aria-pressed', String(music));
  }

  public showTransitionVeil(): void {
    this.transitionVeilEl.classList.remove('hidden');
  }

  public hideTransitionVeil(): void {
    this.transitionVeilEl.classList.add('hidden');
  }

  public setTitlePlayBusy(busy: boolean): void {
    this.titlePlayBtn.classList.toggle('busy', busy);
    this.titlePlayBtn.disabled = busy;
    this.titlePlayBtn.setAttribute('aria-busy', String(busy));
  }

  public showTitle(preserveCredits = false): void {
    const keepCredits = preserveCredits && !this.creditsEl.classList.contains('hidden');
    this.hideTransitionVeil();
    this.setTitlePlayBusy(false);
    this.setModalState('title');
    this.modalBackdrop.classList.add('hidden');
    if (!keepCredits) this.creditsEl.classList.add('hidden');
    this.titleEl.classList.remove('hidden');
    this.setAudioFlags(this.sfxEnabled, this.musicEnabled);
  }

  public hideTitle(): void {
    this.titleEl.classList.add('hidden');
    this.creditsEl.classList.add('hidden');
    if (this.modalOpen === 'title') this.setModalState('none');
  }

  public openLevelsFromTitle(): void {
    this.levelsOpenedFromTitle = true;
    this.openLevelsModal();
  }

  public showStoryCard(kind: 0 | 1 | 2 | 3 | 4 | 'after'): Promise<void> {
    this.setModalState('story');
    this.root.classList.add('story-active');
    this.storyScreenEl.classList.remove('hidden');
    this.storyScreenEl.classList.remove('demo');
    this.storyStageEl.classList.remove('hidden');
    const src = kind === 'after' ? './assets/ui/story_after.webp' : `./assets/ui/story_${kind}.webp`;
    const resolvedSrc = kind === 0 ? './assets/ui/story_0.svg' : src;
    if (this.storyArtEl.getAttribute('src') !== resolvedSrc) {
      this.storyArtEl.src = resolvedSrc;
    }
    this.storyArtEl.classList.remove('hidden');
    this.storyArtEl.onerror = () => {
      if (this.storyArtEl.getAttribute('src') === resolvedSrc) {
        this.storyArtEl.classList.add('hidden');
      }
    };
    const token = ++this.storyRevealToken;
    let settled: Promise<void>;
    if (areElementImagesReady(this.storyCardEl)) {
      this.storyCardEl.classList.remove('hidden');
      settled = Promise.resolve();
    } else {
      this.storyCardEl.classList.add('hidden');
      settled = (async () => {
        const deadline = performance.now() + STORY_ART_DEADLINE_MS;
        await ensureElementImagesReady(this.storyCardEl);
        while (
          token === this.storyRevealToken &&
          this.modalOpen === 'story' &&
          !(this.storyArtEl.complete && this.storyArtEl.naturalWidth > 0) &&
          !(this.storyArtEl.complete && this.storyArtEl.naturalWidth === 0) &&
          performance.now() < deadline
        ) {
          await awaitImgElement(this.storyArtEl, Math.max(0, deadline - performance.now()));
        }
        if (token !== this.storyRevealToken || this.modalOpen !== 'story') return;
        if (!(this.storyArtEl.complete && this.storyArtEl.naturalWidth > 0)) {
          this.storyArtEl.classList.add('hidden');
        } else {
          this.storyArtEl.classList.remove('hidden');
        }
        this.storyCardEl.classList.remove('hidden');
      })();
    }
    if (kind === 0) {
      void preloadImages(
        [
          './assets/ui/story_1.webp',
          './assets/ui/story_2.webp',
          './assets/ui/story_3.webp',
          './assets/ui/story_4.webp',
          './assets/ui/story_after.webp',
        ],
        2,
      );
    }
    return settled;
  }

  public showStoryDemo(): void {
    this.storyRevealToken++;
    this.setModalState('story');
    this.root.classList.add('story-active');
    this.storyScreenEl.classList.remove('hidden');
    this.storyScreenEl.classList.add('demo');
    this.storyStageEl.classList.add('hidden');
    this.storyCardEl.classList.add('hidden');
  }

  public hideStory(): void {
    this.storyRevealToken++;
    this.root.classList.remove('story-active');
    this.storyScreenEl.classList.add('hidden');
    this.storyStageEl.classList.add('hidden');
    if (this.modalOpen === 'story') this.setModalState('none');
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

  /** Re-sync level lock badges after the live dev unlockAll flag changes. */
  public refreshLevelsView(): void {
    if (this.modalOpen === 'levels') this.renderLevelsView();
  }

  public refreshDevMode(): void {
    this.syncDevMenu();
    this.syncDevConvertMenu();
    this.refreshLevelsView();
    if (!this.sim) return;
    this.lastTooltipKey = '';
    this.lastRadialKey = '';
    this.lastRadialStructKey = '';
    this.radialBtnEntries.length = 0;
    this.radialContainer.replaceChildren();
    this.previewSpec = null;
    this.updateTooltip(this.input.getHoveredTarget());
    this.syncRadialMenu();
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
        this.clearModalTimers();
        this.openAchievementsModal('levels');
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

  private returnToTitleFromLevels(): void {
    this.modalRevealToken++;
    this.levelsOpenedFromTitle = false;
    this.attachLevelResetOrigins();
    this.modalBackdrop.classList.add('hidden');
    this.modalBackdrop.replaceChildren();
    this.cb.onReturnToTitle?.();
  }

  private attachLevelResetOrigins(): void {
    this.achievementsReturn = 'pause';
    this.hatsReturnToLevels = false;
  }

  private finishHats(): void {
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
    if (paused) this.stopUpgradeAllHold();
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
    this.toastRect = this.achToastEl.getBoundingClientRect();
    window.addEventListener('mousemove', this.onToastMouseMove);
    if (this.achToastTimer !== null) window.clearTimeout(this.achToastTimer);
    this.achToastTimer = window.setTimeout(() => this.hideToast(), 6000);
  }

  private hideToast(): void {
    this.achToastVisible = '';
    this.toastRect = null;
    this.achToastEl.classList.add('hidden');
    window.removeEventListener('mousemove', this.onToastMouseMove);
    if (this.achToastTimer !== null) {
      window.clearTimeout(this.achToastTimer);
      this.achToastTimer = null;
    }
    this.showNextToast();
  }

  private onToastMouseMove = (e: MouseEvent): void => {
    const rect = this.toastRect ?? this.achToastEl.getBoundingClientRect();
    this.toastRect = rect;
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const thresh = 100 * this.viewport.inverseZoom;
    const near = (e.clientX - cx) ** 2 + (e.clientY - cy) ** 2 < thresh * thresh;
    this.achToastEl.style.opacity = near ? '0.1' : '';
  };

  public openAchievementsModal(returnTo: 'pause' | 'levels' = 'pause'): void {
    this.achToastQueue.length = 0;
    this.hideToast();
    this.achievementsReturn = returnTo;
    this.setModalState('achievements');
    const unlocked = new Set(this.save?.state.achievements ?? []);
    const byId = new Map(ACHIEVEMENTS.map((def) => [def.id, def]));
    const ordered = ACHIEVEMENT_DISPLAY_ORDER.map((id) => byId.get(id)).filter(
      (def): def is (typeof ACHIEVEMENTS)[number] => Boolean(def),
    );
    const render = () => {
      const pageItems = ordered.slice(this.achPage * 9, this.achPage * 9 + 9);
      const wrap = document.createElement('div');
      wrap.innerHTML = `
        <div class="jg-flash-card jg-ach-modal" role="dialog" aria-modal="true" aria-label="Achievements">
          <div class="jg-ach-mobile-title">Achievements</div>
          <div class="jg-ach-grid">
            ${pageItems
              .map((def) => {
                const got = unlocked.has(def.id);
                const slug = def.id.toLowerCase().replace(/ /g, '_');
                return `
                  <div class="jg-ach-card ${got ? 'unlocked' : 'locked'}" data-ach="${def.id}">
                    <span class="jg-ach-icon-box">
                      <img class="jg-ach-icon" src="./assets/ui/ach/${slug}.svg" alt="${def.id}" decoding="async" />
                    </span>
                    <div class="jg-ach-meta">
                      <strong>${def.id}</strong>
                      <span class="jg-ach-req">${def.requirement}</span>
                    </div>
                  </div>`;
              })
              .join('')}
          </div>
          <div class="jg-ach-footer">
            <button class="jg-swf-btn jg-ach-prev" data-act="ach-prev" aria-label="Previous page" ${this.achPage === 0 ? 'disabled' : ''}>
              <img src="./assets/ui/btn_scroll_left.svg" alt="Previous page" />
            </button>
            <span class="jg-ach-page-label">Page ${this.achPage + 1}</span>
            <button class="jg-swf-btn jg-ach-next" data-act="ach-next" aria-label="Next page" ${this.achPage === 1 ? 'disabled' : ''}>
              <img src="./assets/ui/btn_scroll_right.svg" alt="Next page" />
            </button>
            <button class="jg-swf-btn jg-close-btn jg-ach-close" data-act="ach-close" aria-label="Close">
              <img src="./assets/ui/btn_close.svg" alt="Close" />
            </button>
          </div>
        </div>
      `;
      const card = wrap.firstElementChild as HTMLElement;
      card.querySelector('[data-act="ach-close"]')!.addEventListener('click', () => {
        this.cb.onButtonSound();
        this.closeAchievements();
      });
      const goPage = (page: number, dir: 'left' | 'right') => {
        this.achPage = page;
        this.cb.onScrollSound?.(dir);
        render();
      };
      card.querySelector('[data-act="ach-prev"]')?.addEventListener('click', () => {
        if (this.achPage > 0) goPage(0, 'left');
      });
      card.querySelector('[data-act="ach-next"]')?.addEventListener('click', () => {
        if (this.achPage < 1) goPage(1, 'right');
      });
      this.revealBackdrop(card, 'achievements');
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

  private renderTutorialPhoto(levelId: string): void {
    if (levelId === this.lastTutPhotoLevel) return;
    this.lastTutPhotoLevel = levelId;
    const polaroids: Record<string, { src: string; wide?: boolean; alt: string }> = {
      l3: { src: './assets/tutorial/l3_polaroids.svg', alt: 'Barracks evolution' },
      l5: { src: './assets/tutorial/l5_polaroids.svg', alt: 'Fort defense' },
      l8: { src: './assets/tutorial/l8_polaroids.svg', alt: 'Lab building' },
      l10: { src: './assets/tutorial/l10_polaroids.svg', wide: true, alt: 'Barracks, Fort, Lab' },
    };
    const spec = polaroids[levelId];
    if (!spec) {
      this.tutorialPhotoEl.classList.add('hidden');
      this.tutorialPhotoEl.replaceChildren();
    } else {
      const cls = spec.wide ? 'jg-tut-polaroid jg-tut-polaroid-wide' : 'jg-tut-polaroid';
      this.tutorialPhotoEl.innerHTML = `<img class="${cls}" src="${spec.src}" alt="${spec.alt}" decoding="async" />`;
      this.tutorialPhotoEl.classList.remove('hidden');
    }

    if (levelId === 'l8') {
      this.tutorialWeaponsEl.innerHTML =
        '<img src="./assets/tutorial/l8_weapons.svg" alt="Freeze, Capture, Infect" decoding="async" />';
      this.tutorialWeaponsEl.classList.remove('hidden');
    } else {
      this.tutorialWeaponsEl.classList.add('hidden');
      this.tutorialWeaponsEl.replaceChildren();
    }
  }

  private cachedStripTop = 0;

  private syncTutorialStripHeight(): void {
    if (this.tutorialStripEl.classList.contains('hidden')) {
      this.lastTutStripKey = '';
      this.cachedStripTop = 0;
      if (this.lastTutActualH !== 0) {
        this.lastTutActualH = 0;
        this.root.style.removeProperty('--jg-tut-actual-h');
      }
      return;
    }
    const uiScale = this.root.style.getPropertyValue('--jg-ui-scale');
    const stripKey = `${this.tutorialTextEl.textContent ?? ''}|${this.lastTutPhotoLevel}|${this.tutorialStrengthPillsEl.dataset.mode ?? ''}|${this.viewport.width}x${this.viewport.height}|${uiScale}`;
    if (stripKey === this.lastTutStripKey) return;
    this.lastTutStripKey = stripKey;

    const mRect = this.viewport.getMountRect();
    const sRect = this.viewport.toLocalRect(this.tutorialStripEl, mRect);
    const h = Math.ceil(this.tutorialStripEl.offsetHeight || sRect.height);
    if (h > 0 && h !== this.lastTutActualH) {
      this.lastTutActualH = h;
      this.root.style.setProperty('--jg-tut-actual-h', `${h}px`);
      this.cachedStripTop = Math.round(this.viewport.toLocalRect(this.tutorialStripEl, mRect).top);
    } else if (sRect.top > 0) {
      this.cachedStripTop = Math.round(sRect.top);
    }
  }

  private renderTutorialStrengthPills(levelId: string): void {
    if (levelId !== 'l1') {
      this.tutorialStrengthPillsEl.classList.add('hidden');
      this.tutorialStrengthPillsEl.replaceChildren();
      return;
    }
    const isTouch =
      this.input.lastInputMode === 'touch' ||
      (typeof window !== 'undefined' &&
        (window.matchMedia?.('(pointer: coarse)')?.matches || navigator.maxTouchPoints > 0));
    const halfText = isTouch ? '50% Drag / Tap' : '50% Click / Drag';
    const fullText = isTouch ? '100% Double-Tap' : '100% Double-Click';
    if (this.tutorialStrengthPillsEl.dataset.mode !== `${isTouch ? 't' : 'm'}`) {
      this.tutorialStrengthPillsEl.dataset.mode = isTouch ? 't' : 'm';
      this.tutorialStrengthPillsEl.innerHTML =
        `<span class="jg-tut-strength-pill jg-tut-pill">${halfText}</span>` +
        `<span class="jg-tut-strength-pill jg-tut-pill jg-tut-strength-full">${fullText}</span>`;
    }
    this.tutorialStrengthPillsEl.classList.remove('hidden');
  }

  public showTutorialStrip(text: string | null, hideSkip = false): void {
    this.root.classList.add('tutorial-active');
    this.tutorialSkipEl.classList.toggle('hidden', hideSkip);
    if (text === null) {
      this.root.classList.remove('tutorial-strip-active');
      this.tutorialStripEl.classList.add('hidden');
      this.tutorialPhotoEl.classList.add('hidden');
      this.tutorialStrengthPillsEl.classList.add('hidden');
      this.tutorialWeaponsEl.classList.add('hidden');
      this.syncTutorialStripHeight();
      this.stopProfSwap();
      return;
    }
    this.hydrateDeferredImages(this.root);
    this.root.classList.add('tutorial-strip-active');
    this.tutorialStripEl.classList.remove('hidden');
    const levelId = this.sim?.level.id ?? '';
    this.renderTutorialPhoto(levelId);
    this.renderTutorialStrengthPills(levelId);
    if (this.tutorialTextEl.textContent !== text) this.tutorialTextEl.textContent = text;
    this.syncTutorialStripHeight();
    this.startProfSwap();
  }

  public showTutorialGood(target: BuildingEntity | null, durationMs = 900): void {
    this.hydrateDeferredImages(this.tutorialGoodEl);
    if (this.goodHideTimer !== null) {
      window.clearTimeout(this.goodHideTimer);
      this.goodHideTimer = null;
    }
    const vw = this.viewport.width;
    const vh = this.viewport.height;
    const mRect = this.viewport.getMountRect();
    const topLeftRect = this.viewport.toLocalRect(this.topLeftEl, mRect);
    const topRightRect = this.viewport.toLocalRect(this.topRightEl, mRect);
    const topSafe = Math.max(54, Math.max(topLeftRect.bottom, topRightRect.bottom) + 8);
    const stripVisible = !this.tutorialStripEl.classList.contains('hidden');
    const stripTop = stripVisible ? (this.cachedStripTop || this.viewport.toLocalRect(this.tutorialStripEl, mRect).top) : vh - 42;
    let cx = vw / 2;
    let bottomY = topSafe + 48;
    if (target) {
      const sc = this.renderer.worldToScreen(target.x, target.y);
      const ringSize = Math.max(76, Math.min(122, this.renderer.worldScale * Math.max(0.85, target.baseScale) * 96));
      cx = Math.max(82, Math.min(vw - 82, sc.x));
      bottomY = Math.max(topSafe + 38, Math.min(stripTop - 10, sc.y - ringSize / 2 - 8));
    }
    this.goodAnchorCx = cx;
    this.goodAnchorBottom = bottomY;
    this.tutorialGoodEl.style.left = `${cx}px`;
    this.tutorialGoodEl.style.top = `${bottomY}px`;
    this.tutorialGoodEl.classList.remove('hidden');
    this.avoidGoodBubbleOverlap();
    this.goodHideTimer = window.setTimeout(() => {
      this.goodHideTimer = null;
      this.tutorialGoodEl.classList.add('hidden');
    }, durationMs);
  }

  private avoidGoodBubbleOverlap(): void {
    if (this.tutorialGoodEl.classList.contains('hidden')) return;
    const vw = this.viewport.width;
    const vh = this.viewport.height;
    const mRect = this.viewport.getMountRect();
    const topLeftRect = this.viewport.toLocalRect(this.topLeftEl, mRect);
    const topRightRect = this.viewport.toLocalRect(this.topRightEl, mRect);
    const topSafe = Math.max(54, Math.max(topLeftRect.bottom, topRightRect.bottom) + 8);
    const stripVisible = !this.tutorialStripEl.classList.contains('hidden');
    const stripTop = stripVisible ? (this.cachedStripTop || this.viewport.toLocalRect(this.tutorialStripEl, mRect).top) : vh - 42;
    const gr = this.viewport.toLocalRect(this.tutorialGoodEl, mRect);
    const gw = Math.max(120, gr.width || 140);
    const gh = Math.max(36, gr.height || 44);
    const prefCx = this.goodAnchorCx || vw / 2;
    const prefBottom = this.goodAnchorBottom || topSafe + gh + 6;

    const blockers: Array<{ left: number; top: number; right: number; bottom: number }> = [];
    if (!this.tutorialBubbleEl.classList.contains('hidden')) {
      const br = this.viewport.toLocalRect(this.tutorialBubbleEl, mRect);
      if (br.width > 0) blockers.push({ left: br.left - 6, top: br.top - 6, right: br.right + 6, bottom: br.bottom + 6 });
    }
    this.tutorialInsetEl.querySelectorAll<HTMLElement>('.jg-tut-inset-item').forEach((it) => {
      const ir = this.viewport.toLocalRect(it, mRect);
      if (ir.width > 0) blockers.push({ left: ir.left - 4, top: ir.top - 4, right: ir.right + 4, bottom: ir.bottom + 4 });
    });

    const hitsBlocker = (cx: number, bottomY: number): boolean => {
      const l = cx - gw * 0.5;
      const r = cx + gw * 0.5;
      const t = bottomY - gh;
      return blockers.some(
        (b) => Math.max(0, Math.min(r, b.right) - Math.max(l, b.left)) > 0 && Math.max(0, Math.min(bottomY, b.bottom) - Math.max(t, b.top)) > 0,
      );
    };

    const candidates: Array<{ cx: number; bottomY: number }> = [{ cx: prefCx, bottomY: prefBottom }];
    if (!this.tutorialBubbleEl.classList.contains('hidden')) {
      const br = this.viewport.toLocalRect(this.tutorialBubbleEl, mRect);
      candidates.push({ cx: Math.max(82, Math.min(vw - 82, prefCx)), bottomY: br.top - 8 });
      candidates.push({ cx: Math.max(82, Math.min(vw - 82, br.right + gw * 0.5 + 10)), bottomY: br.bottom });
      candidates.push({ cx: Math.max(82, Math.min(vw - 82, br.left - gw * 0.5 - 10)), bottomY: br.bottom });
    }
    candidates.push({ cx: vw * 0.5, bottomY: topSafe + gh + 4 });

    for (const c of candidates) {
      if (c.bottomY - gh >= topSafe && c.bottomY <= stripTop - 8 && !hitsBlocker(c.cx, c.bottomY)) {
        this.tutorialGoodEl.style.left = `${c.cx}px`;
        this.tutorialGoodEl.style.top = `${c.bottomY}px`;
        return;
      }
    }
    this.tutorialGoodEl.style.left = `${prefCx}px`;
    this.tutorialGoodEl.style.top = `${prefBottom}px`;
  }

  public hideTutorial(keepGood = false): void {
    this.root.classList.remove('tutorial-active', 'tutorial-strip-active');
    this.tutorialStripEl.classList.add('hidden');
    this.tutorialPhotoEl.classList.add('hidden');
    this.tutorialStrengthPillsEl.classList.add('hidden');
    this.tutorialStrengthPillsEl.replaceChildren();
    delete this.tutorialStrengthPillsEl.dataset.mode;
    this.tutorialWeaponsEl.classList.add('hidden');
    this.tutorialWeaponsEl.innerHTML = '';
    this.lastTutPhotoLevel = '';
    this.lastTutStripKey = '';
    this.cachedStripTop = 0;
    this.lastTutBubbleKey = '';
    this.lastTutInsetKey = '';
    this.lastTutInsetFastKey = '';
    this.tutorialInsetEl.classList.add('hidden');
    this.tutorialInsetEl.replaceChildren();
    this.tutorialBubbleEl.textContent = '';
    this.tutorialBubbleEl.classList.add('hidden');
    this.tutorialHighlightEl.classList.add('hidden');
    this.tutorialSkipEl.classList.add('hidden');
    this.lastTutActualH = 0;
    this.root.style.removeProperty('--jg-tut-actual-h');
    if (!keepGood) {
      if (this.goodHideTimer !== null) {
        window.clearTimeout(this.goodHideTimer);
        this.goodHideTimer = null;
      }
      this.tutorialGoodEl.classList.add('hidden');
    }
    this.stopProfSwap();
  }

  public setTutorialInset(insetId: string | null, target: BuildingEntity | null): void {
    const el = this.tutorialInsetEl;
    if (!insetId || !target || !this.sim) {
      this.lastTutInsetFastKey = '';
      if (this.lastTutInsetKey !== '') {
        this.lastTutInsetKey = '';
        el.replaceChildren();
        el.classList.add('hidden');
      }
      return;
    }
    this.syncRadialMenu();

    const vw = this.viewport.width;
    const vh = this.viewport.height;
    const ws = this.renderer.worldScale;
    const sc = this.renderer.worldToScreen(target.x, target.y);
    const tipVisible = !this.tooltipEl.classList.contains('hidden');
    const stripVisible = !this.tutorialStripEl.classList.contains('hidden');
    const fastKey = `${insetId}|${target.id}|${vw}x${vh}|${Math.round(sc.x)},${Math.round(sc.y)}|${stripVisible ? this.lastTutActualH : 0}|${tipVisible ? this.lastTooltipKey : 'n'}|${this.lastRadialKey}`;
    if (fastKey === this.lastTutInsetFastKey) return;
    this.lastTutInsetFastKey = fastKey;

    const mRect = this.viewport.getMountRect();
    const tipRect = tipVisible ? this.viewport.toLocalRect(this.tooltipEl, mRect) : null;
    const stripTop = stripVisible ? (this.cachedStripTop || this.viewport.toLocalRect(this.tutorialStripEl, mRect).top) : vh - 42;
    const topLeftRect = this.viewport.toLocalRect(this.topLeftEl, mRect);
    const topRightRect = this.viewport.toLocalRect(this.topRightEl, mRect);
    const topSafe = Math.max(54, Math.max(topLeftRect.bottom, topRightRect.bottom) + 8);
    const radBtn = this.radialContainer.querySelector<HTMLElement>('.jg-radial-btn[data-action-id="upgrade"]');
    const radRect = radBtn ? this.viewport.toLocalRect(radBtn, mRect) : null;

    const key = `${insetId}|${vw}x${vh}|${Math.round(sc.x)},${Math.round(sc.y)}|${Math.round(stripTop)}|${tipRect ? `${Math.round(tipRect.left)},${Math.round(tipRect.top)}` : 'n'}|${radRect ? `${Math.round(radRect.left)},${Math.round(radRect.top)}` : 'n'}`;
    if (key === this.lastTutInsetKey) return;
    this.lastTutInsetKey = key;

    const clampItem = (left: number, top: number, w: number, h: number) => ({
      left: Math.max(8, Math.min(vw - 8 - w, left)),
      top: Math.max(topSafe, Math.min(stripTop - 8 - h, top)),
      w,
      h,
    });

    const items: Array<{ src: string; left: number; top: number; w: number; h: number }> = [];
    const uiK = Math.max(0.62, Math.min(1.05, ws));

    if (insetId === 'l3-price' || insetId === 'l3-upgrades') {
      const pw = Math.round(92 * uiK);
      const ph = Math.round(pw * (38.5 / 98.9));
      const pAnchorX = radRect ? radRect.left - pw - 4 : sc.x - 44 * ws - pw;
      const pAnchorY = radRect ? radRect.top + (radRect.height - ph) * 0.5 : sc.y - 49 * ws - ph * 0.5;
      items.push({ src: './assets/tutorial/l3_price_pill.svg', ...clampItem(pAnchorX, pAnchorY, pw, ph) });
    }

    if (insetId === 'l3-upgrades') {
      const bw = Math.round(Math.min(vw * (vw < 540 ? 0.54 : 0.28), 286));
      const bh = Math.round(bw * (119.35 / 352.2));
      const skyCenter = this.renderer.worldToScreen(460, 102);
      const bLeft = vw < 540 ? (vw - bw) * 0.5 : skyCenter.x - bw * 0.5;
      const bTop = vw < 540 ? topSafe + 10 : Math.max(topSafe + 4, skyCenter.y - bh * 0.5);
      items.push({ src: './assets/tutorial/l3_upgrades_banner.svg', ...clampItem(bLeft, bTop, bw, bh) });

      const prW = Math.round(Math.min(156 * uiK, vw < 540 ? 116 : 156));
      const prH = Math.round(prW * (42 / 174.45));
      const tipHasLeftRoom = tipRect && tipRect.left >= prW + 14;
      const prX = tipHasLeftRoom ? tipRect.left - prW - 4 : (tipRect ? tipRect.left + (tipRect.width - prW) * 0.5 : sc.x - prW * 0.5);
      const prY = tipHasLeftRoom ? tipRect.top + 8 : (tipRect ? tipRect.bottom + 6 : sc.y + 42 * ws);
      items.push({ src: './assets/tutorial/l3_production_pill.svg', ...clampItem(prX, prY, prW, prH) });
    }

    if (insetId === 'l5-range' || insetId === 'l5-fort-details') {
      const rw = Math.round(122 * Math.max(0.68, Math.min(1.05, ws)));
      const rh = Math.round(rw * (69.5 / 130.45));
      const arcPt = this.renderer.worldToScreen(target.x + FORT_RANGE * 0.62, target.y - FORT_RANGE * 0.72);
      items.push({ src: './assets/tutorial/l5_range_pill.svg', ...clampItem(arcPt.x - 16, arcPt.y - rh * 0.72, rw, rh) });
    }

    if (insetId === 'l5-fort-details') {
      const cw = Math.round(Math.min(vw * (vw < 540 ? 0.38 : 0.2), 186));
      const ch = Math.round(cw * (127.9 / 200.25));
      const cardPt = this.renderer.worldToScreen(395, 118);
      const cLeft = vw < 540 ? Math.max(8, sc.x - cw - 24) : cardPt.x - cw * 0.5;
      const cTop = vw < 540 ? topSafe + 4 : Math.max(topSafe + 4, cardPt.y - ch * 0.5);
      items.push({ src: './assets/tutorial/l5_strong_defense_card.svg', ...clampItem(cLeft, cTop, cw, ch) });

      const fpAnchorRight = tipRect ? tipRect.left - 4 : sc.x - 42 * ws;
      const fpW = Math.round(Math.min(205 * uiK, Math.max(118, fpAnchorRight - 8)));
      const fpH = Math.round(fpW * (120.75 / 235.05));
      const fpX = fpAnchorRight >= fpW + 8 ? fpAnchorRight - fpW : sc.x + 40 * ws;
      const fpY = tipRect ? tipRect.top - fpH * 0.45 : sc.y + 10 * ws;
      items.push({ src: './assets/tutorial/l5_fort_pills.svg', ...clampItem(fpX, fpY, fpW, fpH) });
    }

    el.innerHTML = items
      .map(
        (it) =>
          `<img class="jg-tut-inset-item" src="${it.src}" alt="" decoding="async" style="left:${Math.round(it.left)}px;top:${Math.round(it.top)}px;width:${it.w}px;height:${it.h}px;" />`,
      )
      .join('');
    el.classList.toggle('hidden', items.length === 0);
    this.avoidGoodBubbleOverlap();
  }

  public setTutorialBubble(text: string, target: BuildingEntity | null): void {
    const ring = this.tutorialHighlightEl;
    const bubble = this.tutorialBubbleEl;
    const vw = this.viewport.width;
    const vh = this.viewport.height;
    let screen = { x: 0, y: 0 };
    let ringSize = 0;
    if (target) {
      screen = this.renderer.worldToScreen(target.x, target.y);
      ringSize = Math.max(76, Math.min(122, this.renderer.worldScale * Math.max(0.85, target.baseScale) * 96));
    }
    if (this.sim && target && text) this.syncRadialMenu();
    const skipHidden = this.tutorialSkipEl.classList.contains('hidden');
    const stripVisible = !this.tutorialStripEl.classList.contains('hidden');
    const bubbleKey = `${text}|${target?.id ?? 'none'}|${Math.round(screen.x * 2)},${Math.round(screen.y * 2)}|${Math.round(ringSize)}|${vw}x${vh}|${this.lastRadialKey}|${this.lastTooltipKey}|${stripVisible ? this.lastTutActualH : -1}|${skipHidden}|${this.lastTutInsetKey}`;
    if (bubbleKey === this.lastTutBubbleKey) return;
    this.lastTutBubbleKey = bubbleKey;

    if (target) {
      ring.classList.remove('hidden');
      ring.style.left = `${screen.x}px`;
      ring.style.top = `${screen.y}px`;
      ring.style.width = `${ringSize}px`;
      ring.style.height = `${ringSize}px`;
    } else {
      ring.classList.add('hidden');
    }

    if (!text) {
      bubble.textContent = '';
      bubble.classList.add('hidden');
      return;
    }

    if (bubble.textContent !== text) bubble.textContent = text;
    bubble.classList.remove('hidden');

    const mRect = this.viewport.getMountRect();
    const topLeftRect = this.viewport.toLocalRect(this.topLeftEl, mRect);
    const topRightRect = this.viewport.toLocalRect(this.topRightEl, mRect);
    const topSafe = Math.max(54, Math.max(topLeftRect.bottom, topRightRect.bottom) + 8);
    const skipRect = !skipHidden ? this.viewport.toLocalRect(this.tutorialSkipEl, mRect) : null;

    if (!target) {
      bubble.classList.remove('flip-below');
      bubble.dataset.placement = 'banner';
      bubble.classList.add('is-banner');
      bubble.style.left = '50%';
      const bannerW = Math.max(120, bubble.offsetWidth);
      const bannerH = Math.max(30, bubble.offsetHeight);
      const bannerLeft = vw * 0.5 - bannerW * 0.5;
      const bannerRight = vw * 0.5 + bannerW * 0.5;
      let bannerTop = topSafe;
      if (
        skipRect &&
        skipRect.width > 0 &&
        skipRect.top < topSafe + bannerH + 4 &&
        skipRect.bottom > topSafe &&
        skipRect.left < bannerRight + 6 &&
        skipRect.right > bannerLeft - 6
      ) {
        bannerTop = Math.round(skipRect.bottom + 8);
      }
      bubble.style.top = `${bannerTop}px`;
      bubble.style.removeProperty('--arrow-offset');
      return;
    }

    bubble.classList.remove('is-banner');
    const bubbleRectNow = this.viewport.toLocalRect(bubble, mRect);
    const bw = Math.max(84, Math.ceil(Math.max(bubble.offsetWidth, bubbleRectNow.width)));
    const bh = Math.max(30, Math.ceil(Math.max(bubble.offsetHeight, bubbleRectNow.height)));

    const stripTop = stripVisible ? (this.cachedStripTop || this.viewport.toLocalRect(this.tutorialStripEl, mRect).top) : vh - 42;
    const bottomSafe = Math.max(topSafe + bh + 8, Math.min(vh - 12, stripTop - 8));

    type Box = { left: number; top: number; right: number; bottom: number };
    const blockers: Box[] = [];
    let radialMinTop = screen.y - ringSize / 2;
    const padRect = (r: { left: number; top: number; right: number; bottom: number }, pad: number): Box => ({
      left: r.left - pad,
      top: r.top - pad,
      right: r.right + pad,
      bottom: r.bottom + pad,
    });
    blockers.push(
      padRect(
        {
          left: screen.x - ringSize / 2,
          top: screen.y - ringSize / 2,
          right: screen.x + ringSize / 2,
          bottom: screen.y + ringSize / 2,
        },
        6,
      ),
    );
    const radialIsForTarget = this.input.radialTargetId === target.id;
    this.radialContainer.querySelectorAll('.jg-radial-btn, .jg-radial-badge').forEach((el) => {
      const r = this.viewport.toLocalRect(el, mRect);
      if (r.width > 0 && r.height > 0) {
        blockers.push(padRect(r, 6));
        if (radialIsForTarget) radialMinTop = Math.min(radialMinTop, r.top);
      }
    });
    if (this.sim) {
      for (const b of this.sim.buildings) {
        if (b.id === target.id) continue;
        const pt = this.renderer.worldToScreen(b.x, b.y);
        const size = Math.max(76, Math.min(122, this.renderer.worldScale * Math.max(0.85, b.baseScale) * 96));
        blockers.push(
          padRect(
            { left: pt.x - size / 2, top: pt.y - size / 2, right: pt.x + size / 2, bottom: pt.y + size / 2 },
            6,
          ),
        );
      }
    }
    if (!this.tooltipEl.classList.contains('hidden')) {
      const tr = this.viewport.toLocalRect(this.tooltipEl, mRect);
      if (tr.width > 0 && tr.height > 0) blockers.push(padRect(tr, 4));
    }
    if (skipRect && skipRect.width > 0 && skipRect.height > 0) {
      blockers.push(padRect(skipRect, 6));
    }
    for (const th of [this.leftThumbEl, this.rightThumbEl]) {
      const tr = this.viewport.toLocalRect(th, mRect);
      if (tr.width > 0 && tr.height > 0) blockers.push(padRect(tr, 4));
    }

    const edgeMargin = 10 * this.viewport.zoomScale;
    const ringGapAbove = 16 * this.viewport.zoomScale;
    const ringGapBelow = 18 * this.viewport.zoomScale;
    const ringGapSide = 16 * this.viewport.zoomScale;
    const minCx = Math.min(vw / 2, edgeMargin + bw / 2);
    const maxCx = Math.max(vw / 2, vw - edgeMargin - bw / 2);
    const clampCx = (x: number) => Math.max(minCx, Math.min(maxCx, x));
    const maxTop = Math.max(topSafe, bottomSafe - bh);

    const ringTopY = Math.min(screen.y - ringSize / 2, radialMinTop) - bh - ringGapAbove;
    const ringBotY = screen.y + ringSize / 2 + ringGapBelow;
    const midY = Math.max(topSafe, Math.min(maxTop, screen.y - bh / 2));
    const rightCx = screen.x + ringSize / 2 + bw / 2 + ringGapSide;
    const leftCx = screen.x - ringSize / 2 - bw / 2 - ringGapSide;

    const rawCandidates: Array<{ name: 'above' | 'below' | 'side'; cx: number; topY: number }> = [
      { name: 'above', cx: clampCx(screen.x), topY: ringTopY },
      { name: 'below', cx: clampCx(screen.x), topY: ringBotY },
    ];
    if (rightCx <= maxCx) {
      rawCandidates.push({ name: 'side', cx: rightCx, topY: midY });
    }
    if (leftCx >= minCx) {
      rawCandidates.push({ name: 'side', cx: leftCx, topY: midY });
    }
    if (rightCx <= maxCx) {
      rawCandidates.push({ name: 'side', cx: rightCx, topY: Math.max(topSafe, Math.min(maxTop, ringTopY)) });
      rawCandidates.push({ name: 'side', cx: rightCx, topY: Math.max(topSafe, Math.min(maxTop, ringBotY)) });
    }
    if (leftCx >= minCx) {
      rawCandidates.push({ name: 'side', cx: leftCx, topY: Math.max(topSafe, Math.min(maxTop, ringTopY)) });
      rawCandidates.push({ name: 'side', cx: leftCx, topY: Math.max(topSafe, Math.min(maxTop, ringBotY)) });
    }
    rawCandidates.push(
      { name: 'side', cx: clampCx(rightCx), topY: midY },
      { name: 'side', cx: clampCx(leftCx), topY: midY },
    );

    const overlapArea = (cx: number, topY: number): number => {
      const aLeft = cx - bw / 2;
      const aRight = cx + bw / 2;
      const aBottom = topY + bh;
      let area = 0;
      for (const b of blockers) {
        const ix = Math.max(0, Math.min(aRight, b.right) - Math.max(aLeft, b.left));
        const iy = Math.max(0, Math.min(aBottom, b.bottom) - Math.max(topY, b.top));
        area += ix * iy;
      }
      return area;
    };

    let chosen = rawCandidates[0];
    let foundClean = false;
    for (const c of rawCandidates) {
      if (c.topY >= topSafe && c.topY <= maxTop && overlapArea(c.cx, c.topY) === 0) {
        chosen = c;
        foundClean = true;
        break;
      }
    }
    if (!foundClean) {
      let bestScore = Number.POSITIVE_INFINITY;
      for (const c of rawCandidates) {
        const clampedTop = Math.max(topSafe, Math.min(maxTop, c.topY));
        const area = overlapArea(c.cx, clampedTop) + Math.abs(clampedTop - c.topY) * 12;
        if (area < bestScore) {
          bestScore = area;
          chosen = { name: c.name, cx: c.cx, topY: clampedTop };
        }
      }
    }

    bubble.dataset.placement = chosen.name;
    bubble.classList.toggle('flip-below', chosen.name === 'below');
    bubble.style.left = `${chosen.cx}px`;
    bubble.style.top = `${chosen.topY}px`;
    const arrowOffset = Math.max(-bw / 2 + 16, Math.min(bw / 2 - 16, screen.x - chosen.cx));
    bubble.style.setProperty('--arrow-offset', `${arrowOffset.toFixed(1)}px`);
    this.avoidGoodBubbleOverlap();
  }

  private startProfSwap(): void {
    if (this.profSwapTimer !== null) return;
    this.profSwapTimer = window.setInterval(() => {
      if (this.tutorialStripEl.classList.contains('hidden')) return;
      this.tutorialProfEl.src = Math.random() < 0.5 ? './assets/tutorial/professor-2.webp' : './assets/tutorial/professor-3.webp';
      this.profRestoreTimer = window.setTimeout(() => {
        this.tutorialProfEl.src = './assets/tutorial/professor-1.webp';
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
    if (this.tutorialProfEl.getAttribute('src')) {
      this.tutorialProfEl.src = './assets/tutorial/professor-1.webp';
    }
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
    const vw = this.viewport.width;
    const vh = this.viewport.height;
    const screen = this.renderer.worldToScreen(b.x, b.y);
    const k = this.panelScale(b);
    const btnSize = Math.round(
      Math.max(58, Math.min(96, BUTTON_DIAMETER_UNITS * Math.max(1.25, this.renderer.worldScale))),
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
    if (this.devCheatActive()) {
      this.lastTooltipKey = '';
      this.tooltipEl.classList.add('hidden');
      return;
    }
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
    this.hydrateDeferredImages(this.tooltipEl);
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
    this.hydrateDeferredImages(this.tooltipEl);

    // Info_mc is parented to the building: always centred directly below it, never beside it.
    const pos = this.renderer.worldToScreen(previewTarget.x, previewTarget.y);
    const vw = this.viewport.width;
    const vh = this.viewport.height;
    const cardScale = Math.max(0.85, Math.min(2.0, this.renderer.worldScale * 0.92));
    const halfW = (114 * cardScale) / 2;
    const cardH = 63 * cardScale;
    const isSelected =
      this.input.selectedIds.includes(previewTarget.id) || this.input.radialTargetId === previewTarget.id;
    const topOffsetUnits = INFO_CARD_TOP_UNITS + (isSelected ? 10 : 0);
    const stripVisible = !this.tutorialStripEl.classList.contains('hidden');
    const bottomSafeTop = stripVisible
      ? (this.cachedStripTop || this.viewport.toLocalRect(this.tutorialStripEl).top)
      : vh - Math.round(28 * cardScale) - 10;
    const cardLeft = Math.max(halfW + 6, Math.min(vw - halfW - 6, pos.x));
    const cardTop = Math.max(
      54,
      Math.min(Math.min(vh - cardH - 6, bottomSafeTop - cardH - 6), pos.y + topOffsetUnits * this.panelScale(previewTarget)),
    );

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

    this.tipProdEl.textContent = String(prod);
    this.tipProdEl.style.color = prodCol;
    this.tipCapEl.textContent = String(cap);
    this.tipCapEl.style.color = capCol;
    this.tipDefEl.textContent = String(def);
    this.tipDefEl.style.color = defCol;
    this.tipSpdEl.textContent = String(spd);
    this.tipSpdEl.style.color = spdCol;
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

  public updateFrame(snap: SimSnapshot): void {
    if (!this.sim) return;

    // 1. Original JellyBar_mc segments (memoized so DOM updates only when totals change)
    const factions = this.activePowerFactions;
    factions.length = 0;
    let total = 0;
    let powerKey = '';
    for (let i = 0; i < FACTION_ORDER.length; i++) {
      const f = FACTION_ORDER[i];
      if (f === 'neutral') continue;
      const val = snap.factionTotals[f];
      if (val > 0) {
        factions.push(f);
        total += val;
        powerKey += powerKey ? `|${f}:${val}` : `${f}:${val}`;
      }
    }
    if (total === 0) {
      powerKey = snap.status === 'victory' ? 'victory' : 'empty';
    }
    if (powerKey !== this.lastPowerKey) {
      this.lastPowerKey = powerKey;
      if (total > 0) {
        const factionsKey = factions.join(',');
        if (factionsKey !== this.lastPowerFactionsKey) {
          this.lastPowerFactionsKey = factionsKey;
          const nodes = factions.map((f) => {
            let entry = this.powerSegNodes.get(f);
            if (!entry) {
              const seg = document.createElement('div');
              seg.className = 'jg-power-seg';
              seg.style.background = FACTION_CSS[f];
              const span = document.createElement('span');
              seg.appendChild(span);
              entry = { seg, span };
              this.powerSegNodes.set(f, entry);
            }
            return entry.seg;
          });
          this.powerBarEl.replaceChildren(...nodes);
        }
        for (const f of factions) {
          const val = snap.factionTotals[f];
          const pct = (val / total) * 100;
          const entry = this.powerSegNodes.get(f)!;
          entry.seg.style.width = `${pct.toFixed(2)}%`;
          const txt = String(val);
          if (entry.span.textContent !== txt) entry.span.textContent = txt;
        }
      } else if (snap.status === 'victory') {
        if (this.lastPowerFactionsKey !== '__win__') {
          this.lastPowerFactionsKey = '__win__';
          if (!this.powerWinNode) {
            const seg = document.createElement('div');
            seg.className = 'jg-power-seg jg-power-win';
            seg.style.width = '100%';
            seg.style.background = FACTION_CSS.blue;
            const span = document.createElement('span');
            span.textContent = 'WIN';
            seg.appendChild(span);
            this.powerWinNode = { seg, span };
          }
          this.powerBarEl.replaceChildren(this.powerWinNode.seg);
        }
      } else {
        if (this.lastPowerFactionsKey !== '') {
          this.lastPowerFactionsKey = '';
          this.powerBarEl.replaceChildren();
        }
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

    // 3. Persistent bottom-right Upgrade All button (acts immediately on pointerdown, scopes by selection)
    if (snap.status !== 'playing') {
      this.stopUpgradeAllHold();
    }
    this.syncUpgradeAllButton();
    this.syncSelectAllButton();

    // 4. Keep cached tutorial strip height updated before tooltip/bubble checks
    this.syncTutorialStripHeight();

    // 4a. Keep touch peek card live while open
    if (this.input.lastInputMode === 'touch' && this.lastTooltipKey !== '') {
      const peek = this.input.peekTargetId ? this.sim.buildingMap.get(this.input.peekTargetId) ?? null : null;
      const rad = this.input.radialTargetId ? this.sim.buildingMap.get(this.input.radialTargetId) ?? null : null;
      this.updateTouchPeek(peek, rad);
    }

    // 4b. Keep Flash locked Info_mc card visible when no transient hover/touch peek is active
    const vpW = this.viewport.width;
    const vpH = this.viewport.height;
    const vpChanged = vpW !== this.lastTooltipVpW || vpH !== this.lastTooltipVpH;
    if (vpChanged) {
      this.lastTooltipVpW = vpW;
      this.lastTooltipVpH = vpH;
    }

    const lockedInfo = this.modalOpen === 'none' ? (this.cb.getTutorialLockedInfoTarget?.() ?? null) : null;
    const hoverTarget = this.input.getHoveredTarget();
    const touchPeekActive =
      this.input.lastInputMode === 'touch' && Boolean(this.input.peekTargetId || this.input.radialTargetId);
    if (lockedInfo && !this.previewSpec && !touchPeekActive && (!hoverTarget || hoverTarget.id === lockedInfo.id)) {
      this.showingLockedInfo = true;
      this.updateTooltip(lockedInfo, true);
    } else {
      if (this.showingLockedInfo) {
        this.showingLockedInfo = false;
        if (!this.previewSpec && !hoverTarget && !touchPeekActive) {
          this.updateTooltip(null, false);
        }
      } else if (vpChanged && !this.tooltipEl.classList.contains('hidden')) {
        this.updateTooltip(hoverTarget ?? lockedInfo, Boolean(lockedInfo));
      }
    }

    // 5. Radial Action Ring around tapped/selected single friendly building
    this.syncRadialMenu();
    this.syncDevConvertMenu();
    this.syncDevMenuPosition();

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

  private devCheatActive(): boolean {
    return this.cb.getDevState?.().cheat === true;
  }

  private syncDevMenu(): void {
    const state = this.cb.getDevState?.();
    const cheatOn = Boolean(state?.dev && state.cheat);
    this.root.classList.toggle('dev-cheat-active', cheatOn);
    this.devBulkConvertEl?.classList.toggle('hidden', !cheatOn);
    this.lastDevMenuTriggerKey = '';
    if (!state) return;
    for (const btn of this.devToggleBtns) {
      const flag = btn.dataset.devFlag as DevFlag;
      const on = flag === 'fps' || flag === 'unlockAll' || flag === 'cheat' ? state[flag] : false;
      btn.setAttribute('aria-pressed', String(on));
      btn.classList.toggle('on', on);
    }
  }

  private syncDevMenuPosition(): void {
    const menu = this.devMenuEl;
    if (!menu || !this.sim || this.modalOpen !== 'none') return;
    if (!menu.open) {
      if (this.lastDevMenuLayoutKey) {
        menu.style.position = '';
        menu.style.left = '';
        menu.style.top = '';
        this.lastDevMenuLayoutKey = '';
      }
      this.lastDevMenuTriggerKey = '';
      return;
    }

    const width = this.viewport.width;
    const height = this.viewport.height;
    const triggerKey = [
      `${width}x${height}`,
      this.renderer.worldScale.toFixed(3),
      this.sim.level.id,
      this.sim.buildings.map((b) => `${b.id}:${b.type}:${b.level}:${b.baseScale}`).join(','),
      this.lastDevConvertKey,
      this.lastRadialKey,
      this.lastTooltipKey,
      !this.tutorialStripEl.classList.contains('hidden') ? '1' : '0',
      this.devCheatActive() ? '1' : '0',
      this.cb.getDevState?.().fps ? '1' : '0',
    ].join('|');
    if (triggerKey === this.lastDevMenuTriggerKey) return;

    const mountRect = this.viewport.getMountRect();
    const menuRect = this.viewport.toLocalRect(menu, mountRect);
    const levelRect = this.viewport.toLocalRect(this.levelBtn, mountRect);
    const circles = this.sim.buildings.map((b) => {
      const screen = this.renderer.worldToScreen(b.x, b.y);
      return {
        x: screen.x,
        y: screen.y,
        radius: this.sim.getBuildingVisualRadius(b) * this.renderer.worldScale,
      };
    });
    const elements: Array<Element | null> = [
      this.topRightEl,
      this.leftThumbEl,
      this.rightThumbEl,
      this.bottomBarEl,
      this.tutorialStripEl,
      this.tooltipEl,
      this.devConvertEl,
      this.root.parentElement?.querySelector('.jg-fps-pill') ?? null,
      ...this.radialContainer.querySelectorAll('.jg-radial-btn'),
    ];
    const blockers = elements.flatMap((el) => {
      if (!el || el.classList.contains('hidden')) return [];
      const rect = this.viewport.toLocalRect(el, mountRect);
      if (rect.width === 0 || rect.height === 0) return [];
      return [{ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }];
    });
    const geometryKey = [
      `${width}x${height}:${menuRect.width}x${menuRect.height}:${levelRect.left}:${levelRect.bottom}`,
      ...circles.map((circle) => `${circle.x}:${circle.y}:${circle.radius}`),
      ...blockers.map((rect) => `${rect.left}:${rect.top}:${rect.right}:${rect.bottom}`),
    ].join('|');
    if (geometryKey === this.lastDevMenuLayoutKey) {
      this.lastDevMenuTriggerKey = triggerKey;
      return;
    }

    const placement = findDevMenuPlacement({
      preferred: { x: levelRect.left, y: levelRect.bottom + 6 },
      viewport: { width, height },
      size: { width: menuRect.width, height: menuRect.height },
      circles,
      blockers,
    });
    menu.style.position = 'fixed';
    menu.style.left = `${placement?.x ?? levelRect.left}px`;
    menu.style.top = `${placement?.y ?? levelRect.bottom + 6}px`;
    this.lastDevMenuLayoutKey = geometryKey;
    this.lastDevMenuTriggerKey = triggerKey;
  }

  private triggerDevConvert(target: BuildingType): void {
    const ids = this.input.selectedIds;
    if (!this.sim || ids.length !== 1) return;
    const b = this.sim.buildingMap.get(ids[0]);
    if (!b || b.owner !== 'blue') return;
    this.cb.onDevConvertBuilding?.(b, target);
  }

  private syncDevConvertMenu(): void {
    const panel = this.devConvertEl;
    if (!panel) return;
    const state = this.cb.getDevState?.();
    const active = Boolean(state && state.dev && state.cheat);
    const ids = this.input.selectedIds;
    const b = active && ids.length === 1 && this.sim ? this.sim.buildingMap.get(ids[0]) : undefined;
    if (
      !active ||
      !b ||
      b.owner !== 'blue' ||
      this.modalOpen !== 'none' ||
      this.sim.status !== 'playing'
    ) {
      panel.classList.add('hidden');
      this.lastDevConvertKey = '';
      return;
    }
    const screen = this.renderer.worldToScreen(b.x, b.y);
    const vw = this.viewport.width;
    const vh = this.viewport.height;
    const baseScale = Math.max(0.9, Math.min(1.8, this.renderer.worldScale * 0.92));
    const pScale = this.panelScale(b);
    for (const btn of this.devConvertBtns) {
      const on = btn.dataset.convertType === b.type;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', String(on));
    }
    const key = `${b.id}|${b.type}|${Math.round(screen.x)}|${Math.round(screen.y)}|${vw}x${vh}|${baseScale.toFixed(3)}|${pScale.toFixed(2)}`;
    if (!panel.classList.contains('hidden') && key === this.lastDevConvertKey) return;

    panel.classList.remove('hidden');
    if (this.devConvertBaseWidth === 0) {
      this.devConvertBaseWidth = panel.offsetWidth;
    }
    const baseH = panel.offsetHeight || 56;
    const scale = Math.min(baseScale, Math.max(0, (vw - 12) / Math.max(1, this.devConvertBaseWidth)));
    const halfW = (this.devConvertBaseWidth * scale) / 2;
    const panelH = baseH * scale;
    const left = Math.max(halfW + 6, Math.min(vw - halfW - 6, screen.x));
    const below = screen.y + (INFO_CARD_TOP_UNITS + 14) * pScale;
    const top = Math.max(8, Math.min(vh - panelH - 8, below));
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    panel.style.transform = `translateX(-50%) scale(${scale})`;
    this.lastDevConvertKey = key;
  }

  private syncRadialMenu(): void {
    const tid = this.input.radialTargetId;
    const b = tid ? this.sim.buildingMap.get(tid) : undefined;
    if (!b || b.owner !== 'blue' || this.modalOpen !== 'none' || this.sim.status !== 'playing') {
      if (this.lastRadialKey !== '' || this.lastRadialStructKey !== '') {
        this.lastRadialKey = '';
        this.lastRadialStructKey = '';
        this.radialBtnEntries.length = 0;
        this.radialContainer.replaceChildren();
      }
      if (this.previewSpec) {
        this.previewSpec = null;
        this.updateTooltip(null);
      }
      return;
    }

    const { actions, vw, vh, screen, btnSize, items } = this.computeActionLayout(b);
    if (actions.length === 0) {
      if (this.lastRadialKey !== '' || this.lastRadialStructKey !== '') {
        this.lastRadialKey = '';
        this.lastRadialStructKey = '';
        this.radialBtnEntries.length = 0;
        this.radialContainer.replaceChildren();
      }
      return;
    }

    const tutGlowUpg = Boolean(this.cb.shouldGlowTutorialUpgrade?.(b));
    const structKey = `${b.id}|${b.type}|${b.level}|${actions.map((a) => `${a.id}:${a.icon}:${a.badgePos}`).join(',')}`;
    const key = `${structKey}|${b.labState}|${b.labWeapon}|${vw}x${vh}|${btnSize}|${Math.round(screen.x)}|${Math.round(screen.y)}|${tutGlowUpg}|${actions.map((a) => `${a.enabled}:${a.active}:${a.costText}`).join(',')}`;

    if (key !== this.lastRadialKey) {
      this.lastRadialKey = key;
      if (structKey !== this.lastRadialStructKey) {
        this.lastRadialStructKey = structKey;
        this.radialBtnEntries = [];
        const els: HTMLButtonElement[] = [];
        for (const { act } of items) {
          const btn = document.createElement('button');
          btn.className = 'jg-radial-btn';
          btn.dataset.actionId = act.id;
          const img = document.createElement('img');
          img.src = `./assets/sprites/${act.icon}.svg`;
          img.alt = act.label;
          img.decoding = 'async';
          const badge = document.createElement('span');
          badge.className = `jg-radial-badge badge-${act.badgePos}`;
          btn.append(img, badge);

          const entry = { btn, img, badge, action: act };
          btn.addEventListener('pointerenter', (e) => {
            if (e.pointerType !== 'mouse') return;
            const cur = entry.action;
            if (!cur.previewTarget || !this.sim) return;
            const building = this.sim.buildingMap.get(b.id);
            if (!building) return;
            this.previewSpec = { buildingId: b.id, ...cur.previewTarget };
            this.updateTooltip(building);
          });
          btn.addEventListener('pointerleave', (e) => {
            if (e.pointerType !== 'mouse') return;
            if (this.previewSpec?.buildingId === b.id) {
              this.previewSpec = null;
              this.updateTooltip(this.input.getHoveredTarget());
            }
          });
          btn.addEventListener('pointerdown', (e) => e.stopPropagation());
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const cur = entry.action;
            if (!cur.enabled) return;
            this.previewSpec = null;
            cur.onClick();
          });

          this.radialBtnEntries.push(entry);
          els.push(btn);
        }
        this.radialContainer.replaceChildren(...els);
      }

      for (let i = 0; i < items.length; i++) {
        const { act, absX, absY } = items[i];
        const entry = this.radialBtnEntries[i];
        entry.action = act;
        const btn = entry.btn;
        const glow = act.id === 'upgrade' && act.enabled && tutGlowUpg;
        btn.classList.toggle('disabled', !act.enabled);
        btn.classList.toggle('active', act.active);
        btn.classList.toggle('jg-radial-tut-glow', glow);
        if (btn.title !== act.label) btn.title = act.label;
        btn.setAttribute('aria-disabled', String(!act.enabled));
        btn.style.left = `${absX - screen.x}px`;
        btn.style.top = `${absY - screen.y}px`;
        btn.style.width = `${btnSize}px`;
        btn.style.height = `${btnSize}px`;
        btn.style.marginLeft = `${-btnSize / 2}px`;
        btn.style.marginTop = `${-btnSize / 2}px`;
        if (entry.badge.textContent !== act.costText) entry.badge.textContent = act.costText;
      }

      this.radialContainer.style.left = `${screen.x}px`;
      this.radialContainer.style.top = `${screen.y}px`;
    }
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

    if (this.sim.isUpgradeAllowed(b)) {
      const cost = this.sim.getUpgradeCost(b.type, b.level + 1);
      out.push({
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

  private syncLevelsAudioUI(): void {
    this.lsSfxBtn?.classList.toggle('off', !this.sfxEnabled);
    this.lsMusicBtn?.classList.toggle('off', !this.musicEnabled);
    this.lsSfxBtn?.setAttribute('aria-pressed', String(this.sfxEnabled));
    this.lsMusicBtn?.setAttribute('aria-pressed', String(this.musicEnabled));
  }

  private setLevelPreview(levelId: string, opts?: { armedTouch?: boolean }): void {
    const level = this.levels.find((l) => l.id === levelId);
    if (!level) return;

    const locked = this.save ? !this.save.isUnlocked(levelId) : false;
    const diffIdx = Math.max(0, Math.min(LEVEL_DIFFICULTY_BY_PAGE.length - 1, Math.floor((level.index - 1) / LEVELS_PER_PAGE)));
    const diffLabel = LEVEL_DIFFICULTY_BY_PAGE[diffIdx];
    const stars = this.bestStarsFor(levelId);
    const best = this.save?.state.topScores[levelId];
    const statsParts: string[] = [`Level ${this.levelTileLabel(level)}`, diffLabel];
    if (stars > 0) statsParts.push(`${'★'.repeat(stars)}${'☆'.repeat(3 - stars)}`);
    if (best !== undefined) statsParts.push(`Best ${best}`);
    else if (locked) statsParts.push('Locked');

    this.lsPreviewImg.src = `./assets/previews/${levelId}.avif`;
    this.lsPreviewLockEl.classList.toggle('hidden', !locked);
    this.lsPreviewBoxEl.classList.toggle('is-locked', locked);
    this.lsPreviewBoxEl.setAttribute('data-preview-id', levelId);
    this.lsPreviewLabelEl.textContent = statsParts.join(' · ');
    this.lsPreviewHintEl.textContent = opts?.armedTouch ? 'Tap again or Play' : '';
    this.lsPreviewHintEl.classList.toggle('hidden', !opts?.armedTouch);

    const ctaText = locked ? `Level ${this.levelTileLabel(level)} Locked` : `Play Lvl ${this.levelTileLabel(level)}`;
    this.lsPlayBtn.setAttribute('data-play-id', levelId);
    this.lsPlayBtn.setAttribute('aria-label', ctaText);
    this.lsPlayBtn.setAttribute('aria-disabled', String(locked));
    this.lsPlayBtn.disabled = locked;
    this.lsPlayBtn.classList.toggle('disabled', locked);
    this.lsPlayTagEl.textContent = locked ? `Lvl ${this.levelTileLabel(level)} Locked` : `Play Lvl ${this.levelTileLabel(level)}`;

    if (!locked && this.lastPrefetchedPreviewId !== levelId) {
      this.lastPrefetchedPreviewId = levelId;
      this.cb.onPreviewLevel?.(levelId);
    }
  }

  private renderLevelsView(): void {
    if (this.previewRevertTimer !== null) {
      window.clearTimeout(this.previewRevertTimer);
      this.previewRevertTimer = null;
    }
    const list = this.lsAllLevels.slice(this.levelsPage * LEVELS_PER_PAGE, this.levelsPage * LEVELS_PER_PAGE + LEVELS_PER_PAGE);
    if (!list.some((l) => l.id === this.lsSelectedLevelId)) {
      const unlockedInPage = list.find((l) => !this.save || this.save.isUnlocked(l.id));
      this.lsSelectedLevelId = (unlockedInPage ?? list[0])?.id ?? this.lsMarkerLevelId;
      this.lsTouchArmed = false;
    }
    const total = this.save?.totalScore() ?? 0;
    const newHats = this.save?.state.newHats ?? false;
    const diff = LEVEL_DIFFICULTY_BY_PAGE[Math.min(this.levelsPage, LEVEL_DIFFICULTY_BY_PAGE.length - 1)];

    this.lsMobileScoreEl.textContent = `Score: ${total}`;
    this.lsTotalScoreEl.textContent = String(total);
    this.lsNewBadgeEl.classList.toggle('hidden', !newHats);
    this.lsPrevBtn.disabled = this.levelsPage === 0;
    this.lsNextBtn.disabled = this.levelsPage === this.levelPageCount() - 1;
    this.lsPageDots.forEach((dot, idx) => dot.classList.toggle('active', idx === this.levelsPage));
    this.lsDifficultyEl.className = `jg-ls-difficulty diff-${diff.toLowerCase()}`;
    this.lsDifficultyEl.textContent = diff;

    this.lsCardSlots.forEach((slotEl, idx) => {
      const l = list[idx];
      if (!l) {
        slotEl.classList.add('hidden');
        delete slotEl.dataset.lid;
        slotEl.classList.remove('selected', 'current', 'locked', 'skipped');
        slotEl.removeAttribute('aria-disabled');
        slotEl.querySelector('.num')!.textContent = '';
        slotEl.querySelector('.jg-lvl-flag')!.classList.add('hidden');
        slotEl.querySelector('.jg-lvl-stars')!.classList.add('hidden');
        slotEl.querySelectorAll('.jg-lvl-stars img').forEach((img) => { img.className = 'dim'; });
        slotEl.querySelector('.tag')!.classList.add('hidden');
        slotEl.querySelector('.jg-lvl-lock')!.classList.add('hidden');
        return;
      }
      slotEl.classList.remove('hidden');
      const locked = this.save ? !this.save.isUnlocked(l.id) : false;
      const skipped = this.save?.isSkipped(l.id) ?? false;
      const stars = skipped ? 0 : this.bestStarsFor(l.id);
      const isCur = l.id === this.lsMarkerLevelId;
      const isSel = l.id === this.lsSelectedLevelId;

      slotEl.dataset.lid = l.id;
      slotEl.classList.toggle('current', isCur);
      slotEl.classList.toggle('selected', isSel);
      slotEl.classList.toggle('locked', locked);
      slotEl.classList.toggle('skipped', skipped);
      if (locked) slotEl.setAttribute('aria-disabled', 'true');
      else slotEl.removeAttribute('aria-disabled');

      slotEl.querySelector('.jg-lvl-flag')!.classList.toggle('hidden', !isCur);
      slotEl.querySelector('.num')!.textContent = this.levelTileLabel(l);

      const starsEl = slotEl.querySelector('.jg-lvl-stars')!;
      const tagEl = slotEl.querySelector('.tag')!;
      const lockEl = slotEl.querySelector('.jg-lvl-lock')!;

      if (stars > 0) {
        starsEl.classList.remove('hidden');
        tagEl.classList.add('hidden');
        lockEl.classList.add('hidden');
        starsEl.querySelectorAll('img').forEach((img, si) => {
          img.className = si < stars ? 'earned' : 'dim';
        });
      } else if (skipped) {
        starsEl.classList.add('hidden');
        tagEl.classList.remove('hidden');
        lockEl.classList.add('hidden');
      } else if (locked) {
        starsEl.classList.add('hidden');
        tagEl.classList.add('hidden');
        lockEl.classList.remove('hidden');
      } else {
        starsEl.classList.add('hidden');
        tagEl.classList.add('hidden');
        lockEl.classList.add('hidden');
      }
    });

    this.syncLevelsAudioUI();
    this.setLevelPreview(this.lsSelectedLevelId, { armedTouch: this.lsTouchArmed });
    void preloadImages(
      list.map((l) => `./assets/previews/${l.id}.avif`),
      3,
    );
  }

  public openLevelsModal(): void {
    if (this.victoryBeatUntil !== null) return;
    this.resultAnimToken++;
    this.setModalState('levels');

    const marker = this.save?.markerLevel() ?? this.sim?.level.id ?? 'l1';
    this.lsMarkerLevelId = marker;
    const markerNum = Number.parseInt(marker.slice(1), 10);
    this.levelsPage = Number.isFinite(markerNum)
      ? Math.max(0, Math.min(this.levelPageCount() - 1, Math.floor((markerNum - 1) / LEVELS_PER_PAGE)))
      : 0;
    this.lsSelectedLevelId = !this.save || this.save.isUnlocked(marker) ? marker : 'l1';
    this.lsTouchArmed = false;
    this.lsLastPointerType = '';

    const levelsView = this.ensureLevelsView();
    this.renderLevelsView();
    this.revealBackdrop(levelsView, 'levels');
  }

  private hatRequirementText(hatId: string): string {
    if (!hatId) return 'No hat.';
    if (STANDARD_HATS.includes(hatId)) return 'Standard hat.';
    const achievement = HAT_ACHIEVEMENT[hatId];
    if (!achievement) return 'Standard hat.';
    if (this.save?.hasAchievement(achievement)) {
      return `The achievement '${achievement}' is unlocked.`;
    }
    if (this.save?.isSandboxActive()) return 'Available in Sandbox.';
    const meta = achievementById(achievement);
    return meta
      ? `Unlock '${achievement}': ${meta.requirement}.`
      : `Please, unlock the '${achievement}' achievement.`;
  }

  private hatLocked(hatId: string): boolean {
    if (!hatId || STANDARD_HATS.includes(hatId) || !HAT_ACHIEVEMENT[hatId]) return false;
    if (this.save?.hasAchievement(HAT_ACHIEVEMENT[hatId])) return false;
    return !this.save?.isSandboxActive();
  }

  public openHatsModal(returnToVictory: boolean): void {
    this.resultAnimToken++;
    this.hatsReturnToVictory = returnToVictory;
    if (returnToVictory) this.hatsReturnToLevels = false;
    this.setModalState('hats');
    if (this.save?.state.newHats) this.save.setNewHats(false);

    let cursor = Math.max(0, HAT_LIST.findIndex((h) => h.id === this.currentHat));

    const wrapIdx = (idx: number) => ((idx % HAT_LIST.length) + HAT_LIST.length) % HAT_LIST.length;

    const renderHatFigure = (hatId: string, cls: string) => `
      <div class="${cls}">
        <img class="jg-hat-jelly-img" src="./assets/ui/hats_jelly.svg" alt="" decoding="async" />
        ${hatId ? `<img class="jg-hat-overlay-img" src="./assets/hats/${hatId}.svg" alt="" decoding="async" />` : ''}
      </div>
    `;

    const render = () => {
      const active = HAT_LIST[cursor];
      const activeLocked = this.hatLocked(active.id);
      const activeEquipped = active.id === this.currentHat;
      const slots = [-3, -2, -1, 1, 2, 3].map((offset) => {
        const idx = wrapIdx(cursor + offset);
        const item = HAT_LIST[idx];
        const locked = this.hatLocked(item.id);
        const equipped = item.id === this.currentHat;
        return `
          <button class="jg-hat-card ${locked ? 'locked' : ''}" data-hat="${item.id}" data-offset="${offset}" aria-label="${item.label}">
            ${renderHatFigure(item.id, 'jg-hat-mini-fig')}
            ${locked ? '<img class="jg-hat-mini-lock" src="./assets/ui/ls_lock.svg" alt="Locked" decoding="async" />' : ''}
            ${equipped ? '<span class="jg-hat-equipped-star" aria-label="Equipped">★</span>' : ''}
          </button>
        `;
      });

      const wrap = document.createElement('div');
      wrap.innerHTML = `
        <div class="jg-flash-card jg-hats-modal" role="dialog" aria-modal="true" aria-label="Choose Hat">
          <div class="jg-hats-header">Choose Hat</div>
          <div class="jg-hats-strip">
            <div class="jg-hats-strip-group">${slots.slice(0, 3).join('')}</div>
            <div class="jg-hats-strip-group">${slots.slice(3).join('')}</div>
          </div>
          <div class="jg-hats-polaroid ${activeLocked ? 'locked' : ''}">
            <img class="jg-hats-polaroid-bg" src="./assets/ui/hats_polaroid.svg" alt="" />
            ${renderHatFigure(active.id, 'jg-hats-featured-fig')}
            ${activeLocked ? '<img class="jg-hats-lock" src="./assets/ui/ls_lock.svg" alt="Locked" />' : ''}
            ${activeEquipped ? '<span class="jg-hats-ribbon" title="Equipped">★</span>' : ''}
          </div>
          <button class="jg-swf-btn jg-hats-prev" data-act="hats-prev" aria-label="Previous hat">
            <img src="./assets/ui/btn_hats_left.svg" alt="Previous" />
          </button>
          <button class="jg-swf-btn jg-hats-next" data-act="hats-next" aria-label="Next hat">
            <img src="./assets/ui/btn_hats_right.svg" alt="Next" />
          </button>
          <div class="jg-hats-caption">
            <strong class="jg-hats-title">${active.label}</strong>
            <span class="jg-hat-req">${this.hatRequirementText(active.id)}</span>
          </div>
          <button class="jg-swf-btn jg-hats-select ${activeLocked ? 'disabled' : ''} ${activeEquipped ? 'equipped' : ''}" data-act="hats-select" aria-label="Select hat" ${activeLocked ? 'aria-disabled="true"' : ''}>
            <img src="./assets/ui/btn_hats_select.svg" alt="${activeEquipped ? 'Equipped' : 'Select'}" />
          </button>
          <button class="jg-swf-btn jg-close-btn jg-hats-close" data-act="hats-close" aria-label="Close">
            <img src="./assets/ui/btn_close.svg" alt="Close" />
          </button>
        </div>
      `;
      const card = wrap.firstElementChild as HTMLElement;

      const step = (delta: number) => {
        cursor = wrapIdx(cursor + delta);
        this.cb.onScrollSound?.(delta < 0 ? 'left' : 'right');
        render();
      };

      card.querySelector('[data-act="hats-prev"]')!.addEventListener('click', () => step(-1));
      card.querySelector('[data-act="hats-next"]')!.addEventListener('click', () => step(1));
      card.querySelectorAll<HTMLElement>('.jg-hat-card').forEach((el) => {
        el.addEventListener('click', () => {
          const offset = Number(el.dataset.offset || 0);
          if (offset !== 0) step(offset);
        });
      });

      const swipeZone = card.querySelector<HTMLElement>('.jg-hats-polaroid')!;
      let swipeStartX: number | null = null;
      let swipePointerId: number | null = null;
      const resetSwipe = () => {
        if (swipePointerId !== null) {
          try {
            if (swipeZone.hasPointerCapture?.(swipePointerId)) {
              swipeZone.releasePointerCapture(swipePointerId);
            }
          } catch {
            // Ignore synthetic pointers
          }
        }
        swipeStartX = null;
        swipePointerId = null;
      };
      swipeZone.addEventListener('pointerdown', (e) => {
        swipeStartX = e.clientX;
        swipePointerId = e.pointerId;
        try {
          swipeZone.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic pointers
        }
      });
      swipeZone.addEventListener('pointerup', (e) => {
        if (swipeStartX === null) return;
        const dx = e.clientX - swipeStartX;
        resetSwipe();
        if (Math.abs(dx) >= 34) step(dx < 0 ? 1 : -1);
      });
      swipeZone.addEventListener('pointercancel', resetSwipe);
      swipeZone.addEventListener('lostpointercapture', resetSwipe);

      card.querySelector('[data-act="hats-select"]')!.addEventListener('click', () => {
        const chosen = HAT_LIST[cursor];
        if (this.hatLocked(chosen.id)) {
          this.cb.onErrorSound?.();
          return;
        }
        this.currentHat = chosen.id;
        this.cb.onButtonSound();
        this.cb.onSelectHat(chosen.id);
        render();
      });

      card.querySelector('[data-act="hats-close"]')!.addEventListener('click', () => {
        this.cb.onButtonSound();
        this.finishHats();
      });

      this.revealBackdrop(card, 'hats');
    };

    render();
  }

  private openPauseModal(): void {
    if (this.victoryBeatUntil !== null) return;
    this.setModalState('pause');
    const pauseView = this.ensurePauseView();

    const nextIdx = this.sim ? this.sim.level.index + 1 : 99;
    const nextId = `l${nextIdx}`;
    this.pauseNextLevelId = nextId;
    const showSkip = Boolean(this.sim && this.save?.canSkip(this.sim.level.id));
    const showNext = Boolean(!showSkip && this.sim && nextIdx <= 75 && this.save?.isUnlocked(nextId));

    const stackItems: HTMLElement[] = [this.pauseResumeBtn];
    if (showSkip) {
      this.pauseSkipCountEl.textContent = String(this.save!.skipTokens());
      stackItems.push(this.pauseSkipBtn);
    } else if (showNext) {
      stackItems.push(this.pauseNextBtn);
    }
    stackItems.push(this.pauseAchBtn, this.pauseLevelsBtn);
    this.pauseBtnStackEl.replaceChildren(...stackItems);

    this.pauseDrawerEl?.classList.toggle('open', this.pauseOptionsOpen);
    this.pauseOptionsTabBtn.textContent = this.pauseOptionsOpen ? 'close ×' : 'options';
    this.syncPauseAudioUI();
    this.revealBackdrop(pauseView, 'pause');
  }

  private syncPauseAudioUI(): void {
    if (!this.pauseViewEl) return;
    const sfxEl = this.pauseViewEl.querySelector('[data-act="toggle-sfx"]');
    const musicEl = this.pauseViewEl.querySelector('[data-act="toggle-music"]');
    if (sfxEl) {
      sfxEl.classList.toggle('active', this.sfxEnabled);
      sfxEl.classList.toggle('muted', !this.sfxEnabled);
      sfxEl.querySelector('.jg-audio-label')!.textContent = this.sfxEnabled ? 'on' : 'off';
    }
    if (musicEl) {
      musicEl.classList.toggle('active', this.musicEnabled);
      musicEl.classList.toggle('muted', !this.musicEnabled);
      musicEl.querySelector('.jg-audio-label')!.textContent = this.musicEnabled ? 'on' : 'off';
    }
  }

  private openEndingModal(): void {
    this.achToastQueue.length = 0;
    this.hideToast();
    this.setModalState('ending');

    const lt = this.save?.state.lifetime;
    const totalScore = this.save?.totalScore() ?? 0;
    const statItems: Array<{ cls: string; val: number }> = [
      { cls: 'r1 c1', val: lt?.captured_total ?? 0 },
      { cls: 'r1 c2', val: lt?.upgrades ?? 0 },
      { cls: 'r1 c3', val: lt?.jellies_killed ?? 0 },
      { cls: 'r1 c4', val: lt?.jellies_produced ?? 0 },
      { cls: 'r2 c1', val: lt?.created_barracks ?? 0 },
      { cls: 'r2 c2', val: lt?.created_forts ?? 0 },
      { cls: 'r2 c3', val: lt?.created_labs ?? 0 },
      { cls: 'r2 c4', val: lt?.upgrades_cost ?? 0 },
      { cls: 'r3 c1', val: lt?.maxed_barracks ?? 0 },
      { cls: 'r3 c2', val: lt?.maxed_forts ?? 0 },
      { cls: 'r3 c3', val: lt?.maxed_labs ?? 0 },
      { cls: 'r3 c4', val: lt?.jellies_killed_fort ?? 0 },
      { cls: 'r4 c1', val: lt?.lab_freezes ?? 0 },
      { cls: 'r4 c2', val: lt?.lab_infects ?? 0 },
      { cls: 'r4 c3', val: lt?.lab_captures ?? 0 },
      { cls: 'r4 c4', val: lt?.bonuses ?? 0 },
    ];

    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="jg-ending-modal" role="dialog" aria-modal="true" aria-label="Victory summary">
        <div class="jg-ending-stage">
          <img class="jg-end-splash" src="./assets/ui/end_splash.webp" alt="Victory!" />
          <span class="jg-end-continue-hint">Click to continue</span>
          <div class="jg-end-stats-wrap">
            <div class="jg-flash-card jg-end-stats-card">
              <img class="jg-panel-bg" src="./assets/ui/end_stats_panel.svg" alt="Total information" />
              ${statItems.map((it) => `<span class="jg-end-val ${it.cls}">${it.val}</span>`).join('')}
              <span class="jg-end-total-score">${totalScore}</span>
              <button class="jg-swf-btn jg-end-close" data-act="ending-close" aria-label="Close">
                <img src="./assets/ui/btn_close.svg" alt="Close" />
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
    const modalEl = wrap.firstElementChild as HTMLElement;

    const splashEl = modalEl.querySelector('.jg-end-splash')!;
    const hintEl = modalEl.querySelector('.jg-end-continue-hint')!;
    const statsWrap = modalEl.querySelector('.jg-end-stats-wrap')!;
    let openedAt = performance.now();
    let revealed = false;

    const revealStats = () => {
      if (revealed) return;
      revealed = true;
      if (this.endingTimer !== null) {
        window.clearTimeout(this.endingTimer);
        this.endingTimer = null;
      }
      splashEl.classList.add('dimmed');
      hintEl.classList.add('hidden');
      statsWrap.classList.add('visible');
    };

    modalEl.querySelector('.jg-ending-stage')!.addEventListener('click', () => {
      if (revealed) return;
      if (performance.now() - openedAt >= 1000) revealStats();
    });

    modalEl.querySelector('[data-act="ending-close"]')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cb.onButtonSound();
      this.clearModalTimers();
      this.openAchievementsModal('levels');
    });

    this.revealBackdrop(modalEl, 'ending', () => {
      openedAt = performance.now();
      this.endingTimer = window.setTimeout(revealStats, 3500);
    });
  }

  private openResultModal(victory: boolean, snap: SimSnapshot): void {
    this.resultAnimToken++;
    this.pendingEndingAfterVictory = victory && endingForVictory(this.sim.level.id, this.unlockedAtLevelStart);
    this.setModalState(victory ? 'victory' : 'defeat');
    this.updateTooltip(null);

    const mins = Math.floor(snap.elapsedTime / 60);
    const secs = Math.floor(snap.elapsedTime % 60);
    const timeStr = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    const nextIdx = this.sim.level.index + 1;
    const isCampaignEnding = this.pendingEndingAfterVictory;

    if (victory) {
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const starEls = [1, 2, 3]
        .map(
          (i) =>
            `<img class="jg-v-star ${snap.stars >= i && reducedMotion ? 'earned' : 'dim'}"${snap.stars >= i ? ' data-earned="1"' : ''} src="./assets/ui/star.svg" alt="" />`,
        )
        .join('');
      const shown = (final: number) => (reducedMotion ? final : 0);

      const wrap = document.createElement('div');
      wrap.innerHTML = `
        <div class="jg-flash-card jg-victory-card" role="dialog" aria-modal="true" aria-label="Victory">
          <img class="jg-panel-bg" src="./assets/ui/victory_panel.svg" alt="Victory" />
          <div class="jg-v-stat jg-v-left">${shown(snap.factionTotals.blue)}</div>
          <div class="jg-v-stat jg-v-upgrades">${shown(snap.upgradesCost)}</div>
          <div class="jg-v-stat jg-v-killed">${shown(snap.enemiesKilled + snap.enemiesKilledFort)}</div>
          <div class="jg-v-stat jg-v-time">${timeStr}</div>
          <div class="jg-v-score">${shown(snap.score)}</div>
          <div class="jg-v-stars">${starEls}</div>

          <button class="jg-swf-btn jg-v-hats" data-act="hats" title="Choose Hat">
            <img src="./assets/ui/btn_hats.svg" alt="Hats" />
            ${this.save?.state.newHats ? '<img class="jg-v-new-badge" src="./assets/ui/ls_new_badge.svg" alt="New!" />' : ''}
          </button>
          ${
            nextIdx <= 75 || isCampaignEnding
              ? `<button class="jg-swf-btn jg-v-next" data-act="next" title="${isCampaignEnding ? 'Continue to Victory Summary' : `Play Next (${nextIdx})`}">
                   <img src="./assets/ui/btn_play_next.svg" alt="Play Next" />
                 </button>`
              : ''
          }
          <button class="jg-swf-btn jg-v-replay" data-act="replay" title="Replay">
            <img src="./assets/ui/btn_restart.svg" alt="Restart" />
          </button>
          <button class="jg-swf-btn jg-v-levels" data-act="levels" title="${isCampaignEnding ? 'Continue to Victory Summary' : 'Level Select'}">
            <img src="./assets/ui/btn_quit.svg" alt="Quit to Levels" />
          </button>
        </div>
      `;
      const card = wrap.firstElementChild as HTMLElement;

      const hatsBtn = card.querySelector('[data-act="hats"]');
      if (hatsBtn) {
        hatsBtn.addEventListener('click', () => {
          this.cb.onButtonSound();
          this.openHatsModal(true);
        });
      }
      const nextBtn = card.querySelector('[data-act="next"]');
      if (nextBtn) {
        nextBtn.addEventListener('click', () => {
          this.cb.onButtonSound();
          if (this.pendingEndingAfterVictory) {
            this.pendingEndingAfterVictory = false;
            this.openEndingModal();
            return;
          }
          this.cb.onSelectLevel(`l${nextIdx}`);
        });
      }
      card.querySelector('[data-act="replay"]')!.addEventListener('click', () => {
        this.cb.onButtonSound();
        this.pendingEndingAfterVictory = false;
        this.cb.onRestart();
      });
      card.querySelector('[data-act="levels"]')!.addEventListener('click', () => {
        this.cb.onButtonSound();
        if (this.pendingEndingAfterVictory) {
          this.pendingEndingAfterVictory = false;
          this.openEndingModal();
          return;
        }
        this.openLevelsModal();
      });

      this.revealBackdrop(card, 'victory', () => {
        if (!reducedMotion) {
          const token = ++this.resultAnimToken;
          const fields = [
            { el: card.querySelector('.jg-v-left')!, final: snap.factionTotals.blue, delay: 0, dur: 200, prev: 0 },
            { el: card.querySelector('.jg-v-upgrades')!, final: snap.upgradesCost, delay: 200, dur: 200, prev: 0 },
            {
              el: card.querySelector('.jg-v-killed')!,
              final: snap.enemiesKilled + snap.enemiesKilledFort,
              delay: 400,
              dur: 200,
              prev: 0,
            },
            { el: card.querySelector('.jg-v-score')!, final: snap.score, delay: 600, dur: 600, prev: 0 },
          ];
          const starImgs = [...card.querySelectorAll('.jg-v-star')];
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
      });
      return;
    }

    const canSkip = Boolean(this.save?.canSkip(this.sim.level.id));
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div class="jg-flash-card jg-defeat-card" role="dialog" aria-modal="true" aria-label="Defeat">
        <img class="jg-panel-bg" src="./assets/ui/defeat_panel.svg" alt="Defeat" />
        <div class="jg-defeat-btn-stack">
          <button class="jg-swf-btn jg-d-item" data-act="replay" title="Restart">
            <img src="./assets/ui/btn_restart.svg" alt="Restart" />
          </button>
          ${
            canSkip
              ? `<button class="jg-swf-btn jg-d-item jg-p-skip-item" data-act="skip-level" title="Skip this level">
                   <img src="./assets/ui/btn_pause_skip.svg" alt="Skip level" />
                   <span class="jg-skip-count">${this.save!.skipTokens()}</span>
                 </button>`
              : ''
          }
          <button class="jg-swf-btn jg-d-item" data-act="levels" title="Level Select">
            <img src="./assets/ui/btn_quit.svg" alt="Levels" />
          </button>
        </div>
      </div>
    `;
    const card = wrap.firstElementChild as HTMLElement;
    card.querySelector('[data-act="skip-level"]')?.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.cb.onSkipLevel();
    });

    card.querySelector('[data-act="replay"]')!.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.cb.onRestart();
    });
    card.querySelector('[data-act="levels"]')!.addEventListener('click', () => {
      this.cb.onButtonSound();
      this.openLevelsModal();
    });

    this.revealBackdrop(card, 'defeat');
  }

  public closeModal(): void {
    this.modalRevealToken++;
    this.setModalState('none');
    this.attachLevelResetOrigins();
    this.modalBackdrop.classList.add('hidden');
    this.modalBackdrop.replaceChildren();
    if (this.paused) {
      this.cb.onTogglePause();
    }
  }
}
