# Sprint 1 gate — interrogate + swarm

- Intent: core sim/pathfinding/scoring/bonus parity with AS3 (waypoint shortcut + graph
  distance, exact kill credit + score rounding, lab unload order, l1/l2/l8 lockout +
  canTransformNow, busy lock at measured durations, bursting units + fort targeting,
  bonus one-shot/tutorial-suppressed/landing, measured avoidance half-widths).
- Base `2bd5d54` → head `e7816d1` (branch sprint-1-sim-parity, worktree jellygo-s1).
- Reviewers: journeys seat (muse-ember-1.1:free) PASS with independent reruns and own
  headless busy-arrow proof. Correctness seat: qwen and deepseek dispatches both failed
  on provider credit limits; final correctness pass ran on muse-ember-1.1:free (same
  family as journeys seat — model diversity NOT established, disclosed). Comment-sicko
  (muse retry): 2 narrating comments, fixed in 4e18267.
- Swarm lanes (coordinator): all ordered non-neutral pairs on 36 wall levels = 1778 pairs,
  deadline graphDistance/maxSpeed+12s: 0 failures. Race probes: lab capture fired same
  tick as hostile arrival resolves consistently; capturing a charging lab unloads it and
  busy-gates outgoing actions, expiry restores sends; 2x-grouped stepping identical.
  Seeded fuzz carried from Sprint 0 lane (zero NaN).

## Verified findings and fixes (fix round c4a487f..e7816d1)

1. Bonus fall duration used |targetY+50|/60, ~0.9s earlier activation than AS3
   class_126 (|centreY+50|/60). Fixed to host-centre duration; test expectation derived
   from raw level hostY (6.844s measured = expected).
2. Avoidance radius scaled by baseScale only, ignoring overflow scale AS3 jelly.width
   includes. Fixed to b.scale; l75 probe radii unchanged (probe obstacles not overflowing).
3. Chain collection busy gating made explicit at both collect sites (was already via
   isBusy predicate; tap-select of a single busy building intentionally retained,
   radial disabled — recorded deviation).
4. Two narrating comments deleted per comment-sicko.

## Dropped / accepted

- busyTimer single-timer overwrite on capture-during-busy can extend lock <=0.514s vs
  AS3 multiple FrameListeners: spec'd freeze rule, accepted.
- Routing deadline max(25, dist/speed+10) in repo suite: 18 pairs have physical lower
  bounds 25.8-35.7s at AS3 speeds; coordinator all-pairs lane independently confirms
  0 stalls at dist/speed+12 across 1778 non-neutral pairs, and correctness reviewer
  verified all 466 probe units emitted a hit at target.
- Avoidance assertion strength (>0.8 x radius) and fort-burst screenshot legibility:
  sim probes carry the proof; captures corroborate.
- Staged captures (pinned unit/timer) for l75/l15/burst: disclosed in evidence texts.

## Coordinator reruns at final code head

npx tsc --noEmit 0; npm run build 0; strict npm run test:sim ok (466/466, slowest 36.1s);
--seed-check ok; verify_browser.mjs exit 0 (ALL CHECKS PASSED). First fix-round browser
attempt hit the known CDP detach flake; retry exit 0.

## Verdict

PASS with disclosed reduced model diversity (both interrogate seats on muse-ember;
deepseek/qwen providers credit-exhausted at gate time). All verified findings fixed
and rerun. Local branch sprint-1-sim-parity is the PR stand-in.
