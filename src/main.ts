import { Application } from 'pixi.js';
import buildingsRaw from './data/buildings.json';
import levelsRaw from './data/levels.json';
import { AIManager } from './game/ai';
import { SoundManager } from './game/audio';
import { achievementById, evaluateUnlocks } from './game/achievements';
import { SaveStore, sanitizeQuality } from './game/save';
import { GameSimulation } from './game/simulation';
import type { BuildingEntity, BuildingsConfigMap, LevelData, LevelStats, QualityLevel, WeaponType } from './game/types';
import { AssetRegistry } from './render/textures';
import { WorldRenderer } from './render/worldRenderer';
import { HudController } from './ui/hud';
import { InputController } from './ui/inputController';
import { TutorialController } from './ui/tutorialController';
import { ViewportNormalizer } from './ui/viewport';
import './ui/styles.css';

const buildingsConfig = buildingsRaw as BuildingsConfigMap;
const levels = levelsRaw as LevelData[];

let bootFailed = false;

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  void navigator.serviceWorker.register('./sw.js').catch(() => {});
}

async function warmServiceWorkerShell(mode: 'boot' | 'shell' | 'bundle'): Promise<{ ok: boolean }> {
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return { ok: false };
  try {
    const reg = await navigator.serviceWorker.ready;
    const worker = navigator.serviceWorker.controller ?? reg.active;
    if (!worker) return { ok: false };
    const msgType = mode === 'boot' ? 'WARM_BOOT' : mode === 'bundle' ? 'WARM_BUNDLE' : 'WARM_SHELL';
    return await new Promise<{ ok: boolean }>((resolve) => {
      const channel = new MessageChannel();
      const timeout = window.setTimeout(() => resolve({ ok: false }), mode === 'boot' ? 4000 : 600000);
      channel.port1.onmessage = (event) => {
        window.clearTimeout(timeout);
        const data = (event.data ?? {}) as { ok?: boolean };
        resolve({ ok: data.ok === true });
      };
      worker.postMessage({ type: msgType }, [channel.port2]);
    });
  } catch {
    // Non-fatal SW background warmup failure
    return { ok: false };
  }
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

async function boot(): Promise<void> {
  const mount = document.getElementById('app');
  if (!mount) throw new Error('#app mount missing');

  const viewport = new ViewportNormalizer(mount);

  const bootEl = document.getElementById('jg-boot-loading');
  const bootFill = document.getElementById('jg-boot-bar-fill');
  const bootPct = document.getElementById('jg-boot-pct');
  const setBootProgress = (pct: number) => {
    if (bootFailed) return;
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    if (bootFill) bootFill.style.width = `${clamped}%`;
    if (bootPct) bootPct.textContent = `${clamped}%`;
  };
  setBootProgress(10);

  const fontSpecs = [
    ['700 22px "JellyCalibriBold"', 'JellyCalibriBold', './assets/fonts/JellyCalibriBold.woff2', '700'],
    ['400 11px "JellyCalibriReg"', 'JellyCalibriReg', './assets/fonts/JellyCalibriReg.woff2', '400'],
    ['400 24px "KomikaDisplay"', 'KomikaDisplay', './assets/fonts/KomikaDisplay.woff2', '400'],
    ['400 18px "KomikaDisplayTutorial"', 'KomikaDisplayTutorial', './assets/fonts/KomikaDisplay.woff2', '400'],
  ] as const;
  const loadFont = async ([spec, family, url, weight]: (typeof fontSpecs)[number]): Promise<void> => {
    try {
      await document.fonts.load(spec);
    } catch {
      const face = new FontFace(family, `url("${url}")`, { weight, style: 'normal' });
      await face.load();
      document.fonts.add(face);
      await document.fonts.load(spec);
    }
  };
  const fontsPromise = Promise.race([
    Promise.allSettled(fontSpecs.map(loadFont)),
    new Promise<void>((resolve) => window.setTimeout(resolve, 2000)),
  ]);

  const app = new Application();
  await app.init({
    width: viewport.width,
    height: viewport.height,
    backgroundColor: 0x060b1a,
    antialias: true,
    preference: 'webgl',
    resolution: Math.min(viewport.physicalDpr, 2),
    autoDensity: true,
  });
  mount.appendChild(app.canvas);
  viewport.installIosZoomGuards(app.canvas);
  setBootProgress(25);

  const assets = new AssetRegistry();

  const renderer = new WorldRenderer(assets);
  renderer.setCanvasElement(app.canvas);
  app.stage.addChild(renderer.stageRoot);

  const save = new SaveStore();
  const audio = new SoundManager({
    sfxEnabled: save.state.sfx,
    musicEnabled: save.state.music,
    autoPrefetch: false,
    onSfxChange: (on) => save.setAudioPrefs({ sfx: on }),
    onMusicChange: (on) => save.setAudioPrefs({ music: on }),
  });

  let sim!: GameSimulation;
  let ai!: AIManager;
  let paused = false;
  let loading = false;
  let restartConfirmOpen = false;
  let speed = 1;
  let playerHat = save.state.hat;
  let recordedSim: GameSimulation | null = null;
  let prevLevelStats: LevelStats | null = null;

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

  const urlParams = new URLSearchParams(window.location.search);
  const isPreviewMode = urlParams.get('preview') === '1';
  if (isPreviewMode) {
    mount.classList.add('jg-preview-mode');
  }

  function processAchievements(): void {
    if (isPreviewMode || !sim || sim.level.id === 'story') return;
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

  function processLevelEnd(): void {
    if (isPreviewMode || !sim || sim.level.id === 'story' || sim.status === 'playing' || recordedSim === sim) return;
    recordedSim = sim;
    const snap = sim.getSnapshot();
    if (sim.status === 'victory') {
      save.recordVictory(sim.level.id, snap.score, snap.stars, snap.elapsedTime, snap.factionTotals.blue);
      collectUnlocks(sim.level.id);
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
  const unlockAudioFromGesture = (): void => {
    audio.unlock();
    if (flowScreen === 'title') audio.startMusic('menu');
  };
  window.addEventListener('pointerdown', unlockAudioFromGesture, { capture: true, passive: true });
  window.addEventListener('keydown', unlockAudioFromGesture, { capture: true, passive: true });

  const input = new InputController(app.canvas, renderer, {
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
    onEscapeModal: () => hud?.closeTopModal() ?? false,
    onStoryAdvance: () => advanceStory(),
  });

  hud = new HudController(mount, levels, renderer, input, viewport, {
    onSelectLevel: (lid) => void loadLevel(lid),
    onSelectHat: (hat) => setPlayerHat(hat),
    onRestart: () => void loadLevel(sim.level.id),
    onRestartConfirmOpen: () => {
      restartConfirmOpen = true;
      paused = true;
      hud.setPaused(true);
      audio.play('restart_message', 0.6);
    },
    onRestartConfirmClosed: () => {
      restartConfirmOpen = false;
      paused = false;
      hud.setPaused(false);
    },
    onRestartConfirmed: () => {
      restartConfirmOpen = false;
      void loadLevel(sim.level.id);
    },
    onTogglePause: () => togglePause(),
    onToggleSpeed: () => toggleSpeed(),
    onToggleSfx: () => {
      audio.unlock();
      if (flowScreen === 'title') audio.startMusic('menu');
      audio.setSfxEnabled(!audio.sfxEnabled);
      hud.setAudioFlags(audio.sfxEnabled, audio.musicEnabled);
    },
    onToggleMusic: () => {
      audio.unlock();
      audio.setMusicEnabled(!audio.musicEnabled);
      if (flowScreen === 'title') audio.startMusic('menu');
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
  });

  tutorial = new TutorialController(hud, input, {
    onGoodSound: () => audio.play('good', 0.7),
  });
  renderer.tutorialGlowUpgradeCheck = (b) => tutorial?.shouldGlowUpgradeButton(b) ?? false;

  hud.attachSave(save);
  hud.setAudioFlags(audio.sfxEnabled, audio.musicEnabled);
  hud.setCurrentHat(playerHat);

  function applyQuality(q: QualityLevel): void {
    const level = sanitizeQuality(q);
    const dpr = viewport.physicalDpr;
    const cap = level === 'low' ? 1 : level === 'med' ? Math.min(dpr, 1.5) : Math.min(dpr, 2);
    app.renderer.resolution = cap;
    app.renderer.resize(viewport.width, viewport.height);
    renderer.setQuality(level);
  }

  applyQuality(save.state.quality ?? 'high');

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
  }

  function handleUpgradeAllDown(scope: 'barracks' | 'fort' | 'lab'): void {
    if (
      paused ||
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
    if (paused) upgradeAllHoldScope = null;
    hud.setPaused(paused);
  }

  function toggleSpeed(): void {
    speed = speed === 1 ? 2 : 1;
    hud.setSpeed(speed);
  }

  function handleSkipLevel(): void {
    if (loading) return;
    const levelId = sim.level.id;
    processAchievements();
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
    const settled = hud.showStoryCard('after');
    clearStoryTimer();
    afterStorySettled(settled, () => {
      storyTimer = window.setTimeout(() => {
        storyTimer = null;
        if (flowScreen === 'story' && storyPhase === 'after') finishStoryToLevels();
      }, STORY_CARD_MS);
    });
  }

  function showBootLoadFailed(): void {
    if (!bootEl) return;
    const bootTitle = bootEl.querySelector('.jg-boot-title');
    if (bootTitle) bootTitle.textContent = 'Failed to load Jelly Go!';
    if (bootPct) bootPct.textContent = 'Load failed — please reload';
    bootEl.classList.add('jg-boot-failed-banner');
    bootEl.style.pointerEvents = 'none';
    document.body.appendChild(bootEl);
  }

  function hideBootLoadFailed(): void {
    bootEl?.remove();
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
  }

  function returnToTitle(): void {
    save.flushLifetimeSave();
    ++loadSeq;
    loading = false;
    titlePlayStarting = false;
    restartConfirmOpen = false;
    upgradeAllHoldScope = null;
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
  }

  async function loadLevel(
    levelId: string,
    opts?: { keepTitleBackdrop?: boolean; token?: number; forStory?: boolean },
  ): Promise<boolean> {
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
      save.flushLifetimeSave();
      audio.resetLevelAudio();
      sim = nextSim;
      prevLevelStats = { ...nextSim.levelStats };
      ai = nextAi;
      if (forStory) {
        flowScreen = 'story';
      } else {
        flowScreen = keepTitle && flowScreen === 'title' ? 'title' : 'game';
      }
      paused = flowScreen === 'title' || forStory ? true : isPreviewMode;
      renderer.resize(viewport.width, viewport.height);
      syncUiScale();
      input.setSimulation(sim);
      hud.attachSimulation(sim);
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
        audio.startMusic(lvl.id === 'story' ? 'story' : ((((lvl.index - 1) % 3) + 3) % 3 + 1) as 1 | 2 | 3);
      }
      hud.hideTransitionVeil();
      return true;
    } finally {
      if (activeLoadSeq === myToken) {
        loading = false;
        hud.hideTransitionVeil();
      }
    }
  }

  function syncUiScale(): void {
    const uiScale = Math.max(0.78, Math.min(2.0, renderer.worldScale * 0.92));
    document.documentElement.style.setProperty('--world-scale', renderer.worldScale.toFixed(4));
    document.documentElement.style.setProperty('--jg-ui-scale', uiScale.toFixed(4));
  }

  const onViewportChange = ({ geometryChanged, dprChanged }: { geometryChanged: boolean; dprChanged: boolean }) => {
    if (!geometryChanged && !dprChanged) return;
    if (dprChanged) {
      applyQuality(save.state.quality ?? 'high');
    } else {
      app.renderer.resize(viewport.width, viewport.height);
    }
    renderer.resize(viewport.width, viewport.height);
    syncUiScale();
    if (sim) {
      hud.updateFrame(sim.getSnapshot());
      if (!isPreviewMode) {
        tutorial?.update();
        renderer.tutorialForcedRangeId = tutorial?.getForcedRangeTargetId() ?? null;
      }
    }
  };
  viewport.onChange(onViewportChange);

  const initialParam = urlParams.get('level');
  const bootLevel =
    initialParam && levels.some((l) => l.id === initialParam)
      ? save.isSandboxActive() || save.isUnlocked(initialParam)
        ? initialParam
        : save.firstUncompleted()
      : 'l1';
  const hasDeepLink = isPreviewMode || Boolean(initialParam && levels.some((l) => l.id === initialParam));

  if (!hasDeepLink) {
    flowScreen = 'title';
    const lvl = levels.find((l) => l.id === bootLevel) ?? levels.find((l) => l.id === 'l1')!;
    sim = new GameSimulation(lvl, buildingsConfig, playerHat);
    prevLevelStats = { ...sim.levelStats };
    ai = new AIManager(sim);
    paused = true;
    input.setSimulation(sim);
    hud.attachSimulation(sim);
    renderer.resize(viewport.width, viewport.height);
    syncUiScale();

    await Promise.all([fontsPromise, hud.preloadTitleAssets()]);
    setBootProgress(90);
    hud.showTitle();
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
  let lastRafNow = performance.now();
  let fpsEl: HTMLDivElement | null = null;
  if (urlParams.get('fps') === '1') {
    fpsEl = document.createElement('div');
    fpsEl.className = 'jg-fps-pill';
    fpsEl.textContent = '-- FPS';
    mount.appendChild(fpsEl);
  }

  function getPerfStats() {
    const gl =
      (app.canvas.getContext('webgl2') as WebGL2RenderingContext | null) ??
      (app.canvas.getContext('webgl') as WebGLRenderingContext | null);
    let glRenderer = 'unknown';
    if (gl) {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      glRenderer = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    }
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
      tickerFps: Number(app.ticker.FPS.toFixed(1)),
      avgFrameMs: Number(avgFrameMs.toFixed(2)),
      p95FrameMs: Number(p95FrameMs.toFixed(2)),
      avgJsMs: Number(avgJsMs.toFixed(2)),
      p95JsMs: Number(p95JsMs.toFixed(2)),
      maxJsMs: Number(maxJsMs.toFixed(2)),
      buildings: sim?.buildings.length ?? 0,
      units: sim?.units.length ?? 0,
      missiles: sim?.missiles.length ?? 0,
      dpr: app.renderer.resolution,
      glRenderer,
    };
  }

  let fpsUiAccum = 0;
  app.ticker.add((ticker) => {
    const tStart = performance.now();
    const frameDtMs = tStart - lastRafNow;
    lastRafNow = tStart;

    const rawDt = Math.min(ticker.deltaMS / 1000, 0.05);
    if (!paused && !loading && sim.status === 'playing' && hud.getModalOpen() !== 'levels') {
      const steps = speed;
      for (let s = 0; s < steps; s++) {
        sim.update(rawDt);
        if (upgradeAllHoldScope && hud.getModalOpen() === 'none' && !input.getTutorialLock().active) {
          sim.upgradeAllOfType(upgradeAllHoldScope, 'blue');
        } else if (upgradeAllHoldScope) {
          upgradeAllHoldScope = null;
        }
        ai.update(rawDt);
      }
      input.pruneStaleSelection(sim.events);
    } else if (upgradeAllHoldScope) {
      upgradeAllHoldScope = null;
    }
    if (!paused && !loading && hud.getModalOpen() !== 'levels') {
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
    audio.setMusicPaused(paused || restartConfirmOpen);
    audio.update(sim, paused || restartConfirmOpen);
    renderer.update(rawDt, input.getPreviewState());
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
  });

  // Clean debug/automation handle for headless browser tests
  (window as unknown as Record<string, unknown>).__jellygo = {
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
        processAchievements();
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
    },
  };

  // Paint at least two frames behind #jg-boot-loading so initial reveal is atomic.
  await nextAnimationFrame();
  await nextAnimationFrame();
  setBootProgress(100);
  bootEl?.remove();

  // Warm the remaining assets & SW cache strictly after initial screen is visible.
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
        await new Promise<void>((r) => window.setTimeout(r, 80));
      }
    };
    try {
      await assets.preloadCore();
      const prewarmToken = loadSeq;
      if (!hasDeepLink && flowScreen === 'title' && !loading && sim?.level.id === bootLevel) {
        const prepared = await renderer.prepareSimulation(sim, { warmup: true });
        if (prepared && prewarmToken === loadSeq && flowScreen === 'title' && !loading && sim?.level.id === bootLevel) {
          if (renderer.commitSimulation(sim, prepared)) {
            renderer.resize(viewport.width, viewport.height);
            renderer.update(0.016, input.getPreviewState());
          }
        }
        if (prewarmToken === loadSeq && flowScreen === 'title') {
          await hud.preloadTutorialAssetsForLevel(bootLevel);
        }
      }
      await waitForIdleLoad(200);
      await warmServiceWorkerShell('boot');
      await waitForIdleLoad(1200);
      const bundle = await warmServiceWorkerShell('bundle');
      if (!bundle.ok) {
        // Older browser without DecompressionStream or a failed bundle: fall
        // back to the per-file warm to keep the package offline-complete.
        await warmServiceWorkerShell('shell');
      }
      await waitForIdleLoad(200);
      await hud.preloadUiShell();
      await waitForIdleLoad(200);
      audio.startBackgroundPrefetch();
      await waitForIdleLoad(200);
      await hud.preloadSecondaryAssets();
    } catch {
      // Non-fatal background prewarm
    }
  })();
}

void boot().catch((err) => {
  bootFailed = true;
  console.error('Jelly Go boot failed', err);
  const title = document.querySelector('#jg-boot-loading .jg-boot-title');
  if (title) title.textContent = 'Failed to load Jelly Go!';
  const pct = document.getElementById('jg-boot-pct');
  if (pct) pct.textContent = 'Load failed — please reload';
});
