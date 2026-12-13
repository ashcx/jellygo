# Sprint 6 device checklist

Each item carries a pass, fail, or untestable-here verdict with the method used.
Headless Chrome (SwiftShader) evidence is marked as such; hardware-only items say so.

## 1. iOS Safari gesture audio-unlock (title Play click starts music)

- Verdict: **untestable-here** (no iOS device or Safari in this environment).
- Partial evidence: the real-pointer title flow (painted START click starts the story flow, audio unlocked on user gesture) passes in headless Chrome in the full browser suite (S5-fix real-pointer title scenario).
- Method on a real iPhone/iPad in Safari: cold-load the deployed build, tap painted START once, and confirm (a) menu/story music becomes audible without a second tap, (b) button and dispatch sounds work after the first gesture, (c) locking and unlocking the phone does not leave music stuck paused (check the MUSIC toggle state).

## 2. Viewport resize mid-game

- Verdict: **pass** (headless Chrome).
- Method: load `l19` at phone landscape 852x393, resize the viewport to 1280x720 mid-game via CDP device-metrics override, confirm the sim keeps playing (status `playing`, elapsed time advances) and the widescreen layout reflows without stretching or clipping. Capture: `t6-resize-desktop.png`.
- Device follow-up method: rotate a real phone between landscape sizes and fold/unfold a foldable mid-level; battlefield and HUD buttons must stay usable at each size.

## 3. Wake-lock absence

- Verdict: **pass by documented absence** (acceptable per sprint shape).
- Method: code search shows the app never requests a wake lock (`wakeLock` absent from `src/`), so the OS may sleep the screen during long levels. That is accepted for this release; if a future level runs long enough to matter, request `navigator.wakeLock` on game start and release on pause/end, then retest with the screen timer at its shortest setting.

## 4. Real-device frame rate measurement

- Verdict: **untestable-here for hardware numbers**; method verified in SwiftShader only.
- Method on a real device: open the game with `?fps=1`, play the heaviest level in use (for example `l19` or `l45`), read the FPS pill for 10 seconds at each quality setting, and record `getPerfStats()` (avgFps, p95 frame ms, JS ms, and `glRenderer` which must name the device GPU, not SwiftShader). Repeat after a thermal soak of at least a minute.
- Reference numbers from this run are software-raster only and must not be quoted as device performance: see `t5.txt` (High 2.4 FPS vs Low 19.0 FPS at DSF=2 under SwiftShader, JS under 0.4ms in both).

## 5. Portrait guard on foldables

- Verdict: **pass** (headless Chrome), foldable hardware itself untestable-here.
- Method: set a portrait viewport (393x852) mid-game and confirm the "Rotate to Landscape" guard appears with its Continue-in-Portrait dismissal; capture: `t6-portrait-guard.png`. The guard is an overlay only, simulation state is preserved underneath.
- Device follow-up method: on a foldable, open the game on the cover screen (expect the guard), unfold to the inner screen in landscape (expect the game, same level state), then fold again mid-level (expect the guard, then the same state on unfold).
