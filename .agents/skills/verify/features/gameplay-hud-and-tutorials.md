# Gameplay HUD and Tutorials

## Setup

- Launch `--run-id hud-tut --width 1280 --height 720`.
- Navigate to `"/?level=l1"` for clean L1 progression (note: deeper campaign levels on a fresh profile clamp to `l1` unless loaded with `&unlockAll=1` or `window.__jellygo.loadLevel(...)`).

## Actions

1. On `l1`, inspect tutorial state and strip: verify `.jg-tut-photo` is `.hidden` (L1/L2 intentionally have professor + strip text without polaroid), `.jg-tut-strength-pills` shows `50%` and `100%` drag-strength pills (`50% Click / Drag` + `100% Double-Click` on desktop; `50% Drag / Tap` + `100% Double-Tap` on touch), dynamic `--jg-tut-actual-h` CSS var is set on `.jg-hud`, and `.jg-tutorial-text` + `.jg-tutorial-bubble` use non-italic `KomikaDisplayTutorial` (`fontStyle === 'normal'`). Capture `l1-tut.png` and `l1-tut-aria.json` (confirms `.jg-tutorial-bubble` capture), then pointer-select the blue building and verify step advances and `.jg-tutorial-good` (`good_badge.svg`) appears (`l1-good-aria.json`).
2. Advance through recent Flash tutorial levels via `window.__jellygo.loadLevel(...)`:
   - `l3`: verify `l3_polaroids.svg` (`.jg-tut-polaroid`), `.jg-tut-inset-item` `l3_price_pill.svg` on step 1, then upgrade to enter `production` (`stripFrame === 1`, `l3_upgrades_banner.svg`, `l3_production_pill.svg`, locked `Info_mc` `.jg-tooltip` visible).
   - `l4`: verify empty strip hidden (`.jg-tutorial-strip.hidden`) and `.jg-tutorial-skip.hidden` (`hideSkip: true`), leaving glow-until-5th-upgrade active.
   - `l5`: verify `l5_polaroids.svg`, step 1 `l5_range_pill.svg` + `renderer.tutorialForcedRangeId` (`enemy-fort`), dispatch troops into fort range and `stepSim(5)` to fire `enemy-fort-fired`, then verify step 2 (`fort-info`) renders `l5_strong_defense_card.svg` + `l5_fort_pills.svg` in `.jg-tutorial-inset` alongside locked `Info_mc`, and capture `l5-fort-details.png`.
   - `l8` & `l10`: verify `l8_polaroids.svg` + `.jg-tut-weapons-row img` (`l8_weapons.svg`) and `l10` `.jg-tut-polaroid-wide` (`l10_polaroids.svg`) + locked Lab-only radial option (`transform-lab`).
3. Navigate to `"/?level=l9&unlockAll=1"` and inspect `l9` strip-less top-right `.jg-tutorial-skip` (`getBoundingClientRect().top < 140`), mouse select + `pointermove` aim line (`aimDebug.lines > 0`), touch tap-select (`aimDebug.lines === 0`), restart confirmation (`press r` -> `.jg-restart-pop` -> `.jg-rp-no`), and Pause modal hotkey blocking (`press p` -> `press r` keeps `.jg-restart-pop.hidden` -> `press Escape`).
4. Switch viewport to `viewport --width 390 --height 844 --mobile` on bare gameplay (`portrait-guard.png`), then open Pause (`press p`) and check `.jg-portrait-guard` `display` (`block`/`flex` bare -> `none` under modal).

## Expected observations

- L1 renders strip + bubble with compact `.jg-tut-strength-pills` (`50%` / `100%`) across desktop and mobile widths; `Good!` (`good_badge.svg`, `900ms`) appears on step completion and non-italic `KomikaDisplayTutorial` applies to strip and bubble text.
- Polaroids render strictly on `l3`, `l5`, `l8` (+ weapons row), and `l10`; L5 `Strong Defense` + fort pills appear in `.jg-tutorial-inset` together with locked `Info_mc` on step 2 without colliding with `.jg-tutorial-text` or radial buttons.
- L4 hides `.jg-tutorial-skip`; L9 places Skip at top-right and runs 15 steps cleanly; mouse aim lines appear on hover while touch tap-select leaves `aimDebug.lines === 0`.
- At `390×844` portrait, `.jg-portrait-guard` is visible on bare gameplay and hidden (`display: none`) when Pause/Victory modals are open.

## Cleanup

- Run `cleanup --run-id hud-tut`.
