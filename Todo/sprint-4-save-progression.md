---
sprint: 4
name: save-progression
status: verified
tier: L
detail: full
depends_on: [1, 2]
pr: "local:sprint-4-save-progression"
---

# Sprint 4 — Save store, achievements, hats, and progression (sandbox-default)

## Goal

Persistent campaign state matches the original (`class_27/46/53`): a versioned save with
legacy migration, lifetime stats driving all 18 achievements, achievement-gated hats,
sequential level progression with skip tokens and an ending screen — with
**sandbox-unlocked as the default** (user decision 4): everything playable/selectable
unless the player opts into gating. Earned stars/achievements are always tracked honestly.

## Entry criteria

- [x] Sprints 1–2 verified at stack head (exact sim counters available; achievement/dialog/restar​t sounds extracted).
- [x] Legacy keys inventoried: `jellygo_stars_v1` (hud), `jg_sfx`, `jg_music` (audio); hat currently unpersisted.
- [x] Baseline recorded: `docs/sprint-evidence/sprint-4/baseline.txt` (fresh-profile boot: hat lost on reload, all levels open, no achievements UI).

## Depends on

Sprint 1 (accurate counters), Sprint 2 (sounds). Sprint 3 AI (for winnability timings) already at head.

## Tasks

- [x] **S4-T1 — `save.ts`: versioned store, migration, sandbox flag, hat persistence** (route: feature)
  - Files: `src/game/save.ts` (new), `src/game/types.ts`, `src/main.ts`, `src/ui/hud.ts`, `src/game/audio.ts` (may write); `scripts/test_sim_ai.mjs` (may write)
  - Shape: freeze `SaveStateV2 {version:2, topScores:Record<string,number>, bestStars:Record<string,number>, lifetime: LifetimeStats, achievements:string[], hat:string, newHats:boolean, sandboxUnlock:true, skipped:string[], storySeen:boolean}` in this task before consumers. Pure store module with injected storage adapter (`{getItem,setItem}`; default localStorage) so node tests run it DOM-free. Migration: `jellygo_stars_v1`→bestStars (topScores derived only where stars exist: store stars, score stays 0 until beaten — do not fabricate scores), `jg_sfx/jg_music` read through same adapter at boot then written into v2 on next save (legacy keys left intact). Corrupt JSON / throwing storage → defaults, `onError` callback counted, never throws. `resetProgress()` clears to defaults (keeps audio prefs). Persistence triggers: hat change, level end (victory/defeat recorded by T2 wiring), achievement unlock, sandbox toggle, skip use/refund. Hat from save applied at boot (fixes reload loss).
  - Accept: **Given** legacy `jellygo_stars_v1={l1:3,l9:2}` and `jg_sfx=0`, **when** the store loads, **then** bestStars carried over, sfx disabled, sandboxUnlock===true, and a subsequent save writes parseable v2; **given** corrupt `jellygo_save_v2='{broken'`, **when** boot runs, **then** defaults load with 0 uncaught errors; **given** hat set to `king` then page reload, **then** blue buildings wear king.
  - Verify: `npm run test:sim` → save suite green (migration/corrupt/quota-throwing fake storage/reset); `node scripts/verify_browser.mjs` → reload-persistence scenario green.
  - Evidence: `docs/sprint-evidence/sprint-4/t1.txt`
- [x] **S4-T2 — Sim lifetime counters (`levelStats`)** (route: feature)
  - Files: `src/game/simulation.ts`, `src/game/types.ts`, `scripts/test_sim_ai.mjs` (may write)
  - Shape: add `levelStats` to `GameSimulation` mirroring AS3 `class_46` fields for player-blue attribution exactly as `class_53`: `created_barracks/forts/labs` (transform by blue), `upgrades`, `upgrades_cost` (existing counters move here; snapshot keeps exposing them), `jellies_produced` (sum of production gains credited in `updateProduction` for blue buildings only — note AS3 counts produced via `var_286` on any blue building incl. overflow-clamped amounts actually added), `jellies_killed` (existing `enemiesKilled` semantics from Sprint 1 — single source, no double count), `jellies_killed_fort` (existing), `lab_freezes/lab_captures/lab_infects` (blue lab fires), `bonuses` (blue bonus activations, once per bonus), `captured_neutral`, `captured_total` (blue captures of non-neutral), `maxed_barracks/forts/labs` (blue upgrades reaching max level, per-level), `moves` (blue unit launches). Counters increment at the source inside sim methods; events unchanged.
  - Accept: **Given** a scripted `l9` sequence (transform house→barracks, upgrade to max on lab, freeze+capture+infect fires, bonus activation), **when** `levelStats` is read, **then** each counter equals the hand-derived AS3 expectation in the test (literals from setup, not from sim helpers).
  - Verify: `npm run test:sim` → counters suite green.
  - Evidence: `docs/sprint-evidence/sprint-4/t2.txt`
- [x] **S4-T3 — Achievements: declarative table, live evaluation, toast + gallery** (route: feature)
  - Files: `src/game/achievements.ts` (new), `src/game/save.ts`, `src/main.ts`, `src/ui/hud.ts`, `src/ui/styles.css`, `scripts/test_sim_ai.mjs`, `scripts/verify_browser.mjs` (may write)
  - Shape: declarative `ACHIEVEMENTS` table (id name, kind cumulative|perLevel|campaign, threshold, hatId?) encoding all 18 from `class_48/class_53`: cumulative (bonuses 3 Lucky, created_barracks 30 Builder, created_forts 5 Defender, created_labs 10 Scientist, captured_neutral 70 Conqueror, captured_total 300 Warrior, lab_freezes 10 Ice age, lab_captures 20 Capturer, lab_infects 15 Pandemic, jellies_produced 30000 Commander, jellies_killed_fort 1000 Marksman, upgrades_cost 5000 Architect), per-level maxed (Factory 5 barracks, Stronghold 3 forts, Mass destruction 2 labs in one level), campaign (Student beat l10, King beat l45, Hero beat l75). Evaluation: main diffs sim `levelStats` per frame into save lifetime (perLevel kinds evaluated per level), crossing a threshold appends achievement + sets newHats if mapped hat, persists immediately, queues toast. Toast: bottom-left card, `pointer-events:none`, fades to 0.1 alpha within 100px of mouse (mouse only), `achievement` sound, queue shifts after 6s. Gallery: 2-page modal (9+9) from pause menu button and level-select button, unlocked full-color vs greyed with requirement text, page dots/arrows (`scroll` sounds).
  - Accept: **Given** lifetime `jellies_produced` at 29999 then a +1 production tick, **when** the frame processes, **then** Commander unlocks exactly once, toast shows, save persists it across reload, and re-crossing does not re-toast; **given** `l10` victory, **then** Student unlocks and `student` hat becomes available (T4).
  - Verify: `npm run test:sim` → predicate suite green for all 18 (boundaries ±1); `node scripts/verify_browser.mjs` → toast + gallery scenario green at phone size (no overlap with thumb controls).
  - Evidence: `docs/sprint-evidence/sprint-4/t3.txt`, `docs/sprint-evidence/sprint-4/achievements.png`
- [x] **S4-T4 — Hats: gated UI with sandbox override and New-Hats badge** (route: feature)
  - Files: `src/ui/hud.ts`, `src/ui/styles.css`, `src/game/save.ts`, `src/main.ts`, `scripts/verify_browser.mjs` (may write)
  - Shape: HAT_LIST gains requirement metadata from `class_54.const_31`: 4 standard (horns, angel, emo, fbi) always available; 12 gated hats locked visuals (desaturated silhouette via CSS filter on same SVG) + exact requirement text (`Please, unlock the 'X' achievement.` / `The achievement 'X' is unlocked.` / `Standard hat.` / `No hat.` per `class_105` copy). With `sandboxUnlock===true` (default) gated hats are selectable (requirement text still shown); turning sandbox off re-locks unachieved hats (equipped locked hat stays equipped until changed — AS3 select disabled only). `newHats` badge: victory hats button pulse + level-select hats button dot until hats modal opened, then cleared+persisted. Pause settings row gains "Unlock All (sandbox)" toggle reflecting/persisting the flag without touching earned data.
  - Accept: **Given** fresh save with sandbox off, **when** hats modal opens, **then** `king` shows locked + King requirement and cannot be selected; **given** sandbox on (default), **then** king selectable, requirement still displayed; **given** Student unlocked then victory, **then** New-Hats badge shows on victory hats button and clears after opening hats.
  - Verify: `node scripts/verify_browser.mjs` → hat gating/sandbox/badge scenarios green at desktop + phone; captures inspected.
  - Evidence: `docs/sprint-evidence/sprint-4/t4.txt`, `docs/sprint-evidence/sprint-4/hats-locked-unlocked.png`
- [x] **S4-T5 — Level select: progression, total score, native mini-map previews** (route: feature)
  - Files: `src/ui/hud.ts`, `src/ui/styles.css`, `src/game/save.ts`, `src/main.ts`, `scripts/verify_browser.mjs` (may write)
  - Shape: replace current slice/all tabs with AS3 structure: 5 pages × 15, page arrows/dots, current-level marker (next-uncompleted), total score = Σ topScores displayed, stars from save (skipped levels show no stars). Locking (`method_165`: `l1` or previous completed-or-skipped) applies **only when sandboxUnlock is off**; on: all enabled. Locked (gating on) entries disabled with lock affordance and error sound on click (AS3 `button.error`). Hover/focus preview: native canvas mini-map drawn from `levels.json` (building dots colored by owner at level coords, walls as lines) — no screenshot extraction (decision 3). `?level=` deep link and `story` exclusion from grid preserved.
  - Accept: **Given** sandbox off and only `l1` beaten, **when** level select opens, **then** `l2` enabled, `l3+` disabled with lock; **given** sandbox on, **then** all 75 enabled; **given** topScores {l1:125,l2:56}, **then** total reads 181; **given** hover `l75`, **then** mini-map shows boss dot top-right black + blue dot bottom (l75 has exactly 1 blue building).
  - Verify: `node scripts/verify_browser.mjs` → progression/preview scenarios green both sandbox modes; captures at desktop + phone.
  - Evidence: `docs/sprint-evidence/sprint-4/t5.txt`, `docs/sprint-evidence/sprint-4/levelselect.png`
- [x] **S4-T6 — Skip tokens and ending screen** (route: feature)
  - Files: `src/ui/hud.ts`, `src/ui/styles.css`, `src/game/save.ts`, `src/main.ts`, `scripts/test_sim_ai.mjs`, `scripts/verify_browser.mjs` (may write)
  - Shape: 5 skip tokens persisted (`skipped[]` is source of truth; tokens = 5 − skipped.length with refund on later victory removing the entry — AS3 `class_27.method_197/228`). Skip button in pause and defeat modals with remaining count; hidden/disabled on `l45`, `l75`, `story`, and already-completed levels; using it marks current level skipped (no score/stars recorded), advances to next unlocked level (`name_10` logic: next chained level, else first skipped, else first uncompleted). Ending: victory on `l45` or `l75` first transitions to ending modal (17 lifetime stats list per `class_46` fields incl. totals, time, score) with close button, then level select/next as AS3 `class_25` routing; subsequent beats of same level show normal victory only.
  - Accept: **Given** fresh save, **when** skipping `l11` from pause, **then** tokens 5→4, `l12` unlocks, `l11` shows skipped/no stars; **when** `l11` is later beaten, **then** token refunds to 5 and stars recorded; **given** `l45` pause, **then** no skip button; **given** first `l45` victory, **then** ending modal lists lifetime stats before level select.
  - Verify: `npm run test:sim` → skip/refund/ending-trigger predicate suite green; `node scripts/verify_browser.mjs` → skip + ending scenarios green at phone size.
  - Evidence: `docs/sprint-evidence/sprint-4/t6.txt`, `docs/sprint-evidence/sprint-4/ending.png`

## Exit criteria

- [x] Every task ticked with evidence, and the Log has an entry for each.
- [x] Checks: `npx tsc --noEmit`, `npm run build`, `npm run test:sim`, `node scripts/verify_browser.mjs` → all exit 0 (local CI substitute), recorded in `docs/sprint-evidence/sprint-4/checks.txt`.
- [x] Real surface driven: migration, corrupt-save boot, locked/unlocked hats, skip+refund, ending modal captures inspected at desktop + phone landscape/portrait; 0 console errors.
- [x] Contracts preserved: legacy keys migrated, never deleted silently; `sandboxUnlock` is a pure display/selection gate — toggling never mutates earned stars, scores, or achievements (asserted in tests). `SaveStateV2` frozen in T1 and recorded in orchestration Contracts before T3–T6 consumers.
- [x] deslop and no-comments passed on the diff.
- [x] Interrogate completed, `docs/sprint-evidence/sprint-4/interrogate.md` saved with a verdict. PASS, diversity not established (provider credits), disclosed.
- [x] Swarm live lanes passed (storage fuzz PASS, toast PASS; skip race FAIL found and fixed with regression, rerun green).
- [x] PR: none opened (local-only). Local branch `sprint-4-save-progression` recorded as the PR stand-in.

## Out of scope

Tutorial scripting and title/story flow (Sprint 5 consumes `storySeen`), hosted leaderboards/Kongregate, cloud sync, hat *art* changes.

## References

AS3: `class_27.as` (save fields, `method_197/228/165/247/name_10`, topScores), `class_53.as` (counters/thresholds, `method_74` crossing rule), `class_48.as` (18 names), `class_54.as` (hat tables, `const_31/103`), `class_105` (hats UI copy), `class_123` (achievements gallery), `class_111` (toast mouse-fade), `class_25` (ending), `class_32` (level select). Decision 4 (sandbox default) in `Todo/attention.md`.

## Log

### 2026-12-13 — Expansion to full detail (coordinator)

Expanded from outline at sprint entry, grounded in current `hud.ts` (stars-only storage, all-open level modal, ungated hats) and Sprint 1–2 counters/sounds. Tier L: first persisted schema + migration in the program.

### 2026-12-13 — S4-T1 done

Added `src/game/save.ts` (pure `SaveStore` over injected `{getItem,setItem}` adapter; `jellygo_save_v2`, legacy migration, corrupt/quota counted via `onError`/`errorCount`, never throws) and froze `SaveStateV2` in `src/game/types.ts` (brief shape plus `sfx`/`music`, required so legacy audio prefs land in v2 per the task text; recorded in orchestration Contracts). `sandboxUnlock` defaults true; toggling touches only that flag. Top scores are never fabricated from migrated stars (score stays absent until beaten). Wired hat persistence at boot (blue buildings wear saved hat), audio prefs through the store (legacy keys left intact, no longer written), single level-end recording in main (victory/defeat), and `window.__jellygo.getSave()`.
Verify: `npx tsc --noEmit` exit 0; `npm run test:sim` save suite green (`test:sim ok`); `npm run build` exit 0; `JG_EVIDENCE_DIR=docs/sprint-evidence/sprint-4 node scripts/verify_browser.mjs` ALL CHECKS PASSED (migration, v2 write, hat reload, corrupt boot; one flaky CDP reload-detach on first attempt, clean rerun). Evidence: `docs/sprint-evidence/sprint-4/t1.txt`, `baseline.txt` recorded pre-change.

### 2026-12-13 — S4-T2 done

Added `LevelStats` to the sim (`src/game/types.ts`, `simulation.ts`): blue-only counters increment at source (transform created_*, upgrade/maxed_*, production actually added, lab weapon fires, bonus activation, captures split neutral/total, unit launches incl. merge dumps). Legacy fields (`upgrades`, `upgradesCost`, `enemiesKilled`, `enemiesKilledFort`, `capturedNeutral`) are now accessors over `levelStats` — single source, snapshot unchanged. No level ships both a blue house and blue lab, so the scripted l9 probe captures/settles entities by direct setup then drives real sim methods; expected values are hand-derived literals (costs 5/15/20/5+10+20+30 = 105, kills 10 assault + 37 freeze + 20 capture = 67).
Verify: `npx tsc --noEmit` exit 0; `npm run test:sim` counters suite green (`test:sim ok`). Evidence: `docs/sprint-evidence/sprint-4/t2.txt`.

### 2026-12-13 — S4-T3 done

Added `src/game/achievements.ts` (declarative 18-row table in AS3 order: 12 cumulative, 3 per-level, 3 campaign; hat mapping inverted from `class_54.const_31`; pure `evaluateUnlocks`). Main diffs sim `levelStats` per frame into lifetime, evaluates, persists unlocks immediately, sets `newHats` for hat-mapped achievements, queues toasts, plays `achievement`. Hud toast: bottom-left, `pointer-events:none`, 6s queue, fades to 0.1 within 100px of mouse (mousemove only). Gallery: 2-page 9+9 modal from pause (level-select entry lands in T5), greyed locked cards with requirement text, arrows/dots with scroll sounds, returns to pause.
Capture fix (clear mistake, logged): at 852×393 the gallery third row/footer fell below the fold and the toast covered a card — added compact-height modal sizing and dismiss the toast when the gallery opens; re-inspected `achievements.png` clean.
Verify: `npx tsc --noEmit` exit 0; `npm run test:sim` 18-predicate boundary suite green; browser ALL CHECKS PASSED (Commander 29999→30000 exactly once + toast + reload persistence, l10→Student, gallery pages; driver startup CDP detach and one pre-existing S2-T4 timing flake seen on failed attempts, passing run recorded). Evidence: `docs/sprint-evidence/sprint-4/t3.txt`, `achievements.png`.

### 2026-12-13 — S4-T4 done

Hats modal now carries `class_54.const_31` metadata: 4 standard hats always available, 12 gated hats show exact `class_105` copy (`No hat.` / `Standard hat.` / `The achievement 'X' is unlocked.` / `Please, unlock the 'X' achievement.`), greyed silhouette when locked. Sandbox on (default) makes gated hats selectable with requirement text still shown; sandbox off re-locks unachieved hats (click plays `button_error`, equipped locked hat stays equipped). Opening hats clears+persists `newHats`; victory hats button shows a pulsing badge dot while set (level-select dot lands in T5). Pause footer gains Achievements + `UNLOCK ALL ON/OFF` sandbox toggle (persists flag only, earned data untouched — asserted).
Capture fix (clear mistake, logged): phone hats third row clipped below the fold; added compact-height hat CSS placed after the base hat rules (first placement lost the cascade) and re-inspected both captures clean.
Verify: `npx tsc --noEmit` exit 0; browser (desktop + phone) ALL CHECKS PASSED. Evidence: `docs/sprint-evidence/sprint-4/t4.txt`, `hats-locked-unlocked.png`, `hats-locked-unlocked-phone.png`.

### 2026-12-13 — S4-T5 done

Replaced slice/all tabs with AS3 structure: 5 pages × 15, arrows + dots (scroll sounds), next-uncompleted marker (`SaveStore.markerLevel`, opens on its page), total score ΣtopScores, stars from save (skipped show SKIPPED, no stars). Locking (`method_165` via `SaveStore.isUnlocked`) applies only when sandbox is off; locked cards are greyed with lock affordance and play `button_error` on click. Header gains Achievements and Hats (New-Hats dot) buttons; hats returns to level select. Hover/focus preview draws a native canvas mini-map from `levels.json` (owner-colored building dots, wall lines, LOCKED overlay when gated), defaulting to the marker level. `?level=` deep link and story exclusion preserved.
Capture fix (clear mistake, logged): mini-map dots stretched to ellipses by the fixed-height canvas; pinned CSS size to the internal 320×150 aspect and re-inspected desktop + phone captures clean (l75 boss dot top-right black, single blue dot bottom-left; l75 has exactly 1 blue building).
Verify: `npx tsc --noEmit` exit 0; browser ALL CHECKS PASSED (both sandbox modes, total 181, pagination). Evidence: `docs/sprint-evidence/sprint-4/t5.txt`, `levelselect.png`, `levelselect-phone.png`.

### 2026-12-13 — S4-T6 done

Skip tokens: `skipped[]` is source of truth (JS `SaveStore` per AS3 `method_197/228/463`); fixed `completed()` to include skipped levels (`method_102`) so skipping unlocks the next chained level under gating. Skip button in pause and defeat modals with remaining count, hidden on l45/l75/story/completed/exhausted (AS3 rules); using it persists, records no score/stars, advances via `nextSuggestedLevel` (`name_10` logic). Later victory removes the entry (refund). Ending: first l45/l75 victory (campaign achievement not yet held) routes to an ending modal listing all 22 lifetime stats, then level select on close; subsequent beats show normal victory.
Capture fixes (clear mistakes, logged): at 852×393 the ending stats grid clipped with the Level Select button overlapping a row, then the King toast covered rows — compact ending sizing + toast dismissal on ending/gallery open; re-inspected clean.
Verify: `npx tsc --noEmit` exit 0; `npm run test:sim` skip/refund/ending predicates green; browser at phone size ALL CHECKS PASSED. Evidence: `docs/sprint-evidence/sprint-4/t6.txt`, `ending.png`.

### 2026-12-13 — Exit pass (owner)

All 25 regenerated captures inspected. One further clear mistake fixed at exit: pause footer buttons overlapped the audio toggles and spilled past the panel (audio row `padding-top` pushed buttons into the footer) — audio row is now border-box at top 68%/height 13% with the footer at 83.5%, re-inspected clean in `polish_7_phone_pause_settings.png`. Deslop/no-comments audit on the full sprint diff recorded in `checks.txt` (one comma-operator line rewritten). Exit Checks all exit 0 in `docs/sprint-evidence/sprint-4/checks.txt`. Interrogate and swarm boxes intentionally left unticked for the coordinator gate. Local branch `sprint-4-save-progression` is the PR stand-in (no push/PR per Permissions).

### 2026-12-13 — Fix round (gate findings 1–9)

Nine proven findings fixed in small commits on `sprint-4-save-progression` (base `0475045`), no push/PR, interrogate/swarm boxes left unticked. (1) Story pollution: `processAchievements`/`processLevelEnd` in `main.ts` now early-return when `sim.level.id==='story'` (the `recordVictory` path sits inside `processLevelEnd`); browser regression steps the story demo 60s and the lifetime JSON is byte-identical before/after with no story topScore/bestStars. (2) Merge moves: removed the `moves` bump from the `mergeOrSendRemaining` merge branch (`simulation.ts`); counters regression launch 100 + merge 100 leaves moves at 1 (`countersMerge {"sent":100,"merged":100,"movesAfterLaunch":1,"moves":1}`). (3) Stars: `recordVictory` no longer accumulates `lifetime.stars`; the ending modal Stars row sums `bestStars` (`starRes`: victories 3★+1★+replay 1★ give bestStars {l1:3,l2:1}, lifetimeStars 0, sumBestStars 4; browser asserts the ending row equals the bestStars sum). (4) Future save: a `version>2` blob loads defaults in-memory (legacy migration skipped) and `save()` becomes a no-op returning false until `resetProgress()` clears the block and writes v2 (`futureRes.blobUntouched=true`, afterReset version 2). (5) Sanitize: `sanitizeRecord` keeps 0 values (`topScores {l1:0,l2:56}` survives reload, `completed('l1')` true via `in`; specs -5/'bad' dropped) and `skipped` filters to canonical l1..l75 only (`['l1','l75']` from a mixed list). (6) Boot deep link: `?level=` now resolves through sandbox gating at boot — locked targets fall back to `firstUncompleted()` while `window.__jellygo.loadLevel` stays ungated; browser: seeded save (sandbox off, l1 beaten) `?level=l75` lands on l2, sandbox on lands on l75. (7) Skip/load race: `loadLevel` sets a loading flag for its duration (`try/finally`); `handleSkipLevel` and `togglePause` early-return while loading; browser: pipelined triple skip click burns exactly 1 token and advances one level (`{level:'l2', skipped:['l1']}`), and a pause click dispatched synchronously during load opens nothing with the next genuine toggles opening then closing. (8) Hats phone density: compact-height hat icons 24px→34px and requirement text 7.5px→9px; computed sizes asserted at 852x393 and the capture re-inspected clean (all 17 cards, requirement text fully visible, no clipping). (9) Evidence disclosures: `t6.txt` gains a correction note (ending.png is a forced-win rig — all buildings flipped blue + `stepSim(0.2)`; routing proven, stats are rig artifacts) and the "blue dots" plural is corrected to a single blue dot wherever it appeared (l75 has exactly 1 blue building).
Verify: `npx tsc --noEmit` exit 0; `npm run build` exit 0; `npm run test:sim` exit 0 (`test:sim ok`, countersMerge/sanitize/star/future assertions green); `JG_EVIDENCE_DIR=/tmp/opencode/s4_verify_fix node scripts/verify_browser.mjs` exit 0, ALL CHECKS PASSED WITH 0 CONSOLE ERRORS AND 0 FAILED REQUESTS (77 checks). Recorded attempts: attempt 1 CDP detach at startup ("Not attached to an active page", 0 checks run); attempt 2 (the allowed CDP retry) reached the fix-round pause assertion and failed on a test-selector bug — `closeModal` leaves the pause card in the hidden backdrop, so presence alone read true; selector fixed to require a visible backdrop, product guard was already correct (triple-skip proved it in the same run); attempt 3 CDP detach at startup again (0 checks); attempt 4 clean exit 0. Hats phone capture from the passing run inspected at 852x393, no clipping.

### 2026-12-13 — Sprint gate

Interrogate FAIL-WITH-FINDINGS x2 seats + swarm B FAIL -> fix round 7ec3733..daa6d23 -> coordinator reruns green (77 browser checks). Status verified; local branch is PR stand-in.
