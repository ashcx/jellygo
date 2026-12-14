# Boot and Story Comics

## Setup

- Launch `--run-id boot-story --width 1280 --height 720`.
- Clear storage cleanly by evaluating `localStorage.clear()` then `navigate --path "/"`.

## Actions

1. Inspect title screen controls (`.jg-title-play`, `.jg-title-credits`), open Credits, verify external link (`ashcx.github.io`), then close Credits.
2. Click `.jg-title-play` to start Pre-Story (`story_0.svg`).
3. Click `.jg-story-card` or inspect `story_1.svg` through `story_4.svg` (and verify `.jg-story-skip` lands on level select cleanly).
4. Test `navigate --path "/?level=l16"` to verify deep-link bypass of title/story.

## Expected observations

- Pre-story comic SVGs load completely with `naturalWidth >= 1480` for `story_1..4.svg`, crisp vector speech bubbles (`"The Kingdom needs you!"`, `"I will crush you!!!"`), white bottom captions on cards 1–2, and zero `pixelated` scaling artifacts.
- Skipping story sets `storySeen = true` and opens level select without polluting lifetime combat counters.
- Save screenshot (`boot-story.png`) and ARIA JSON (`boot-story-aria.json`).

## Cleanup

- Run `cleanup --run-id boot-story`.
