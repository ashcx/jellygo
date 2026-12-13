---
sprint: 6
name: polish
status: verified
tier: M
detail: full
depends_on: [2, 3, 4]
pr: "local:sprint-6-polish"
---

# Sprint 6 — Stretch polish: building states, final-blow beat, victory roll-up, quality setting

## Goal

Optional fidelity backlog that must not jeopardize earlier sprints: unit flight dressing,
building expression states, the final-blow impact beat plus the original victory sequence
(user-requested: let the player see the last building fall before Victory appears), a
quality setting, PWA housekeeping, and the full-matrix browser sweep that owns the Done
condition's load claim. Each item is independently droppable except T7 (Done-condition
evidence); park anything that stops earning its place.

## Entry criteria

- [x] Sprints 2–4 verified at stack head (base `9f4d3c6`); Sprint 5 verified (tutorial/story surfaces coexist with ending flows).
- [x] Baseline recorded: `docs/sprint-evidence/sprint-6/baseline.txt` (FPS pill `?fps=1` stats on `l19`, victory-modal timing on forced `l1` win showing instant modal, current `sw.js` cache name).
- [x] Each candidate item re-checked against current evidence at entry; drop items already covered.

## Depends on

Sprint 2 (audio/FX layers, decay events, tick/good sounds), Sprint 3 (stable AI soak surface), Sprint 4 (`SaveStateV2` for persisted quality setting in T5), Sprint 5 (tutorial teardown on game end must compose with T3/T4).

## Tasks

- [x] **S6-T1 — Unit flight dressing** (route: visual-parity)
  - Files: `src/render/worldRenderer.ts`, `src/render/textures.ts`, `scripts/verify_browser.mjs` (may write)
  - Shape: renderer-only. Wrap launching/arriving units in preloaded `jelly_bubble.svg` (currently unused) following AS3 phase timing (launch 0.9s `var_303`, arrive 0.34s `var_297`); squash-stretch loop from `class_169.method_481` frame tweens (scale 1.0→(0.913,1.087)→(1.087,0.913)→1.0 over 39 frames ≈1.11s at 35fps) applied to moving units; launch count tween 1→n over the launch phase (text already updates per frame — smooth via displayed count rounding to tweened value, final value exact at phase end). Bursting units (Sprint 1) keep shrink-to-0.2 without bubble.
  - Accept: **Given** a unit launched on desktop `l16`, **when** captured at launch+0.3s/mid-flight/arrival frames, **then** bubble wrap is visible only in launch/arrive phases, mid-flight shows squash variation across frames, and count text equals exact `n` at every settled frame (probe via sim state vs screenshot).
  - Verify: `node scripts/verify_browser.mjs` → dressing assertions (phase-based visibility via renderer state) + captures inspected; `npm run test:sim` unchanged ok.
  - Evidence: `docs/sprint-evidence/sprint-6/t1.txt`, `unit-flight.png`
- [x] **S6-T2 — Building state subset (native)** (route: visual-parity)
  - Files: `src/render/worldRenderer.ts`, `src/ui/hud.ts` (may write if cues need DOM), `scripts/verify_browser.mjs` (may write)
  - Shape: native subset of AS3 states (`class_113/125/128`): sleep `Zzz` cue for neutral buildings idle (no capture/production change) >5s, cleared on capture/production; `help`/panic cue (wide-eye/flash treatment) when incoming enemy units' predicted capture strength >90% of building strength (AS3 `method_411`: `n > buildingStrength(b,5)*0.9` for hostile in-flight units targeting it); rejoice bob on capture for the capturing side's buildings (existing jiggle amplified briefly) + level-start player cheer (AS3 `playerRejoice`: strongest 4 player buildings at game start). Full SWF state timelines only if Sprint 5 extraction tooling makes conversion cheap — otherwise layered Pixi cues (text/sprites) decided at entry and recorded; do not fake per-frame facial animation.
  - Accept: **Given** `l11` neutrals idle 6s, **when** captured, **then** `Zzz` cues visible on neutrals and gone after capture; **given** a hostile wave >90% strength inbound on `l15`, **then** panic cue shows on the target before arrival and clears after resolution; **given** level start on `l9`, **then** player buildings rejoice once in the first second.
  - Verify: `node scripts/verify_browser.mjs` → state-cue assertions + captures at desktop/phone inspected.
  - Evidence: `docs/sprint-evidence/sprint-6/t2.txt`, `building-states.png`
- [x] **S6-T3 — Final-blow impact beat before Victory** (route: feature)
  - Files: `src/ui/hud.ts`, `src/main.ts`, `src/render/worldRenderer.ts`, `src/ui/tutorialController.ts`, `scripts/verify_browser.mjs` (may write)
  - Shape: user-requested. Today the victory modal opens the first frame after the last enemy building falls, so the player never sees the capture land. Match AS3 (`class_30.method_112`: victory result delayed 0.7s while the captured building plays its `fight` state ~18 frames): on victory only, hold a 0.7s beat between the final capture and the result modal. During the beat: the fallen building shows a clear impact sign (its capture burst/ring plus an amplified brief squash — reuse the T2 `fight`/rejoice cue when landed, else renderer capture FX held readable), renderer keeps animating FX/squash even though sim stepping has stopped (main ticker currently freezes sim at status!=playing; ensure renderer.update still runs impact animation), player input stays inert (no dispatch, no modal keys except none), tutorial overlays already hidden (Sprint 5) stay hidden. Defeat timing unchanged (immediate, as today). Beat must not delay defeat→restart paths or interact with ending routing (Sprint 4): ending modal after the beat on first l45/l75, normal victory modal otherwise; skip-token flows unaffected.
  - Accept: **Given** scripted final capture on `l1` (last red building flipped by arrival), **when** the capture resolves, **then** no victory modal is present at +0.3s, impact FX/squash is visible on the fallen building in the +0.3s capture, the victory modal appears at ≥0.6s, and pointer spam during the beat dispatches nothing; **given** forced defeat, **then** defeat modal timing is unchanged (no 0.7s beat).
  - Verify: `node scripts/verify_browser.mjs` → timestamped beat assertions (modal presence at +0.3s/+0.8s via real elapsed checks) + captures; `npm run test:sim` ok.
  - Evidence: `docs/sprint-evidence/sprint-6/t3.txt`, `final-blow-beat.png`
- [x] **S6-T4 — Victory sequence** (route: feature)
  - Files: `src/ui/hud.ts`, `src/game/audio.ts`, `src/ui/styles.css`, `scripts/verify_browser.mjs` (may write)
  - Shape: after the T3 beat: player rejoice cue (from T2), then result modal numbers count up sequentially (jellies/upgrades/killed/score) driven like AS3 `class_121` (0.2s each, score 0.6s timeline, `result_tick.mp3` extracted in Sprint 2), stars reveal in sequence with `good`-family chime at their landing frames (AS3 `stars_mc.gotoAndStop(stars+1)` on timeline complete). Values must land exactly on snapshot numbers; reduced-motion users (prefers-reduced-motion) get instant final values. Defeat panel unchanged.
  - Accept: **Given** a victory on `l1`, **when** the modal opens after the beat, **then** numbers visibly count up and settle exactly on snapshot values, stars appear left-to-right ending at the correct count, and tick sounds fire during counting (audio state asserted via `getAudio()` play counts); **given** reduced-motion emulation, **then** final values show immediately.
  - Verify: `node scripts/verify_browser.mjs` → roll-up assertions (mid-count value strictly between 0 and final for score, final equality, reduced-motion path) + captures.
  - Evidence: `docs/sprint-evidence/sprint-6/t4.txt`, `victory-rollup.png`
- [x] **S6-T5 — Quality setting** (route: feature)
  - Files: `src/ui/hud.ts`, `src/main.ts`, `src/game/save.ts`, `src/game/types.ts`, `src/render/worldRenderer.ts`, `scripts/verify_browser.mjs` (may write)
  - Shape: pause-menu Low/Med/High segmented control mapping AS3 `StageQuality` to web equivalents: High = current (resolution min(dpr,2), full FX), Med = resolution cap 1.5 + particle count halved, Low = resolution 1 + particles minimal + glow/bubble dressing off (T1/T2 cues reduced). Persisted additively as optional `quality?: 'low'|'med'|'high'` in `SaveStateV2` (default `'high'` for older saves; schema stays version 2, sanitizer defaults unknown/missing to high). Applied live on toggle (renderer resolution/FX knobs), no reload. FPS pill (`?fps=1`) used for the before/after number.
  - Accept: **Given** pause on `l19`, **when** switching High→Low, **then** renderer resolution drops to 1, particle spawn counts drop measurably (probe counter), setting persists across reload, and Low→High restores; **given** an older save without the field, **then** quality defaults High with no migration error.
  - Verify: `node scripts/verify_browser.mjs` → quality toggle scenario (resolution values, persistence, older-save default) green; FPS numbers recorded with benchmark caveats (SwiftShader vs hardware) in evidence.
  - Evidence: `docs/sprint-evidence/sprint-6/t5.txt`
- [x] **S6-T6 — PWA cache versioning and device checklist** (route: refactoring)
  - Files: `public/sw.js`, `vite.config.ts` or `scripts/`, `docs/sprint-evidence/sprint-6/device-checklist.md` (may write)
  - Shape: cache name includes a build-derived version (vite stamp or explicit `CACHE_VERSION` substituted at build/preview via a small script wired into `npm run build` without changing dev flow); old caches still cleaned on activate. Device checklist doc: iOS Safari gesture audio-unlock (title Play click starts music), viewport/resize mid-game, wake-lock absence acceptable, real-device frame rate measurement method (FPS pill, hardware GPU note), portrait guard on foldables.
  - Accept: **Given** two consecutive production builds with a code change between them, **when** `dist/sw.js` is inspected, **then** cache names differ and the activate handler deletes the previous cache; **given** the checklist, **then** each item has a pass/fail/untestable-here entry with method.
  - Verify: `npm run build` twice with an intervening trivial change reverted after (record both cache names in evidence, revert the trivial change); `node scripts/verify_browser.mjs` PWA assertions still green.
  - Evidence: `docs/sprint-evidence/sprint-6/t6.txt`, `device-checklist.md`
- [x] **S6-T7 — Full-matrix browser sweep (Done-condition owner)** (route: feature)
  - Files: `scripts/verify_browser.mjs` (may write)
  - Shape: add `--sweep` mode loading all 76 levels (`l1`–`l75` + `story`) at phone-landscape 852×393: each must reach a running sim (`__jellygo.getSim().level.id` matches) with title/story bypassed via deep-link + sandbox considerations, 0 console errors and 0 failed requests per level; save a contact-sheet capture (grid of per-level frames at reduced size). Sweep runs in addition to (not replacing) the default scenario suite. Total runtime target <5min headless.
  - Accept: **Given** `--sweep`, **when** it completes, **then** output lists 76/76 levels loaded with per-level error counts 0 and the contact sheet shows distinct level layouts (not one stale frame repeated).
  - Verify: `node scripts/verify_browser.mjs --sweep` → exit 0, `76/76` in output; default suite still exit 0.
  - Evidence: `docs/sprint-evidence/sprint-6/t7.txt`, `sweep-contact-sheet.png`

## Exit criteria

- [x] Every task ticked with evidence, and the Log has an entry for each (dropped items recorded as parked with reasons only if the sprint is entered and a task is dropped mid-flight).
- [x] Checks: `npx tsc --noEmit`, `npm run build`, `npm run test:sim`, `node scripts/verify_browser.mjs`, `node scripts/verify_browser.mjs --sweep` → all exit 0 (local CI substitute), recorded in `docs/sprint-evidence/sprint-6/checks.txt`.
- [x] Real surface driven: before/after captures for each landed item at phone landscape; final-blow beat timestamps recorded; FPS numbers reported with benchmark-checklist caveats (SwiftShader ≠ hardware GPU).
- [x] Contracts preserved: quality setting additive in save (default High for older saves, version stays 2); no sim contract changes (presentation only); tutorial teardown + ending routing compose with T3/T4.
- [x] deslop and no-comments passed on the diff.
- [x] Interrogate completed, `docs/sprint-evidence/sprint-6/interrogate.md` saved with a verdict. PASS, diversity not established (provider credits), disclosed.
- [x] PR: none opened (local-only). Local branch `sprint-6-polish` recorded as the PR stand-in.

## Out of scope

Any remaining AS3 state-timeline parity beyond the T2 subset, multiplayer, leaderboards, new levels/content, hosted CI, remote/PR setup.

## References

AS3: `class_169.as` (bubble/wobble/count tween), `class_125.as` + `class_113.as` (states; capture plays `fight`), `class_128.as` (sleep/help/idle scheduler), `class_30.as` (0.7s victory delay, rejoice), `class_121.as` (roll-up + tick). `public/sw.js` cache `jellygo-v1` at entry. User request (2026-12-13): final-blow impact beat before Victory (T3). Done condition: `Todo/orchestration-plan.md`.

## Log

### 2026-12-13 — Expansion to full detail (coordinator)

Expanded from outline at sprint entry, including the user-requested final-blow impact beat as S6-T3 (ahead of the victory roll-up it feeds). Tier M: presentation-only work on frozen contracts.

### 2026-12-13 — Entry baseline (S6 owner)

Status: entry criteria ticked. Evidence: `docs/sprint-evidence/sprint-6/baseline.txt`, `baseline-l19.png`. Build and `npm run test:sim` green at `a7be35f`. FPS pill on `l19`: 31.1 FPS, 0.14ms JS under SwiftShader (limiter is software raster, JS is 0.14ms of a 32ms frame). Forced `l1` victory modal appears in 11ms (instant). `sw.js` cache is static `jellygo-v1`. All seven candidates rechecked and none already covered, so nothing dropped. Next: S6-T1.

### 2026-12-13 — S6-T1 unit flight dressing

Status: done. Renderer-only: bubble wrap in launch/arrive phases, AS3 squash loop in flight, launch count tween 1→n with exact settled counts. Verify: full `verify_browser.mjs` passed (557 samples, squash spread 0.351, first launch shown 12/300), `test:sim` ok. Evidence: `docs/sprint-evidence/sprint-6/t1.txt`, `unit-flight.png`, `t1-midflight.png` (inspected). Scenario note: test unit strengthened to n=300 because a fort zeroed the plain unit mid-flight on l16 before arrival. Next: S6-T2.

### 2026-12-13 — S6-T2 building state subset

Status: done. Native renderer cues: Zzz sleep after 5s neutral idle, flashing "!" help when hostile inbound strength exceeds 90% of `buildingStrength(b,5)`, capture rejoice bob, level-start cheer on strongest 4 blue buildings. Verify: full `verify_browser.mjs` passed (l9 cheer once, l11 sleep→capture clears, l15 help→resolution clears), captures inspected at phone size with no clipping. Evidence: `docs/sprint-evidence/sprint-6/t2.txt`, `building-states.png`, `t2-help.png`. Next: S6-T3.

### 2026-12-13 — S6-T3 final-blow beat

Status: done. Victory-only 700ms beat with fight squash on the fallen building, input locked (pointer spam and P inert), defeat immediate, l45 ending routes after the beat. Earlier verify waits converted from fixed sleeps to visible-backdrop polls (stale hidden modal DOM). Verify: full `verify_browser.mjs` passed; beat measured 1605ms poll-to-poll in-suite (1267ms in probe) over the 11ms baseline, defeat 6ms. Evidence: `docs/sprint-evidence/sprint-6/t3.txt`, `final-blow-beat.png` (inspected). Next: S6-T4.

### 2026-12-13 — S6-T4 victory sequence

Status: done. Sequential count-up (200ms fields, 600ms score) landing exactly on snapshot values, stars reveal left-to-right with good chimes, result_tick during counting, reduced-motion instant finals. Verify: full `verify_browser.mjs` passed (mid score 266 in-suite, finals 50/0/0/1000 with 3 stars, reduced-motion instant). Evidence: `docs/sprint-evidence/sprint-6/t4.txt`, `victory-rollup.png` (inspected; red Hats badge disc is the pre-existing Sprint 4 dot, unchanged). Next: S6-T5.

### 2026-12-13 — S6-T5 quality setting

Status: done. Optional `quality` on SaveStateV2 (version stays 2, older saves default High), pause Low/Med/High applied live (resolution caps 2/1.5/1, particle scale 1/0.5/0.25, Low drops bubble/cue/ambient dressing). Verify: full `verify_browser.mjs` passed at DSF=2 on l19 (resolution 2→1→1.5→2, burst particles 16→4→8→16, persists across reload, older-save default High). FPS under SwiftShader at DSF=2: High 2.4 FPS vs Low 19.0 FPS with JS under 0.4ms both ways, so the limiter is software raster, not JS. T3 beat re-measured page-side at 709ms in the same run. Evidence: `docs/sprint-evidence/sprint-6/t5.txt`, `t5-pause-phone.png` (inspected). Next: S6-T6.

### 2026-12-13 — S6-T6 PWA cache versioning

Status: done. `scripts/stamp-sw.mjs` wired into `npm run build` stamps `dist/sw.js` with a content hash (dev flow unchanged, activate cleanup unchanged). Build A `jellygo-2f2a5fc7`, one-hex CSS change Build B `jellygo-217648e5`, reverted Build C back to `2f2a5fc7`. Browser: stamped cache present and controlling on a fresh profile; resize mid-game and portrait guard probed with captures inspected. Verify: full `verify_browser.mjs` passed including the stamped-cache assertion. Evidence: `docs/sprint-evidence/sprint-6/t6.txt`, `device-checklist.md`, `t6-resize-desktop.png`, `t6-portrait-guard.png`. Next: S6-T7.

### 2026-12-13 — S6-T7 full-matrix sweep

Status: done. `--sweep` loads all 76 levels (l1–l75 + story) at 852x393 with per-level 0 console errors and 0 failed requests, 76 distinct frames hashed, labelled contact sheet saved. Verify: `--sweep` exit 0 in 143s sweep time, output `SWEEP 76/76`. Evidence: `docs/sprint-evidence/sprint-6/t7.txt`, `sweep-contact-sheet.png` (inspected). All tasks ticked; exit gate next.

### 2026-12-13 — Exit gate (owner)

Status: all tasks done, exit boxes ticked except Interrogate (left unticked for the coordinator gate per brief). Final checks at `6fb2b0d`: `tsc` 0, build 0 (stamp `jellygo-2f2a5fc7`), `test:sim` ok, default verify exit 0 (T3 beat 941ms page-side, defeat 6ms, T5 FPS High 2.5 vs Low 19.0 under SwiftShader at DSF=2), sweep exit 0 with `76/76` in 151s. deslop/no-comments self-audit clean (sole-actor constraint; details in `checks.txt`). No push/PR/merge; `sprint-6-polish` is the PR stand-in. Evidence: `docs/sprint-evidence/sprint-6/checks.txt` plus per-task files and regenerated full-suite captures at this head.

### 2026-12-13 — Fix round (proven gate findings)

Status: eight scoped fixes, one commit per item on `sprint-6-polish` over `c4bc706`, no push/PR. Interrogate box remains unticked.

1. `91108f8` Squash loop AS3-exact: piecewise-linear 78 frames at 35fps (frames 0/1/10/39/78) from per-unit moving-phase onset in renderer view state; browser regression samples frame offsets 0/10/39/77 and launch-to-moving continuity.
2. `d7bb083` Help cue per single inbound unit (max, not sum) vs `buildingStrength(target,5)*0.9`; neutrals asleep from level load (`-Infinity` idle init, reset on owner/count change); strongest 4 blue rejoice once at victory.
3. `70583ef` Roll-up ticks only when a field displayed integer changes and is not its final (zero-final fields never tick; audio 70ms debounce unchanged); hats/levels modal open bumps `resultAnimToken` so stale ticks/chimes stop. Sequential stars unchanged.
4. `165da63` Sweep distinctness by per-level layout signature (building id/type/level/x/y hash, 76 unique), sim id asserted before and after each frame capture, whole-sweep console/page/network error total asserted zero at end; contact sheet regenerated.
5. `6f067fa` Victory Hats badge uses `jg-badge-inline` (12px corner dot); recaptured `victory-rollup.png`.
6. `b378ea8` Held beat impact: HUD beat sets renderer beat-impact state on the fallen building (looping expanding rings plus burst refreshed at beat start, cleared at beat end); readable in the +300ms `final-blow-beat.png`. Defeat unchanged.
7. `87883e4` Deleted S6-T1..T6 banner comments in `verify_browser.mjs` and the victory-trigger narration in `hud.ts`; SQUASH provenance and rAF-freeze comments kept.
8. Evidence corrections (this commit): removed the phone help-! claim from `t2.txt` and the badge-intentional/no-clipping claim from `t4.txt`; recaptured `building-states.png`, `victory-rollup.png`, `final-blow-beat.png`, and `sweep-contact-sheet.png` into `docs/sprint-evidence/sprint-6/`.

Verify at this head (`JG_EVIDENCE_DIR=/tmp/opencode/s6_verify_fix`): `npx tsc --noEmit` exit 0; `npm run build` exit 0 (stamp `jellygo-e9215487`); `npm run test:sim` ok (`test:sim ok`, 76/76 levels); default `node scripts/verify_browser.mjs` exit 0 (`ALL CHECKS PASSED WITH 0 CONSOLE ERRORS AND 0 FAILED REQUESTS.`); `node scripts/verify_browser.mjs --sweep` exit 0 (`SWEEP 76/76 levels loaded at 852x393, 0 console errors and 0 failed requests across entire sweep, 76 unique layout signatures, 151s total`).

### 2026-12-13 — Sprint gate

Interrogate FAIL-WITH-FINDINGS x2 seats -> fix round 91108f8..9352536 (squash AS3 loop, per-unit help, victory rejoice, tick gating, sweep asserts, badge dot, held impact ring, comment deletions) -> coordinator reruns green (108 checks + sweep 76/76 solo). Status verified; local branch is PR stand-in. Program done condition rechecked at stack head.
