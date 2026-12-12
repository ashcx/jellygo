---
sprint: 2
name: input-audio-fx
status: verified
tier: L
detail: full
depends_on: [1]
pr: "local:sprint-2-input-audio-fx"
---

# Sprint 2 — Input guards, restart confirm, audio engine, and FX layers

## Goal

The current modern input model stays exactly as_is (user decision 1), but its edges match
the original's intent: aiming feedback for mouse selection, no stale selections, hotkeys
that respect open modals, an AS3-style restart Yes/No confirm (decision 2), the full SWF
sound set playing through a leak-free mixer (2× speed retained), and fort-range/FX layers
in the original z-order.

## Entry criteria

- [x] Sprint 1 verified; frozen contracts (`busyTimer`, phases, `SimEvent`) live in `src/game/types.ts`.
- [x] All 18 missing named SWF mp3s inventoried from `decompiled/sounds/` (47 named total).
- [x] Baseline: `node scripts/verify_browser.mjs` green at Sprint 1 head, saved to evidence.

## Depends on

Sprint 1 (sim contracts, `canTransformNow`, bonus/burst states).

## Tasks

- [x] **S2-T1 — Mouse aim lines for tap-selected buildings** (route: feature)
  - Files: `src/render/worldRenderer.ts`, `src/ui/inputController.ts`, `scripts/verify_browser.mjs` (may write)
  - Shape: extend `drawTacticalOverlay` so in mouse mode, lines run from every `selectedIds` building to the cursor (rim-to-rim when hovering a building) reusing the existing dotted-arrow renderer; target halo at 0.6 alpha on the hovered building (AS3 `class_193` magnitudes). Touch mode unchanged: no persistent line after tap (chain-drag arrows only).
  - Accept: **Given** a mouse click-select on `l9` (no drag), **when** the pointer moves across the map, **then** a line from the building follows the cursor and snaps rim-to-rim + halo over a hovered enemy; **given** touch tap-select, **then** no line renders.
  - Verify: `node scripts/verify_browser.mjs` → new aim-line assertions pass (desktop mouse line present, touch line absent); screenshots inspected.
  - Evidence: `docs/sprint-evidence/sprint-2/t1.txt`, `docs/sprint-evidence/sprint-2/aim-lines-desktop.png`
- [x] **S2-T2 — Stale-selection prune and invalid-send error feedback** (route: bug-fix)
  - Files: `src/ui/inputController.ts`, `src/main.ts`, `src/game/simulation.ts` (may write)
  - Shape: when a `captured` event changes a selected/radial/peek building away from blue (or it becomes busy), prune it from `selectedIds`/`radialTargetId`/`peekTargetId` the same frame; a dispatch that sends 0 troops from a non-empty selection plays `error` (AS3 `method_309` else-branch) instead of failing silently.
  - Accept: **Given** a selected blue barracks captured by red, **when** the next frame renders, **then** `selectedIds` is empty, no selection ring shows on the red building, and tapping a target sends nothing; **given** an invalid dispatch, **then** one `error` sound fires.
  - Verify: `npm run test:sim` → prune case green; `node scripts/verify_browser.mjs` → stale-selection scenario green.
  - Evidence: `docs/sprint-evidence/sprint-2/t2.txt`
- [x] **S2-T3 — Modal hotkey guards and consistent Escape** (route: bug-fix)
  - Files: `src/ui/inputController.ts`, `src/ui/hud.ts`, `src/main.ts`, `scripts/verify_browser.mjs` (may write)
  - Shape: single modal-state source of truth queried by key handling: while any modal (pause/levels/hats/victory/defeat/restart-confirm) is open, `R/Space/U/F` are ignored; `Escape` closes the top modal (pause resume, confirm cancel, levels/hats back) and never toggles pause behind another modal.
  - Accept: **Given** the level-select modal open, **when** `R`, `Space`, `U`, `F` are pressed, **then** no restart, selection, upgrade, or speed change occurs; **when** `Escape` is pressed, **then** the modal closes and gameplay resumes unpaused-behind-modal-free.
  - Verify: `node scripts/verify_browser.mjs` → hotkey-guard scenario across pause/levels/victory modals green.
  - Evidence: `docs/sprint-evidence/sprint-2/t3.txt`
- [x] **S2-T4 — Restart Yes/No confirm (button and R key)** (route: feature)
  - Files: `src/ui/hud.ts`, `src/ui/styles.css`, `src/ui/inputController.ts`, `src/main.ts`, `scripts/verify_browser.mjs` (may write)
  - Shape: compact popover anchored to the quick-restart button (AS3 `class_112` semantics): `R` or button opens it, sim pauses while open, Yes restarts the level, No/`Escape`/outside click dismisses without restarting. No restart scenario exists in the driver today (only a comment) — add one, then update any restart flows to pass through the confirm explicitly (decision 2, deliberate test change recorded in Log).
  - Accept: **Given** mid-game `l16`, **when** restart is triggered, **then** a Yes/No appears and the sim is paused; **when** No is chosen, **then** elapsed time and troop counts are unchanged; **when** Yes is chosen, **then** the level reloads fresh.
  - Verify: `node scripts/verify_browser.mjs` → confirm-flow assertions green at desktop + phone; screenshot shows popover clear of the power bar.
  - Evidence: `docs/sprint-evidence/sprint-2/t4.txt`, `docs/sprint-evidence/sprint-2/restart-confirm.png`
- [x] **S2-T5 — Extract the 18 missing sounds; music rotation/duck/fades** (route: feature)
  - Files: `scripts/prepare_assets.py`, `public/assets/sounds/`, `src/game/audio.ts`, `src/main.ts`, `scripts/verify_browser.mjs` (may write)
  - Shape: extend `SOUND_MAP` with the 18 named unmapped SWF sounds (scroll L/R, building over/rejoice/help1/help2, dialog show/hide, button error/paper over/paper down, menu, level screen, story music, restart message, result tick, achievement, good) — 47 named total, logo sound excluded. Music track = `((levelIndex-1)%3)+1` with fade-in; pause ducks to 0.5×; victory fades 0.7s, defeat stops; `resetLevelAudio` stops charging loop. Expose `window.__jellygo.getAudio()` (test surface for T5/T6 assertions; private fields stay private).
  - Accept: **Given** `l2`, **when** the level loads after a gesture, **then** `music2.mp3` plays; **given** pause, **then** music gain is 0.5× and charging pauses; **given** victory, **then** music fades out over 0.7s.
  - Verify: `python3 scripts/prepare_assets.py` → 47 mp3s present; `node scripts/verify_browser.mjs` → 0 failed requests and audio-state assertions (track per level, duck on pause) green.
  - Evidence: `docs/sprint-evidence/sprint-2/t5.txt`
- [x] **S2-T6 — Leak-proof charging loop and event-sound hygiene** (route: bug-fix, strongest)
  - Files: `src/game/audio.ts`, `src/game/simulation.ts`, `src/main.ts`, `scripts/verify_browser.mjs`, `scripts/test_sim_ai.mjs` (may write)
  - Shape: delete counter bookkeeping; add `SoundManager.update(sim, paused)` called every ticker frame from `main.ts` (today `audio.ts` only receives events) deriving `shouldCharge = sim.buildings.some(b => b.type==='lab' && b.labState==='charging') && !paused && status==='playing'` and starting/stopping the loop to match (idempotent), including level-change reset. Move friendly-reinforcement check before the `hit` event in `resolveUnitArrival` so reinforcements never play fight sounds. Debounce identical SFX ~70ms; wire `btn_over` on HUD hover and `building_over` on mouse hover.
  - Accept: **Given** charge → switch weapon → pause → resume → fire on `l9`, **when** audio state is inspected, **then** exactly one charging source runs while charging and zero after fire/pause, across 20 rapid cycles; **given** friendly reinforcement, **then** no fight sound plays.
  - Verify: `node scripts/verify_browser.mjs` → charging-cycle scenario green (`chargingSource` null at end); `npm run test:sim` → no `hit` events for friendly arrivals.
  - Evidence: `docs/sprint-evidence/sprint-2/t6.txt`
- [x] **S2-T7 — FortRange layer, lab beams, gravity droplets, missile gloss** (route: visual-parity)
  - Files: `src/render/worldRenderer.ts`, `scripts/prepare_assets.py`, `public/assets/sprites/`, `scripts/verify_browser.mjs` (may write)
  - Shape: dedicated `fortRangeLayer` behind `buildingsLayer` (AS3 `class_128` index 1), cleared in `attachSimulation`; newly transformed forts grow range elastically over 3s (initial forts full-size). Lab fire FX distinct per weapon (freeze shards / infect ooze / capture beam) replacing the single generic beam. Decay and missile-hit particles get gravity (~100px/s²). Split `missile.svg` export into tinted body + white gloss so black-faction missiles stay readable.
  - Accept: **Given** `l16`, **when** rendered, **then** every fort range circle sits behind all building sprites; **given** a lab freeze fired, **then** the capture shows ice-shard FX distinct from infect ooze; **given** a black fort missile on `l15`, **then** body+gloss are both visible in the capture.
  - Verify: `node scripts/verify_browser.mjs` → FX assertions green; captures `fort-zorder.png`, `fx-beams.png` inspected at desktop + phone.
  - Evidence: `docs/sprint-evidence/sprint-2/t7.txt`

## Exit criteria

- [x] Every task ticked with evidence, and the Log has an entry for each.
- [x] Checks: `npx tsc --noEmit`, `npm run build`, `npm run test:sim`, `node scripts/verify_browser.mjs` → all exit 0 (local CI substitute), recorded in `docs/sprint-evidence/sprint-2/checks.txt`.
- [x] Real surface driven: aim lines, confirm popover, lab beams, fort z-order, neutral-fort missile captures inspected at desktop/iPad/phone landscape.
- [x] Contracts preserved: modern input gestures and 2× speed unchanged (decisions 1–2); Sprint 1 event shapes only extended, never reordered.
- [x] deslop and no-comments passed on the diff.
- [x] Interrogate completed, `docs/sprint-evidence/sprint-2/interrogate.md` saved with a verdict. PASS, diversity not established (provider credits), disclosed.
- [x] Swarm live lanes passed at the code-ready head (hotkey spam, confirm abuse, charging fuzz, resize storm all PASS; lane's levels-modal observation became FIX4).
- [x] PR: none opened (local-only). Local branch `sprint-2-input-audio-fx` verified and recorded here and in `TODO.md` as the PR stand-in.

## Out of scope

Input *model* changes of any kind (decision 1), AI personalities (Sprint 3), save/hats/progression (Sprint 4), building expression timelines and victory roll-up (Sprint 6 stretch).

## References

AS3: `class_193.as` (aim lines), `class_108.as` (`method_309` error path), `class_112` restart confirm, `class_128.as` (`method_294` fort range at bg index 1, elastic transform), `class_30.as` (music `loop.(n-1)%3+1`, pause duck 0.5), `class_28.as` sound table (47 named). Decisions 1–2 in `Todo/attention.md`.

## Log

### 2026-12-13 — Planning

Tier L: touches user-facing interaction and the audio engine surface; swarm lane required by tier. Restart-confirm test changes are deliberate per user decision 2 and must be called out in S2-T4's evidence.

### 2026-12-13 — Plan interrogate

Interrogate fixes applied at planning: verify_browser.mjs authorized in T1/T3/T4/T5/T6/T7 (new restart scenario authored in T4, none existed); T5 adds getAudio() test surface; T6 adds SoundManager.update wiring in main.ts.

### 2026-12-13 — Exit checks (owner)
Status: code-ready. Full suite green at head 6a866be (`tsc`, `build`, strict `test:sim`, `verify_browser` exit 0; see `docs/sprint-evidence/sprint-2/checks.txt`, including the noted CDP attach flake). Real-surface captures inspected at desktop, iPad, and phone landscape; UI text scan found no defects to fix. Deslop/no-comments audit on the diff deleted seven added narrating driver comments. Interrogate and swarm exit boxes deliberately left unticked for the coordinator gate. Local branch `sprint-2-input-audio-fx` is the PR stand-in (no push/PR per Permissions).

### 2026-12-13 — Fix round (gate findings 1-4)
Status: done. Four proven gate findings fixed at their roots, one regression each in the browser driver (FIX1-FIX4): (1) pointer down/up consult hud modal state and never dispatch behind an open modal, and the restart popover dismiss listener runs in bubble phase so the dismissing click is gated before it closes; (2) chain-drag sources ride the same prune filter as selection/radial/peek, so a mid-drag capture drops the source from the preview chain; (3) key repeat ignored after gesture unlock, so held F/Escape cannot flip-flop speed/pause; (4) main ticker holds sim stepping while the levels modal is open and resumes on close as before. Verify: `npx tsc --noEmit`, `npm run build`, `npm run test:sim` exit 0; full `verify_browser.mjs` exit 0 with all pre-existing S2-T1..T7 lines plus FIX1-FIX4 green (first attempt hit the known CDP attach flake before scenario code; single allowed retry passed; recorded in `docs/sprint-evidence/sprint-2/checks.txt`). Interrogate and swarm boxes deliberately left unticked. No push/PR.

### 2026-12-13 — S2-T7 FX layers
Status: done. `fortRangeLayer` behind buildings with elastic grow on transform only; freeze/infect/capture beams distinct; decay and missile-hit particles fall at 100px/s²; `missile.svg` split into tinted body + white gloss (new `missile_body.svg`/`missile_gloss.svg` from prepare_assets, renderer stacks both). Verify: browser exit 0; `fort-zorder.png`, `fx-beams.png`, `missile-gloss-black.png` inspected. UI text scan across eight captures found no unintentional clipping/overlap/misalignment, so no text fixes were needed. Evidence: `docs/sprint-evidence/sprint-2/t7.txt`. Next: exit checks.

### 2026-12-13 — S2-T6 charging loop and sound hygiene
Status: done. Charging state is derived every ticker frame (`SoundManager.update(sim, paused)`), counter deleted; friendly arrivals no longer emit `hit`; identical SFX debounced 70ms; `btn_over`/`building_over` wired on HUD/mouse hover. Verify: `test:sim` strict probe green (friendly 0 hits with gain=sent, enemy control hits ≥1); browser exit 0 covering charge → switch → pause → resume → 20 rapid cycles → loaded → fire → level change with `chargingSource` null at the end. Evidence: `docs/sprint-evidence/sprint-2/t6.txt`. Next: S2-T7.

### 2026-12-13 — S2-T5 sound extraction and music
Status: done. `SOUND_MAP` extended with the 18 named unmapped SWF sounds (47 total, logo excluded); `python3 scripts/prepare_assets.py` prepared 47 files with no churn to existing assets. Music track `((levelIndex-1)%3)+1` (story → story_music), fade-in, pause duck 0.5×, victory 0.7s fade-out, defeat stop; `getAudio()` returns the debug-state snapshot. Verify: browser exit 0, 0 failed requests, track/duck/fade assertions green. Evidence: `docs/sprint-evidence/sprint-2/t5.txt`. Next: S2-T6.

### 2026-12-13 — S2-T4 restart confirm
Status: done. Quick-restart button and R open the anchored Yes/No popover with the sim paused; Yes reloads, No/Escape/outside dismisses. Pause-menu/victory/defeat restart stays immediate (explicit menu choices; AS3 confirm is wired to quick_restart_btn only). Deliberate driver change per decision 2: the new S2-T4 block is the first restart scenario (none existed). Verify: browser exit 0 at desktop (R entry) and phone (button entry); `restart-confirm.png` inspected, popover clear of the power bar. Evidence: `docs/sprint-evidence/sprint-2/t4.txt`. Next: S2-T5.

### 2026-12-13 — S2-T3 modal hotkey guards
Status: done. `HudController` owns modal state (`HudModal`, `isModalOpen`, `closeTopModal`); key handling ignores R/Space/U/F/P while any modal is open and Escape closes only the top modal (pause resume, levels/hats back, victory/defeat no-op). Verify: browser exit 0, guards proven behind levels, pause, and victory modals including post-Escape U/F reaching handlers. Evidence: `docs/sprint-evidence/sprint-2/t3.txt`. Next: S2-T4.

### 2026-12-13 — S2-T2 stale prune and error feedback
Status: done. Pure `pruneSelectionState` (selected/radial pruned on non-blue, busy, or captured; peek pruned on captured) applied every ticker frame and in `stepSim` via `InputController.pruneStaleSelection(sim.events)`; `dispatchFromIds` with non-empty non-self sources sending 0 troops fires `onInvalidDispatch` → `error` sound (`SoundManager.playCounts` counts plays for the driver). Verify: `npm run test:sim` strict probe green (fresh kept, captured/busy/peek-captured pruned); browser exit 0 with capture-prune + ring-hidden + send-nothing + error-count +1 assertions. Driver hardening recorded in `t2.txt` (CDP target poll, aimDebug poll). Evidence: `docs/sprint-evidence/sprint-2/t2.txt`. Next: S2-T3.

### 2026-12-13 — S2-T1 mouse aim lines
Status: done. `AimPreviewState.inputMode` from InputController; `drawTacticalOverlay` draws rim-to-rim dotted arrows from every mouse-mode `selectedIds` building to cursor/hovered building reusing `drawDottedArrow` (trimmed at both rims), halo stroke alpha 0.6 on hovered non-selected building; touch mode unchanged (no line after tap, chain-drag arrows only). `renderer.aimDebug {lines, halo}` is the driver-observable state. Baseline at ce2c852: `npx tsc --noEmit` 0, `npm run test:sim` ok. Verify: `JG_EVIDENCE_DIR=docs/sprint-evidence/sprint-2 node scripts/verify_browser.mjs` exit 0 (one flaky Chrome attach failure before green rerun, unrelated infra). Evidence: `docs/sprint-evidence/sprint-2/t1.txt`, `aim-lines-desktop.png` inspected, no text placement defects. Next: S2-T2.

### 2026-12-13 — Sprint gate

Interrogate FAIL-WITH-FINDINGS (3 proven) -> fix round d432e82..d3efc1a (modal pointer gate, chain prune, key-repeat, levels hold) + 6b91afa comment deletion -> coordinator reruns green (tsc/build/strict/browser 57 checks). Status verified; local branch is PR stand-in.
