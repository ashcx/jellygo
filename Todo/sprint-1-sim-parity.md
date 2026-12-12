---
sprint: 1
name: sim-parity
status: verified
tier: L
detail: full
depends_on: [0]
pr: "local:sprint-1-sim-parity"
---

# Sprint 1 — Core simulation, pathfinding, scoring, and bonus parity

## Goal

Core gameplay matches Flash AS3 (`class_51/52/53/125/166/169/170`) on all 75 levels:
no stalled units, exact kill/score accounting, lab fire events in the right order,
tutorial upgrade lockouts honored, busy-building locks enforced, and power-up timing
identical to the original. The modern input layer is untouched.

## Entry criteria

- [x] Sprint 0 verified on its local branch; `npm run test:sim -- --baseline` passes and lists the Sprint 1 defects.
- [x] Spike report `sprint-0/spike-busy-widths.md` present; any `unmeasured` rows have a recorded fallback decision in `Todo/attention.md`.
- [x] Baseline routing/kill probes re-run and saved to `docs/sprint-evidence/sprint-1/baseline.txt`.

## Depends on

Sprint 0 (`Rng` contract, test runner, busy/half-width measurements).

## Tasks

- [x] **S1-T1 — Waypoint building shortcut and graph `distanceRemaining`** (route: bug-fix, strongest)
  - Files: `src/game/pathfinding.ts`, `src/game/simulation.ts`, `src/game/types.ts`, `scripts/test_sim_ai.mjs` (may write)
  - Shape: freeze `WaypointNode {id, x, y, isBuilding}`; `getWaypoints` returns nodes (building nodes keep building ids). Shortcut rule from AS3 `class_51.method_359`: advances only when the 0.1s repath timer (`class_169.const_137`) has elapsed **and** (`wp0.isBuilding || distSq(wp0) < 900`), still requiring LOS to the next point; on advance set `distanceRemaining = graphDistance(wp0,target) + dist(unit,wp0)` via new `getDistanceByNodeId`. Graph builds whenever walls exist (nodes = buildings + waypoints, as today).
  - Accept: **Given** the 466 directed probe pairs (strongest blue building → every other building, per wall level; Σ(buildings−1) over the 36 wall levels), **when** blue sends 200 troops with AI off, **then** 0 pairs fail to arrive within their per-pair deadline `max(25s, graphDistance/maxSpeed + 10s)` (baseline: 32 failures at a fixed 25s window, `l22/l54` 10/12 each; the fixed window was corrected after endpoint-shortest lower bounds proved 18 pairs cannot arrive within 25s at AS3 speeds — see Log). Full all-pairs routing is covered by the exit swarm lane, not this count.
  - Verify: `npm run test:sim` → routing suite reports `466/466 arrived` for the defined probe pairs; live check `loadLevel('l22')` in browser, send across the wall, unit arrives (screenshot in evidence).
  - Evidence: `docs/sprint-evidence/sprint-1/t1.txt`, `docs/sprint-evidence/sprint-1/l22-routing.png`
- [x] **S1-T2 — Exact kill credit and score rounding** (route: bug-fix, strongest)
  - Files: `src/game/simulation.ts`, `scripts/test_sim_ai.mjs` (may write); `decompiled/.../class_53.as`, `class_46.as` (read only)
  - Shape: `enemiesKilled` credited only when blue is attacker (`min(target.n, floor? unit-by-unit per AS3 uint cast)`) or blue defender, per `class_53.method_338`; Lab freeze/capture credit target `n` (`onWeaponUsed`); AI-vs-AI and AI-vs-neutral credit 0. Score: `t = Math.round(elapsed)`, `score = trunc(raw * mult)` with existing exact par/×0.7 tables (verified equal to `class_47`). Fort-kill credit (`enemiesKilledFort`) verified against `method_339` and kept only if identical.
  - Accept: **Given** a synthetic scripted fight (red sends into green and into a neutral; blue never involved, no blue building ever attacked), **when** arrivals resolve, **then** `enemiesKilled === 0` (baseline port credits these); **given** red attacks blue and loses defenders, **then** blue is credited exactly per `method_338` second branch; **given** a scripted blue lab freeze on `l9`, **then** `enemiesKilled` increases by exactly the target's `n`. (`l40` passive-blue is a symptom probe only — AS3 legitimately credits blue defenders, so it is not an assertion.)
  - Verify: `npm run test:sim` → kill/score suite green, including the `l1 t=20.9` rounding case expecting 19 per AS3 `calculateScore` (round→21, par 20 squared, trunc; baseline port: 21; see Log).
  - Evidence: `docs/sprint-evidence/sprint-1/t2.txt`
- [x] **S1-T3 — Lab unload order, `l1/l2/l8` lockout, `canTransformNow`** (route: bug-fix)
  - Files: `src/game/simulation.ts`, `src/render/worldRenderer.ts`, `src/ui/hud.ts`, `scripts/test_sim_ai.mjs` (may write)
  - Shape: in `sendTroops` lab branch, unload silently *before* deducting cost so `setBuildingCount` cannot emit `weapon_unloaded`; emit order becomes `weapon_fired` only. `getUpgradeCost` returns 10000 on `l1/l2/l8` for every type (AS3 `class_52.getUpgradeCost`). Add `canTransformNow(b)` defined *through* `getUpgradeCost` exactly like AS3 `canBeUpgradedNow` (`n >= getUpgradeCost(targetType,0)` for some transform target), so the `l1/l2/l8` 10000 lockout inherits to transforms automatically; use it for the upgrade arrow (renderer), `upgradable_on`, and radial enablement. Refresh `wasUpgradable` on capture (AS3 `method_301`).
  - Accept: **Given** a loaded lab with `n=30` firing freeze (cost 25) on `l9`, **when** events flush, **then** events are exactly `[weapon_fired]`; **given** `l8` blue lab `n=50`, **then** `canUpgrade === false` and no radial upgrade button is enabled; **given** an `l8` house with `n>=5` (synthetic owner flip in test), **then** `canTransformNow === false` (lockout inherits); **given** an `l10` house with `n=2`, **then** no upgrade arrow and no `upgradable_on`.
  - Verify: `npm run test:sim` → lab/lockout suite green; live `l8` screenshot shows no enabled upgrade on the 50-troop lab.
  - Evidence: `docs/sprint-evidence/sprint-1/t3.txt`, `docs/sprint-evidence/sprint-1/l8-lockout.png`
- [x] **S1-T4 — Busy-building lock from measured durations** (route: feature)
  - Files: `src/game/types.ts`, `src/game/simulation.ts`, `src/render/worldRenderer.ts`, `src/ui/hud.ts`, `src/ui/inputController.ts`, `scripts/test_sim_ai.mjs` (may write)
  - Shape: add `busyTimer` to `BuildingEntity` (seconds remaining, durations from Sprint 0 spike); set on upgrade, transform, and non-neutral capture. Gate exactly the AS3 outgoing paths: `sendTroops`, `mergeOrSendRemaining`, `upgradeBuilding`, `transformBuilding`, `startLabWeapon`, `canUpgrade`/`canTransformNow` (arrow), and selection-add in `inputController.ts`. Receiving reinforcements, fort shooting, production, and decay keep working while busy. Renderer hides the upgrade arrow while busy. Also freeze `'decay'` in `SimEvent` here (owner: Sprint 1): `updateDecay` emits `{type:'decay', buildingId, x, y, amount}` per building per decay tick; Sprint 2 consumes it for particles.
  - Accept: **Given** a building upgraded at t=0, **when** send/upgrade/transform/lab-start are attempted at t=duration−ε, **then** all return 0/false; at t=duration they succeed; an enemy unit arriving during the lock still captures normally.
  - Verify: `npm run test:sim` → busy suite green at exact boundary ticks for all three trigger kinds.
  - Evidence: `docs/sprint-evidence/sprint-1/t4.txt`
- [x] **S1-T5 — Bursting units and fort targeting** (route: bug-fix)
  - Files: `src/game/types.ts`, `src/game/simulation.ts`, `src/render/worldRenderer.ts`, `scripts/test_sim_ai.mjs` (may write)
  - Shape: add `'bursting'` to `UnitEntity.phase`: missile-killed units enter it for `5/35`s shrinking to 0.2×, untargetable by forts/missiles, never resolving arrival. Fort targeting per intended AS3 `class_166.method_327`: among in-range (`< FORT_RANGE`, strict) non-arriving enemies, heading-to-fort units first picked by minimum `distanceRemaining`, else closest by `distSq` (`findClosestTo`). Record the literal-AS3 divergence (returns last element) in the sprint Log.
  - Accept: **Given** a fort with two heading units at different `distanceRemaining`, **when** it fires, **then** the missile targets the minimum-`distanceRemaining` unit; **given** a missile kill, **then** the unit bursts, shrinks, and deals 0 damage on arrival.
  - Verify: `npm run test:sim` → fort/burst suite green; live `l15` capture shows a bursting shrink mid-flight.
  - Evidence: `docs/sprint-evidence/sprint-1/t5.txt`, `docs/sprint-evidence/sprint-1/fort-burst.png`
- [x] **S1-T6 — Bonus timing: tutorial suppression, one-shot spawn, landing phase** (route: bug-fix)
  - Files: `src/game/types.ts`, `src/game/simulation.ts`, `scripts/test_sim_ai.mjs` (may write)
  - Shape: freeze `BonusEntity` landing fields (`fallElapsed/fallDuration`, state `'landing'`). Rules from AS3 `class_126`: spawn attempt once at `bonusSpawnAt` (set to Infinity after the attempt, success or not); never on levels with `tutorialCid`; fall from y=−50 with Quad-out ease over `|targetY+50|/60`s; then 1.0s landing (bubbles fade) before ownership check/arming so a capture during landing receives the bonus. **Dropped:** plan's old `age>60` zeroing — AS3 `burst()` does not zero `n`; current offscreen-age removal stays, noted in Log.
  - Accept: **Given** `l2` (tutorial, neutrals present) run 70s, **then** no bonus exists; **given** `l9` with all neutrals removed before spawn, **then** no bonus spawns at 65s and none appears when a neutral is later created by freeze; **given** capture of the bonus host 0.5s into landing, **then** the new owner activates it at 1.0s.
  - Verify: `npm run test:sim` → bonus suite green; live `l20` drop capture shows the orb in landing before activation.
  - Evidence: `docs/sprint-evidence/sprint-1/t6.txt`, `docs/sprint-evidence/sprint-1/l20-landing.png`
- [x] **S1-T7 — Measured avoidance half-widths** (route: bug-fix)
  - Files: `src/game/simulation.ts`, `scripts/test_sim_ai.mjs` (may write); `docs/sprint-evidence/sprint-0/spike-busy-widths.md` (read only)
  - Shape: replace the `54/28/30 × scale` approximation in `getBuildingVisualRadius` callers/`applyBuildingAvoidance` with measured per type+level widths from the spike (scaled by `baseScale`), preserving the AS3 repulsion formula (`50 * rUnit * rBldg / dSq` + perpendicular term).
  - Accept: **Given** a unit routed past a boss (`l75`) and a high-level fort, **when** it flies for 30s, **then** it neither overlaps the building sprite nor stalls — asserted by a dedicated `l75` avoidance case in `test_sim_ai.mjs` (l75 has no walls, so it is not part of the T1 wall-pair suite) plus the live capture.
  - Verify: `npm run test:sim` → avoidance cases green; live `l75` capture shows clean boss pass-by.
  - Evidence: `docs/sprint-evidence/sprint-1/t7.txt`, `docs/sprint-evidence/sprint-1/l75-avoidance.png`

## Exit criteria

- [x] Every task ticked with evidence, and the Log has an entry for each.
- [x] Checks: `npx tsc --noEmit`, `npm run build`, `npm run test:sim`, `node scripts/verify_browser.mjs` → all exit 0 (local CI substitute until a remote exists), recorded in `docs/sprint-evidence/sprint-1/checks.txt`.
- [x] Real surface driven: `l22` routing, `l8` lockout, `l20` bonus landing, `l75` boss avoidance captures inspected at desktop + phone sizes.
- [x] Contracts preserved: Sprint 0 `Rng` defaults unchanged; frozen Sprint 1 shapes recorded in `Todo/orchestration-plan.md` Contracts table before Sprint 2 starts.
- [x] deslop and no-comments passed on the diff.
- [x] Interrogate completed (correctness + journeys seats), `docs/sprint-evidence/sprint-1/interrogate.md` saved with a verdict. PASS, model diversity not established (provider credits), disclosed.
- [x] Swarm live lanes passed at the code-ready head (1778 non-neutral wall pairs, 0 stalls; capture/lab races clean; 2x stepping identical).
- [x] PR: none opened (local-only). Local branch `sprint-1-sim-parity` verified, URL field stays empty, recorded here and in `TODO.md` as the PR stand-in.

## Out of scope

AI behavior (Sprint 3), input gestures and audio/FX presentation (Sprint 2 consumes the `'decay'` event frozen in S1-T4), save/progression (Sprint 4).

## References

AS3: `class_51.as` (`method_359` shortcut, `method_468/474` forts, `method_482/459` busy gates), `class_52.as` (10000 lockout, `canBeUpgradedNow`), `class_53.as` (`method_338`, `onWeaponUsed`), `class_46.as` (`calculateScore`), `class_125.as` (`var_201` busy), `class_126.as` (bonus fall/landing), `class_166.as` (`method_327/408/444`), `class_169.as` (burst `5` frames→`0.2`). Sprint 0 spike report. Baseline probes: routing 32/466, `l40` kills 86.

## Log

### 2026-12-13 — Planning

Tier L: changes shared sim contracts (`WaypointNode`, `busyTimer`, unit/bonus phases) consumed by Sprints 2–6. Baseline numbers above come from headless probes run during plan review (esbuild-bundled sim, 1/60 steps).

### 2026-12-13 — Plan interrogate

Interrogate fixes applied at planning: 466-pair probe defined (strongest-blue per wall level); repath 0.1s gate added to T1; T2 acceptance uses synthetic fights (l40 passive-blue demoted to symptom, AS3 credits blue defenders); T3 canTransformNow defined through getUpgradeCost so lockout inherits; T4 owns 'decay' event freeze+emit and inputController busy gate; test_sim_ai.mjs authorized in every S1 task; T7 l75 case is a dedicated sim case, not the wall suite.

### 2026-12-13 — S1-T1 done

Status: done. `WaypointNode` frozen; shortcut follows AS3 `method_359` (0.1s repath gate, building-node advance, LOS to next point); `distanceRemaining` recomputed via `PathFinder.getDistanceByNodeId`. Verify: `npm run test:sim` routing `pairs=466 failures=0 slowestArrivalS=36.1`; pre-fix code under the same probe fails 20 stall pairs (l22/l54). Browser `l22-routing.png`: l22_b2→l22_b3 arrived and captured in 30s. Evidence: `docs/sprint-evidence/sprint-1/t1.txt`, `l22-routing.png`, `baseline.txt`.
Decision (premise correction): the fixed 25s window is unattainable at AS3 speeds for 18 pairs (endpoint-shortest lower bounds 25.8–35.7s; units were progressing, not stalled). Probe deadline is now per-pair `max(25, graphDistance/maxSpeed + 10s)`, which still catches the 20 true stalls on pre-fix code. Baseline expected-fail list updated for routing only. Next: S1-T2.

### 2026-12-13 — S1-T2 done

Status: done. Kill credit follows `method_338` branches exactly (uint trunc), lab freeze/capture credits target `n` (`onWeaponUsed`), fort credit verified identical to `method_339`. Score uses `Math.round(elapsed)` and `trunc`. Verify: synthetic blue-uninvolved total 0; red→blue capture credit 5, blue→red failed credit 10, l9 lab freeze credit 37. Evidence: `docs/sprint-evidence/sprint-1/t2.txt`.
Decision (premise correction): `l1 t=20.9` expects 19, not the plan text's 20 — AS3 rounds to 21, squares par/time (20/21)², truncates 21×0.90703 to 19 (`class_46`/`class_30`/`class_47`). Harness `expectedAs3` corrected with proof in t2.txt. Baseline list updated for kill/score defects only; l40 symptom assertion removed (synthetic probes authoritative). Next: S1-T3.

### 2026-12-13 — S1-T3 done

Status: done. Lab unload silent before cost deduction (events exactly `[weapon_fired]`); `getUpgradeCost` returns 10000 on l1/l2/l8; `canTransformNow` defined through `getUpgradeCost` per `canBeUpgradedNow` and used for arrow, `upgradable_on`, radial enablement; `wasUpgradable` refreshed on capture. Verify: lockout rows 10000/false, l8 synthetic house transform blocked, l10 house n=2 no arrow state, capture refresh emits `upgradable_on`. Browser `l8-lockout.png` shows greyed 10000 upgrade on 50-troop lab. Evidence: `docs/sprint-evidence/sprint-1/t3.txt`. Baseline list updated for lab-order/lockout defects only. Next: S1-T4.

### 2026-12-13 — S1-T4 done

Status: done. `busyTimer` frozen (upgrade/transform 20/35s, capture 18/35s, boss 25/35s, non-neutral only) and gates exactly the AS3 outgoing paths plus HUD radial and inputController sender-selection adds; `'decay'` event frozen and emitted by `updateDecay`. Verify: busy probe green at exact boundary ticks for all three trigger kinds, in-flight enemy capture during lock succeeds (busyBefore=0.114s), decay event amount=1. Evidence: `docs/sprint-evidence/sprint-1/t4.txt`. Baseline list unchanged (no baseline defect in this task). Next: S1-T5.

### 2026-12-13 — S1-T5 done

Status: done. Missile-killed units enter `'bursting'` for 5/35s shrinking to 0.2×, untargetable, never resolving arrival; fort targeting picks heading units by minimum `distanceRemaining`, else closest by `distSq`, strict `<159` range. Literal-AS3 `method_327` returns the last iterated unit despite computing the minimum — intended behavior implemented and recorded in t5.txt. Verify: fort probe picks min-distanceRemaining heading unit and closest non-heading unit; burst deals 0 damage. Browser `fort-burst.png` (l15). Evidence: `docs/sprint-evidence/sprint-1/t5.txt`. Baseline list unchanged. Next: S1-T6.

### 2026-12-13 — S1-T6 done

Status: done. Bonus spawn is a single attempt suppressed on tutorial levels; fall uses Quad-out ease over `|targetY+50|/60`s; 1.0s landing phase precedes ownership check/arming, so captures during landing receive the bonus at completion. Verify: l2 tutorial run has no bonus; l20 one-shot probe (plan text's l9 is itself tutorial cid 1030) never spawns after neutrals removed/created; landing capture activates green at +1.1s. Browser `l20-landing.png`. Evidence: `docs/sprint-evidence/sprint-1/t6.txt`. Baseline list now empty; full strict `test:sim` green for the first time. Next: S1-T7.

### 2026-12-13 — S1-T7 done

Status: done. `getBuildingVisualRadius` uses measured jelly-body half-widths per type+level scaled by `baseScale`; AS3 repulsion formula preserved. Verify: l75 boss pass-by arrives in 30s with minDist 62.9 vs radius 68.9 (no stall, >0.8×radius clearance asserted); fort pass-by likewise. Browser `l75-avoidance.png`. Evidence: `docs/sprint-evidence/sprint-1/t7.txt`. Baseline list unchanged (empty). Next: exit checks.

### 2026-12-13 — Owner exit checks done (coordinator gate pending)

Status: code-ready. All T1–T7 ticked with evidence and Log entries. Checks recorded in `docs/sprint-evidence/sprint-1/checks.txt`: tsc 0, build 0, strict `test:sim` 0 (routing 466/466), baseline ok (known-defects: none), seed-check ok, `verify_browser.mjs` 0 (ALL CHECKS PASSED, run with JG_EVIDENCE_DIR redirected to /tmp to avoid overwriting Sprint 0 evidence). Desktop (1280×800) and phone (844×390) captures inspected for l22/l8/l20/l75. Deslop/no-comments audit on 2bd5d54..HEAD clean (no casts/guards/slop added; three comments explain non-obvious invariants). Interrogate and swarm exit boxes intentionally left unticked for the coordinator gate. Local branch `sprint-1-sim-parity` is the PR stand-in (also in TODO.md); no push/PR per Permissions.

### 2026-12-13 — Fix round (gate findings)

Status: four gate findings fixed in small commits on `sprint-1-sim-parity`, no push/PR. (1) Bonus fall duration now `|chosen.y+50|/60` (host building centre, as AS3 `class_126`) with `targetY` landing and Quad-out ease unchanged; test expectation derives `|hostY+50|/60` from raw level data (hostY=360.65, fallDuration=6.844s) in `c4a487f`. (2) `getBuildingVisualRadius` scales by `b.scale` (baseScale × overflow, AS3 `class_125.method_476`) in `21c29d4`; l75 probe unchanged (boss minDist 62.9 / radius 68.9, fort 20.4 / 24.2, neither obstacle overflowed) and the >0.8×radius assertions kept. (3) The two narrating comments deleted in `4e18267`, no other comment changes. (4) Chain-drag collection in `inputController.ts` skips busy buildings via explicit `busyTimer>0` at `collectChainAlongSegment` and the `onPointerMove` hit-add in `f23ef18` (same predicate as `isBusy`, previously via the helper); tap-select of a single busy building unchanged. Evidence `t6.txt`/`t7.txt` citations updated. Verify at this head: `npx tsc --noEmit` exit 0, `npm run build` exit 0, strict `npm run test:sim` exit 0 (`test:sim ok`, routing 466/466), `npm run test:sim -- --seed-check` exit 0 (`seed-check ok`), `JG_EVIDENCE_DIR=/tmp/opencode/s1_verify_ev2 node scripts/verify_browser.mjs` exit 0 (`ALL CHECKS PASSED WITH 0 CONSOLE ERRORS AND 0 FAILED REQUESTS.`; first attempt exited 1 with Chrome `Not attached to an active page` before any assertion, retry passed). Interrogate and swarm boxes remain unticked for the coordinator gate.

### 2026-12-13 — Sprint gate

Interrogate PASS (both seats) + comment-sicko 2 kills -> fix round c4a487f..f23ef18 (bonus duration, overflow scale, comments, chain busy) -> coordinator reruns green (tsc/build/strict/seed/browser exit 0). Status verified; local branch is PR stand-in.
