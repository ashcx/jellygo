# Level Picker and Progression

## Setup

- Launch `--run-id level-picker --width 1280 --height 720`.
- Clear `localStorage`, `navigate --path "/"`, click `.jg-title-play`, wait for `.jg-story-screen` to unhide, then click `.jg-story-skip` (Title -> Story Skip leaves `flowScreen === 'levels'` so `[data-act="ls-menu"]` returns to Title; alternatively `loadLevel('l1')` + `.jg-level-pill` enters levels from gameplay).

## Actions

1. On fresh profile (`l1` unlocked, `l2..l75` locked), dispatch mouse `pointerover` then click on `.jg-lvl-card[data-lid="l3"]`, inspecting `.jg-ls-preview` (`data-preview-id`, `.is-locked`, `.jg-ls-preview-img`, `.jg-ls-preview-label`) and `[data-act="ls-play"]` (`disabled`, `aria-disabled`, `aria-label`, `.jg-ls-play-tag`).
2. Seed `topScores = { l1: 125 }`, `bestStars = { l1: 2 }` on `window.__jellygo.getSave().state`, call `.save()`, reopen Level Picker (note `SaveStore.load()` only reads `localStorage` on boot, and `markerLevel()` auto-highlights `l2`). Dispatch `PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' })` + `.click()` on `l1` and then once on `l2` (`touchArmed`), inspect preview + `.jg-ls-preview-hint` + `[data-act="ls-play"]`, then press `[data-act="ls-play"]`.
3. Switch viewport to `viewport --width 320 --height 568 --mobile`, reopen Level Picker (`.jg-level-pill`), capture `levels-320.png` + `levels-320-aria.json`, verify `.jg-portrait-guard` is suppressed (`display: none` under `.levels-active`), and check scroll reachability + viewport rects of `[data-act="ls-menu"]`, `[data-act="ls-play"]`, `[data-act="ls-achievements"]`, and `[data-act="ls-hats"]` (`aria-label="Choose Hat"`).
4. Navigate to `"/?level=l1&unlockAll=1"`, inspect `save.isSandboxActive()`, `save.isUnlocked('l75')`, and `localStorage.jellygo_save_v2`, then navigate back to `"/?level=l1"` to confirm unlocks do not persist.

## Expected observations

- Unlocked unplayed levels display `Level N · Difficulty` (adding stars/Best only when earned and `Locked` when locked); touch arming shows `.jg-ls-preview-hint` (`Tap again or Play`). `[data-act="ls-play"]` shows `.jg-ls-play-tag` `Play Lvl N` / `Lvl N Locked` and `aria-label` `Play Lvl N` / `Level N Locked`.
- Clicking locked `l3` keeps the modal open with Play disabled (`aria-disabled="true"`); first touch on unlocked `l2` arms Play for `l2` without launching, and clicking `[data-act="ls-play"]` launches `l2` (`sim.level.id === 'l2'`).
- At `320×568`, `.jg-levels-modal` scrolls cleanly (`height: 100dvh; overflow-y: auto`), `.jg-portrait-guard` stays hidden, and Menu / Play / Achievements / Hats are all reachable in the viewport.
- `?unlockAll=1` unlocks all 75 levels in-session (`isSandboxActive() === true`, `isUnlocked('l75') === true`) while `localStorage` remains `null` or `sandboxUnlock: false`; reloading without the query restores lock gating.

## Cleanup

- Run `cleanup --run-id level-picker`.
