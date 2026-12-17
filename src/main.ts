import { DevModeController } from './dev/devMode';
import { SoundManager } from './game/audio';
import { SaveStore } from './game/save';
import { ensureElementImagesReady, preloadImages } from './ui/assetPreloader';
import {
  PORTRAIT_GUARD_MARKUP,
  TITLE_AND_CREDITS_MARKUP,
  TITLE_SHELL_ASSETS,
  hydrateDeferredContainerImages,
} from './ui/titleShellMarkup';
import { ViewportNormalizer } from './ui/viewport';
import './ui/styles.css';

const LEVEL_PARAM_RE = /^(?:story|b1|l(?:[1-9]|[1-6]\d|7[0-6]))$/;

let bootFailed = false;
let swRegisterFailed = false;
let swReadyTimedOut = false;
let swUpdatePending = false;

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) swUpdatePending = true;
  });
  void navigator.serviceWorker.register('./sw.js').catch(() => {
    swRegisterFailed = true;
  });
}

async function waitForSwController(timeoutMs = 500): Promise<void> {
  if (navigator.serviceWorker.controller) return;
  await new Promise<void>((resolve) => {
    const done = () => {
      navigator.serviceWorker.removeEventListener('controllerchange', done);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(done, timeoutMs);
    navigator.serviceWorker.addEventListener('controllerchange', done);
  });
}

async function warmServiceWorkerShell(
  mode: 'boot' | 'shell' | 'bundle',
  tier?: 'core' | 'story' | 'tail',
): Promise<{ ok: boolean }> {
  if (swRegisterFailed || swReadyTimedOut || !('serviceWorker' in navigator) || !import.meta.env.PROD) {
    return { ok: false };
  }
  try {
    const reg = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 3000)),
    ]);
    if (!reg) {
      swReadyTimedOut = true;
      return { ok: false };
    }
    const worker = navigator.serviceWorker.controller ?? reg.active;
    if (!worker) return { ok: false };
    const msgType = mode === 'boot' ? 'WARM_BOOT' : mode === 'bundle' ? 'WARM_BUNDLE' : 'WARM_SHELL';
    const timeoutMs =
      mode === 'boot'
        ? 15000
        : mode === 'bundle' && tier === 'core'
          ? 30000
          : mode === 'bundle' && tier === 'story'
            ? 60000
            : 600000;
    const result = await new Promise<{ ok: boolean }>((resolve) => {
      const channel = new MessageChannel();
      const timeout = window.setTimeout(() => resolve({ ok: false }), timeoutMs);
      channel.port1.onmessage = (event) => {
        window.clearTimeout(timeout);
        const data = (event.data ?? {}) as { ok?: boolean };
        resolve({ ok: data.ok === true });
      };
      worker.postMessage(tier ? { type: msgType, tier } : { type: msgType }, [channel.port2]);
    });
    if (result.ok && !navigator.serviceWorker.controller) {
      await waitForSwController(500);
    }
    return result;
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
  const showBootLoadFailed = () => {
    if (!bootEl) return;
    const bootTitle = bootEl.querySelector('.jg-boot-title');
    if (bootTitle) bootTitle.textContent = 'Failed to load Jelly Go!';
    if (bootPct) bootPct.textContent = 'Load failed — please reload';
    bootEl.classList.add('jg-boot-failed-banner');
    bootEl.style.pointerEvents = 'none';
    document.body.appendChild(bootEl);
  };
  const hideBootLoadFailed = () => {
    bootEl?.remove();
  };
  setBootProgress(10);

  const fontSpecs = [
    ['700 22px "JellyCalibriBold"', 'JellyCalibriBold', './assets/fonts/JellyCalibriBold.woff2', '700'],
    ['400 11px "JellyCalibriReg"', 'JellyCalibriReg', './assets/fonts/JellyCalibriReg.woff2', '400'],
    ['400 24px "KomikaDisplay"', 'KomikaDisplay', './assets/fonts/KomikaDisplay.woff2', '400'],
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

  const urlParams = new URLSearchParams(window.location.search);
  const initialParam = urlParams.get('level');
  const isPreviewMode = urlParams.get('preview') === '1';
  if (isPreviewMode) {
    mount.classList.add('jg-preview-mode');
  }
  const hasDeepLink = isPreviewMode || Boolean(initialParam && LEVEL_PARAM_RE.test(initialParam));

  const dev = new DevModeController(window.location.search);
  const save = new SaveStore({ isUnlockAll: () => dev.unlockAll });
  const audio = new SoundManager({
    sfxEnabled: save.state.sfx,
    musicEnabled: save.state.music,
    autoPrefetch: false,
    onSfxChange: (on) => save.setAudioPrefs({ sfx: on }),
    onMusicChange: (on) => save.setAudioPrefs({ music: on }),
  });

  let isOnTitleCheck = () => !hasDeepLink;
  const detachUnlockListeners = (): void => {
    window.removeEventListener('pointerdown', unlockAudioFromGesture, { capture: true });
    window.removeEventListener('keydown', unlockAudioFromGesture, { capture: true });
  };
  const unlockAudioFromGesture = (): void => {
    if (isOnTitleCheck()) audio.startMusic('menu');
    void audio.unlock().then((running) => {
      if (running) detachUnlockListeners();
    });
  };
  window.addEventListener('pointerdown', unlockAudioFromGesture, { capture: true, passive: true });
  window.addEventListener('keydown', unlockAudioFromGesture, { capture: true, passive: true });

  if (hasDeepLink) {
    setBootProgress(20);
    const { startGameplayRuntime } = await import('./gameplayRuntime');
    await startGameplayRuntime({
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
      consumePendingTitlePlay: () => false,
      warmServiceWorkerShell,
      isSwUpdatePending: () => swUpdatePending,
      setIsOnTitle: (fn) => {
        isOnTitleCheck = fn;
      },
    });
    return;
  }

  // Light Title shell: render Title DOM + CSS before fetching PixiJS or gameplay runtime.
  const applyShellUiScale = () => {
    const worldScale = Math.min(viewport.width / 800, viewport.height / 600);
    const uiScale = Math.max(0.78, Math.min(2.0, worldScale * 0.92));
    document.documentElement.style.setProperty('--world-scale', worldScale.toFixed(4));
    document.documentElement.style.setProperty('--jg-ui-scale', uiScale.toFixed(4));
  };
  applyShellUiScale();

  const shellRoot = document.createElement('div');
  shellRoot.className = 'jg-hud title-active';
  shellRoot.innerHTML = `${TITLE_AND_CREDITS_MARKUP}${PORTRAIT_GUARD_MARKUP}`;
  mount.appendChild(shellRoot);

  const titleEl = shellRoot.querySelector('.jg-title-screen') as HTMLElement;
  const titlePlayBtn = shellRoot.querySelector('.jg-title-play') as HTMLButtonElement;
  const creditsBtn = shellRoot.querySelector('.jg-title-credits-btn') as HTMLElement;
  const creditsEl = shellRoot.querySelector('.jg-credits-panel') as HTMLElement;
  const creditsCloseBtn = shellRoot.querySelector('.jg-credits-close') as HTMLElement;
  const titleSfxBtn = shellRoot.querySelector('.jg-title-audio[data-k="sfx"]') as HTMLButtonElement;
  const titleMusicBtn = shellRoot.querySelector('.jg-title-audio[data-k="music"]') as HTMLButtonElement;
  const portraitGuardEl = shellRoot.querySelector('.jg-portrait-guard') as HTMLElement;
  const pgDismissBtn = shellRoot.querySelector('.jg-pg-dismiss') as HTMLElement;

  const syncShellAudioButtons = () => {
    titleSfxBtn.classList.toggle('off', !audio.sfxEnabled);
    titleSfxBtn.setAttribute('aria-pressed', String(audio.sfxEnabled));
    titleMusicBtn.classList.toggle('off', !audio.musicEnabled);
    titleMusicBtn.setAttribute('aria-pressed', String(audio.musicEnabled));
  };
  syncShellAudioButtons();

  const shellAbort = new AbortController();
  const signal = shellAbort.signal;
  const unsubShellViewport = viewport.onChange(applyShellUiScale);
  signal.addEventListener('abort', unsubShellViewport, { once: true });

  let pendingTitlePlay = false;
  let shellCreditsToken = 0;

  titlePlayBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      pendingTitlePlay = true;
      titlePlayBtn.classList.add('busy');
      titlePlayBtn.disabled = true;
      titlePlayBtn.setAttribute('aria-busy', 'true');
      void audio.unlock();
      if (audio.musicEnabled) audio.startMusic('menu');
    },
    { signal },
  );
  creditsBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      void audio.unlock();
      if (audio.musicEnabled) audio.startMusic('menu');
      hydrateDeferredContainerImages(creditsEl);
      const token = ++shellCreditsToken;
      void ensureElementImagesReady(creditsEl).then(() => {
        if (signal.aborted || token !== shellCreditsToken) return;
        creditsEl.classList.remove('hidden');
      });
    },
    { signal },
  );
  creditsCloseBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      shellCreditsToken++;
      creditsEl.classList.add('hidden');
    },
    { signal },
  );
  titleSfxBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      audio.setSfxEnabled(!audio.sfxEnabled);
      void audio.unlock();
      if (audio.musicEnabled) audio.startMusic('menu');
      syncShellAudioButtons();
    },
    { signal },
  );
  titleMusicBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      audio.setMusicEnabled(!audio.musicEnabled);
      if (audio.musicEnabled) audio.startMusic('menu');
      void audio.unlock();
      syncShellAudioButtons();
    },
    { signal },
  );
  pgDismissBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      portraitGuardEl.classList.add('dismissed');
    },
    { signal },
  );

  setBootProgress(45);
  await Promise.all([
    fontsPromise,
    preloadImages([...TITLE_SHELL_ASSETS], 5, { pin: true }),
    ensureElementImagesReady(titleEl),
  ]);
  setBootProgress(90);
  titleEl.classList.remove('hidden');

  // Paint at least two frames behind #jg-boot-loading so initial reveal is atomic.
  await nextAnimationFrame();
  await nextAnimationFrame();
  setBootProgress(100);
  bootEl?.remove();

  const { startGameplayRuntime } = await import('./gameplayRuntime');
  await startGameplayRuntime({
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
    adoptedRoot: shellRoot,
    shellAbort,
    consumePendingTitlePlay: () => {
      const queued = pendingTitlePlay;
      pendingTitlePlay = false;
      return queued;
    },
    warmServiceWorkerShell,
    isSwUpdatePending: () => swUpdatePending,
    setIsOnTitle: (fn) => {
      isOnTitleCheck = fn;
    },
  });
}

void boot().catch((err) => {
  bootFailed = true;
  console.error('Jelly Go boot failed', err);
  const title = document.querySelector('#jg-boot-loading .jg-boot-title');
  if (title) title.textContent = 'Failed to load Jelly Go!';
  const pct = document.getElementById('jg-boot-pct');
  if (pct) pct.textContent = 'Load failed — please reload';
});
