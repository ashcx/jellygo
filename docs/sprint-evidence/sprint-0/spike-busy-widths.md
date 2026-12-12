# Sprint 0 spike — busy durations and building half-widths from the SWF

No production code was changed for this spike. Sprint 1 freezes constants from the measured values below.

## Method

- SWF parsed directly from `original_flash_game/JellyGo_original.swf` (CWS): header frame rate **35.0 fps**, 843 `DefineSprite` tags with frame counts, and all 135 `FrameLabel` tags of sprite **2204 (`Building_mc`)** mapped to Building_mc frame numbers (136 totalFrames).
- For each label, the nested `jelly` instance character id was read from the existing FFDec frame exports in `decompiled/sprites_svg/DefineSprite_2204_Building_mc_get%20/<frame>.svg` (`<use id="jelly" ffdec:characterId="...">`). That character's `DefineSprite` frame count is the clip `totalFrames` used by AS3.
- Durations are `totalFrames / 35` seconds (stage frameRate measured at 35.0, not assumed).
- Widths were measured on the default-label frame of each type+level from the same FFDec SVGs with the `collect_pts` geometry walk used by `scripts/prepare_assets.py` (control-point bounding boxes; the same method that produced `src/data/building_visuals.json`). Three nested widths are reported: fill colour silhouette, jelly body (fill+shape+eyes, excluding hats/ice/slime), and full jelly (all children including hats/ice/slime at their exported frame-1 poses). AS3 `method_471` reads `_loc4_.jelly.width * 0.5` at runtime (class_51.as), so the body column is the recommended freeze source; hats extend asymmetrically to the left on house/barracks/fort and would skew a centre-based repulsion radius.

## AS3 busy semantics (what the durations mean)

- Busy flag is `class_125.var_201`, set by `method_164()` and cleared by `method_203()`; both are in `package_11/class_125.as`.
- Upgrade: `upgrade()` calls `method_164()` then `method_107("upgrade", true)`, which jumps to label `<type>_l<level>_upgrade` and plays its jelly clip. `method_107` registers a `FrameListener` (package_7/FrameListener.as `method_103`, fires on ENTER_FRAME when `currentFrame >= totalFrames`) for the full jelly clip whose callback is `afterStateChanged()` → `method_203()`. Busy duration = upgrade jelly `totalFrames / 35`. A half-clip listener (`int(totalFrames/2)+1` → `method_159(true)`) only refreshes visuals mid-clip.
- Transform: `method_473()` calls `method_164()` then `method_386(newType)`, which jumps to label `<oldType>_l<level>_<newType>` (for example `house_l0_barracks`). Same full-clip listener clears busy. Duration = that label jelly `totalFrames / 35`.
- Capture/fight: `capture()` calls `method_86("fight")` (label `<type>_l<level>_fight`, same full-clip listener) and, for non-neutral new owners, `method_462()` plays the shared sweep clip `var_153` (character **2578**, embedded symbol2578 in `class_282.as`) and clears busy when it ends. Both callbacks call `method_203()`, so effective capture busy is the **minimum** of the fight jelly duration and the sweep duration (25 frames = 0.714s), with the sweep as the floor when the fight state is suppressed by the `method_107` priority check. Sprint 1 must pick and document its freeze rule; both measured inputs are tabled below.
- `FrameListener` fires at `currentFrame >= totalFrames`, and `gotoAndPlay(1)` starts at frame 1, so real busy spans are within one frame (1/35s = 0.029s) of `totalFrames / 35`. Sprint 1 boundary tests should allow that one-frame tolerance or freeze on exactly `totalFrames / 35` as tabled.

## Busy durations per type+level

| key | upgrade label (Building_mc frame, jelly char, totalFrames, seconds) | fight label (frame, jelly char, totalFrames, seconds) | capture busy = min(fight, sweep 2578: 25 totalFrames) |
| --- | --- | --- | --- |
| house_l0 | no label (measured absence) | frame 12, jelly char 1725, totalFrames 18, 0.514s | 0.514s |
| barracks_l0 | frame 18, jelly char 1753, totalFrames 20, 0.571s | frame 21, jelly char 1756, totalFrames 18, 0.514s | 0.514s |
| barracks_l1 | frame 27, jelly char 1781, totalFrames 20, 0.571s | frame 30, jelly char 1784, totalFrames 18, 0.514s | 0.514s |
| barracks_l2 | frame 36, jelly char 1809, totalFrames 20, 0.571s | frame 39, jelly char 1812, totalFrames 18, 0.514s | 0.514s |
| barracks_l3 | frame 45, jelly char 1840, totalFrames 20, 0.571s | frame 48, jelly char 1843, totalFrames 18, 0.514s | 0.514s |
| barracks_l4 | no label (measured absence) | frame 56, jelly char 1866, totalFrames 18, 0.514s | 0.514s |
| fort_l0 | frame 62, jelly char 1908, totalFrames 20, 0.571s | frame 65, jelly char 1913, totalFrames 18, 0.514s | 0.514s |
| fort_l1 | frame 71, jelly char 1944, totalFrames 20, 0.571s | frame 74, jelly char 1947, totalFrames 18, 0.514s | 0.514s |
| fort_l2 | frame 80, jelly char 1979, totalFrames 20, 0.571s | frame 83, jelly char 1982, totalFrames 18, 0.514s | 0.514s |
| fort_l3 | frame 89, jelly char 2011, totalFrames 20, 0.571s | frame 92, jelly char 2014, totalFrames 18, 0.514s | 0.514s |
| fort_l4 | no label (measured absence) | frame 100, jelly char 2027, totalFrames 18, 0.514s | 0.514s |
| lab_l0 | frame 106, jelly char 2121, totalFrames 20, 0.571s | frame 110, jelly char 2127, totalFrames 18, 0.514s | 0.514s |
| lab_l1 | frame 116, jelly char 2161, totalFrames 20, 0.571s | frame 120, jelly char 2165, totalFrames 18, 0.514s | 0.514s |
| lab_l2 | no label (measured absence) | frame 129, jelly char 2179, totalFrames 18, 0.514s | 0.514s |
| boss_l0 | no label (measured absence) | frame 131, jelly char 2192, totalFrames 25, 0.714s | 0.714s |

Transform labels (house only; these are the only `<type>_l0_<target>` labels in Building_mc):

- `house_l0_barracks`: Building_mc frame 7, jelly char 1672, totalFrames 20, 0.571s busy.
- `house_l0_fort`: Building_mc frame 8, jelly char 1695, totalFrames 20, 0.571s busy.
- `house_l0_lab`: Building_mc frame 9, jelly char 1720, totalFrames 20, 0.571s busy.

Shared capture sweep: char 2578, totalFrames 25, 0.714s. Every upgradable type+level measured 20 totalFrames (0.571s) for upgrade and every transform measured 20 totalFrames (0.571s); every fight measured 18 totalFrames (0.514s) except boss at 25 totalFrames (0.714s). Levels with no `_upgrade` label (house_l0, barracks_l4, fort_l4, lab_l2, boss_l0) cannot be upgraded in AS3 either (no next-level config), so no duration exists to measure; this is a measured absence from the enumerated label list, not an unmeasured row.

## Half-widths per type+level (jelly.width * 0.5 at scale 1)

| key | default frame (jelly char, jelly place scale) | fill colour width / half | jelly body width / half | full jelly width / half |
| --- | --- | --- | --- | --- |
| house_l0 | frame 2 (jelly char 1622, scale 1.0) | 50.0 / 25.00 | 52.5 / 26.25 | 58.75 / 29.38 |
| barracks_l0 | frame 13 (jelly char 1729, scale 1.0) | 50.0 / 25.00 | 52.5 / 26.25 | 58.75 / 29.38 |
| barracks_l1 | frame 22 (jelly char 1760, scale 1.0) | 70.25 / 35.12 | 73.15 / 36.58 | 75.41 / 37.7 |
| barracks_l2 | frame 31 (jelly char 1788, scale 1.0) | 74.35 / 37.17 | 77.92 / 38.96 | 77.92 / 38.96 |
| barracks_l3 | frame 40 (jelly char 1816, scale 1.0) | 78.2 / 39.10 | 79.82 / 39.91 | 83.2 / 41.6 |
| barracks_l4 | frame 49 (jelly char 1859, scale 1.0) | 83.77 / 41.88 | 85.0 / 42.5 | 85.6 / 42.8 |
| fort_l0 | frame 57 (jelly char 1870, scale 1.0) | 47.53 / 23.77 | 50.9 / 25.45 | 64.32 / 32.16 |
| fort_l1 | frame 66 (jelly char 1917, scale 1.0) | 51.4 / 25.70 | 52.5 / 26.25 | 66.43 / 33.22 |
| fort_l2 | frame 75 (jelly char 1948, scale 1.0) | 56.0 / 28.00 | 57.0 / 28.5 | 70.73 / 35.37 |
| fort_l3 | frame 84 (jelly char 1986, scale 1.0) | 59.65 / 29.82 | 62.7 / 31.35 | 76.33 / 38.16 |
| fort_l4 | frame 93 (jelly char 2018, scale 1.0) | 61.85 / 30.93 | 64.71 / 32.35 | 77.88 / 38.94 |
| lab_l0 | frame 101 (jelly char 2059, scale 1.0) | 57.2 / 28.60 | 58.21 / 29.11 | 58.21 / 29.11 |
| lab_l1 | frame 111 (jelly char 2130, scale 1.0) | 60.49 / 30.25 | 61.64 / 30.82 | 61.64 / 30.82 |
| lab_l2 | frame 121 (jelly char 2169, scale 1.0) | 63.3 / 31.65 | 63.3 / 31.65 | 63.3 / 31.65 |
| boss_l0 | frame 130 (jelly char 2190, scale 1.0) | 137.1 / 68.55 | 137.83 / 68.92 | 137.83 / 68.92 |

Cross-check: body maxY values match `building_visuals.json` `fillBottomY` within 0.8 units for every key (same geometry walk), and body minX/maxX are symmetric around 0 for the fill silhouette on every key except barracks_l2/l3 and boss where the silhouette itself is asymmetric by up to 1.2 units. Hats are the only strongly asymmetric child (house/barracks hats reach x=-32.0, fort hats x=-39.0 in their exported frame-1 pose, versus fill minX of about -25 to -30), which is why full-jelly width is tabled for reference but body width is recommended for the avoidance radius.

## Recommended Sprint 1 freeze

- Upgrade busy: 0.571s (20 totalFrames / 35) for every upgrade; transform busy: 0.571s; capture busy: fight duration (0.514s, boss 0.714s) subject to the min-with-sweep rule above.
- Avoidance half-width at scale 1: jelly body width / 2 from the table (house_l0 26.25 up to boss_l0 68.92), scaled by building `baseScale` in the sim as Sprint 1 S1-T7 specifies.
- No `unmeasured` rows remain: every busy duration and half-width above has a char id, frame label, and totalFrames or width measurement. The only n/a cells are upgrades at max level / house / boss, proven absent from the Building_mc label enumeration.

