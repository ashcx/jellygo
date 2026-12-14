# Pause, Hats, and Achievements

## Setup

- Launch `--run-id modals --width 1280 --height 720`.
- Navigate to `"/?level=l1"` with clean `localStorage`.

## Actions

1. Press `P` to open Pause menu; inspect Audio toggles, Resume, Restart, and Achievements access (`[data-act="achievements"]`).
2. Open Achievements modal at `1280×720` and `390×844`; measure computed font-size on `.jg-ach-card .jg-ach-req`.
3. Open Hats modal (`[data-act="ls-hats"]`), navigate to locked `King` hat and standard `Horns` hat, inspect `.jg-hat-req` text and disabled state.

## Expected observations

- Pause modal displays cleanly without overlapping action buttons or quality controls.
- Achievement `.jg-ach-req` computed font size is `>= 13px` on both desktop and mobile portrait.
- Locked `King` hat states its concrete unlock condition (`Beat Level 45`), blocks equipping, and standard hats show `"Standard hat."`.

## Cleanup

- Run `cleanup --run-id modals`.
