# Jelly Go! orchestration plan

The TypeScript/PixiJS rebuild of Jelly Go! (`/home/user/jellygo`) is brought to verified
parity with the decompiled Flash original for one player: someone opening the modern web
build should get the same game, the same campaign, and the same feel, on desktop and touch.
User goal in one sentence: finish the port to 1:1 behavioral, AI, audio, visual, and campaign
parity while preserving the modern touch UX that already works.

## Done condition

All sprints verified on local branches (local-only until a remote is configured), with
`npx tsc --noEmit`, `npm run build`, `npm run test:sim`, and
`node scripts/verify_browser.mjs` green at the final head; simulation routing failures at
0/466 wall-level probe pairs (strongest-blue → every-other-building per wall level, defined
in Sprint 1 S1-T1); Levels 1–75 plus story load with 0 console errors/failed requests in the
Sprint 6 browser sweep and run 30s stall-free in the Sprint 3 sim soak, with scripted
end-to-end wins on representative levels through the real browser driver at desktop, iPad,
and phone-landscape sizes.

## Permissions

The agent may do only what is marked yes. Everything else waits for the user.

| Action | Allowed |
| --- | --- |
| Create branches and commits | yes |
| Push sprint branches | no (local-only per user decision, 2026-12-13) |
| Open and update PRs | no (deferred until a remote is configured; each sprint gate records the local branch as the PR stand-in) |
| Merge PRs | no (stop at verified; the user lands) |
| Install dependencies | yes (dev/test tooling only, e.g. ffdec for asset extraction) |
| Network calls in tests | no |
| Spend money or call paid APIs | no |
| Deploy or touch production | never |
| Delete data, force-push shared branches, message customers | never |

Base branch: `main` (created in Sprint 0). PR strategy: stacked local branches on the
predecessor when a sprint builds on it, off `main` otherwise. Forge: none yet; revisit
when the user configures a remote.

## Contracts

| Contract | Frozen by | Consumers |
| --- | --- | --- |
| `Rng` type and injection points (`GameSimulation`, `AIManager` constructors) | Sprint 0 | `test_sim_ai.mjs`, Sprints 1–3 |
| Room/busy/half-width measurement report (SWF clip frame counts + jelly widths) | Sprint 0 spike | Sprint 1 |
| `WaypointNode {id,x,y,isBuilding}`, `UnitEntity.phase += 'bursting'`, `BonusEntity` landing fields, `BuildingEntity.busyTimer`, `SimEvent += 'decay'` | Sprint 1 | Sprints 2, 3, 6 |
| Derived charging-audio state (no counter drift) | Sprint 2 | Sprint 6 |
| Collection helpers (`buildingStrength`, centrality sort, Voronoi territories) in `pathfinding.ts` | Sprint 3 | Sprint 3 bots, Sprint 5 story |
| `SaveStateV2` schema incl. `sandboxUnlock` default `true`, migration from `jellygo_stars_v1`/`jg_sfx`/`jg_music` | Sprint 4 | Sprint 5 |
| `SaveStateV2` frozen fields (S4-T1): `version:2, topScores, bestStars, lifetime (class_46 fields), achievements[], hat, newHats, sandboxUnlock (default true), skipped[], storySeen, sfx, music` under key `jellygo_save_v2`; legacy keys migrated, never deleted | Sprint 4 T1 | S4-T3..T6, Sprint 5 |
| Tutorial step data format (`tutorials.json` from SWF extraction spike) | Sprint 5 | Sprint 5 controller |

## Sprint graph

| Sprint | Outcome | Tier | Depends on | Parallel with |
| --- | --- | --- | --- | --- |
| 0 | Repo, seeded test harness, green baseline | L | none | none |
| 1 | Core simulation, pathfinding, scoring, bonus parity | L | 0 | none |
| 2 | Input guards, restart confirm, audio engine, FX layers | L | 1 | none |
| 3 | 1:1 AI across all 7 bot personalities | L | 1 | none |
| 4 | Save store, achievements, gated hats, progression (sandbox-default) | L | 1, 2 | none |
| 5 | Tutorials, title/story flow, credits (native rebuilds) | L | 2, 3, 4 | none |
| 6 | Stretch polish: building states, victory roll-up, quality setting | M | 2, 3, 4 | none |

## Verification surface

Build: `npm run build`. Typecheck: `npx tsc --noEmit`. Fast sim/AI tests: `npm run test:sim`
(built in Sprint 0; does not exist yet and baseline confirms `Missing script`).
Browser driver: `node scripts/verify_browser.mjs` (serves `dist/` on vite preview :4188,
headless Chrome CDP :9229, exercises `window.__jellygo`). Asset extraction:
`python3 scripts/prepare_assets.py`, `npm run extract`. No project `verify` skill exists;
Sprint 0 records the driver procedure in its evidence. Real-device Safari is out of the
automated surface; Sprint 6 carries a manual checklist.

## Stop conditions

The run stops and writes to `Todo/attention.md` when: the done condition holds; every
remaining sprint is blocked; a hard stop fires (an irreversible action is needed, the repo
state contradicts the plan in a way a replan cannot fix, or a tier gate cannot run its
independent review).

## Global rules

User decisions (2026-12-13) override AS3 where they conflict:
(1) the current modern input model (chain-drag, tap-tap, marquee, rapid follow-up, touch
peek, ALL button, right-thumb upgrade) does not change;
(2) 2× speed picker stays, AS3 restart Yes/No confirm is restored;
(3) prefer efficient native rebuilds close to the original; extract/convert original
assets only where a rebuild is not an option (tutorials text/art, story art);
(4) progression and hats default sandbox-unlocked (`sandboxUnlock=true`), gating is opt-in;
(5) local-only git for now, PRs later.
No new runtime dependencies without a decision row in `.audit/scrum.tsv`.
Kongregate API, sponsor/more-games links, and the GamesOne splash stay out of scope.
