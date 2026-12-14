# Boot and Story Comics

## Setup

- Launch `--run-id boot-story --width 1280 --height 720` (creates a fresh Chrome user-data profile so `storySeen` starts `false` and `localStorage` is empty).
- If re-running within an existing session after writing save data, run `eval "localStorage.clear(); true"` and `navigate --path "/"` (same-URL reload sets an unload sentinel before resolving).

## Actions

1. Inspect title screen controls (`.jg-title-play`, `.jg-title-credits-btn`, and `.jg-title-audio[data-k="sfx"]` / `[data-k="music"]`). Open Credits (`.jg-title-credits-btn`), verify `.jg-credits-panel`, `"Avox Games"`, `"Web Port & Polish"`, external link `.jg-credits-link` (`https://ashcx.github.io`), and `.jg-credits-close` (also verify `Escape` on title does not leave Title or close Credits), then close Credits.
2. Click `.jg-title-play` to start Pre-Story (`storySeen = true` persists immediately in `startStory()`, which awaits `loadLevel('story')` before showing `story_0.svg`). Wait for `.jg-story-art` (`src` includes `story_0.svg`).
3. Click `.jg-story-card` to step `story_1.svg` through `story_4.svg` (cards auto-advance every `2600ms`, or on click / `Space` / `Enter`; capture `boot-story.png` and `boot-story-aria.json`). Verify `naturalWidth >= 1480` (`1504×1129`) and `getComputedStyle(img).imageRendering !== 'pixelated'` on `story_1..4.svg`.
4. Advance past `story_4.svg` into `storyPhase === 'demo'` (`12.3s` scripted `StoryBot` battle with canvas input gated), fast-forward with `window.__jellygo.stepSim(13)` to trigger `storyPhase === 'after'` (`story_after.svg`), capture `story-after.png` promptly (auto-exits after `2600ms`), verify `naturalWidth === 1480` (`1479.9×1117.7` SVG) and `"story_after.svg"`, then click `.jg-story-skip` (or wait `2600ms`) to land on Level Picker (`screen === 'levels'`, `.jg-levels-modal` open).
5. Verify deep-link routing: `navigate --path "/?level=l16"` on a clean save bypasses title into `screen === 'game'` clamped to `l1`; `navigate --path "/?level=l16&unlockAll=1"` boots directly into `l16`.

## Expected observations

- Title screen pauses `sim` behind `.jg-title-screen`, displays `.jg-title-play`, `.jg-title-credits-btn`, and both `.jg-title-audio` toggles, and Credits opens/closes cleanly with `https://ashcx.github.io`.
- Pre-story comics (`story_0..4.svg`) and After-story (`story_after.svg`, with centered captions `"Nooooo!!!"`, `"Arrrrrrr!"`, `"I will be back!"`, `"We'll be prepared!"`) load completely with crisp vector bubbles/text (`naturalWidth === 1480` on `story_after.svg`, `>= 1480` on `story_1..4.svg`), zero `pixelated` rendering, and zero lifetime combat stats recorded (`story` demo excludes achievements/stats).
- Locked `?level=l16` clamps to `l1` cleanly; `/?level=l16&unlockAll=1` loads `l16` directly without showing title or story.

## Cleanup

- Run `cleanup --run-id boot-story`.
