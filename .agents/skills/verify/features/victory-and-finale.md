# Victory and Finale

## Setup

- Launch `--run-id finale --width 1280 --height 720`.
- Clear `localStorage` BEFORE navigating (`SaveStore` reads storage once at boot), then `navigate --path "/?level=l45&unlockAll=1"`.
- *(Note: HD After Story `story_after.svg` is part of the intro story demo flow, not Victory/Finale — see [boot-and-story.md](boot-and-story.md).)*

## Actions

1. Eliminate all enemy buildings and in-flight units on `l45` (`for (const b of s.buildings) b.owner = 'blue'; s.units.length = 0; stepSim(0.2)`; neutrals do not block victory), wait out the `700ms` `VICTORY_BEAT_MS` (`.jg-hud.jg-beat-lock`) until `.jg-victory-card` opens and `King` unlocks.
2. Switch to `viewport --width 390 --height 844 --mobile`, capture `victory-portrait.png`, verify `.jg-portrait-guard` is hidden (`display: none` once `.modal-active` is set) and `.jg-victory-card` is uncovered, then restore `1280×720`.
3. Click `[data-act="next"]` on `l45` Victory to enter `.jg-ending-modal` (`end_splash.svg`). Within one `eval`, verify an early click at `400ms` (`< 1000ms` click gate) leaves `.jg-end-stats-wrap.visible` `false`, while a click after `>= 1050ms` reveals `.jg-end-stats-wrap.visible` (`end_stats_panel.svg`, `16` `.jg-end-val` cells + `.jg-end-total-score`). Capture `ending-stats.png` and `ending-stats-aria.json`.
4. Click `[data-act="ending-close"]` -> Achievements opens on Page 1 -> click `[data-act="ach-next"]` to flip to Page 2 and confirm `[data-ach="King"].unlocked`, then click `[data-act="ach-close"]` -> verify `.jg-levels-modal` opens.
5. Navigate to `"/?level=l75&unlockAll=1"`, win `l75`, confirm `[data-act="next"]` still renders (`nextIdx === 76` campaign ending), enter Finale without clicking and wait for the `3500ms` auto-reveal timer (`--timeout 5000`), then verify `[data-act="ending-close"]` -> `[data-act="ach-next"]` shows `[data-ach="Hero"].unlocked`.

## Expected observations

- Victory waits `700ms` for the final-blow beat, opens `.jg-victory-card` unobstructed in `390×844` portrait, and routes `l45`/`l75` Victory into `.jg-ending-modal` via `[data-act="next"]` or `[data-act="levels"]` only when the `King`/`Hero` ending achievement was not already unlocked before that victory; replay victories skip the finale to the next level (or Level Select).
- Finale blocks clicks before `1000ms`, reveals `.jg-end-stats-wrap.visible` on click `>= 1000ms` (on `l45`) and automatically at `3500ms` (on `l75`), showing all 16 lifetime `.jg-end-val` metrics + total score.
- Closing Finale opens Achievements (`King` / `Hero` earned on Page 2), and closing Achievements returns to Level Picker.

## Cleanup

- Run `cleanup --run-id finale`.
