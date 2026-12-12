---
sprint: 0
name: baseline-harness
status: verified
tier: L
detail: full
depends_on: []
pr: "local:sprint-0-baseline-harness"
---

# Sprint 0 — Repo, seeded test harness, green baseline

## Goal

The repo is a local git repo on `main`, simulation/AI code runs under a seeded deterministic
test harness, the browser suite runs repo-locally and passes, and disputed AS3 constants
(busy durations, building half-widths) are measured before any contract freezes on them.

## Entry criteria

- [x] User decision 5 confirmed in `Todo/attention.md`: local-only git, PRs deferred.
- [x] Baseline recorded: `docs/sprint-evidence/sprint-0/baseline.txt` shows build/tsc exit 0,
      `test:sim` missing, `verify_browser.mjs` failing only the phone radial assertion.

## Depends on

Nothing.

## Tasks

- [x] **S0-T1 — Initialize local git with clean baseline** (route: feature)
  - Files: `.gitignore` (may write); `reference_videos/`, `original_flash_game/*.swf` (must stay untracked)
  - Shape: branch `main` + baseline commit of everything the build needs: `src/`, `public/`, `scripts/`, `index.html`, `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts`, `TODO.md`, `Todo/`, `docs/sprint-evidence/sprint-0/`. `.gitignore` gains `reference_videos/` and `original_flash_game/` (today it only has `node_modules/ dist/ decompiled/ .DS_Store`); `reference_videos/` (269 MB) and the SWF stay untracked.
  - Accept: **Given** the initialized repo, **when** `git status` runs, **then** the tree is clean and `git ls-files | grep -c reference_videos` is 0.
  - Verify: `git log --oneline -1 && git status --porcelain | wc -l` → one commit, `0`.
  - Evidence: `docs/sprint-evidence/sprint-0/t1.txt`
- [x] **S0-T2 — Deterministic headless sim/AI test runner with regression probes** (route: feature)
  - Files: `scripts/test_sim_ai.mjs`, `package.json` (may write)
  - Shape: esbuild-bundle `src/game/*.ts` at runtime (existing dev dependency chain via vite), mulberry32 seeder, fixed 1/60 steps, zero network/DOM. Two modes: `--baseline` asserts *current* behavior and encodes the Sprint 1 defects as a documented expected-fail list with probe numbers from the review ("466 pairs" below means strongest-blue → every-other-building per wall level, Σ(buildings−1) over the 36 wall levels: routing 32/466, `l40` passive-blue kills 86, lab-fire event order, `l1/l2/l8` lockout, tutorial bonus, score rounding); `--seed-check` stubs global `Math.random` to throw, runs seeded sim+AI 60s on `l40` twice, and asserts byte-identical snapshots (expected to FAIL until S0-T3's injection lands; S0-T3 ticking requires a re-run of both modes green).
  - Accept: **Given** `npm run test:sim`, **when** it runs offline, **then** it finishes in under 5s, exits 0 in `--baseline` mode listing each known defect with its measured value, and exits 1 without `--baseline` while Sprint 1 defects remain.
  - Verify: `npm run test:sim -- --baseline` → exit 0 and output contains `l22`, `enemiesKilled`, `weapon_unloaded`. (`--seed-check` at this point is expected to fail and is recorded as such; it must pass before S0-T3 ticks.)
  - Evidence: `docs/sprint-evidence/sprint-0/t2.txt`
- [x] **S0-T3 — Inject seeded RNG through sim and AI** (route: refactoring)
  - Files: `src/game/types.ts`, `src/game/simulation.ts`, `src/game/ai.ts` (may write)
  - Shape: `export type Rng = () => number` in `types.ts`; optional constructor params `rng: Rng = Math.random` on `GameSimulation` and `AIManager`; every `Math.random()` in those two files routes through it (jiggle phase, bonus spawn/type, bot intervals/picks). Renderer `Math.random()` stays unseeded and out of scope.
  - Accept: **Given** one global stub replacing `Math.random` with a throwing function, **when** sim+AI run 60s on `l40`, **then** no throw occurs and two runs with the same seed produce byte-identical `getSnapshot()` JSON.
  - Verify: `npm run test:sim -- --seed-check` → `seed-check ok`; `npm run test:sim -- --baseline` still exit 0.
  - Evidence: `docs/sprint-evidence/sprint-0/t3.txt`
- [x] **S0-T4 — Repo-local browser verification baseline** (route: refactoring)
  - Files: `scripts/verify_browser.mjs` (may write)
  - Shape: replace hardcoded artifact/shots dir under `~/.gemini/...` with `docs/sprint-evidence/` (env override `JG_EVIDENCE_DIR`), keep ports 4188/9229, keep cleanup of preview+Chrome on failure, keep all modern-input assertions (user decision 1).
  - Accept: **Given** a run from a clean checkout, **when** `node scripts/verify_browser.mjs` executes, **then** screenshots land under `docs/sprint-evidence/sprint-0/` inside the repo and no process matching `[v]ite preview|[j]g_chrome_` survives the run.
  - Verify: `node scripts/verify_browser.mjs; echo exit=$?; pgrep -fa '[v]ite preview|[j]g_chrome_' || true` → the radial assert from baseline may still fail until T5; after T5 exit 0 and no leftover processes.
  - Evidence: `docs/sprint-evidence/sprint-0/t4.txt`
- [x] **S0-T5 — Fix phone radial touch size/spacing** (route: bug-fix)
  - Files: `src/ui/hud.ts`, `src/ui/styles.css` (may write); `scripts/verify_browser.mjs` (read only)
  - Shape: `computeActionLayout` scales slot offsets with button size so at the minimum panel scale the three lab slots keep ≥50px buttons and ≥14px gaps on 852×393 (current: 34px / 10.3px). Inline button px must not undercut the CSS 44px floor.
  - Accept: **Given** phone landscape 852×393 with a loaded lab radial open (3 buttons), **when** rects are measured, **then** `minSize >= 50` and `minGap >= 14` and the full browser suite exits 0.
  - Verify: `node scripts/verify_browser.mjs` → exit 0, output contains `Phone radial spacing too tight` zero times and ends with the portrait-guard check.
  - Evidence: `docs/sprint-evidence/sprint-0/t5.txt`, `docs/sprint-evidence/sprint-0/radial-phone.png`
- [x] **S0-T6 — Measure busy durations and building half-widths from the SWF (spike)** (route: investigation)
  - Files: `docs/sprint-evidence/sprint-0/spike-busy-widths.md` (may write); `decompiled/` (read only)
  - Shape: report per building type+level: busy clip `totalFrames/35` for upgrade/transform (`class_125.var_201` states) and capture/fight; `jelly.width*0.5` at scale 1 per type+level for avoidance. Method: ffdec export frame counts or SWF tag parse, cross-checked against `building_visuals.json` shell bounds. No production code changes; Sprint 1 freezes constants from this report.
  - Accept: **Given** the spike report, **when** Sprint 1 reads it, **then** every `busyTimer` duration and half-width has a measured value with its SWF source (character id / frame label), or an explicit `unmeasured` row with the tried methods and exact failures.
  - Verify: `for k in house_l0 barracks_l0 barracks_l1 barracks_l2 barracks_l3 barracks_l4 fort_l0 fort_l1 fort_l2 fort_l3 fort_l4 lab_l0 lab_l1 lab_l2 boss_l0; do grep -q $k docs/sprint-evidence/sprint-0/spike-busy-widths.md || echo MISSING $k; done; grep -c totalFrames docs/sprint-evidence/sprint-0/spike-busy-widths.md` → no `MISSING` lines (all 15 type+level keys present) and totalFrames count ≥ 15.
  - Evidence: `docs/sprint-evidence/sprint-0/spike-busy-widths.md`
- [x] **S0-T7 — Boot loading indicator** (route: feature)
  - Files: `src/main.ts`, `src/ui/styles.css`, `index.html`, `scripts/verify_browser.mjs` (may write)
  - Shape: progress overlay shown before `preloadCore()` resolves (assets loaded so far / total), removed on first frame; deep-link and normal boots both covered; no change to asset loading order. Driver change in this task: capture one screenshot ~200ms after navigation (before `__jellygo` readiness) to `boot-loading.png`, keeping the existing boot wait unchanged.
  - Accept: **Given** a cold load on throttled CPU, **when** the page opens, **then** a visible loading bar (not a blank canvas) shows progress and disappears once the first level renders, with 0 console errors.
  - Verify: `node scripts/verify_browser.mjs` → exit 0 and screenshot `docs/sprint-evidence/sprint-0/boot-loading.png` captured mid-preload shows the bar.
  - Evidence: `docs/sprint-evidence/sprint-0/t7.txt`

## Exit criteria

- [x] Every task ticked with evidence, and the Log has an entry for each.
- [x] Checks: `npx tsc --noEmit`, `npm run build`, `npm run test:sim -- --baseline`, `node scripts/verify_browser.mjs` → all exit 0, exact results in `docs/sprint-evidence/sprint-0/checks.txt`. This local CI substitutes for hosted CI until a remote exists.
- [x] Real surface driven: browser suite post-T5 green at desktop/iPad/phone sizes, captures saved.
- [x] Contracts preserved: `Rng` injection defaults to `Math.random` (behavior unchanged without a seed); modern input gestures untouched (decision 1).
- [x] deslop and no-comments passed on the diff.
- [x] Interrogate completed on the full Sprint 0 diff, `docs/sprint-evidence/sprint-0/interrogate.md` saved with a verdict. PASS with disclosed reduced coverage (Terra reviewer unavailable: provider quota).
- [x] Swarm live lanes passed at the code-ready head (sim fuzz: seeded 120s runs on `l40/l70` with zero NaN coordinates; input spam: rapid level reloads during preload).
- [x] PR: none opened (local-only per Permissions, user decision 5). Local branch `sprint-0-baseline-harness` verified and recorded here and in `TODO.md` as the PR stand-in.

## Out of scope

Any gameplay behavior change (Sprint 1), input-model change (decision 1 forbids), asset pipeline changes beyond the loading indicator, hosted CI/remote setup.

## References

`docs/sprint-evidence/sprint-0/baseline.txt`; AS3 `class_125.as` (busy `var_201`, `method_164/203`), `class_51.as` (`method_471` avoidance uses `jelly.width*0.5`); review probes in `TODO.md` git history (first committed version of this file).

## Log

### 2026-12-13 — Planning

Plan-mode baseline recorded in `docs/sprint-evidence/sprint-0/baseline.txt`: build/tsc exit 0, `test:sim` missing as predicted, `verify_browser.mjs` fails only the phone radial assert (11 prior checks pass). Tier L: freezes the `Rng` contract and changes user-facing HUD geometry.

### 2026-12-13 — Plan interrogate

Interrogate fixes applied at planning: T1 commit list completed + gitignore for reference_videos/SWF; runner/RNG tasks reordered (T2 runner owns --seed-check mode, T3 injection makes it pass); T6 verify now asserts all 15 keys; T7 owns its driver capture hook.

### 2026-12-13 — S0-T1 done

Baseline commit on `main` (261 files plus evidence after amend) with `.gitignore` gaining `reference_videos/` and `original_flash_game/` (plus `__pycache__/` and `.audit/` locally ignored for clean porcelain), local repo git identity `jellygo-dev` set because none was configured. Verify: `git log --oneline -1 && git status --porcelain | wc -l` → subject line + `0`; `git ls-files | grep -c reference_videos` → `0`. Evidence: `docs/sprint-evidence/sprint-0/t1.txt`. Next: S0-T2.

### 2026-12-13 — S0-T2 done

Added `scripts/test_sim_ai.mjs` (esbuild bundle at runtime, mulberry32, 1/60 steps, no network/DOM) plus `test:sim` script. `--baseline` exits 0 listing Sprint 1 defects with measured values: routing 32/466 failures (l22=10, l54=10 measured; review had l54=12 with its method unspecified), `enemiesKilled` synthetic 13, lab events `[weapon_unloaded, weapon_fired]`, l1/l2/l8 lockout costs 20/5/15 with canUpgrade true, tutorial bonus created on l2, score 21 at t=20.9 (AS3 20), l40 passive symptom >0 (nondeterministic pre-T3). Strict mode exits 1 on the same defects. `--seed-check` fails pre-T3 as expected (stub throw). Verify: `npm run test:sim -- --baseline` → exit 0, output contains `l22`, `enemiesKilled`, `weapon_unloaded`, elapsedMs <5000. Evidence: `docs/sprint-evidence/sprint-0/t2.txt`. Next: S0-T3.

### 2026-12-13 — S0-T3 done

`Rng` type in `types.ts`; `GameSimulation` and `AIManager` take optional `rng = Math.random`, threaded to every bot; all sim/AI `Math.random()` sites (jiggle, bonus spawn/type, bot intervals/picks) route through it. Renderer untouched, defaults preserve behavior for `main.ts`. Verify: `npm run test:sim -- --seed-check` → `seed-check ok` (twice), `npm run test:sim -- --baseline` → exit 0, `npx tsc --noEmit` → 0. Evidence: `docs/sprint-evidence/sprint-0/t3.txt`. Next: S0-T4.

### 2026-12-13 — S0-T4 done

`verify_browser.mjs` now derives `ROOT` from its own location and writes screenshots to `JG_EVIDENCE_DIR` or `docs/sprint-evidence/sprint-0/`; ports 4188/9229 and failure cleanup unchanged, assertions unchanged. Verify: `node scripts/verify_browser.mjs` → exit 1 only on phone radial (`minSize 34, minGap 10.3`, fixed in T5), 4 screenshots landed in-repo and were read/inspected, `pgrep` shows no leftover vite/chrome. Evidence: `docs/sprint-evidence/sprint-0/t4.txt`. Next: S0-T5.

### 2026-12-13 — S0-T5 done

`computeActionLayout` floors radial buttons at 58px and scales slot offsets by `max(panelScale, btnSize/36)`; no gesture/input or CSS changes (58px inline does not undercut the 44px CSS floor). Verify: `node scripts/verify_browser.mjs` → exit 0, phone radial `minSize 58, minGap 17.2` (was 34/10.3), iPad `58/17.2`, ends with portrait-guard check and `ALL CHECKS PASSED`, zero occurrences of `Phone radial spacing too tight`. Evidence: `docs/sprint-evidence/sprint-0/t5.txt`, `radial-phone.png` (read/inspected). Next: S0-T6.

### 2026-12-13 — S0-T6 done (spike, no production code)

SWF tag parse of `JellyGo_original.swf` (frameRate 35.0) + FFDec frame-SVG jelly character joins: upgrade/transform jelly clips are 20 totalFrames (0.571s) wherever a label exists, fight clips 18 totalFrames (0.514s; boss 25/0.714s), shared capture sweep char 2578 is 25 totalFrames (0.714s) racing the fight listener. Half-widths measured per type+level (fill/body/full columns; body half-widths 25.45–68.92 across types). No `_upgrade` label exists for house/max-levels/boss (measured absence from the 135-label enumeration). Verify: all 15 keys present, `grep -c totalFrames` = 28, no MISSING lines. Evidence: `docs/sprint-evidence/sprint-0/spike-busy-widths.md`. Next: S0-T7.

### 2026-12-13 — S0-T7 done

Pre-JS boot overlay in `index.html` (inline CSS so it paints before the module loads), real progress wired in `main.ts` from an optional `preloadCore(onProgress)` callback in `textures.ts` (deviation from the may-write list, required for loaded/total; loading order unchanged), removed on the first ticker frame; deep-link boots share the same path. Driver reloads (ignoreCache) and captures `boot-loading.png` ~200ms later with the existing boot wait unchanged; the first Page.navigate version detached the CDP session in final checks (`Not attached to an active page`), reload passed twice. Verify: `node scripts/verify_browser.mjs` → exit 0 with 0 console errors, `boot-loading.png` read/inspected (bar visible pre-JS), throttled (10x) deep-link probe: pct 0%→77%→100%, overlay gone after ready on `?level=l3`. Evidence: `docs/sprint-evidence/sprint-0/t7.txt`, `boot-loading.png`. Next: sprint exit checks.

### 2026-12-13 — Owner exit checks done; coordinator gate pending

All seven tasks ticked with evidence. Final local CI in `docs/sprint-evidence/sprint-0/checks.txt`: tsc 0, build 0, `test:sim --baseline` 0, `test:sim --seed-check` ok, browser suite exit 0 twice (reload capture fix included). Deslop self-audit made no edits and found no new comments/suppressions; the independent comment-sicko reviewer could not be spawned from this nested session (subagent depth limit), so the deslop/no-comments, interrogate, and swarm exit boxes stay unticked for the coordinator gate (Tier L). No push/PR/merge per local-only Permissions; branch `sprint-0-baseline-harness` is the PR stand-in. Next: coordinator interrogate + swarm gate.

### 2026-12-13 — Fix round for verified gate findings

Boot failure no longer freezes silently (`58d197c`, race guard `295d8b4`): `boot()` rejection is logged, the overlay title/pct switch to a load-failed state, and later progress callbacks stop updating the bar; success path unchanged (overlay removed on first tick). Missing-sprite probe against the built dist showed title `Failed to load Jelly Go!` and pct `Load failed — please reload`. Baseline harness is seeded (`943da87`): every baseline probe sim/AI uses fixed mulberry32 seeds printed in the baseline output (routing 1001, enemiesKilled 2001, labFire 3001, lockout 4001, tutorialBonus 5001, score 6001, l40 12345/12346) and baseline mode drops the variable `elapsedMs` line, so two consecutive `--baseline` runs are byte-identical (diff empty, sha256 `462e89c3…394b` both runs); `--seed-check` unchanged and ok, strict mode still exits 1 on Sprint 1 defects. Evidence claim corrected in `checks.txt` and `t3.txt`: constructor-default `Math.random` remains only in `src/game/simulation.ts` and `src/game/ai.ts`; `src/game/audio.ts` is excluded by T3 scope. Evidence regenerated at the fix head in `checks.txt` (tsc 0, build 0, baseline 0 twice with empty diff, seed-check ok, browser suite attempt 1 exit 1 on the known CDP detach flake before any check then attempt 2 exit 0 with `ALL CHECKS PASSED`, no leftover processes) and PNGs regenerated by that run are committed with this log. Deslop/no-comments self-audit of the fix-round diff found no new comments or suppressions, so only that exit box is ticked; interrogate and swarm boxes remain unticked for the coordinator gate. No push/PR.

### 2026-12-13 — Sprint gate

Interrogate PASS-WITH-FIXES (Luna) -> fix round 58d197c/943da87/295d8b4/5064d51 -> coordinator reruns green (tsc/build/baseline x2 byte-identical/seed-check/verify exit 0) + comment-sicko clean on muse retry. Terra unavailable (deepseek quota), disclosed in interrogate.md. Swarm: seeded fuzz zero NaN; rapid loadLevel/resize/reload lane PASS. Status verified; local branch is PR stand-in.
