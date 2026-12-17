import type { DevFlag, DevModeController } from './dev/devMode';
import { Container, Ticker, UPDATE_PRIORITY, WebGLRenderer } from 'pixi.js';
import buildingsRaw from './data/buildings.json';
import levelsRaw from './data/levels.json';
import { AIManager } from './game/ai';
import type { SoundManager } from './game/audio';
import { achievementById, evaluateUnlocks } from './game/achievements';
import { sanitizeQuality, type SaveStore } from './game/save';
import { GameSimulation, type DevBulkBuildingType } from './game/simulation';
import type {
  BuildingEntity,
  BuildingsConfigMap,
  BuildingType,
  LevelData,
  LevelStats,
  QualityLevel,
  WeaponType,
} from './game/types';
import { AssetRegistry } from './render/textures';
import { WorldRenderer } from './render/worldRenderer';
import { HudController } from './ui/hud';
import { InputController } from './ui/inputController';
import { TutorialController } from './ui/tutorialController';
import type { ViewportNormalizer } from './ui/viewport';

export interface GameplayRuntimeContext {
  mount: HTMLElement;
  viewport: ViewportNormalizer;
  dev: DevModeController;
  save: SaveStore;
  audio: SoundManager;
  bootEl: HTMLElement | null;
  setBootProgress: (pct: number) => void;
  showBootLoadFailed: () => void;
  hideBootLoadFailed: () => void;
  fontsPromise: Promise<unknown>;
  urlParams: URLSearchParams;
  hasDeepLink: boolean;
  isPreviewMode: boolean;
  adoptedRoot?: HTMLElement;
  shellAbort?: AbortController;
  consumePendingTitlePlay: () => boolean;
  warmServiceWorkerShell: (
    mode: 'boot' | 'shell' | 'bundle',
    tier?: 'core' | 'story' | 'tail',
  ) => Promise<{ ok: boolean }>;
  isSwUpdatePending: () => boolean;
  setIsOnTitle: (fn: () => boolean) => void;
}

const buildingsConfig = buildingsRaw as BuildingsConfigMap;
const levels = levelsRaw as LevelData[];

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

export async function startGameplayRuntime(ctx: GameplayRuntimeContext): Promise<void> {
  const {
    mount,
    viewport,
    dev,
    save,
    audio,
    bootEl,
    setBootProgress,
    showBootLoadFailed,
    hideBootLoadFailed,
    fontsPromise,
    urlParams,
    hasDeepLink,
    isPreviewMode,
    adoptedRoot,
    shellAbort,
    consumePendingTitlePlay,
    warmServiceWorkerShell,
    isSwUpdatePending,
    setIsOnTitle,
  } = ctx;

  const initialQuality = sanitizeQuality(save.state.quality ?? 'high');
  const initialDpr = viewport.physicalDpr;
  const initialResolution =
    initialQuality === 'low' ? 1 : initialQuality === 'med' ? Math.min(initialDpr, 1.5) : Math.min(initialDpr, 2);

  const pixiRenderer = new WebGLRenderer();
  await pixiRenderer.init({
    width: viewport.width,
    height: viewport.height,
    backgroundColor: 0x060b1a,
    antialias: initialResolution < 1.5,
    resolution: initialResolution,
    autoDensity: true,
    eventMode: 'none',
    eventFeatures: { move: false, globalMove: false, click: false, wheel: false },
    skipExtensionImports: true,
  } as Parameters<WebGLRenderer['init']>[0]);

  function resolveGlRenderer(): string {
    const gl =
      (pixiRenderer.canvas.getContext('webgl2') as WebGL2RenderingContext | null) ??
      (pixiRenderer.canvas.getContext('webgl') as WebGLRenderingContext | null);
    if (!gl) return 'unknown';
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  }
  let cachedGlRenderer = resolveGlRenderer();

  const stage = new Container();
  stage.eventMode = 'none';
  const ticker = new Ticker();

  if (adoptedRoot && adoptedRoot.parentElement === mount) {
    mount.insertBefore(pixiRenderer.canvas, adoptedRoot);
  } else {
    mount.appendChild(pixiRenderer.canvas);
  }
  viewport.installIosZoomGuards(pixiRenderer.canvas);
  if (!adoptedRoot) setBootProgress(25);

  const assets = new AssetRegistry();
  const renderer = new WorldRenderer(assets);
  renderer.setCanvasElement(pixiRenderer.canvas);
  renderer.setQuality(initialQuality);
  stage.addChild(renderer.stageRoot);

  let sim!: GameSimulation;
  let ai!: AIManager;
  let paused = false;
  let portraitGuardPaused = false;
  let loading = false;
  let restartConfirmOpen = false;
  let webglContextLost = false;
  let lastRafNow = performance.now();
  let speed = 1;
  let playerHat = save.state.hat;
  let recordedSim: GameSimulation | null = null;
  let prevLevelStats: LevelStats | null = null;
  let lastStatsVersion = -1;
  let simAccum = 0;
  const FIXED_DT = 1 / 60;
  const MAX_SIM_STEPS = 4;

  function renderStage(): void {
    if (!webglContextLost) pixiRenderer.render(stage);
  }

  function collectUnlocks(campaignLevelId: string | null): void {
    if (!sim) return;
    const fresh = evaluateUnlocks({
      lifetime: save.state.lifetime,
      levelStats: sim.levelStats,
      unlocked: save.state.achievements,
      campaignLevelId,
    });
    for (const name of fresh) {
      save.unlockAchievement(name, { mappedHat: Boolean(achievementById(name)?.hatId) });
      hud?.showAchievementToast(name);
      audio.play('achievement', 0.8);
    }
  }

  function processAchievements(force = false): void {
    if (isPreviewMode || !sim || sim.level.id === 'story') return;
    if (!force && sim.statsVersion === lastStatsVersion && prevLevelStats !== null) return;
    lastStatsVersion = sim.statsVersion;
    if (prevLevelStats) {
      const delta: Partial<LevelStats> = {};
      let any = false;
      for (const field of Object.keys(sim.levelStats) as Array<keyof LevelStats>) {
        const d = sim.levelStats[field] - prevLevelStats[field];
        if (d > 0) {
          delta[field] = d;
          any = true;
        }
      }
      if (any) save.addLifetimeDelta(delta);
    }
    prevLevelStats = { ...sim.levelStats };
    collectUnlocks(null);
  }

  function nextCampaignLevelId(currentId: string): string | null {
    if (currentId === 'story') return 'l1';
    const match = /^l(\d+)$/.exec(currentId);
    if (!match) return null;
    const nextIdx = Number(match[1]) + 1;
    return nextIdx >= 1 && nextIdx <= 76 ? `l${nextIdx}` : null;
  }

  function musicTrackForLevel(lvl: LevelData): 1 | 2 | 3 | 'story' {
    return lvl.id === 'story' ? 'story' : ((((lvl.index - 1) % 3) + 3) % 3 + 1) as 1 | 2 | 3;
  }

  function prefetchNextLevel(currentLevelId: string, warmGpu = false): void {
    if (isPreviewMode) return;
    const nextId = nextCampaignLevelId(currentLevelId);
    if (!nextId) return;
    const nextLvl = levels.find((l) => l.id === nextId);
    if (!nextLvl) return;
    if (nextLvl.backgroundId != null) {
      assets.prefetchBackground(nextLvl.backgroundId, warmGpu ? pixiRenderer : undefined);
    }
    void hud?.preloadTutorialAssetsForLevel(nextLvl.id).catch(() => {});
    audio.prefetchMusic(musicTrackForLevel(nextLvl));
  }

  function processLevelEnd(): void {
    if (isPreviewMode || !sim || sim.level.id === 'story' || sim.status === 'playing' || recordedSim === sim) return;
    processAchievements(true);
    recordedSim = sim;
    const snap = sim.getSnapshot();
    if (sim.status === 'victory') {
      save.recordVictory(sim.level.id, snap.score, snap.stars, snap.elapsedTime, snap.factionTotals.blue);
      collectUnlocks(sim.level.id);
      prefetchNextLevel(sim.level.id, true);
    } else {
      save.recordDefeat(snap.elapsedTime, snap.factionTotals.blue);
    }
  }

  let hud!: HudController;
  let tutorial: TutorialController | undefined;
  const STORY_CARDS: readonly (0 | 1 | 2 | 3 | 4)[] = [0, 1, 2, 3, 4];
  let flowScreen: 'title' | 'story' | 'levels' | 'game' = 'game';
  let storyPhase: 'none' | 'cards' | 'demo' | 'after' = 'none';
  let storyCardIndex = 0;
  let storyTimer: number | null = null;
  let storyScheduleSeq = 0;
  let loadSeq = 0;
  let activeLoadSeq = 0;
  let titlePlayStarting = false;
  const STORY_CARD_MS = 2600;
  const STORY_DEMO_SECONDS = 12.3;

  setIsOnTitle(() => flowScreen === 'title');

  const input = new InputController(pixiRenderer.canvas, renderer, {
    onSelectionChanged: (_selectedIds, radialTarget, peekTarget) => {
      if (input.lastInputMode === 'touch') {
        hud?.updateTouchPeek(peekTarget, radialTarget);
      }
      if (sim) {
        hud?.updateFrame(sim.getSnapshot());
        if (!isPreviewMode) tutorial?.update();
      }
    },
    onHoverChanged: (hovered) => {
      hud?.updateTooltip(hovered);
      if (hovered && input.lastInputMode === 'mouse') {
        audio.play('building_over', 0.38);
      }
    },
    onInputModeChanged: (mode) => {
      hud?.updateHint(mode);
    },
    onTogglePause: () => togglePause(),
    onQuickRestart: () => hud.openRestartConfirm(),
    onToggleSpeed: () => toggleSpeed(),
    onUpgradeSelected: () => {
      if (input.selectedIds.length === 1) {
        const b = sim.buildingMap.get(input.selectedIds[0]);
        const lock = input.getTutorialLock();
        if (lock.active && b?.id !== lock.buildingId) return;
        if (b) handleUpgrade(b);
      }
    },
    onTapPulse: (x, y, color) => {
      renderer.spawnTouchPulse(x, y, color);
    },
    onUserGesture: () => {
      audio.unlock();
      if (flowScreen === 'title') audio.startMusic('menu');
    },
    onInvalidDispatch: () => audio.play('error', 0.5),
    onDispatch: (sourceIds, targetId, fraction) => tutorial?.onDispatch(sourceIds, targetId, fraction),
    isModalOpen: () => hud?.isModalOpen() ?? false,
    isGameplayActive: () => flowScreen === 'game' && !hud?.isModalOpen() && !portraitGuardPaused,
    onEscapeModal: () => hud?.closeTopModal() ?? false,
    onStoryAdvance: () => advanceStory(),
  });

  input.setCheatSelectionAllowed(dev.enabled && dev.cheat);

  // Remove pre-runtime Title shell listeners right before wiring HudController so no click fires twice.
  shellAbort?.abort();

  hud = new HudController(
    mount,
    levels,
    renderer,
    input,
    viewport,
    {
      onSelectLevel: (lid) => void loadLevel(lid),
      onSelectHat: (hat) => setPlayerHat(hat),
      onRestart: () => void loadLevel(sim.level.id),
      onRestartConfirmOpen: () => {
        restartConfirmOpen = true;
        paused = true;
        simAccum = 0;
        hud.setPaused(true);
        syncAudioAndTicker(true);
        audio.play('restart_message', 0.6);
      },
      onRestartConfirmClosed: () => {
        restartConfirmOpen = false;
        paused = false;
        simAccum = 0;
        hud.setPaused(false);
        syncAudioAndTicker(false);
      },
      onRestartConfirmed: () => {
        restartConfirmOpen = false;
        simAccum = 0;
        void loadLevel(sim.level.id);
      },
      onTogglePause: () => togglePause(),
      onToggleSpeed: () => toggleSpeed(),
      onToggleSfx: () => {
        audio.setSfxEnabled(!audio.sfxEnabled);
        audio.unlock();
        if (flowScreen === 'title' && audio.musicEnabled) audio.startMusic('menu');
        hud.setAudioFlags(audio.sfxEnabled, audio.musicEnabled);
      },
      onToggleMusic: () => {
        audio.setMusicEnabled(!audio.musicEnabled);
        if (flowScreen === 'title' && audio.musicEnabled) audio.startMusic('menu');
        audio.unlock();
        hud.setAudioFlags(audio.sfxEnabled, audio.musicEnabled);
      },
      onDomGesture: () => {
        audio.unlock();
        if (flowScreen === 'title') audio.startMusic('menu');
      },
      onErrorSound: () => audio.play('button_error', 0.5),
      onSkipLevel: () => handleSkipLevel(),
      onSelectAll: () => input.selectAllProducers(),
      onUpgradeBuilding: (b) => handleUpgrade(b),
      onUpgradeAllDown: (scope) => handleUpgradeAllDown(scope),
      onUpgradeAllUp: () => {
        upgradeAllHoldScope = null;
      },
      onTransformBuilding: (b, t) => handleTransform(b, t),
      onLabWeapon: (b, w) => handleLabWeapon(b, w),
      onButtonSound: () => audio.play('btn_down', 0.4),
      onButtonHoverSound: () => audio.play('btn_over', 0.35),
      onScrollSound: (dir) => audio.play(dir === 'left' ? 'scroll_left' : 'scroll_right', 0.5),
      onSkipTutorial: () => tutorial?.skip(),
      getTutorialTransformTarget: (buildingId) => tutorial?.getAllowedTransformFor(buildingId) ?? null,
      shouldGlowTutorialUpgrade: (b) => tutorial?.shouldGlowUpgradeButton(b) ?? false,
      getTutorialLockedInfoTarget: () => tutorial?.getLockedInfoTarget() ?? null,
      onTitlePlay: () => titlePlay(),
      onReturnToTitle: () => returnToTitle(),
      onSkipStory: () => skipStory(),
      onAdvanceStory: () => {
        advanceStory();
      },
      onResultTick: () => audio.play('result_tick', 0.5),
      onStarChime: () => audio.play('good', 0.7),
      onModalChange: () => {
        if (!loading) syncAudioAndTicker(true);
      },
      onPortraitGuardChange: (active) => {
        portraitGuardPaused = active;
        if (active) {
          simAccum = 0;
          upgradeAllHoldScope = null;
        }
        syncAudioAndTicker(!active);
      },
      onPreviewLevel: (lid) => {
        const lvl = levels.find((l) => l.id === lid);
        if (lvl?.backgroundId != null) {
          assets.prefetchBackground(lvl.backgroundId, pixiRenderer);
        }
        void hud.preloadTutorialAssetsForLevel(lid).catch(() => {});
      },
      getDevState: () => dev.getState(),
      onDevFlagToggle: (flag) => dev.toggleFlag(flag),
      onDevConvertBuilding: (b, target) => handleDevConvert(b, target),
      onDevConvertAllBuildings: (target) => handleDevConvertAll(target),
    },
    adoptedRoot,
  );

  tutorial = new TutorialController(hud, input, {
    onGoodSound: () => audio.play('good', 0.7),
  });
  renderer.tutorialGlowUpgradeCheck = (b) => tutorial?.shouldGlowUpgradeButton(b) ?? false;

  hud.attachSave(save);
  hud.setAudioFlags(audio.sfxEnabled, audio.musicEnabled);
  hud.setCurrentHat(playerHat);

  let fpsEl: HTMLDivElement | null = null;
  let fpsUiAccum = 0;
  function applyFpsPill(): void {
    if (dev.fps && !fpsEl) {
      fpsEl = document.createElement('div');
      fpsEl.className = 'jg-fps-pill';
      fpsEl.textContent = '-- FPS';
      mount.appendChild(fpsEl);
    } else if (!dev.fps && fpsEl) {
      fpsEl.remove();
      fpsEl = null;
      fpsUiAccum = 0;
    }
  }

  dev.subscribe((state) => {
    applyFpsPill();
    input.setCheatSelectionAllowed(state.dev && state.cheat);
    if (!state.cheat && sim) input.pruneStaleSelection();
    hud.refreshDevMode();
  });

  function shouldRunTicker(): boolean {
    if (webglContextLost || portraitGuardPaused || (typeof document !== 'undefined' && document.hidden)) return false;
    if (flowScreen === 'title' || flowScreen === 'levels') return false;
    if (flowScreen === 'story') return storyPhase === 'demo';
    const modal = hud?.getModalOpen() ?? 'none';
    if (modal === 'levels' || modal === 'ending') return false;
    if ((paused || restartConfirmOpen || modal !== 'none') && !hud?.isVictoryBeatPending() && !loading) {
      return false;
    }
    return true;
  }

  function syncAudioAndTicker(renderOnce = false): void {
    const musicDuck = flowScreen === 'game' && (paused || portraitGuardPaused || restartConfirmOpen);
    audio.setMusicPaused(musicDuck);
    if (sim) audio.update(sim, musicDuck || paused || portraitGuardPaused || restartConfirmOpen);
    if (shouldRunTicker()) {
      if (!ticker.started) {
        lastRafNow = performance.now();
        ticker.start();
      }
    } else {
      if (renderOnce) renderStage();
      if (ticker.started) ticker.stop();
    }
  }

  pixiRenderer.canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    webglContextLost = true;
    syncAudioAndTicker(false);
  });
  pixiRenderer.canvas.addEventListener('webglcontextrestored', () => {
    webglContextLost = false;
    cachedGlRenderer = resolveGlRenderer();
    syncAudioAndTicker(true);
  });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) simAccum = 0;
      syncAudioAndTicker(!document.hidden);
    });
  }

  function applyQuality(q: QualityLevel): void {
    const level = sanitizeQuality(q);
    const dpr = viewport.physicalDpr;
    const cap = level === 'low' ? 1 : level === 'med' ? Math.min(dpr, 1.5) : Math.min(dpr, 2);
    if (Math.abs(pixiRenderer.resolution - cap) > 0.001) {
      pixiRenderer.resolution = cap;
      pixiRenderer.resize(viewport.width, viewport.height);
    }
    renderer.setQuality(level);
    if (!ticker.started) renderStage();
  }

  let upgradeAllHoldScope: 'barracks' | 'fort' | 'lab' | null = null;

  function flushInstantSimEvents(): void {
    if (!sim) return;
    input.pruneStaleSelection(sim.events);
    processAchievements();
    processLevelEnd();
    if (sim.events.length > 0) {
      tutorial?.observeEvents(sim.events);
      for (const ev of sim.events) {
        audio.handleSimEvent(ev);
      }
      renderer.processEvents(sim.events);
      sim.events.length = 0;
    }
    tutorial?.update();
    renderer.tutorialForcedRangeId = tutorial?.getForcedRangeTargetId() ?? null;
    renderer.update(0, input.getPreviewState());
    hud.updateFrame(sim.getSnapshot());
    if (!ticker.started) renderStage();
  }

  function handleUpgradeAllDown(scope: 'barracks' | 'fort' | 'lab'): void {
    if (
      paused ||
      portraitGuardPaused ||
      loading ||
      !sim ||
      sim.status !== 'playing' ||
      hud.getModalOpen() !== 'none' ||
      input.getTutorialLock().active
    ) {
      return;
    }
    upgradeAllHoldScope = scope;
    sim.upgradeAllOfType(scope, 'blue');
    flushInstantSimEvents();
  }

  function setPlayerHat(hat: string): void {
    playerHat = hat;
    save.setHat(hat);
    hud.setCurrentHat(hat);
    if (sim) {
      sim.setPlayerHat(sim.level.id === 'story' ? '' : hat);
    }
  }

  function togglePause(): void {
    if (loading || restartConfirmOpen || flowScreen === 'story' || flowScreen === 'title') return;
    if (hud.isVictoryBeatPending()) return;
    paused = !paused;
    simAccum = 0;
    if (paused) {
      upgradeAllHoldScope = null;
      save.flushLifetimeSave();
    }
    hud.setPaused(paused);
    syncAudioAndTicker(true);
  }

  function toggleSpeed(): void {
    speed = speed === 1 ? 2 : 1;
    hud.setSpeed(speed);
  }

  function handleSkipLevel(): void {
    if (loading) return;
    const levelId = sim.level.id;
    processAchievements(true);
    if (!save.skipLevel(levelId)) {
      audio.play('button_error', 0.5);
      return;
    }
    void loadLevel(save.nextSuggestedLevel(levelId, true));
  }

  function handleUpgrade(b: BuildingEntity): void {
    if (!sim.upgradeBuilding(b)) {
      audio.play('error', 0.5);
    } else {
      input.clearSelection();
    }
  }

  function handleTransform(b: BuildingEntity, target: 'barracks' | 'fort' | 'lab'): void {
    if (!sim.transformBuilding(b, target)) {
      audio.play('error', 0.5);
    } else {
      input.clearSelection();
    }
  }

  function handleLabWeapon(b: BuildingEntity, weapon: WeaponType): void {
    if (b.labState !== 'idle' && b.labWeapon === weapon) {
      sim.unloadLabWeapon(b);
      return;
    }
    if (!sim.startLabWeapon(b, weapon)) {
      audio.play('error', 0.5);
    } else {
      input.clearSelection();
    }
  }

  function handleDevConvert(b: BuildingEntity, target: BuildingType): void {
    if (!dev.enabled || !dev.cheat || !sim || sim.status !== 'playing') return;
    if (!sim.devTransformBuilding(b, target)) {
      audio.play('error', 0.5);
      return;
    }
    audio.play('transform', 0.75);
    flushInstantSimEvents();
  }

  function handleDevConvertAll(target: DevBulkBuildingType): void {
    if (!dev.enabled || !dev.cheat || !sim || sim.status !== 'playing') return;
    if (sim.devTransformBlueBuildings(target) === 0) return;
    audio.play('transform', 0.75);
    flushInstantSimEvents();
  }

  function clearStoryTimer(): void {
    storyScheduleSeq++;
    if (storyTimer !== null) {
      window.clearTimeout(storyTimer);
      storyTimer = null;
    }
  }

  function afterStorySettled(settled: Promise<void>, cb: () => void): void {
    const seq = ++storyScheduleSeq;
    void settled.then(
      () => {
        if (seq === storyScheduleSeq) cb();
      },
      () => {
        if (seq === storyScheduleSeq) cb();
      },
    );
  }

  function finishStoryToLevels(): void {
    ++loadSeq;
    loading = false;
    upgradeAllHoldScope = null;
    renderer.cancelPendingAttach();
    clearStoryTimer();
    storyPhase = 'none';
    flowScreen = 'levels';
    input.setStoryDemoGate(false);
    if (sim && sim.level.id === 'story') sim.storyDemo = false;
    hud.hideStory();
    paused = true;
    audio.stopMusic();
    audio.resetLevelAudio();
    hud.openLevelsFromTitle();
    syncAudioAndTicker(true);
  }

  function skipStory(): void {
    if (flowScreen !== 'story') return;
    finishStoryToLevels();
  }

  function scheduleStoryCard(settled?: Promise<void> | null): void {
    clearStoryTimer();
    const start = () => {
      storyTimer = window.setTimeout(() => {
        storyTimer = null;
        if (flowScreen === 'story' && storyPhase === 'cards') advanceStory();
      }, STORY_CARD_MS);
    };
    if (settled) afterStorySettled(settled, start);
    else start();
  }

  function advanceStory(): boolean {
    if (flowScreen !== 'story') return false;
    if (storyPhase === 'cards') {
      clearStoryTimer();
      const nextCard = STORY_CARDS[storyCardIndex + 1];
      if (nextCard !== undefined) {
        storyCardIndex += 1;
        scheduleStoryCard(hud.showStoryCard(nextCard));
      } else {
        hud.showStoryDemo();
        storyPhase = 'demo';
        paused = false;
        syncAudioAndTicker(false);
      }
      return true;
    }
    if (storyPhase === 'after') {
      finishStoryToLevels();
      return true;
    }
    return false;
  }

  function checkStoryPhase(): void {
    if (flowScreen !== 'story' || storyPhase !== 'demo' || !sim) return;
    if (sim.elapsedTime < STORY_DEMO_SECONDS && sim.status === 'playing') return;
    storyPhase = 'after';
    paused = true;
    syncAudioAndTicker(true);
    const settled = hud.showStoryCard('after');
    clearStoryTimer();
    afterStorySettled(settled, () => {
      storyTimer = window.setTimeout(() => {
        storyTimer = null;
        if (flowScreen === 'story' && storyPhase === 'after') finishStoryToLevels();
      }, STORY_CARD_MS);
    });
  }

  async function startStory(): Promise<void> {
    if (titlePlayStarting || loading) return;
    titlePlayStarting = true;
    hud.setTitlePlayBusy(true);
    hideBootLoadFailed();
    const token = ++loadSeq;
    try {
      const ok = await loadLevel('story', { token, forStory: true });
      if (!ok || token !== loadSeq) {
        if (token === loadSeq) showBootLoadFailed();
        return;
      }
      save.setStorySeen(true);
      flowScreen = 'story';
      storyPhase = 'cards';
      sim.storyDemo = true;
      input.setStoryDemoGate(true);
      paused = true;
      storyCardIndex = 0;
      syncAudioAndTicker(true);
      scheduleStoryCard(hud.showStoryCard(0));
    } finally {
      if (token === loadSeq || !loading) {
        titlePlayStarting = false;
        hud.setTitlePlayBusy(false);
      }
    }
  }

  function titlePlay(): void {
    if (flowScreen !== 'title' || loading || titlePlayStarting) return;
    if (!save.state.storySeen) {
      void startStory();
      return;
    }
    ++loadSeq;
    renderer.cancelPendingAttach();
    flowScreen = 'levels';
    paused = true;
    hud.hideTitle();
    hud.openLevelsFromTitle();
    syncAudioAndTicker(true);
  }

  function returnToTitle(): void {
    save.flushLifetimeSave();
    if (isSwUpdatePending() && !isPreviewMode) {
      window.location.reload();
      return;
    }
    ++loadSeq;
    loading = false;
    titlePlayStarting = false;
    restartConfirmOpen = false;
    upgradeAllHoldScope = null;
    simAccum = 0;
    renderer.cancelPendingAttach();
    clearStoryTimer();
    input.setStoryDemoGate(false);
    hud.hideTransitionVeil();
    hud.setTitlePlayBusy(false);
    hud.hideStory();
    flowScreen = 'title';
    storyPhase = 'none';
    paused = true;
    hud.showTitle();
    hud.setPaused(true);
    audio.resetLevelAudio();
    audio.startMusic('menu');
    syncAudioAndTicker(true);
  }

  async function loadLevel(
    levelId: string,
    opts?: { keepTitleBackdrop?: boolean; token?: number; forStory?: boolean },
  ): Promise<boolean> {
    if (isSwUpdatePending() && !isPreviewMode && !opts?.keepTitleBackdrop && !opts?.forStory) {
      save.flushLifetimeSave();
      const targetUrl = new URL(window.location.href);
      targetUrl.searchParams.set('level', levelId);
      window.location.assign(targetUrl.href);
      return false;
    }
    const myToken = opts?.token ?? ++loadSeq;
    activeLoadSeq = myToken;
    loading = true;
    const keepTitle = Boolean(opts?.keepTitleBackdrop && flowScreen === 'title');
    const forStory = Boolean(opts?.forStory);
    if (!forStory && !keepTitle && flowScreen !== 'title') {
      hud.showTransitionVeil();
    }
    try {
      const lvl = levels.find((l) => l.id === levelId) ?? levels.find((l) => l.id === 'l1')!;
      const nextSim = new GameSimulation(lvl, buildingsConfig, isPreviewMode || lvl.id === 'story' ? '' : playerHat);
      const nextAi = new AIManager(nextSim);
      const hudAssets = Promise.all([
        hud.preloadTutorialAssetsForLevel(lvl.id),
        hud.preloadGameplayHudAssets(lvl.id),
      ]);
      void hudAssets.catch(() => {});
      const prepared = await renderer.prepareSimulation(nextSim);
      if (myToken !== loadSeq || !prepared) {
        return false;
      }
      await hudAssets;
      if (myToken !== loadSeq) {
        return false;
      }
      if (!renderer.commitSimulation(nextSim, prepared)) {
        return false;
      }
      if (!forStory) {
        clearStoryTimer();
        storyPhase = 'none';
        input.setStoryDemoGate(false);
      }
      restartConfirmOpen = false;
      upgradeAllHoldScope = null;
      simAccum = 0;
      save.flushLifetimeSave();
      audio.resetLevelAudio();
      sim = nextSim;
      prevLevelStats = { ...nextSim.levelStats };
      lastStatsVersion = nextSim.statsVersion;
      ai = nextAi;
      if (forStory) {
        flowScreen = 'story';
      } else {
        flowScreen = keepTitle && flowScreen === 'title' ? 'title' : 'game';
      }
      paused = flowScreen === 'title' || forStory ? true : isPreviewMode;
      if (viewport.width !== lastRendererW || viewport.height !== lastRendererH) {
        lastRendererW = viewport.width;
        lastRendererH = viewport.height;
        renderer.resize(viewport.width, viewport.height);
      }
      syncUiScale();
      hud.attachSimulation(sim);
      input.setSimulation(sim);
      if (!isPreviewMode) {
        tutorial?.attach(sim);
        renderer.tutorialForcedRangeId = tutorial?.getForcedRangeTargetId() ?? null;
      } else {
        renderer.tutorialForcedRangeId = null;
      }
      hud.setPaused(false);
      hud.setSpeed(speed);
      renderer.update(0.016, input.getPreviewState());
      hud.updateFrame(sim.getSnapshot());
      if (!isPreviewMode && flowScreen !== 'title') {
        audio.startMusic(musicTrackForLevel(lvl));
        if (!forStory) {
          requestAnimationFrame(() => {
            if (myToken !== loadSeq || flowScreen !== 'game' || sim?.level.id !== lvl.id) return;
            requestAnimationFrame(() => {
              if (myToken !== loadSeq || flowScreen !== 'game' || sim?.level.id !== lvl.id) return;
              window.setTimeout(() => {
                if (myToken === loadSeq && !loading && flowScreen === 'game' && sim?.level.id === lvl.id) {
                  prefetchNextLevel(lvl.id, false);
                }
              }, 250);
            });
          });
        }
      }
      hud.hideTransitionVeil();
      syncAudioAndTicker(true);
      return true;
    } finally {
      if (activeLoadSeq === myToken) {
        loading = false;
        hud.hideTransitionVeil();
      }
    }
  }

  let lastWorldScaleStr = '';
  let lastUiScaleStr = '';
  let lastRendererW = 0;
  let lastRendererH = 0;

  function syncUiScale(): void {
    const worldScaleStr = renderer.worldScale.toFixed(4);
    const uiScale = Math.max(0.78, Math.min(2.0, renderer.worldScale * 0.92));
    const uiScaleStr = uiScale.toFixed(4);
    if (worldScaleStr !== lastWorldScaleStr) {
      lastWorldScaleStr = worldScaleStr;
      document.documentElement.style.setProperty('--world-scale', worldScaleStr);
    }
    if (uiScaleStr !== lastUiScaleStr) {
      lastUiScaleStr = uiScaleStr;
      document.documentElement.style.setProperty('--jg-ui-scale', uiScaleStr);
    }
  }

  const onViewportChange = ({ geometryChanged, dprChanged }: { geometryChanged: boolean; dprChanged: boolean }) => {
    if (!geometryChanged && !dprChanged) return;
    if (dprChanged) {
      applyQuality(save.state.quality ?? 'high');
    } else {
      pixiRenderer.resize(viewport.width, viewport.height);
    }
    lastRendererW = viewport.width;
    lastRendererH = viewport.height;
    renderer.resize(viewport.width, viewport.height);
    renderer.invalidateCanvasRect();
    syncUiScale();
    if (sim) {
      hud.updateFrame(sim.getSnapshot());
      if (!isPreviewMode) {
        tutorial?.update();
        renderer.tutorialForcedRangeId = tutorial?.getForcedRangeTargetId() ?? null;
      }
    }
    if (!ticker.started) renderStage();
  };
  viewport.onChange(onViewportChange);

  const initialParam = urlParams.get('level');
  const bootLevel =
    initialParam && levels.some((l) => l.id === initialParam)
      ? save.isSandboxActive() || save.isUnlocked(initialParam)
        ? initialParam
        : save.firstUncompleted()
      : 'l1';

  if (!hasDeepLink) {
    flowScreen = 'title';
    const lvl = levels.find((l) => l.id === bootLevel) ?? levels.find((l) => l.id === 'l1')!;
    sim = new GameSimulation(lvl, buildingsConfig, playerHat);
    prevLevelStats = { ...sim.levelStats };
    ai = new AIManager(sim);
    paused = true;
    hud.attachSimulation(sim);
    input.setSimulation(sim);
    lastRendererW = viewport.width;
    lastRendererH = viewport.height;
    renderer.resize(viewport.width, viewport.height);
    syncUiScale();
    hud.showTitle(true);
  } else {
    flowScreen = 'game';
    const corePromise = assets.preloadCore((done, total) => {
      const pct = total > 0 ? 25 + Math.round((done / total) * 60) : 50;
      setBootProgress(pct);
    });
    const levelPromise = loadLevel(bootLevel);
    await Promise.all([fontsPromise, corePromise, levelPromise]);
    setBootProgress(95);
  }

  // Optional live FPS / JS frame-time telemetry (?fps=1 or window.__jellygo.getPerfStats())
  const PERF_WINDOW = 120;
  const frameDeltas: number[] = [];
  const jsTimes: number[] = [];
  applyFpsPill();

  function getPerfStats() {
    const fSorted = [...frameDeltas].sort((a, b) => a - b);
    const jSorted = [...jsTimes].sort((a, b) => a - b);
    const avgFrameMs =
      frameDeltas.length > 0 ? frameDeltas.reduce((a, b) => a + b, 0) / frameDeltas.length : 16.67;
    const p95FrameMs =
      fSorted.length > 0 ? fSorted[Math.min(fSorted.length - 1, Math.floor(fSorted.length * 0.95))] : avgFrameMs;
    const avgJsMs = jsTimes.length > 0 ? jsTimes.reduce((a, b) => a + b, 0) / jsTimes.length : 0;
    const p95JsMs =
      jSorted.length > 0 ? jSorted[Math.min(jSorted.length - 1, Math.floor(jSorted.length * 0.95))] : avgJsMs;
    const maxJsMs = jSorted.length > 0 ? jSorted[jSorted.length - 1] : 0;

    return {
      samples: frameDeltas.length,
      avgFps: Number((1000 / Math.max(0.1, avgFrameMs)).toFixed(1)),
      p05Fps: Number((1000 / Math.max(0.1, p95FrameMs)).toFixed(1)),
      tickerFps: Number(ticker.FPS.toFixed(1)),
      avgFrameMs: Number(avgFrameMs.toFixed(2)),
      p95FrameMs: Number(p95FrameMs.toFixed(2)),
      avgJsMs: Number(avgJsMs.toFixed(2)),
      p95JsMs: Number(p95JsMs.toFixed(2)),
      maxJsMs: Number(maxJsMs.toFixed(2)),
      buildings: sim?.buildings.length ?? 0,
      units: sim?.units.length ?? 0,
      missiles: sim?.missiles.length ?? 0,
      dpr: pixiRenderer.resolution,
      glRenderer: cachedGlRenderer,
    };
  }

  ticker.add(
    (t) => {
      const tStart = performance.now();
      const frameDtMs = tStart - lastRafNow;
      lastRafNow = tStart;

      const rawDt = Math.min(t.deltaMS / 1000, 0.05);
      const gameplayActive = !paused && !portraitGuardPaused && !loading && hud.getModalOpen() !== 'levels';
      if (gameplayActive && sim.status === 'playing') {
        simAccum = Math.min(simAccum + rawDt * speed, FIXED_DT * MAX_SIM_STEPS);
        while (simAccum >= FIXED_DT) {
          sim.update(FIXED_DT);
          if (upgradeAllHoldScope && hud.getModalOpen() === 'none' && !input.getTutorialLock().active) {
            sim.upgradeAllOfType(upgradeAllHoldScope, 'blue');
          } else if (upgradeAllHoldScope) {
            upgradeAllHoldScope = null;
          }
          ai.update(FIXED_DT);
          simAccum -= FIXED_DT;
        }
        input.pruneStaleSelection(sim.events);
      } else {
        simAccum = 0;
        if (upgradeAllHoldScope) upgradeAllHoldScope = null;
      }
      if (gameplayActive) {
        processAchievements();
        processLevelEnd();
        if (sim.events.length > 0) {
          tutorial?.observeEvents(sim.events);
          for (const ev of sim.events) {
            audio.handleSimEvent(ev);
          }
          renderer.processEvents(sim.events);
          sim.events.length = 0;
        }
      }
      checkStoryPhase();
      tutorial?.update();
      renderer.tutorialForcedRangeId = tutorial?.getForcedRangeTargetId() ?? null;
      const duckAudio = flowScreen === 'game' && (paused || portraitGuardPaused || restartConfirmOpen);
      audio.setMusicPaused(duckAudio);
      audio.update(sim, duckAudio || paused || portraitGuardPaused || restartConfirmOpen);
      const preview = input.getPreviewState();
      renderer.update(rawDt, preview);
      hud.updateFrame(sim.getSnapshot());

      const jsElapsedMs = performance.now() - tStart;
      if (frameDtMs > 0 && frameDtMs < 1000) {
        frameDeltas.push(frameDtMs);
        if (frameDeltas.length > PERF_WINDOW) frameDeltas.shift();
      }
      jsTimes.push(jsElapsedMs);
      if (jsTimes.length > PERF_WINDOW) jsTimes.shift();

      if (fpsEl) {
        fpsUiAccum += frameDtMs;
        if (fpsUiAccum >= 250) {
          fpsUiAccum = 0;
          const st = getPerfStats();
          fpsEl.textContent = `${st.avgFps} FPS · ${st.avgJsMs}ms JS`;
        }
      }
    },
    undefined,
    UPDATE_PRIORITY.NORMAL,
  );
  ticker.add(renderStage, undefined, UPDATE_PRIORITY.LOW);

  // Clean debug/automation handle for headless browser tests
  const debugApi: Record<string, unknown> = {
    loadLevel,
    setPlayerHat,
    getSave: () => save,
    getSim: () => sim,
    getAudio: () => audio.getDebugState(),
    getInput: () => input,
    getTutorial: () => tutorial,
    getFlowState: () => ({
      screen: flowScreen,
      storyPhase,
      storySeen: save.state.storySeen,
      elapsed: sim?.elapsedTime ?? 0,
      storyDemo: sim?.storyDemo ?? false,
    }),
    getRenderer: () => renderer,
    getViewport: () => ({
      width: viewport.width,
      height: viewport.height,
      physicalDpr: viewport.physicalDpr,
      zoomScale: viewport.zoomScale,
    }),
    getPerfStats,
    resetPerfStats: () => {
      frameDeltas.length = 0;
      jsTimes.length = 0;
      lastRafNow = performance.now();
    },
    stepSim: (seconds: number) => {
      simAccum = 0;
      const dt = 1 / 60;
      const n = Math.round(seconds / dt);
      let renderAccum = 0;
      for (let i = 0; i < n; i++) {
        sim.update(dt);
        if (upgradeAllHoldScope && sim.status === 'playing' && hud.getModalOpen() === 'none' && !input.getTutorialLock().active) {
          sim.upgradeAllOfType(upgradeAllHoldScope, 'blue');
        } else if (upgradeAllHoldScope) {
          upgradeAllHoldScope = null;
        }
        ai.update(dt);
        input.pruneStaleSelection(sim.events);
        processAchievements(true);
        processLevelEnd();
        if (sim.events.length > 0) {
          tutorial?.observeEvents(sim.events);
          renderer.processEvents(sim.events);
          sim.events.length = 0;
        }
        tutorial?.update();
        renderer.tutorialForcedRangeId = tutorial?.getForcedRangeTargetId() ?? null;
        checkStoryPhase();
        renderAccum += dt;
        if (renderAccum >= dt * 4 || i === n - 1) {
          renderer.update(renderAccum, input.getPreviewState());
          renderAccum = 0;
        }
      }
      hud.updateFrame(sim.getSnapshot());
      if (!ticker.started) renderStage();
    },
  };
  if (dev.enabled) {
    debugApi.getDevState = () => dev.getState();
    debugApi.setDevFlag = (flag: string, value: boolean) => dev.setFlag(flag as DevFlag, Boolean(value));
  }
  (window as unknown as Record<string, unknown>).__jellygo = debugApi;

  syncAudioAndTicker(true);

  if (!hasDeepLink) {
    if (consumePendingTitlePlay()) {
      titlePlay();
    }
  } else {
    // Paint at least two frames behind #jg-boot-loading so deep-link reveal is atomic.
    await nextAnimationFrame();
    await nextAnimationFrame();
    setBootProgress(100);
    bootEl?.remove();
  }

  // Warm the remaining assets & SW cache strictly after initial screen is visible,
  // streaming core (~410 KB) first so UI/SFX read from CacheStorage without duplication,
  // then cohort-prioritizing story (~870 KB) vs tail (~5.2 MB).
  void (async () => {
    const waitForIdleLoad = async (quietMs = 0): Promise<void> => {
      let calmSince = 0;
      while (true) {
        if (loading) {
          calmSince = 0;
        } else {
          if (calmSince === 0) calmSince = performance.now();
          if (performance.now() - calmSince >= quietMs) return;
        }
        await new Promise<void>((r) => window.setTimeout(r, 50));
      }
    };
    try {
      await waitForIdleLoad(50);
      if (!hasDeepLink && flowScreen === 'title') {
        await warmServiceWorkerShell('boot');
      }
      const corePromise = assets.preloadCore();
      const titlePrewarmPromise = (async () => {
        await corePromise;
        const prewarmToken = loadSeq;
        if (!hasDeepLink && flowScreen === 'title' && !loading && sim?.level.id === bootLevel) {
          const prepared = await renderer.prepareSimulation(sim, { warmup: true });
          if (prepared && prewarmToken === loadSeq && flowScreen === 'title' && !loading && sim?.level.id === bootLevel) {
            if (renderer.commitSimulation(sim, prepared)) {
              renderer.resize(viewport.width, viewport.height);
              renderer.update(0.016, input.getPreviewState());
              syncAudioAndTicker(true);
            }
          }
        }
      })();

      if (hasDeepLink || flowScreen !== 'title') {
        await warmServiceWorkerShell('boot');
      }
      const coreRes = await warmServiceWorkerShell('bundle', 'core');
      let needsShellSweep = false;
      const coreFallback = !coreRes.ok
        ? warmServiceWorkerShell('shell', 'core').then((r) => {
            if (!r.ok) needsShellSweep = true;
          })
        : null;

      // Once core settles, UI shell + SFX + L1 tutorial hit CacheStorage directly
      // when SW succeeded, or stream in parallel on fallback / blocked SW.
      const uiShellPromise = hud.preloadUiShell(false).catch(() => {});
      audio.startBackgroundPrefetch();
      if (!hasDeepLink && flowScreen === 'title') {
        void hud.preloadTutorialAssetsForLevel(bootLevel).catch(() => {});
      }

      const warmTierWithFallback = async (tier: 'story' | 'tail'): Promise<void> => {
        await waitForIdleLoad(50);
        const r = await warmServiceWorkerShell('bundle', tier);
        if (!r.ok) {
          const fb = await warmServiceWorkerShell('shell', tier);
          if (!fb.ok) needsShellSweep = true;
        }
      };

      if (!save.state.storySeen) {
        await warmTierWithFallback('story');
        if (!hasDeepLink && flowScreen === 'title' && !save.state.storySeen) {
          void hud.preloadTutorialAssetsForLevel('story').catch(() => {});
          audio.prefetchMusic('story');
        }
        await warmTierWithFallback('tail');
      } else {
        await warmTierWithFallback('tail');
        if (!hasDeepLink && flowScreen === 'title') {
          const marker = save.markerLevel();
          const markerLvl = levels.find((l) => l.id === marker);
          if (markerLvl?.backgroundId != null) assets.prefetchBackground(markerLvl.backgroundId, pixiRenderer);
          void hud.preloadTutorialAssetsForLevel(marker).catch(() => {});
          void hud.preloadLevelPreview(marker).catch(() => {});
          if (markerLvl) audio.prefetchMusic(musicTrackForLevel(markerLvl));
        }
        await warmTierWithFallback('story');
      }

      if (coreFallback) await coreFallback;
      if (needsShellSweep) {
        await warmServiceWorkerShell('shell');
      }

      await Promise.allSettled([titlePrewarmPromise, uiShellPromise]);
      await waitForIdleLoad(100);
      await hud.preloadSecondaryAssets({
        skipStory: save.state.storySeen,
        skipEnding: !save.completed('l60'),
      });
    } catch {
      // Non-fatal background prewarm
    }
  })();
}
