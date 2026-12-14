# Victory and Finale

## Setup

- Launch `--run-id finale --width 1280 --height 720`.
- Navigate to `"/?level=l45&unlockAll=1"` and clear prior achievements via `localStorage.clear()` beforehand if testing first-clear King flow.

## Actions

1. Win `l45` (complete capture of enemy/neutral buildings and step simulation) to trigger Victory card; also test `390×844` portrait to confirm Victory remains uncovered.
2. Click `[data-act="next"]` on `l45` Victory to enter the Finale splash (`end_splash.svg`).
3. Click `.jg-ending-stage` at `<500ms` (must ignore), then click after `>= 1050ms` (or wait `3500ms`) to reveal the 16-stat summary card.
4. Click `[data-act="ending-close"]` -> verify Achievements opens (`King` earned), close Achievements -> verify Level Picker opens.
5. Check `public/assets/ui/story_after.svg` / post-victory story card at desktop viewport.

## Expected observations

- Early click before `1000ms` does not open stats; click after `>= 1000ms` (or `3500ms` timeout) reveals `.jg-end-stats-wrap.visible` with 16 stats + Total score.
- `story_after.svg` has `naturalWidth === 1480`, crisp panels, and centered black vector speech bubbles (`Nooooo!!!`, `Arrrrrrrr!`, `I will be back!`, `We'll be prepared!`).

## Cleanup

- Run `cleanup --run-id finale`.
