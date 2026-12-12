---
sprint: 3
name: ai-parity
status: not-started
tier: L
detail: outline
depends_on: [1]
pr: ""
---

# Sprint 3 — 1:1 AI across all 7 bot personalities

## Goal

Every bot personality matches its AS3 class (`package_24/class_173` base + `180/181/182/183/184/185/186`):
AI labs upgrade and fire the right weapons, houses convert to lab/fort on schedule,
territory-aware expansion works, and Levels 21–75 play with the original strategies.
Outline sprint: expanded to full detail at entry using Sprint 1–2 outcomes.

## Entry criteria

- [ ] Sprint 1 verified (busy lock, `canTransformNow`, graph distances live).
- [ ] Baseline 120s soaks recorded for `l14,l21,l26,l27,l34,l36,l42,l45,l53,l70,l75` showing current gaps (no house→lab, labs stuck L0).

## Depends on

Sprint 1 (sim contracts, `PathFinder` graph, busy gating AI actions must respect).

## Tasks

- [ ] **S3-T1 — Collection helpers, centrality, Voronoi territories** (route: feature)
  - Freeze helper surface in `pathfinding.ts`/`ai.ts`: `centralitySum` computed pre-Floyd-Warshall over the LOS matrix (100000 for blocked pairs, `class_170.var_204`), `sortByCentrality`, `buildingStrength(b, secs=5)`, shared Voronoi cache (`class_178.getClosestNeutralBuildings`), `predictNetChange` (AS3 `method_133`), `isThreatened`, `largerThan/smallest/largest/method_260` equivalents. Accept sketch: centrality order on `l19` matches AS3-computed order from the same matrix.
- [ ] **S3-T2 — BaseBot core parity** (route: bug-fix, strongest)
  - Port `class_173` methods faithfully: `pickLabWeapon` gating (`method_97(1)` before downgrade so leading bots upgrade labs instead of firing freeze), `operateLab/method_117`, `pickWeaponTarget/method_176` (freeze picks largest when falling behind else random `method_260`), `reinforceList` in-place source mutation (no double-spend), `coordinateWave/method_139`, `scoreAndPickTarget/method_78` (note AS3 `return _loc4_` decompile artifact — verify against bytecode behavior via soak, record decision), `safeSend` lab-unload rule, `pickTopEnemyColor/method_298`, `expand`, `rage`, state machine with `'attack'`/`'base_expand'` distinct from per-bot `expand()`.
- [ ] **S3-T3 — LabBot parity (`class_180`)** (route: feature)
  - Infected-lab counts as has-lab with production−1 adjustment; `largerThan(20)` feeder fallback; multi-lab reinforce vs largest-lab focus; `>= 0.9` attack gate; override `expand()` including house→lab conversion when prod ≥ 3; `needExpandFallback` routes to base expand, never loops. Soak proof on `l27/l34/l42`: house→lab conversion, lab L0→L2, capture fired within 120s.
- [ ] **S3-T4 — SmartBot parity (`class_183`)** (route: feature)
  - Voronoi home territory, tech barracks to L1 before first expansion when prod < 0.5, `desiredBuildType` sequence (3 barracks → lab → fort → barracks), threatened-source send fraction 0.4 vs 0.9, territory-claimed exit from expand. Soak proof on `l21/l53`.
- [ ] **S3-T5 — DefenseBot parity (`class_185`)** (route: feature)
  - Fix `evaluate()` house-outside-territory case (enters `think`, no freeze), peripheral-barracks/central-fort placement (`lastMultiple`), `focusEnemy` revenge via `method_177`, active-lab aggression gated on `getPlayersAlive().length === 2`, tail upgrade pop loop.
- [ ] **S3-T6 — Easy, Expand, Boss, Story parity** (route: feature)
  - Easy (`class_186`): lab fires at largest neutral ?? smallest enemy after 30s loaded; Expand (`class_182`): regenerate path. Boss (`class_184`): roar (`boss_idle` + idle anim hook) only when boss is sole building, counter >15 think ticks; ours-owner guard kept. Story (`class_181`): 1s tick, 90%→100% waves, closest-fort lab fire; sim-side story weapon charge = 1s (`class_52.method_193` level-aware `getWeaponSpec`) and player dispatch disabled on `story` (input guard in Sprint 5 wiring, sim guard here if cheap).
- [ ] **S3-T7 — Soak suite and early-game regression** (route: feature)
  - Extend `test_sim_ai.mjs` with seeded 120s soaks (zero NaN coords, lab upgrades/conversions asserted, no entity leaks), a seeded 30s run of **all 76 levels** (zero NaN, zero stalled units at cutoff), and an `l1–l20` winnability smoke (scripted passive/smart proxy player) proving no early-game regression.

## Exit criteria

- [ ] Every task ticked with evidence once expanded to full detail at entry; Log entries per task.
- [ ] Checks: `npx tsc --noEmit`, `npm run build`, `npm run test:sim` (incl. soaks), `node scripts/verify_browser.mjs` → all exit 0 (local CI substitute), recorded in evidence.
- [ ] Real surface driven: captures of AI lab upgrade, house→lab/fort conversion, boss battle at desktop + phone.
- [ ] Contracts preserved: Sprint 1 sim contracts untouched except story charge override (recorded).
- [ ] deslop and no-comments passed on the diff.
- [ ] Interrogate completed, `docs/sprint-evidence/sprint-3/interrogate.md` saved with a verdict.
- [ ] Swarm live lanes passed (FFA `l40/l70` soak stability, multi-lab targeting races, bot-vs-bot kill-credit isolation).
- [ ] PR: none opened (local-only). Local branch `sprint-3-ai-parity` recorded as the PR stand-in.

## Out of scope

Player input/audio presentation (Sprint 2 owns the surfaces bots trigger), save/progression, tutorial scripting that drives bots.

## References

AS3: `package_24/class_173.as` (633 lines), subclasses `180–186`; `class_170.as` centrality; `class_178.as` Voronoi; `class_171.as` collections; `class_52.as` story charge. Bot type/hat mapping verified via SWF symbol names (798 Easy, 1106 Expand, 1126 Defense, 1134 Lab, 1151 Smart, 1385 Boss, 1390 Story).

## Log

### 2026-12-13 — Planning (outline)

Tier L: rewrites the AI decision layer other sprints observe. Expand to `detail: full` at entry; re-estimate after T1 helpers land — original plan's 2SP/story understated this surface.
