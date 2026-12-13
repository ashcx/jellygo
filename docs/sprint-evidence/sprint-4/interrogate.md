# Sprint 4 gate — interrogate + swarm

- Intent: SaveStateV2 + legacy migration + sandboxUnlock default true; sim levelStats
  counters at source; 18 declarative achievements + toast + gallery; gated hats with
  sandbox override + New-Hats badge; 5x15 progression level select with native minimap
  previews; skip tokens with refund; ending screen after first l45/l75 beat.
- Base `8f016ff` → head `daa6d23` (branch sprint-4-save-progression, worktree jellygo-s4).
- Reviewers: correctness seat FAIL-WITH-FINDINGS (5 proven, all fixed); journeys seat
  FAIL-WITH-FINDINGS (deep-link gating, ending-rig disclosure, minimap plural, hats
  phone density — all fixed); swarm worker lane A PASS (storage fuzz), B FAIL
  (skip race 3 tokens, pause-toggle inversion), C PASS (toast click-through/gallery).
  All seats muse-ember (deepseek/qwen credit-exhausted) — diversity not established,
  disclosed. Comment-sicko: 7 banner comments in driver deleted (daa6d23); production clean.

## Verified findings and fixes (fix round 7ec3733..daa6d23)

1. Story demo polluted lifetime stats (live processAchievements/record path on story
   level; 60s probe produced 457 produced / 713 killed). Fixed: story guard in main;
   browser probe proves lifetime byte-identical after 60s story stepSim.
2. Merge dumps counted as moves (AS3 method_459 merge dispatches no counted signal).
   Fixed; regression launch+merge = moves 1.
3. lifetime.stars accumulated per victory incl replays. Fixed: no accumulation;
   ending Stars row = sum(bestStars) (assertion updated to match).
4. Future-version (v>2) save silently overwritten + legacy resurrected over it.
   Fixed: persist() no-op until explicit resetProgress().
5. sanitizeRecord dropped 0 topScores (breaks AS3 `in` completed semantics) and kept
   invalid skipped ids. Fixed both filters.
6. ?level= boot deep-link bypassed sandbox-off locking. Fixed: boot path gates to
   first-uncompleted when locked; __jellygo.loadLevel test surface stays open.
7. Skip race: triple-click during async loadLevel burned 3 tokens (l1,l2,l3) and
   inverted pause parity. Fixed: loading guard in main for skip + togglePause.
   Regression: pipelined triple-click = exactly 1 token.
8. Sim held behind levels modal (swarm observation from S2 carried): ticker gate on
   currentModal==='levels' (landed in S2 fix round, verified here).
9. Hats phone glyphs 24px/7.5px: raised to 34px icons / 9px requirement text, no clipping.
10. Evidence honesty: t6.txt discloses ending.png forced-win rig (all-blue flip +
    stepSim 0.2; routing proven, stats are rig artifacts); l75 minimap has exactly one
    blue building (plural claim corrected).

## Dropped / accepted

- Multi-jump cumulative crossing, per-level maxed reset, campaign triggers, migration
  (stars only, no fabricated scores), quota/corrupt handling, sandbox toggle purity:
  all verified by correctness seat probes.
- Ending first-time derivation via campaign achievement held (no extra field): accepted.
- completed() including skipped levels matches AS3 method_102.
- CDP detach + S2-T5 victory-fade timing flakes on some attempts: retries pass; documented.

## Coordinator reruns at final head

npx tsc --noEmit 0; npm run build 0; strict test:sim ok; verify_browser.mjs exit 0
(77 checks on retry after CDP flake, ALL CHECKS PASSED).

## Verdict

PASS with disclosed reduced model diversity. All verified findings fixed and rerun.
Local branch sprint-4-save-progression is the PR stand-in.
