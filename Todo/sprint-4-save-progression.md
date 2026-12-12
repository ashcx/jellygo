---
sprint: 4
name: save-progression
status: not-started
tier: L
detail: outline
depends_on: [1, 2]
pr: ""
---

# Sprint 4 — Save store, achievements, hats, and progression (sandbox-default)

## Goal

Persistent campaign state matches the original (`class_27/46/53`): versioned save with
migration, lifetime stats driving all 18 achievements, unlockable hats, sequential level
progression with skip tokens and an ending screen — but **sandbox-unlocked by default**
(user decision 4): everything is playable/selectable unless the player opts into gating.

## Entry criteria

- [ ] Sprints 1–2 verified (exact counters available: kills, upgrades cost, lab uses, captures, fort kills).
- [ ] `SaveStateV2` schema sketched in orchestration Contracts; legacy keys inventoried (`jellygo_stars_v1`, `jg_sfx`, `jg_music`, unpersisted hat).

## Depends on

Sprint 1 (accurate stat counters), Sprint 2 (achievement/dialog sounds extracted).

## Tasks

- [ ] **S4-T1 — `save.ts`: versioned store, migration, sandbox flag** (route: feature)
  - Freeze `SaveStateV2 {version, topScores, bestStars, lifetimeStats, achievements, hat, newHats, sandboxUnlock=true, skipped[], storySeen, totalScore derived}`; migrate legacy keys once; corrupt/quota `localStorage` → defaults with 0 uncaught errors; `resetProgress()`; hat persists across reload (quick win lands first in this sprint). Boundary-validated parsing (`boundary-discipline`).
- [ ] **S4-T2 — Lifetime counters and 18 achievements with toast + gallery** (route: feature)
  - Declarative table from `class_48/class_53`: 12 cumulative (bonuses 3/Lucky, created barracks 30/Builder, forts 5/Defender, labs 10/Scientist, captured neutral 70/Conqueror, captured total 300/Warrior, freezes 10/Ice age, captures 20/Capturer, infects 15/Pandemic, produced 30000/Commander, fort kills 1000/Marksman, upgrades cost 5000/Architect), 3 per-level maxed (Factory/Stronghold/Mass destruction), 3 campaign (Student `l10`, King `l45`, Hero `l75`). Queued toast (pointer-events none, fade near cursor on mouse), 2-page gallery modal from pause + level select, `achievement` sound.
- [ ] **S4-T3 — Hats: 4 standard + 12 gated, sandbox override** (route: feature)
  - Standard: horns/angel/emo/fbi (`class_54.const_103`); gated mapping `const_31` (student→Student, headband→Marksman, gentleman→Architect, viking→Warrior, comrad→Commander, pirate→Capturer, king→King, napoleon→Conqueror, america→Builder, wizard→Scientist, cowboy→Lucky, helmet→Defender). Locked hats show silhouette + exact requirement text; with `sandboxUnlock` on (default) all are selectable and requirement text still shows. "New Hats!" badge on victory + level select until hats modal opened. Boss `boss_pirate` remains bot-only.
- [ ] **S4-T4 — Level select: progression, total score, native previews** (route: feature)
  - 5 pages × 15; sequential unlock (`l1` or previous completed/skipped) applies **only when sandboxUnlock is off**; total score = sum of top scores; current-level marker; hover preview rebuilt natively as a canvas/SVG mini-map from `levels.json` building positions/colors (efficient native alternative per decision 3; not the 75 extracted screenshots). Locked state (when gating on) shows lock + greyed mini-map.
- [ ] **S4-T5 — Skip tokens and ending screen** (route: feature)
  - 5 skip tokens (`class_27.const_95`): pause/defeat Skip removes current level from progression (no score/stars), forbidden on `l45`, `l75`, final, and already-completed levels; beating a skipped level refunds its token and clears the skip. Beating `l45` or `l75` opens the ending modal with lifetime stats (`class_25` fields) before returning to level select.

## Exit criteria

- [ ] Every task ticked with evidence once expanded to full detail at entry; Log entries per task.
- [ ] Checks: `npx tsc --noEmit`, `npm run build`, `npm run test:sim`, `node scripts/verify_browser.mjs` → all exit 0 (local CI substitute), recorded in evidence.
- [ ] Real surface driven: migration, corrupt-save boot, locked/unlocked hats, skip+refund, ending modal captures at desktop + phone landscape/portrait.
- [ ] Contracts preserved: legacy keys migrated, never deleted silently; sandbox flag is a pure read-time display gate (toggling never mutates earned stars/achievements).
- [ ] deslop and no-comments passed on the diff.
- [ ] Interrogate completed, `docs/sprint-evidence/sprint-4/interrogate.md` saved with a verdict.
- [ ] Swarm live lanes passed (corrupt/quota storage fuzz, rapid modal navigation, skip/refund races).
- [ ] PR: none opened (local-only). Local branch `sprint-4-save-progression` recorded as the PR stand-in.

## Out of scope

Tutorial scripting and title/story flow screens (Sprint 5), hosted leaderboards/Kongregate (dead platform), cloud sync.

## References

AS3: `class_27.as` (save fields, `method_197` skip rules, `method_165` unlocks, `method_247` next-level), `class_53.as` (counters/thresholds), `class_48.as` (18 names), `class_54.as` (hat tables), `class_105` (hats UI copy), `class_25` (ending), `class_32` (level select). Decision 4 (sandbox default) in `Todo/attention.md`.

## Log

### 2026-12-13 — Planning (outline)

Tier L: introduces the first persisted data schema and migration. Expand to full detail at entry; freeze `SaveStateV2` in T1 before consumers.
