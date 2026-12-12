---
sprint: 6
name: polish
status: not-started
tier: M
detail: outline
depends_on: [2, 3, 4]
pr: ""
---

# Sprint 6 — Stretch polish: building states, victory roll-up, quality setting

## Goal

Optional fidelity backlog that must not jeopardize earlier sprints: building expression
states, unit flight dressing, the final-blow impact beat and original victory sequence,
a quality setting, and housekeeping (PWA cache versioning, manual device checklist).
Each item is independently droppable; park anything that stops earning its place.

## Entry criteria

- [ ] Sprints 2–4 verified (FX layers, sounds incl. tick/good/star pieces, AI stable, save live).
- [ ] Each candidate item re-checked against current evidence at entry; drop items already covered.

## Depends on

Sprint 2 (audio/FX), Sprint 3 (stable AI soak surface for visual checks), Sprint 4 (`SaveStateV2` for the persisted quality setting in T5).

## Tasks

- [ ] **S6-T1 — Unit flight dressing** (route: visual-parity)
  - Wire preloaded-but-unused `jelly_bubble.svg` around launching/arriving units (AS3 `λ` bitmap bubble), flight squash-stretch from `class_169.method_481` frame tweens (1→9→29→39 frames), and launch count tween 1→n (`method_239`). Renderer-only; sim untouched.
- [ ] **S6-T2 — Building state subset (native)** (route: visual-parity)
  - Native subset of AS3 states (`class_113/125/128`): sleep `Zzz` for neutrals idle >5s, `help`/panic when incoming enemy strength >90% of building strength, rejoice bob on capture + level-start player cheer. Full SWF state timelines (`type_lLevel_<state>`) only if Sprint 5 extraction tooling makes conversion cheap; otherwise layered DOM/Pixi cues, decided at entry.
- [ ] **S6-T3 — Final-blow impact beat before Victory** (route: feature)
  - Today the victory modal opens the first frame after the last enemy building falls, so the player never sees the capture land. Match the original: on victory (not defeat), hold a short beat (~0.7s, AS3 `class_30.method_112` victory delay) between the final capture and the modal, showing a clear impact sign on the fallen building — its capture `fight` cue (existing capture burst/ring/jiggle, amplified or the T2 state cue when landed) held readable during the beat while the renderer keeps animating FX/squash even though the sim has stopped. Input stays inert during the beat. Acceptance sketch: scripted final capture on `l1` — impact FX visible in a +0.3s capture, modal absent before ~0.6s, modal present after the beat; defeat timing unchanged.
- [ ] **S6-T4 — Victory sequence** (route: feature)
  - After the T3 beat: player rejoice, sequential stat roll-up with `tick` sound (`class_121`), star reveal chimes. Defeat path unchanged.
- [ ] **S6-T5 — Quality setting** (route: feature)
  - Pause-menu Low/Med/High mapping of AS3 `StageQuality` to Pixi resolution cap + FX particle limits + `jelly-bubble`/glow toggles; persisted in save; default High. Verify FPS pill (`?fps=1`) shows the gain on the `l19` scene.
- [ ] **S6-T6 — PWA cache versioning and device checklist** (route: refactoring)
  - Bump/virtualize `sw.js` cache name with build hash; document manual checks (iOS Safari gesture audio-unlock, viewport/resize, real-device frame rate) in evidence with pass/fail per device class available.
- [ ] **S6-T7 — Full-matrix browser sweep (Done-condition owner)** (route: feature)
  - Add a `--sweep` mode to `scripts/verify_browser.mjs` loading all 76 levels (`l1`–`l75` + `story`) at phone-landscape size: each must reach a running sim with 0 console errors and 0 failed requests; save a contact-sheet capture. This owns the Done condition's load claim (Sprint 3 T7 owns the sim-run claim).

## Exit criteria

- [ ] Every task ticked with evidence once expanded to full detail at entry; dropped items recorded as parked with reasons (status `partial` rules apply only if the sprint is entered).
- [ ] Checks: `npx tsc --noEmit`, `npm run build`, `npm run test:sim`, `node scripts/verify_browser.mjs` → all exit 0 (local CI substitute), recorded in evidence.
- [ ] Real surface driven: before/after captures for each landed item at phone landscape; FPS numbers reported with the benchmark-checklist caveats (SwiftShader ≠ hardware GPU).
- [ ] Contracts preserved: quality setting additive in save (default High for older saves).
- [ ] deslop and no-comments passed on the diff.
- [ ] Interrogate completed, `docs/sprint-evidence/sprint-6/interrogate.md` saved with a verdict.
- [ ] PR: none opened (local-only). Local branch `sprint-6-polish` recorded as the PR stand-in.

## Out of scope

Any remaining AS3 state-timeline parity beyond the T2 subset, multiplayer, leaderboards, new levels/content.

## References

AS3: `class_169.as` (bubble/wobble/count tween), `class_125.as` + `class_113.as` (states; capture plays `fight`), `class_128.as` (sleep/help/idle scheduler), `class_30.as` (0.7s victory delay before the modal, rejoice), `class_121.as` (roll-up + tick). `public/sw.js` current cache `jellygo-v1`. Port today: `hud.ts` opens the result modal on the first victory frame.

## Log

### 2026-12-13 — Planning (outline)

Tier M: presentation-only work on frozen contracts. Expand at entry; items may be dropped without blocking the done condition if earlier sprints record them as covered.

### 2026-12-13 — Added S6-T3 final-blow impact beat

Owner request: show the impact on the last fallen enemy building and wait briefly before Victory, as the original does. Added as its own task ahead of the victory roll-up (now T4); later tasks renumbered T4–T6 → T5–T7.
