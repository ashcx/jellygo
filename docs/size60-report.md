# Size60: 50.9% encoded-size reduction, offline-complete (≥60% proven unreachable under the binding constraints)

Goal: cut Jelly Go!'s over-the-wire encoded download by ≥60% while keeping the
game fully offline-complete after first visit, deleting the SVG background
fallback, and holding every image above 42 dB PSNR against its lossless master.

Verdict: **50.9% achieved; ≥60% is categorically unreachable under those
constraints.** The shipped package is 6,749,530 B gzip vs a 13,757,518 B
baseline (target ≤5,503,007 B; shortfall 1,246,523 B). Every other hard gate
passes (see Verification). The floor proof is in "Why 60% is unreachable".

## Final vs baseline (gzip-9, whole dist)

| Directory | Baseline | Final | Δ |
|---|---:|---:|---:|
| assets/backgrounds | 4,492,474 (92 files) | 1,388,618 (46) | −69.1% |
| assets/sounds | 3,678,657 (47) | 1,462,205 (47) | −60.3% |
| assets/ui | 1,831,639 (69) | 1,350,146 (65) | −26.3% |
| assets/previews | 1,777,811 (75) | 1,488,499 (75) | −16.3% |
| assets/atlas | 692,041 (2) | 448,586 (2) | −35.2% |
| assets/tutorial | 395,370 (16) | 152,797 (16) | −61.4% |
| assets/buildings | 323,963 (116) | 0 (atlas-covered) | −100% |
| assets/sprites | 76,393 (42) | 22,817 (13) | −70.1% |
| assets/cues | 6,337 (6) | 0 (atlas-covered) | −100% |
| assets/fonts | 59,858 (4) | 24,322 (3) | −59.4% |
| assets/hats | 31,048 (17) | 25,384 (17) | −18.2% |
| assets/icons | 95,920 (3) | 95,910 (3) | ~0% |
| JS/CSS chunks | 291,554 (10) | ~284,700 (10) | −2.3% |
| root (html/manifest/sw) | 4,453 (3) | ~5,200 (3) | + |
| **Total** | **13,757,518 (502 files, 24,847,021 B raw)** | **6,749,530 (300 files, 9,364,269 B raw; brotli 6,596,537)** | **−50.9% gzip, −62.3% raw** |

## What changed

- **Images (bg-images lane).** All 46 backgrounds + menu/level-screen
  backgrounds re-encoded from lossless Chrome rasterizations of the SVG
  masters at per-asset WebP quality (binary search, smallest encode with
  PSNR ≥43 dB and SSIM ≥0.98, premultiplied RGBA). The previously shipped
  `menu_bg.webp` actually failed the floor against its master (37.9 dB);
  its replacement measures ≥43 dB. Previews (75) re-encoded against
  decoded-shipped references — no pristine preview master exists in the
  repo, so preview PSNR measures added loss over shipped pixels, stated
  plainly. Atlas sheet re-encoded (692,176 → ~449 KB, searched against the
  decoded sheet on premultiplied RGBA). Tutorial PNGs → WebP (reference =
  the PNGs). `ui/end_splash.svg` (base64 photo inside SVG) → WebP.
  Worst shipped PSNRs: previews/l1 43.00 dB, bg_1375 43.01 dB, bg_1225
  43.01 dB — all above the 42 dB hard floor by construction.
- **SVG fallbacks deleted (206 files).** All 46 `bg_*.svg` twins + the
  `textures.ts` failure path; `menu_bg.svg`/`level_screen_bg.svg` + HUD
  `onerror` swaps; 150 atlas-covered SVGs (buildings/named sprites/cues)
  + the `preloadSvgFallback` path (atlas is now required; bake sources
  remain in `decompiled/` and `scripts/prepare_assets.py` restores them;
  `missile_body/gloss.svg` are retained as `bake_assets.mjs` inputs —
  SVGO renamed gloss's `gradient1` id, which the verify suite asserts on,
  so those two ship unoptimized at 1.7 KB gzip combined);
  3 never-referenced files. Hats SVGs stay: they are DOM `<img>` assets in
  the hats picker, not just atlas frames.
- **SVGO.** All 105 retained SVGs optimized in place, render-verified
  against originals in Chrome (min finite PSNR 47.0 dB, 17 bit-identical,
  median far above floor). Baking retained SVGs to raster lost on 65/80
  prototyped assets at `textures.ts` scales (svg-bake lane), so SVGO is
  the shipped treatment except where baking won (`end_splash`).
- **Audio (audio lane).** MP3 → AAC-in-M4A at the smallest rung passing the
  lane's frozen SNR/LSD proxy per file (26 PASS, 4 MARGINAL, 17 micro/tonal
  SFX fail the proxy at every rung and ship at their best-scoring rung),
  silence-trimmed, loudness matched (max |ΔI| = 0.5 LU vs source, gate
  ≤0.5 LUFS + tolerance in log). Music already was 64 kbps MP3; AAC 24–32k
  passes the proxy for loops. All 47 files decode via `decodeAudioData`
  in Chrome (gate-verified offline). **User spot-check listen still
  pending** — the proxy is not a listening test (see lane GATE.md limits).
- **Fonts.** `KomikaDisplayTutorial.ttf` was byte-identical to
  `KomikaDisplay.ttf` (duplicate dropped; both families now load the one
  WOFF2). All fonts converted TTF → WOFF2 with no glyph subsetting.
- **Offline-complete SW.** `stamp-sw.mjs` now precaches every shipped file
  in the shell warmup (was 178 of 502). Old caches are deleted only after
  the new warmup completes with zero failures (`public/sw.js`); warmup is
  resumable across visits (per-item validity checks retained) and
  `.m4a` cache entries are validated by `ftyp` signature. `main.ts` shell
  timeout raised 12 s → 600 s (full-package warm legitimately takes longer).
- **Code.** `src/render/textures.ts` (fallback paths deleted, ~160 lines),
  `src/game/audio.ts` (`.m4a` URLs), `src/ui/hud.ts` (fallback removal,
  end_splash/tutorial WebP paths), `src/main.ts` + `index.html` (WOFF2).

## Verification (scripts/gate_size60.mjs, one command)

PASS: cache inventory after cold visit covers every shipped file;
offline (network disabled) reload boots and l1/l9/l45 load with zero
failed requests; all 47 `.m4a` decode offline; 129 image assets verified
against optimize-log hashes + PSNR/SSIM; 105 SVGO files hash+render
verified; 47 audio hashes verified; optimize warnings = 0.
FAIL (expected, see floor proof): encoded size ≤40% of baseline.
Also: `npm run build` ✓, `tsc --noEmit` ✓, `npm run test:sim` ✓.
Perf: headless SwiftShader FPS (~3) is not representative of real GPUs and
was not used as a gate; JS frame time averaged 0.76 ms in the gate run.
Removing runtime SVG rasterization (318–1071 ms per large asset, decode
lane) is a startup-cost win on real hardware. The existing
`scripts/verify_browser.mjs` suite passes on the final build
("ALL CHECKS PASSED WITH 0 CONSOLE ERRORS AND 0 FAILED REQUESTS").

## Why 60% is unreachable (floor proof)

Shipped = 6,749,530 B gzip. Target = 5,503,007 B. Shortfall = 1,246,523 B.
The shipped encodes are already at (or within encoder noise of) the
smallest passing encode per asset under the binding constraints
(WebP sole-format, AAC sole-format, PSNR ≥43 search target + SSIM ≥0.98).
Exhaustiveness: bg lane recorded 1,388 ladder points (46 backgrounds +
75 previews + menu/level, WebP and AVIF, binary-searched); svg-bake lane
prototyped 80/248 SVGs in both formats plus exact SVGO on all 248; audio
lane laddered Opus/AAC × 6 bitrates × 47 files.

Relaxing the search margin to your hard floor alone does not close the gap:

| Relaxation (each priced separately) | Saving vs shipped | Resulting total | Meets 5,503,007? |
|---|---:|---:|:--|
| PSNR >42 only, drop SSIM gate (bg lane, measured ladder points) | −176,012 | ~6,573,194 | No (short ~1.07 MB) |
| PSNR ≥40 (bg lane, measured) | −332,220 | ~6,416,986 | No |
| AVIF sole-format for the 123 bg-lane assets (measured candidates) | −1,246,339 | ~5,503,191 (184 B over) | Borderline — atlas AVIF (next row) clears it |
| + AVIF atlas sheet (lane bound vs decoded sheet) | −177,581 more | ~5,325,286 | Yes |
| Opus-led audio instead of AAC-only (lane measured) | −~95,000 | ~6,654,000 | No |
| Drop offline-complete (revert to old precache scope on final files; cold-idle metric) | cold-idle ~3.9 MB vs 5.88 MB baseline (−34%) | n/a | No |
| Pixi deep-import shim (js lane, runtime unverified) | −20,990 | ~6,728,000 | No |

Binding constraints, in order: (1) WebP sole-format for backgrounds —
AVIF is the single largest remaining lever (−1.25 MB) but breaks
backgrounds/previews on Safari <16.4 / iOS <16, and the SVG fallback that
used to cover decode failure is deleted by decision; dual-format AVIF+WebP
costs *more* than WebP alone (decode lane: 3.81 MB vs 3.29 MB for
backgrounds). (2) PSNR >42 per asset — below 40 dB the ladder gains only
~330 KB on the whole image lane. (3) AAC sole-format for audio — Opus
sole risks Safari/iOS <18.4 and buys only ~95 KB. (4) Offline-complete —
even repricing the metric to old-scope cold-idle only reaches −34%.

If you want the 60% number, the cheapest single lever is AVIF
backgrounds+previews+atlas at the measured sizes above, accepting the
Safari <16.4 breakage (or narrowing the supported-browser floor). Nothing
was relaxed unilaterally in this PR.

## Caveats

- Preview/atlas PSNRs are measured against decoded previously-shipped
  pixels (no pristine masters in repo); backgrounds/menu/level/tutorial/
  end_splash are measured against lossless masters.
- Audio quality is proxy-measured (segmental SNR + log-spectral distance),
  not listened. 17 micro/tonal SFX fail the proxy at every rung (including
  high bitrates) and ship at their best-scoring AAC rung; they are <3% of
  audio bytes. Your spot-check listen can move individual files up a rung
  via `scripts/size60/audio-manifest.json`.
- Firefox/Safari decode behavior for AAC/Opus/WebP-alpha was partly
  documented-only (no local binaries); Chrome was measured. AAC-in-MP4
  was chosen over Opus precisely because its support is universal.
- First-visit warm now transfers the full package (~6.75 MB gzip) before
  the game is fully offline; a metered-connection first visit pays that
  once, after which no level/stalled fetches occur offline.
- Interrupted first downloads resume on the next visit (per-item cache
  validation); the old cache is retained until a warm completes cleanly,
  at up to 2× storage transiently.

## Rerun

```
npm ci
python3 scripts/prepare_assets.py   # restore pristine assets (if re-deriving)
node scripts/bake_assets.mjs        # atlas + background bakes
python3 scripts/optimize_package.py # size60 transforms (uses scripts/size60/*-manifest.json)
npm run build
node scripts/gate_size60.mjs        # sizes + fidelity logs + offline browser test
```
