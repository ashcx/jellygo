# Sprint 0 gate — interrogate + swarm

- Intent: git baseline on main; seeded RNG with behavior-identical defaults; deterministic
  test_sim_ai.mjs (--baseline/--seed-check); repo-local browser driver; phone radial
  >=50px/gap>=14; SWF spike (busy durations, half-widths); boot loading overlay.
- Base `3bf53fd` (main baseline) → head `5064d51` (branch sprint-0-baseline-harness).
- Reviewers: Luna journeys reviewer (openrouter/meta/muse-ember-1.1:free) completed:
  FAIL-WITH-FINDINGS (3 substantive). Terra correctness reviewer
  (opencode/deepseek-v4.1-flash-free) could not run: provider free-tier limit reached;
  coverage reduced to one interrogate reviewer, disclosed per run-loop rules.
  Comment-sicko first dispatch hit the same quota; retry on muse-ember: clean
  (0 added comments, 0 suppressions in 3bf53fd..295d8b4).
- Swarm lanes: coordinator seeded fuzz (mulberry32 seeds 1/42/777 x l40/l70/l22/l75/l9,
  120s each): zero NaN, no stalls beyond known routing defect. Worker live lane:
  rapid loadLevel x24 across 7 levels, mid-load resizes 1440/852/393/1024, rapid
  Page.reload x3: PASS (one CDP "Not attached" timing artifact on blind reload,
  rerun gated on load event passed); no leftover processes.

## Verified findings and fixes

1. Boot overlay froze forever on asset-load failure (no catch in boot(); failure-injection
   proof by fix owner against built dist). Fixed 58d197c + race fix 295d8b4 (late progress
   callbacks overwriting the failure text). Coordinator reran checks at final head.
2. --baseline output nondeterministic (default Math.random; bonusStat varied between
   recorded runs). Fixed 943da87: all baseline scenarios seeded; coordinator verified
   two consecutive runs byte-identical (diff empty), defects unchanged (routing 32).
3. checks.txt RNG-scope claim false (audio.ts still uses Math.random, out of T3 scope).
   Corrected in 5064d51 evidence.

## Dropped / non-blocking

- Radial buttons paint over neighbouring buildings on phone (inherent radial-over-canvas,
  enlarged by slotScale): accepted tradeoff already in T5 criteria; buttons fully visible
  and reachable at both viewports.
- Evidence PNG byte drift: caused by coordinator gate reruns overwriting evidence;
  restored to committed evidence at gate close.
- CDP "Not attached to an active page" on first verify attempt: driver/Chrome timing
  flake (also seen by owner and swarm lane); second attempt exit 0 both times.

## Coordinator reruns at final head

npx tsc --noEmit exit 0; npm run build exit 0; test:sim --baseline exit 0 twice,
byte-identical; test:sim --seed-check ok; verify_browser.mjs attempt 2 exit 0
(ALL CHECKS PASSED, 20 checks), no leftover processes.

## Verdict

PASS with disclosed reduced interrogate coverage (1 of 2 configured reviewers;
Terra unavailable on provider quota). All verified findings fixed and rerun.
Local branch sprint-0-baseline-harness is the PR stand-in (local-only decision 5).
