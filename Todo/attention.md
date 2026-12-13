# Attention — user decisions, defaults, blockers

## User decisions (2026-12-13, binding overrides)

1. **Input model unchanged.** Chain-drag, tap-tap, marquee, rapid follow-up dump, touch
   peek, ALL button, and right-thumb upgrade stay as-is. Sprints may only add guards/
   feedback around them (Sprint 2). Alternative rejected: reverting to AS3
   click-select/double-click.
2. **2× speed picker kept. Restart Yes/No confirm restored** (button and `R` key; sim
   pauses while the confirm is open). Alternative rejected: instant restart.
3. **Native rebuilds preferred; extraction where rebuild is not possible.** Tutorials:
   native controller with extracted text/art. Story: native sequence over the live sim.
   Level previews: native mini-maps from `levels.json`. Alternative rejected: playing
   extracted SWF timelines verbatim.
4. **Sandbox-unlocked by default.** `sandboxUnlock=true` in `SaveStateV2`: all levels and
   hats usable out of the box; sequential locking/hat gating applies only when the player
   opts in. Earned stars/achievements still tracked. Alternative rejected: AS3 gating default.
5. **Local-only git for now.** No push/PRs/merge; sprint gates record verified local
   branches. PR workflow begins when the user configures a remote.

## Defaults applied (reversible, tell me to change)

- **Aim-line style:** reuse the existing dotted-arrow renderer extended to mouse-mode
  `selectedIds`, with a 0.6-alpha target halo (AS3 magnitudes). Alternative: solid 3px
  AS3 lines. Sprint 2 task S2-T1.
- **Radial minimum:** meet the existing verify assertions (≥50px buttons, ≥14px gaps on
  phone) by widening slot offsets responsively. Alternative: relax the test to 44px.
  Sprint 0 task S0-T5.
- **Fort targeting:** intended AS3 behavior (minimum `distanceRemaining`), not the literal
  decompiled `return` of the last element. Sprint 1 task S1-T5.
- **Busy/half-width constants:** measured from the SWF in the Sprint 0 spike; if a value
  cannot be measured, Sprint 1 parks that item (`[~]`) instead of guessing. S0-T6/S1-T4/T7.
- **Story routing:** first Play with no saved scores → story → level select; later Plays
  go straight to level select; `?level=` always bypasses. Sprint 5.
  Deviation (S5-T4, deliberate): routing keys off `SaveStateV2.storySeen` instead of
  AS3's no-scores check (`Main.as` class_24 -> class_31 only when `stats.method_253()` is false).
  `storySeen` is persisted at story start, so a mid-story reload does not loop the intro.
- **Professor character:** extracted SVG frames if conversion is clean (Sprint 5 spike),
  else a native SVG/CSS character in the same bottom-strip layout.
- **Tooling installs:** ffdec (SWF extraction) permitted as dev tooling in Sprints 0/5
  spikes; no runtime dependencies without a decision row.

## Blockers

None at plan time. Independent-review availability is re-checked at each sprint gate;
if no independent reviewer can run, the gate records `BLOCKED: independent review`
per scrum-mode rules and shipping stays closed for that sprint.
- **Story replay:** AS3 replays the intro on every menu Play until the first score exists (`method_253`). Port deviation (Sprint 5 T4): `storySeen` persisted at story start, shown once. Reversible: remove the flag check to restore AS3 routing.
