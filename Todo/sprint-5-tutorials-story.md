---
sprint: 5
name: tutorials-story
status: verified
tier: L
detail: full
depends_on: [2, 3, 4]
pr: "local:sprint-5-tutorials-story"
---

# Sprint 5 — Tutorials, title/story flow, and credits (native rebuilds)

## Goal

First-run experience matches the original flow — Title → (first-time story) → Level Select →
guided tutorials on `l1–l5, l8–l10` → campaign — rebuilt as efficient native implementations
close to the originals (user decision 3), extracting original text/art only where a rebuild
cannot reach parity. Deep links (`?level=lN`) and the `__jellygo` test surface keep bypassing
all of it. Modern input gestures stay untouched (decision 1); tutorial locks are additive
gates on top of them.

## Entry criteria

- [x] Sprints 2–4 verified at stack head (base `1192ee4`): modal discipline, StoryBot + story charge, `SaveStateV2` with `storySeen`.
- [x] Extraction spike (T1) runs first; no controller/screen code before its format freeze.
- [x] Baseline recorded: `docs/sprint-evidence/sprint-5/baseline.txt` (boot straight into `l1`, no title/story/tutorial UI, `?level=story` manually playable).

## Depends on

Sprint 2 (modal/hotkey discipline, sounds: good/dialog/menu/level/story), Sprint 3 (`StoryBot`, story charge=1, `storyDemo` flag), Sprint 4 (`SaveStateV2.storySeen`, sandbox gating).

## Tasks

- [x] **S5-T1 — Extraction spike: tutorial text/art and story art** (route: investigation)
  - Files: `docs/sprint-evidence/sprint-5/spike-extraction.md`, `src/data/tutorials.json` (may write, format frozen here); `decompiled/` (read only)
  - Shape: for the 8 tutorial clips (cids 612, 683, 779, 801, 851, 955, 1030, 1087) and story clip (symbol2236 `Story_mc`, plus 2222 `PreStory_mc`), extract from the SWF (ffdec export if available, else SWF tag parse in the style of `scripts/extract_data.py`): per-frame-label text strings (DefineText), `actions_mc`/`text_mc` frame structure, professor (`tutor_mc`) artwork frames, and story before/after frame art+text. Freeze `tutorials.json` format: per level id → ordered steps `{id, textMouse, textTouch, trigger, highlight, lockSelection, completeSound?}` where trigger/highlight are named predicates the controller implements (see T2). Decide professor rendering from results: extracted SVG frames if cleanly convertible (sprite dirs exist under `decompiled/sprites_svg/DefineSprite_<cid>_...`), else native SVG/CSS character in the same bottom-strip layout — record choice + exact failures for anything unextractable. Also extract credits text (menu credits clip `class_43`) and menu button labels if present as text.
  - Accept: **Given** the spike report, **when** T2 reads it, **then** every tutorial level has its step texts (both variants where the SWF distinguishes, else one text + documented touch adaptation) and the professor/story art decision is recorded with source character ids; anything unextracted has an explicit `unextracted: <reason tried>` row. Cross-check at least the `l1` and `l8` texts against reference-video frames (speech bubbles visible in walkthrough).
  - Verify: `python3 -c "import json; d=json.load(open('src/data/tutorials.json')); assert set(d)=={'l1','l2','l3','l4','l5','l8','l9','l10'}, set(d); print('tutorial levels ok')"` → exit 0.
  - Evidence: `docs/sprint-evidence/sprint-5/spike-extraction.md`, `src/data/tutorials.json`
- [x] **S5-T2 — Native TutorialController** (route: feature)
  - Files: `src/ui/tutorialController.ts` (new), `src/ui/inputController.ts`, `src/ui/hud.ts`, `src/main.ts`, `scripts/verify_browser.mjs` (may write)
  - Shape: controller driven by `tutorials.json` + sim/input state. Steps ported semantically from `class_118`: `l1` select-your-building → send-to-enemy → upgrade-when-ready; `l2` capture neutral → select-all (Space/ALL) → send 100% (AS3 checks double-send via `method_155/98`); `l3` upgrade price glow steps (wait for upgradable arrow → upgrade barracks ×2 → attack prompt); `l4` upgrade-arrow hover glow (complete after first upgrade, non-blocking); `l5` fort threat hint (complete on first send at fort); `l8` lab freeze flow (hover lab → start freeze → loaded → fire at fort; two forts); `l9` infect chain (upgrade lab L0→L1 → infect → upgrade path to capture → fire); `l10` three-house transforms (lab/fort/barracks in AS3 position order) then fill hint. Presentation: bottom blue strip (professor art right, italic text left, inset motif where extracted) above the power bar, speech bubble + highlight pulse over the target building, `good` sound on step completion, idle professor bob. Locks: during lockSelection steps, InputController ignores chain-start/marquee except on the highlighted building (tap-select of highlighted still works; radial actions still gated by sim rules); locks release on step advance or Skip. Skip Tutorial button (bottom-right, above strip) always available outside locked micro-steps, disables controller for the session (not persisted as permanent opt-out). Tutorial levels suppress player hat (AS3 `class_118.method_273`: blue buildings captured during tutorial get hat `''`; initial blue buildings hatless on tutorial levels) and never spawn bonuses (Sprint 1 already gates). Touch vs mouse copy from `tutorials.json` by `input.lastInputMode`. Automated driver flows on `l1/l9/l10` updated deliberately: tutorial highlights/locks must not block scripted drags (driver may press Skip first — record choice).
  - Accept: **Given** fresh profile `l1` (mouse), **when** the level loads, **then** bubble+strip say to select the blue building with it pulsing, selection locks to it, tap-select advances; sending to red completes the step with `good` sound; **given** `l8`, **when** the lab finishes charging, **then** the prompt switches to firing at a fort and firing completes the tutorial; **given** `l10`, **when** all three houses are transformed, **then** the fill hint shows and tutorial ends; **given** Skip pressed mid-lock, **then** locks release immediately and play proceeds normally.
  - Verify: `node scripts/verify_browser.mjs` → tutorial scenarios for `l1/l3/l8/l10` green (step text visible, lock enforced, skip releases, hat suppressed on blue), captures at desktop + phone inspected; `npm run test:sim` still ok.
  - Evidence: `docs/sprint-evidence/sprint-5/t2.txt`, `docs/sprint-evidence/sprint-5/tutorial-l1.png`, `tutorial-l8.png`, `tutorial-l10.png`
- [x] **S5-T3 — Title screen and credits (native)** (route: feature)
  - Files: `src/ui/hud.ts`, `src/ui/styles.css`, `src/main.ts`, `scripts/verify_browser.mjs` (may write)
  - Shape: native Title overlay shown at boot unless `?level=` present (deep-link bypass preserved exactly, incl. sandbox-off boot gating from Sprint 4 fix round): game logo/title art (extracted menu art if T1 converted it, else composed from existing extracted assets), Play button (label continues AS3 Start semantics), Credits button → overlay panel with extracted credits text + close, audio toggles (SFX/music mirroring pause), Hats shortcut with New-Hats badge. Menu music (`menu_screen.mp3` via Sprint 2 engine) starts after first gesture (autoplay policy) and ducks/stops on entering game. Behind the title, the initial level sim renders paused (frozen attract backdrop, no input). `window.__jellygo.loadLevel` bypasses title (tests unchanged).
  - Accept: **Given** fresh boot at desktop, **when** the page loads, **then** Title covers the screen with Play/Credits/audio visible and sim paused behind; **given** Credits open, **then** text panel + close work and Play still starts; **given** `?level=l16`, **then** no title appears and gameplay starts directly (0 console errors).
  - Verify: `node scripts/verify_browser.mjs` → title scenarios green incl. deep-link bypass; captures at desktop + phone landscape read by coordinator pattern (no clipping at 393px height).
  - Evidence: `docs/sprint-evidence/sprint-5/t3.txt`, `docs/sprint-evidence/sprint-5/title.png`
- [x] **S5-T4 — Skippable story intro (native rebuild over live sim)** (route: feature)
  - Files: `src/ui/hud.ts`, `src/ui/styles.css`, `src/main.ts`, `src/ui/inputController.ts`, `scripts/verify_browser.mjs` (may write)
  - Shape: shown from Title Play when `!save.storySeen` (deliberate deviation from AS3's replay-until-first-score routing — recorded here and in `Todo/attention.md`; `storySeen` persisted at story start so a mid-story reload does not loop it). Sequence: before-cards (extracted/converted story art+text from T1, else text cards over the story level backdrop) → live demo: load `story` level with `sim.storyDemo=true`, player input fully disabled at the InputController gate (pointer actions ignored; keyboard pause/restart ignored except skip), StoryBot (blue) vs BossBot (red) already in level defs, lab charge=1s (Sprint 3), run until sim elapsed ≥12.3s (AS3 `class_31` live window) → after-cards → Level Select (AS3 destination) with `storySeen` saved. Skip button bottom-right (AS3 `class_130` at 750,575) available on cards and during demo; skipping mid-demo stops sim cleanly, resets audio (story music), lands on Level Select. Story music (`story_music.mp3`) during cards+demo, then normal level-select silence/menu handling. Sprint 4 story-stat guard already prevents lifetime pollution; verify it holds through this flow.
  - Accept: **Given** fresh save + Play, **when** story starts, **then** before-cards show, demo runs with zero player dispatch possible (pointer spam sends nothing), skip at 0.5s lands on Level Select with `storySeen=true`; **given** full run, **then** demo lasts ≥12s sim time then after-cards then Level Select; **given** second Play, **then** story does not replay; **given** `?level=story`, **then** manual play still works (storyDemo only set by this flow).
  - Verify: `node scripts/verify_browser.mjs` → story scenarios (skip-early, full-run shortened via stepSim where the harness allows, no-replay, pollution check) green; captures inspected.
  - Evidence: `docs/sprint-evidence/sprint-5/t4.txt`, `docs/sprint-evidence/sprint-5/story-demo.png`
- [x] **S5-T5 — Flow wiring and first-run routing** (route: feature)
  - Files: `src/main.ts`, `src/ui/hud.ts`, `scripts/verify_browser.mjs` (may write)
  - Shape: screen state machine `title → story? → levels → game → (ending) → levels` owned by main/hud without breaking existing modal discipline (Sprint 2 guards, Sprint 4 loading guard): exactly one top surface at a time, Escape semantics per surface (title: none; story: skip; levels: close to title? — AS3 level select menu button returns to menu: wire close/back to Title when opened from Title flow, to gameplay-resume when opened from in-game pill), pause/restart/quit from game unchanged, victory-next/replay unchanged, ending routing unchanged. Reload/boot mid-flow: `storySeen` partial states defined (cards seen but demo skipped → seen=true; demo started → seen=true at demo start per T4). `?level=` and `window.__jellygo` bypass every flow screen.
  - Accept: **Given** the full first-run path, **when** Play is pressed on a fresh save, **then** the sequence title→story→levels→`l1` tutorial runs with exactly one surface visible at each step and no stuck overlays; **given** returning save, **when** Play pressed, **then** title→levels directly; **given** in-game level pill close, **then** gameplay resumes (not title).
  - Verify: `node scripts/verify_browser.mjs` → flow scenario green end-to-end at desktop + phone; `npm run test:sim` ok.
  - Evidence: `docs/sprint-evidence/sprint-5/t5.txt`

## Exit criteria

- [x] Every task ticked with evidence, and the Log has an entry for each.
- [x] Checks: `npx tsc --noEmit`, `npm run build`, `npm run test:sim`, `node scripts/verify_browser.mjs` → all exit 0 (local CI substitute), recorded in `docs/sprint-evidence/sprint-5/checks.txt`; `?level=l16` deep link boots straight into gameplay.
- [x] Real surface driven: tutorial steps on `l1/l3/l8/l10`, title, story skip-at-0.5s + full demo, second-Play no-repeat — captures at desktop + phone landscape, 0 console errors.
- [x] Contracts preserved: `tutorials.json` format frozen in T1; `SaveStateV2` shape unchanged (`storySeen` already in schema); Sprint 4 story-stat guard verified through the new flow.
- [x] deslop and no-comments passed on the diff.
- [x] Interrogate completed, `docs/sprint-evidence/sprint-5/interrogate.md` saved with a verdict. PASS, diversity not established (provider credits), disclosed.
- [x] Swarm live lanes passed (lock recovery, story phase skips, demo spam, resize storms; victory-overlay fail found and fixed with regression).
- [x] PR: none opened (local-only). Local branch `sprint-5-tutorials-story` recorded as the PR stand-in.

## Out of scope

Playing extracted SWF timelines verbatim (native rebuilds per decision 3), sponsor/more-games buttons, GamesOne splash, save-schema changes, input-model changes.

## References

AS3: `class_118.as` (tutorial script/locks/hat suppression, `method_302` professor idle), `class_31.as` (story 12.3s flow + skip), `class_24/26` (menu routing; story only when no scores — deviation recorded in T4), `class_129` story clip, tutorial cids in `src/data/levels.json`. Reference videos: walkthrough tutorial segments (professor strip, bubbles, insets). Decisions in `Todo/attention.md`.

## Log

### 2026-12-13 — Expansion to full detail (coordinator)

Expanded from outline at sprint entry. Grounding: tutorial sprite dirs exist under `decompiled/sprites_svg/` (DefineSprite 612/683/779/851/955/1009/1087…), story clip symbol2236 + PreStory 2222 present, `sim.storyDemo` flag exists (Sprint 3). Tier L: new screens + extraction spike with unknowns; T1 prices extraction before controller scope commits.
### 2026-12-13 — Sprint 5 implementation (owner)

- S5-T1 spike: ffdec text/display-list extraction for all 8 tutorial clips + story/menu/credits; `src/data/tutorials.json` format frozen; professor extracted frames chosen; story comic frames transcribed. Evidence: `docs/sprint-evidence/sprint-5/spike-extraction.md` (+ baseline.txt, 77-check baseline).
- S5-T2: native TutorialController (predicate steps from tutorials.json), additive InputController locks + dispatch hook, hud strip/bubble/highlight/skip. Hat suppression on tutorial levels. Driver choice: existing l1/l9/l10 scenarios needed no Skip (direct sim calls / drag from locked building); S4 hat checks moved to l16 deliberately (tutorial levels suppress hats by design). Evidence: t2 scenarios green in verify; tutorial-l1/l8/l10.png + phone captures inspected.
- S5-T3: title rebuilt on the extracted original MenuScreen frame with hotspots over painted START/Credits/SFX/MUSIC (user-directed 1:1 redo), native Hats pill, menu music after first gesture, sim paused behind; credits rebuilt on the extracted Credits_mc frame with Close hotspot. `?level=` and `__jellygo.loadLevel` bypass title. Evidence: title.png/title-credits.png/title-phone.png inspected.
- S5-T4: skippable story on live sim (`storyDemo` gate in InputController, 12.3s demo, before/after extracted comic art, Skip at every phase, `storySeen` persisted at start per recorded deviation in Todo/attention.md). Evidence: story-demo.png + skip/full/no-replay/manual scenarios green.
- S5-T5: screen state title->story?->levels->game in main/hud; levels-from-title close returns to title, in-game pill close resumes gameplay; Escape semantics per surface. Evidence: first-run + pill scenarios green.
- Exit checks: see docs/sprint-evidence/sprint-5/checks.txt (tsc/build/test:sim/verify all exit 0; verify 89 checks, 0 console errors). Interrogate/swarm boxes left unticked for the coordinator gate per kickoff.
- Note: worktree relocated from /tmp/opencode/jellygo-s5 to /home/user/jellygo-s5 after /tmp pruned the original worktree mid-run; branch and commits unchanged.

### 2026-12-13 — Fix round: proven gate findings 1–10 (one commit per item)

- 1 (`85d233b`): tutorial locks complete — `selectAllProducers()` (Space + HUD ALL) gated while a lockSelection step is active, case-3 tap-target dispatch gated under lock, and chain collection (`collectChainAlongSegment` + move hit-add) skips buildings `tutorialAllows()` rejects. Tap-select of the highlighted building and the radial remain. The l2 `select-all` step's `lockSelection` was set false in `tutorials.json`, since that step instructs Space/ALL and must stay completable under the new gate.
- 2 (`cb97ebd`): l10 transform positions — the HUD radial (via a main-wired `getTutorialTransformTarget` hud callback into `TutorialController.getAllowedTransformFor`) offers only the active transform step's target type for its highlighted house, and the `transformed:<type>` predicate requires that highlighted house to be the transformed one.
- 3 (`267c3ae`): weapon-specific lab predicates — `lab-charging` steps require `labWeapon` equal to the weapon their following shoot step expects; `weaponsFired` records `{weapon, stepIndex}` at fire time and a shoot step only counts fires at/after its charging step began; `first-blue-lab` is pinned by id at attach; the l3 attack step now uses a new `sent-full-to` predicate requiring fraction ≥ 1 to the highlighted enemy (trigger updated in `tutorials.json`).
- 4 (`d98ccb2`): DOM audio unlock — title Play/Credits/Hats/SFX/MUSIC, story card click and story Skip fire a main-side `onDomGesture` (plus unlock in the SFX/MUSIC toggle handlers) that calls `audio.unlock()` and starts menu music while `flowScreen==='title'`.
- 5 (`10d61a3`): `finishStoryToLevels` now also calls `audio.stopMusic()`, not only `resetLevelAudio()` (charging loop), so story music no longer leaks over level select.
- 6 (`d34be59`): story card schedule extended to panel 4 (`100% 100%`, "I will crush you!!!") before the demo; previously only panels 1–3 showed.
- 7 (`2b9b0b9`): demo stall — the ticker calls `checkStoryPhase()` every frame regardless of sim status, and the check transitions on elapsed ≥ 12.3s OR an ended sim; Skip still works at every phase.
- 8 (`e7eb93c`): title hotspots realigned to painted bounds measured from `menu-screen.jpg` (937×684: START x11.8–33.4% y75.1–86.1%; Credits x30.4–42.4% y65.4–74.3%; SFX/MUSIC icons y83.9–88.6%, x-centres 51.97%/56.24% measured by pixel scan), inset ~2% inside the painted bounds so painted More games stays inert; `.jg-modal-backdrop` z-index 41 now stacks above the title screen (40) so title-opened Hats cards are clickable.
- 9 (`92e2630`): `TutorialController.update()` hides strip/bubble/highlight/skip and releases the lock whenever sim status is victory/defeat.
- 10 (`f44539d`): real-pointer browser regressions in `scripts/verify_browser.mjs` using CDP `Input.dispatchMouseEvent` (hit-tested coordinates, no `.click()`/dispatchEvent shortcuts in the new scenarios): l10 lock via real Space key + real ALL-button click + real chain drag + real tap-target, painted title START/More-games clicks, title Hats card centre click, forced-l1-victory overlay hiding. All pre-existing scenarios kept green.
- Verify (fix-round head): `npx tsc --noEmit` exit 0; `npm run build` exit 0; `npm run test:sim` exit 0 (`test:sim ok`); `JG_EVIDENCE_DIR=/tmp/opencode/s5_verify_fix node scripts/verify_browser.mjs` run 1 exit 1 on a new-scenario assertion bug (asserted hat cards are removed from the DOM after picking; `closeModal` only hides the backdrop) — assertion corrected to visibility, documented retry run 2 exit 0 (`ALL CHECKS PASSED WITH 0 CONSOLE ERRORS AND 0 FAILED REQUESTS`, all S5-T2…T5 scenarios plus the four new S5-fix scenarios green). Evidence dir: `/tmp/opencode/s5_verify_fix`; logs: `/tmp/opencode/s5_verify_fix_run1.log`, `/tmp/opencode/s5_verify_fix_run2.log`.
- Note: stray concurrent edits from another actor appeared transiently in `inputController.ts`/`tutorialController.ts` mid-run (an unfinished select-all exception); they were reverted to the committed item-1 state and the item-2 diff was reviewed clean before committing.
- Interrogate and swarm exit boxes deliberately left unticked for the coordinator gate, per kickoff. No push/PR.

### 2026-12-13 — Sprint gate

Interrogate FAIL-WITH-FINDINGS x2 seats + swarm victory-overlay FAIL -> fix round 85d233b..61d7cac (10 items) -> coordinator reruns green (93 browser checks). Concurrent-actor incident handled (stray edits reverted, grep-verified). Status verified; local branch is PR stand-in.
