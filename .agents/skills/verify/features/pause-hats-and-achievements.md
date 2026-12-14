# Pause, Hats, and Achievements

## Setup

- Launch `--run-id modals --width 1280 --height 720`.
- Clear `localStorage`, then `navigate --path "/?level=l1"`.

## Actions

1. Press `p` to open Pause (`.jg-pause-card`). Inspect `.jg-pause-btn-stack [data-act]` (`resume`, `skip-level` with `.jg-skip-count === "5"`, `achievements`, `levels` — Pause has no Restart button and no quality controls; Restart lives on HUD `.jg-restart-btn` / `R`).
2. Verify `.jg-options-drawer` starts collapsed; click `.jg-options-tab[data-act="toggle-options"]` (`"options"` -> `"close ×"`), capture `pause-options.png` + `pause-options-aria.json`, and click `[data-act="toggle-music"]` + `[data-act="toggle-sfx"]` to verify `music`/`sfx` pill states and persistence in `save.state`. Verify `[data-act="resume"]` resumes gameplay cleanly.
3. Reopen Pause (`press p`), click `[data-act="achievements"]`. Verify Page 1 (`9` cards, `.jg-ach-req >= 13px`), click `[data-act="ach-next"]` to inspect Page 2 (`9` cards = `18` total achievements, next disabled), switch to `viewport --width 390 --height 844 --mobile`, re-measure `.jg-ach-card .jg-ach-req` (`>= 13px`) and `.jg-portrait-guard` (`display: none`), and capture `ach-mobile.png`. Restore `viewport --width 1280 --height 720`.
4. Close Achievements (`[data-act="ach-close"]` -> returns to Pause), click `[data-act="levels"]`, then click `[data-act="ls-hats"]`. Inspect `Standard` hat `horns` (`"Standard hat."`, equips via `[data-act="hats-select"]` -> `.equipped`) and locked `king` (`"Unlock 'King': Beat Level 45."`, `[data-act="hats-select"]` has `.disabled` and `aria-disabled="true"` so clicking blocks equip cleanly; capture `hats-king.png`). Also verify `[data-act="skip-level"]` from `l1` Pause consumes 1 token (`5 -> 4`), advances to `l2`, and shows `[data-act="next-level"]` when reopening `/?level=l1`.

## Expected observations

- Pause displays Resume, Skip/Next, Achievements, and Quit to Levels without overlap; audio toggles sit inside `.jg-options-drawer` cleanly when expanded and persist audio prefs to `localStorage.jellygo_save_v2`.
- All 18 achievement cards render cleanly across Pages 1–2 with `.jg-ach-req` computed font size `>= 13px` on both `1280×720` and `390×844` mobile portrait (where portrait guard hides).
- Hats screen requires navigating via Level Select (or Victory), blocks locked `king` via `aria-disabled="true"` + `"Unlock 'King': Beat Level 45."`, and equips `horns` (`"Standard hat."`) onto `save.state.hat`.

## Cleanup

- Run `cleanup --run-id modals`.
