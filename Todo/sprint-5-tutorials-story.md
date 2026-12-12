---
sprint: 5
name: tutorials-story
status: not-started
tier: L
detail: outline
depends_on: [2, 3, 4]
pr: ""
---

# Sprint 5 — Tutorials, title/story flow, and credits (native rebuilds)

## Goal

First-run experience matches the original flow — Title → (first-time story) → Level Select →
guided tutorials on `l1–l5, l8–l10` → campaign — rebuilt as efficient native implementations
close to the originals (user decision 3), extracting original text/art only where a rebuild
cannot reach parity. Deep links (`?level=lN`) keep bypassing all of it.

## Entry criteria

- [ ] Sprints 2–4 verified (input guards, StoryBot, save with `storySeen`/`sandboxUnlock`).
- [ ] Extraction spike (T1) scheduled first inside this sprint; no controller code before its format freeze.

## Depends on

Sprint 2 (modal/hotkey discipline, sounds: good/dialog/menu/level/story), Sprint 3 (`StoryBot`, story charge), Sprint 4 (`SaveStateV2.storySeen`, progression).

## Tasks

- [ ] **S5-T1 — Extraction spike: tutorial text/art and story art** (route: investigation)
  - Parse/convert the 8 tutorial SWF clips (cids 612, 683, 779, 801, 851, 955, 1030, 1087: `actions_mc`/`text_mc` frame labels, speech text, price bubbles, professor `tutor_mc`) and story before/after clip (`class_129` symbol2236) via ffdec/SWF parse. Freeze `tutorials.json` step format (per level: ordered steps with trigger, bubble text, highlight target rule, completion predicate). Decide professor rendering from result: extracted SVG frames if cleanly convertible, else native SVG/CSS character in the same layout. Record unextractable pieces with exact failures.
- [ ] **S5-T2 — Native TutorialController** (route: feature)
  - Steps for `l1` select+send, `l2` capture+100% check, `l3` upgrade price/production/attack, `l4` upgrade-arrow glow ×5, `l5` fort threat, `l8` lab freeze select/fire, `l9` infect→capture-upgrade chain, `l10` three-house transforms (lab/fort/barracks) — logic ported from `class_118`, presentation rebuilt natively (speech bubble + bottom professor strip + insets as DOM/SVG). Selection locks honored at AS3 steps (`var_62` disabled on `l1/l2/l3/l8/l10` phases), player hats suppressed on tutorial levels, `good` sound on step completion, always-visible Skip Tutorial recovery, touch/mouse copy variants. Automated verify flows on `l1/l9/l10` updated deliberately (tutorial prompts must not block scripted drags).
- [ ] **S5-T3 — Title screen and credits (native)** (route: feature)
  - Native Title (Play/Continue by save state, Credits overlay, audio toggles, Hats entry with New-Hats badge) styled from extracted menu art where convertible; menu music (`Menu_screen_snd`) via Sprint 2 engine. `?level=` deep link and `window.__jellygo` test entry bypass Title entirely.
- [ ] **S5-T4 — Skippable story intro (native rebuild over live sim)** (route: feature)
  - First Play with no saved scores: before-cards (extracted/converted art + text) → live `story` demo ~12.3s (BossBot vs StoryBot, 1s lab charge from Sprint 3, input disabled, skip button) → after-cards → Level Select; sets `storySeen`. Returning players skip straight to Level Select (AS3 `method_253` rule). Mid-skip and natural-end transitions both land cleanly with audio state reset.
- [ ] **S5-T5 — Flow wiring and first-run routing** (route: feature)
  - Screen state machine `title → story? → levels → game → ending?` in `main.ts`/`hud.ts` with the Sprint 4 level select; pause/defeat/skip entries consistent; reload mid-flow never strands the player (storySeen partial states defined in T1/T4 evidence).

## Exit criteria

- [ ] Every task ticked with evidence once expanded to full detail at entry; Log entries per task.
- [ ] Checks: `npx tsc --noEmit`, `npm run build`, `npm run test:sim`, `node scripts/verify_browser.mjs` → all exit 0 (local CI substitute), recorded in evidence; `?level=l16` deep link boots straight into gameplay.
- [ ] Real surface driven: tutorial steps on `l1/l3/l8/l10`, title, story skip-at-0.5s + full run, second-Play no-repeat — captures at desktop + phone landscape, 0 console errors.
- [ ] Contracts preserved: `tutorials.json` format frozen in T1; save schema only gains `storySeen` use (already in Sprint 4 schema).
- [ ] deslop and no-comments passed on the diff.
- [ ] Interrogate completed, `docs/sprint-evidence/sprint-5/interrogate.md` saved with a verdict.
- [ ] Swarm live lanes passed (tutorial lock recovery if tutorial building captured, skip at every story phase, reload during tutorial/story).
- [ ] PR: none opened (local-only). Local branch `sprint-5-tutorials-story` recorded as the PR stand-in.

## Out of scope

Full SWF timeline playback of tutorial clips (native rebuild per decision 3), sponsor/more-games buttons, GamesOne splash, achievements/save changes beyond `storySeen` consumption.

## References

AS3: `class_118.as` (tutorial script, locks, `method_302` professor idle), `class_31.as` (story 12.3s flow, skip), `class_24/26/45` (menu/splash flow), `Main.as` routing (`method_253` → story only when no scores), `class_129` story clip, tutorial cids in `src/data/levels.json` (`tutorialCid`). Reference videos: walkthrough tutorial segments (professor strip, bubbles, insets).

## Log

### 2026-12-13 — Planning (outline)

Tier L: new screens + extraction spike with unknowns; expand to full detail after T1 spike. Biggest schedule risk in the program — T1 exists to price it before committing controller scope.
