# Sprint 6 gate — interrogate

- Intent: presentation-only polish — unit flight dressing, building state cues,
  final-blow impact beat before Victory (user-requested), victory roll-up, quality
  setting, build-stamped SW cache, full-matrix 76-level sweep (Done-condition owner).
- Base `a7be35f` → head `9352536` (branch sprint-6-polish, worktree jellygo-s6).
- Reviewers: correctness seat FAIL-WITH-FINDINGS (squash waveform/phase, aggregate
  help, victory rejoice missing, tick gating, sweep assert strength); journeys seat
  FAIL-WITH-FINDINGS (impact still unreadable, victory badge disc covering Hats,
  t2/t4 evidence overclaims). All seats muse-ember (deepseek/qwen credit-exhausted) —
  diversity not established, disclosed. Comment-sicko: 8 deletions (done), 2 keeps
  (SQUASH provenance, rAF-freeze why).

## Verified findings and fixes (91108f8..9352536)

1. Squash was sine over 39 frames from unit birth (pop at launch->moving). Fixed:
   AS3 78-frame piecewise loop from moving onset, per-unit tracked.
2. Help cue aggregated inbound troops; AS3 is per-unit at spawn. Fixed to max
   single-unit predicate. Sleep now from load for neutrals (AS3 stale timer);
   victory strongest-4 rejoice added.
3. Tick sounded for any active field incl zero-final. Fixed per-field change+nonfinal
   gating; hats/levels opening during roll-up now bumps resultAnimToken.
4. Sweep distinctness was PNG-hash >=70/76 with per-level-only error deltas. Fixed:
   76 unique layout signatures from level data + sim-id asserts + whole-sweep
   zero-error total; favicon 404 in contact sheet fixed.
5. Victory Hats badge rendered as 22%-width disc covering button text. Fixed to
   12px inline corner dot; recapture inspected (Hats fully readable).
6. Final-blow still lacked a held impact sign (ring faded before still). Fixed:
   beat-state expanding rings loop on the fallen building during the 700ms beat,
   capture burst refreshed at beat start; recapture shows ring on fallen building.
7. Evidence corrections: t2 phone help-! claim removed; t4 badge/no-clipping claim
   corrected. Eight narrating comments deleted per comment-sicko.

## Dropped / accepted

- Sequential star reveal (vs AS3 all-at-once gotoAndStop) is sprint-prescribed.
- Beat measured 709-941ms page-side (700ms nominal + frame/poll latency); defeat
  immediate at ~5ms. Hidden-tab rAF gating can stretch wall-clock beat, expires on
  first frame back, cannot fire early.
- FPS numbers are SwiftShader software-raster readings (DSF=2), JS <0.43ms both
  modes; not generalizable to hardware GPUs and not claimed as such.
- Bursting units hide bubble (sprint shape) vs AS3 burst() showing bitmap: accepted.

## Coordinator reruns at final head

npx tsc --noEmit 0; strict test:sim ok; verify_browser.mjs exit 0 solo (108 checks,
ALL CHECKS PASSED); --sweep exit 0 (SWEEP 76/76, 0 errors across entire sweep,
76 unique layout signatures, 151s); no leftover processes. One earlier parallel-load
run failed the S5-fix START-centre assert while the fix owner edited the same
worktree; solo rerun at final head passes it.

## Verdict

PASS with disclosed reduced model diversity. All verified findings fixed and rerun.
Local branch sprint-6-polish is the PR stand-in.
