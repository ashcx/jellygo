---
name: verify
description: Verify JellyGo live in headless Chromium over isolated preview servers and CDP ports with reproducible screenshot and ARIA evidence.
---

# JellyGo Browser Verification Skill

Use `.agents/skills/verify/scripts/control-jellygo.mjs` to launch, drive, inspect, and tear down real browser sessions against built `dist/` bundles. Read a feature file under [features/README.md](features/README.md) before driving a feature.

## Launch

Ensure `dist/` is built first (`npm run build`), then launch an isolated session with a unique `--run-id`:

```bash
node .agents/skills/verify/scripts/control-jellygo.mjs launch --run-id my-run --width 1280 --height 720
```

- Auto-selects free preview and CDP ports (or pass `--port` / `--cdp-port`).
- Chrome launches via `scripts/chrome_gpu.mjs`: D3D12 GPU (`--use-gl=angle --use-angle=gl`, `GALLIUM_DRIVER=d3d12`) on an owned Xvfb display, never SwiftShader. Launch fails unless the WebGL renderer is D3D12; the renderer and Xvfb pid are recorded in run state, `doctor` reports them, and `cleanup` stops the Xvfb.
- Stores browser profile in `/tmp/jellygo-verify-profile-<run-id>`, state in `/tmp/jellygo-verify-<run-id>.json`, and evidence in `/tmp/jellygo-verify-evidence/<run-id>` (or `--evidence-dir <dir>`).

## Doctor

Check that the preview server, headless Chromium process, CDP socket, and `window.__jellygo` hook are healthy:

```bash
node .agents/skills/verify/scripts/control-jellygo.mjs doctor --run-id my-run
```

## Drive

Drive the UI and inspect state using DOM clicks, role/label lookups, keyboard dispatches, viewport switches, and condition-polled JS evaluation:

```bash
node .agents/skills/verify/scripts/control-jellygo.mjs navigate --run-id my-run --path "/?level=l1"
node .agents/skills/verify/scripts/control-jellygo.mjs viewport --run-id my-run --width 320 --height 568 --mobile
node .agents/skills/verify/scripts/control-jellygo.mjs click --run-id my-run ".jg-title-play"
node .agents/skills/verify/scripts/control-jellygo.mjs click-role --run-id my-run button "Play"
node .agents/skills/verify/scripts/control-jellygo.mjs press --run-id my-run Escape
node .agents/skills/verify/scripts/control-jellygo.mjs eval --run-id my-run "window.__jellygo.getFlowState()" --wait-until "window.__jellygo.getFlowState().screen === 'levels'"
```

## Evidence

Always capture both visual PNG screenshots and interactive ARIA/geometry JSON (including `.jg-tut-photo`, `.jg-tutorial-text`, `.jg-tutorial-bubble`, and `.jg-tutorial-good`) into the run's evidence directory, then visually inspect screenshots with `read_file`:

```bash
node .agents/skills/verify/scripts/control-jellygo.mjs aria --run-id my-run --out state-aria.json
node .agents/skills/verify/scripts/control-jellygo.mjs screenshot --run-id my-run --out state.png
```

## Cleanup

Stop ONLY the preview and Chromium PIDs owned by `--run-id` and remove its temp profile while keeping the captured evidence directory intact:

```bash
node .agents/skills/verify/scripts/control-jellygo.mjs cleanup --run-id my-run
```

## Helpers

- `features/README.md` indexes all 5 end-to-end feature maps:
  - [boot-and-story.md](features/boot-and-story.md)
  - [level-picker-and-progression.md](features/level-picker-and-progression.md)
  - [gameplay-hud-and-tutorials.md](features/gameplay-hud-and-tutorials.md)
  - [pause-hats-and-achievements.md](features/pause-hats-and-achievements.md)
  - [victory-and-finale.md](features/victory-and-finale.md)
- For full multi-level regression coverage (`S1`–`S6`), run `JG_EVIDENCE_DIR=/tmp/jellygo-verify-regression JG_PREVIEW_PORT=4198 JG_CDP_PORT=9238 node scripts/verify_browser.mjs` against free ports.
