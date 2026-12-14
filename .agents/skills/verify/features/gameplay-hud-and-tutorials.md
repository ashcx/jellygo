# Gameplay HUD and Tutorials

## Setup

- Launch `--run-id hud-tut --width 1280 --height 720`.
- Navigate to `"/?level=l1"` for tutorial verification and `"/?level=l5"` / `"/?level=l9"` for HUD/fort checks.

## Actions

1. Capture L1 tutorial bar with `.jg-tut-photo` and `.jg-tut-pill` elements, then advance to `l5` (`window.__jellygo.loadLevel('l5')`) and inspect fort tutorial card & pills.
2. On `l9`, test mouse select + hover aim line, touch tap-select (no persistent aim line), restart confirmation (`R` / `.jg-restart-btn`), and modal hotkey blocking behind Pause (`P` -> `Escape`).
3. Switch viewport to `--width 390 --height 844 --mobile` on bare gameplay vs with Pause/Victory modal open and inspect `.jg-portrait-guard`.

## Expected observations

- L1 renders tutorial polaroid (`Send Jellies` + pills) and L5 renders `Strong Defense` with `No Production`, `Low Speed`, `Auto Range` pills without colliding with `.jg-tutorial-text`.
- In `390×844` portrait mode, `.jg-portrait-guard` is visible during bare gameplay and hidden (`display: none`) whenever Pause or Victory modals are open.

## Cleanup

- Run `cleanup --run-id hud-tut`.
