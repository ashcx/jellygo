# Sprint 3 gate — interrogate + swarm

- Intent: 1:1 AI parity for all 7 personalities (helpers/centrality/Voronoi, BaseBot core,
  Lab/Smart/Defense/Easy/Expand/Boss/Story ports, soak suite + winnability).
- Base `b30c0fe` → head `3ba70da` (branch sprint-3-ai-parity, worktree jellygo-s3).
- Reviewers: correctness seat PASS (muse; qwen/deepseek dispatches credit-exhausted,
  diversity not established, disclosed); journeys seat PASS (independent reruns,
  circularity audit, boss-l75.png read, input-untouched diff check). Comment-sicko clean.
- Swarm: coordinator probes — SmartBot long-horizon (600s, 3 seed pairs x l21/l53): labs
  built 61-87s, no converted fort before blue elimination 127-256s (AS3-faithful window,
  correctness seat concurs); l14 green L2 at 99-127s across 4 seeds (capture at ~92s is
  the pacing step). Suite lanes: FFA l40/l70 soaks, multi-lab l42, all-76 30s run,
  winnability l1-l20 within par x3 — all in test:sim strict.

## Verified findings and fixes (fix round 5e5356c..3ba70da)

1. Voronoi tick-window repartition diverged from AS3 frozen cache (material late-game
   expansion difference). Fixed: compute once lazily, freeze per AIManager (per level).
   New probe proves frozenAfterRecolor and fails on prior code. Soak deltas recorded:
   Smart/Defense identical; l70 maxUnits 23->21; winnability times shifted, still all victory.
2. t2.txt method_78 rationale misstated AS3 return (_loc8_ building at class_173:361).
   Evidence corrected; code was already correct.
3. verify_browser 5g bonus-float assertion raced landing semantics (AI captures host
   mid-fall -> active, waiting window missed at 0.5s sampling; observed 1/3 runs).
   Fixed: 0.1s sampling, accepts waiting_capture or active-with-host-owner + clearance.

## Dropped / accepted deviations (recorded in sprint Log)

- SmartBot fort-by-120s and l14 L2+capture-by-90s accepts unreachable under AS3 parity
  (correctness seat verified both mechanisms line-by-line); asserts replaced with lab
  build + L0-send gate and L2@108.6s + infect fired.
- Winnability is an existential portfolio claim (4 strategies x 4 seed pairs), disclosed.
- Stall detection in soaks is age-deadline based at cutoff (plan's own definition);
  S1 all-pairs lane (1778 pairs, hit-verified) carries the strong stall proof.
- Voronoi homeTerritory per-bot snapshot matches AS3 var_225 freeze.

## Coordinator reruns at final head

npx tsc --noEmit 0; npm run build 0; strict test:sim ok (soaks, 76/76, winnability []);
verify_browser.mjs exit 0 on retry (57 checks; first attempt CDP detach flake,
one S2-T5 victory-fade timing flake on a prior attempt — both pre-existing, documented).

## Verdict

PASS with disclosed reduced model diversity. All verified findings fixed and rerun.
Local branch sprint-3-ai-parity is the PR stand-in.
