# Sprint 2 gate — interrogate + swarm

- Intent: mouse aim lines for selectedIds (touch unchanged), stale-selection prune +
  invalid-send error, modal hotkey guards + consistent Escape, restart Yes/No confirm
  (button + R, sim paused), 18 missing sounds (47 total) + music rotation/duck/fades,
  derived charging state (no counters), friendly-reinforcement silence, fort-range
  layer + distinct lab beams + gravity droplets + missile gloss split.
- Base `ce2c852` → head `6b91afa` (branch sprint-2-input-audio-fx, worktree jellygo-s2).
- Reviewers: correctness seat (muse-ember) FAIL-WITH-FINDINGS (3 proven); journeys seat
  covered by the same reviewer's browser probes plus owner captures coordinator-read
  (aim-lines, restart-confirm, fort-zorder, missile-gloss). Deepseek/qwen
  dispatches unavailable (provider credits) — both seats ultimately muse-ember,
  diversity not established, disclosed. Comment-sicko (muse): 1 kill (deleted 6b91afa),
  1 hold kept (hud bubble-phase why-comment, load-bearing for FIX1).
- Swarm lane (worker, live browser): hotkey spam under pause/levels/victory PASS (29 checks),
  restart-confirm abuse PASS (25), charging-audio fuzz PASS (44: switch x5, pause x3,
  capture-of-charging-lab, level-switch mid-charge x3, ends null), resize storm PASS (8).
  Lane also observed gameplay running behind levels modal -> FIX4.

## Verified findings and fixes (fix round d432e82..d3efc1a + 6b91afa)

1. Restart-confirm outside click dispatched selected troops (capture-phase dismiss
   unpaused before canvas handler). Fixed root-cause: bubble-phase dismiss + InputController
   modal gate on pointerdown/pointerup. Regression FIX1 proves n/units unchanged.
2. Chain-drag sources never pruned on mid-drag capture (ring/aim residue). Fixed:
   chainIds through same stale filter. Regression FIX2.
3. No key-repeat guard (held F/Escape flip-flop). Fixed: e.repeat early return. FIX3.
4. Sim ran behind levels modal. Fixed: ticker holds while currentModal==='levels'. FIX4.
5. One narrating field comment (textures.ts) deleted per comment-sicko.

## Dropped / accepted

- Touch aim-line leak: pointerWorld survives tap but rendering gated to mouse mode. Inert.
- Story music special case: faithful (AS3 story scene plays story_music, not loop.0).
- Pause/victory/defeat restart buttons remain immediate: matches AS3 wiring
  (confirm only on quick_restart_btn), recorded deviation.
- 15 extracted sounds preloaded without speculative wiring: only grounded uses added.
- CDP "Not attached" first-attempt flakes (driver timing, seen on S0/S1/S2): retries pass.

## Coordinator reruns at final head

npx tsc --noEmit 0; npm run build 0; strict test:sim ok; verify_browser.mjs exit 0
(57 checks incl. FIX1-FIX4, ALL CHECKS PASSED). Comment-sicko clean after 6b91afa
(hud bubble-phase why-comment retained deliberately).

## Verdict

PASS with disclosed reduced model diversity. All verified findings fixed and rerun.
Local branch sprint-2-input-audio-fx is the PR stand-in.
