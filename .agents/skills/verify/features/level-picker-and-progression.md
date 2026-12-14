# Level Picker and Progression

## Setup

- Launch `--run-id level-picker --width 1280 --height 720`.
- Clear `localStorage`, navigate to `"/"`, click `.jg-title-play`, then `.jg-story-skip` (or jump via `window.__jellygo.loadLevel('l1')` and click `.jg-level-pill`).

## Actions

1. On fresh profile (`l1` unlocked, `l2..l75` locked), hover or tap locked `l3` and verify `[data-act="ls-play"]` and `.jg-ls-preview` state.
2. Seed `topScores = { l1: 125 }`, `bestStars = { l1: 2 }`, reopen level picker, dispatch touch-like selection (`pointerType: 'touch'`) on `l2` once (`armedTouch`), then inspect preview & `[data-act="ls-play"]` before pressing Play.
3. Switch viewport to `--width 320 --height 568 --mobile`, reopen level picker, check bounding rects and scroll reachability of Menu, Play, Achievements, and Hats controls.
4. Navigate to `"/?level=l1&unlockAll=1"` and inspect `isSandboxActive()` vs persisted `localStorage.jellygo_save_v2`.

## Expected observations

- Preview label (`Level N · Difficulty · stars · Best / Locked`), preview image (`lN.webp`), and `[data-act="ls-play"]` (`Play Lvl N` vs disabled `Lvl N Locked`) stay synchronized for both mouse and touch.
- Pressing Play launches the previewed level (e.g. `l2`, not stale `l1`).
- At `320×568`, every primary control in `.jg-levels-modal` is inside the viewport or reachable via vertical scrolling.
- `?unlockAll=1` unlocks levels/hats in-session (`isSandboxActive() === true`) while keeping `localStorage` `sandboxUnlock: false`.

## Cleanup

- Run `cleanup --run-id level-picker`.
