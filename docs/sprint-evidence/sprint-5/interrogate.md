# Sprint 5 gate — interrogate + swarm

- Intent: extraction spike (tutorials.json frozen) → native TutorialController with
  AS3-step semantics + selection locks → original-frame Title/Credits → skippable
  story (cards + live demo ≥12.3s, input gated) → screen flow wiring; deep-link bypass.
- Base `246d14d` → head `61d7cac` (branch sprint-5-tutorials-story, worktree jellygo-s5;
  worktree was recreated at /home/user/jellygo-s5 after /tmp pruning mid-run).
- Reviewers: correctness seat FAIL-WITH-FINDINGS (real-mouse hit-testing probes uncovered
  porous locks, title stacking/hotspot misalignment, DOM-gesture audio unlock gaps,
  story music leak, l9 weapon-agnostic predicates, demo stall, missing 4th story panel);
  second correctness pass concurred and added l9 lab-identity/fired-step issues;
  swarm lane: lock recovery PASS (Skip release, l10 retarget), story phase skips PASS,
  demo input spam PASS (88 interactions, 0 dispatched), resize storms PASS,
  victory-on-tutorial FAIL (overlays over modal). All seats muse-ember (deepseek/qwen
  credit-exhausted at gate time) — diversity not established, disclosed.
  Comment-sicko clean on final diff.
- Incident: a duplicate actor edited the same worktree concurrently during the fix
  round; the stand-down owner made no commits after detection, the survivor reverted
  stray interleaved edits (grep-verified no trace at head) and completed items 1-10.

## Verified findings and fixes (85d233b..61d7cac)

1. Locks bypassed via Space/ALL, tap-target dispatch, chain collection. Fixed:
   selectAll gated, case-3 gated, collection respects tutorialAllows(); l2 select-all
   step lockSelection=false in data (step instructs Space/ALL).
2. l10 wrong-type transform soft-locked tutorial. Fixed: radial filtered to step type
   for highlighted house; predicate requires highlighted building transformed.
3. l9 weapon-agnostic predicates + weaponsFired leakage + lab re-resolution. Fixed:
   weapon-specific charging, fires stamped with step index, lab pinned at attach;
   l3 attack requires fraction>=1 dispatch.
4. Mouse users never unlocked audio at title/story. Fixed: DOM gesture unlock wiring
   (menu music starts on title unlock; story music on cards).
5. Story music leaked into Level Select. Fixed: stopMusic on finish.
6. Story panel 4 never shown. Fixed: schedule extended to all 4 crops.
7. Demo phase stall when sim ended. Fixed: phase check regardless of status.
8. Title hotspots misaligned (painted START click missed; More-games click opened
   Credits) and Hats modal unreachable by mouse (z-index 40 vs backdrop). Fixed:
   hotspots re-measured to painted bounds with inset; backdrop z-index 41.
9. Tutorial overlays stayed over Victory modal. Fixed: hide+release on victory/defeat.
10. Real-pointer (CDP hit-tested) regressions added for lock, title hotspots, Hats
    card, victory overlay hiding — suite previously used DOM .click() shortcuts that
    masked findings 1/2/8.

## Dropped / accepted

- l4 first-upgrade completion and l8 single-freeze: sprint-specified simplifications.
- l1 highlight-capture soft-lock except Skip: unreachable in real play (l1 has no bots);
  Skip/defeat recovery exists (swarm-verified).
- storySeen shown once (persisted at story start): recorded deviation from AS3
  replay-until-first-score routing (Todo/attention.md).
- Pause→Levels→Escape frozen-sim quirk: pre-existing base behavior, unchanged.
- Sponsor art painted in extracted title frame but inert (no outbound links):
  owner default recorded; strip-or-keep is a user call at final review.

## Coordinator reruns at final head

npx tsc --noEmit 0; npm run build 0; strict test:sim ok; verify_browser.mjs exit 0
(93 checks incl. S5-fix real-pointer regressions, ALL CHECKS PASSED, no leftover
processes). Earlier parallel-load attempt failed the S2-T5 music poll under three
concurrent Chromes; solo rerun passes.

## Verdict

PASS with disclosed reduced model diversity and the concurrent-actor incident above
(recognized, stray edits reverted and grep-verified absent at head). All verified
findings fixed and rerun. Local branch sprint-5-tutorials-story is the PR stand-in.
