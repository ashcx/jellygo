export const TITLE_SHELL_ASSETS = [
  './assets/ui/menu_bg.webp',
  './assets/ui/btn_menu_start.svg',
  './assets/ui/btn_menu_credits.svg',
  './assets/ui/btn_audio_sound.svg',
  './assets/ui/btn_audio_music.svg',
] as const;

export const TITLE_AND_CREDITS_MARKUP = `
      <div class="jg-title-screen hidden">
        <div class="jg-title-frame">
          <img class="jg-title-bg" src="./assets/ui/menu_bg.webp" alt="JellyGo!" />
          <button class="jg-title-play jg-swf-btn" aria-label="Start">
            <img src="./assets/ui/btn_menu_start.svg" alt="Start" />
          </button>
          <button class="jg-title-credits-btn jg-swf-btn" aria-label="Credits">
            <img src="./assets/ui/btn_menu_credits.svg" alt="Credits" />
          </button>
          <div class="jg-title-audio-group">
            <button class="jg-title-audio jg-swf-btn" data-k="sfx" aria-label="Sound FX">
              <img src="./assets/ui/btn_audio_sound.svg" alt="Sound FX" />
            </button>
            <button class="jg-title-audio jg-swf-btn" data-k="music" aria-label="Music">
              <img src="./assets/ui/btn_audio_music.svg" alt="Music" />
            </button>
          </div>
        </div>
        <div class="jg-credits-panel hidden" role="dialog" aria-modal="true" aria-label="Credits">
          <div class="jg-flash-card jg-credits-frame">
            <img class="jg-panel-bg" data-src="./assets/ui/credits_panel.svg" alt="Credits" />
            <div class="jg-credits-body">
              <div class="jg-credits-dev">Ash</div>
              <div class="jg-credits-port-label">Ported over to PixiJS by Ash</div>
              <a class="jg-credits-link" href="https://github.com/ashcx" target="_blank" rel="noopener noreferrer">https://github.com/ashcx</a>
            </div>
            <button class="jg-swf-btn jg-credits-close" aria-label="Close credits">
              <img data-src="./assets/ui/btn_close.svg" alt="Close" />
            </button>
          </div>
        </div>
      </div>`;

export const PORTRAIT_GUARD_MARKUP = `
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
      </div>`;

export function hydrateDeferredContainerImages(container: ParentNode): void {
  const imgs = container.querySelectorAll<HTMLImageElement>('img[data-src]');
  for (const img of imgs) {
    const targetSrc = img.dataset.src;
    if (targetSrc && !img.getAttribute('src')) {
      img.src = targetSrc;
    }
    img.removeAttribute('data-src');
  }
}
