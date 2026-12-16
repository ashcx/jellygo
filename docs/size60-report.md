# Size60 v3: 43.0% effective-wire reduction, offline-complete, Opus audio, streaming tar.gz tail bundle (≥60% proven unreachable under the binding constraints)

Goal: cut Jelly Go!'s over-the-wire encoded download by ≥60% while keeping the
game fully offline-complete after first visit, deleting the SVG background
fallback, and holding every image above 42 dB PSNR against its lossless master.

Verdict: **43.0% effective-wire reduction achieved; ≥60% is categorically
unreachable under those constraints** (see floor proof). The first-visit wire
package is 7,837,254 B after merging main's level-76 update (boot assets
gzipped individually 892,212 B + one streaming tail bundle 6,945,042 B)
vs a 13,757,518 B baseline (target ≤5,503,007 B; shortfall 2,334,247 B). A third revision (v3) adds a streaming
tar.gz tail bundle for the non-boot assets; the per-file copies remain as
on-demand/cache-miss fallback and are not fetched on a normal first visit.
Every other hard gate passes (except the 60% size target, by the floor proof).

An earlier AAC revision reached 6,749,530 B (-50.9%) but an adversarial audit
(proven, rerun-verified findings) showed compressed transients, shortened
music-loop tails, and clipped SFX tails. This revision re-encodes audio from
the Flash masters as Opus with no trimming, which eliminates those findings;
remaining failure-path divergences (atlas/background/HUD fetch failures) are
mitigated by owner-approved guards (atlas retry with cache purge, level-1
background fallback after the 60 s retry window).

## Final vs baseline (gzip-9, whole dist)

| Directory | Baseline | Final | Δ |
|---|---:|---:|---:|
| assets/sounds | 3,678,657 (47) | 2,665,312 (47) | −27.5% |
| assets/backgrounds | 4,492,474 (92) | 1,359,625 (46) | −69.7% |
| assets/ui | 1,831,639 (69) | 1,323,047 (65) | −27.8% |
| assets/previews | 1,777,811 (75) | 1,432,970 (75) | −19.4% |
| assets/atlas | 692,041 (2) | 448,586 (2) | −35.2% |
| assets/tutorial | 395,370 (16) | 150,775 (16) | −61.9% |
| assets/buildings | 323,963 (116) | 0 (atlas-covered) | −100% |
| assets/sprites | 76,393 (42) | 23,141 (13) | −69.7% |
| assets/cues | 6,337 (6) | 0 (atlas-covered) | −100% |
| assets/fonts | 59,858 (4) | 24,310 (3) | −59.4% |
| assets/hats | 31,048 (17) | 25,384 (17) | −18.2% |
| assets/icons | 95,920 (3) | 95,910 (3) | ~0% |
| JS/CSS chunks | 291,554 (10) | ~284,800 (10) | −2.3% |
| root (html/manifest/sw) | 4,453 (3) | ~5,100 (3) | + |
| **Effective wire** | **13,757,518 (502 files, 24,847,021 B raw)** | **7,837,254 (boot gzip 892,212 + bundle 6,945,042; 302 served files)** | **−43.0% effective, −58.2% raw** |

## What changed

- **Images.** All 46 backgrounds + menu/level-screen backgrounds re-encoded
  from lossless Chrome rasterizations of the SVG masters at per-asset WebP
  quality (smallest encode with PSNR >42.3 dB and SSIM ≥0.98; hard floor
  42 dB). Worst shipped: 42.32 dB (previews l68/l29/l25). Previews (75),
  atlas sheet, and tutorial PNGs re-encoded against decoded-pixel
  references — no pristine masters exist in the repo for previews/atlas, so
  their PSNR measures added loss over previously shipped pixels, stated
  plainly. `ui/end_splash.svg` (base64 photo inside SVG) → WebP. Going to
  40 dB would save only ~241 KB more on the image lane (ladder-measured);
  not taken. AVIF would save ~1.25 MB more on the 123-asset lane but breaks
  backgrounds/previews on Safari <16.4 with no fallback by decision.
- **SVG fallbacks deleted (206 files).** All 46 `bg_*.svg` twins + the
  `textures.ts` failure path; `menu_bg.svg`/`level_screen_bg.svg` + HUD
  `onerror` swaps; 150 atlas-covered SVGs (buildings/named sprites/cues)
  + the `preloadSvgFallback` path (bake sources remain in `decompiled/`;
  `scripts/prepare_assets.py` restores them). `missile_body/gloss.svg`
  retained as `bake_assets.mjs` inputs and shipped unoptimized (SVGO
  renamed gloss's `gradient1` id and rounds body paths; ~1.7 KB gzip).
  Hats SVGs stay: they are DOM `<img>` assets in the hats picker.
- **Failure-path guards (owner-approved).** Atlas load retries once after
  purging `core-atlas` cache entries (transient/corrupt-cache cover; no
  backup pictures shipped). Background load already retries for 60 s with
  backoff (pre-existing); after that window it falls back to the level-1
  background (559) instead of a blank backdrop. A persistent atlas 404
  still hard-fails boot by design (no fallback assets shipped).
- **SVGO.** Retained SVGs optimized in place and render-verified against
  originals in Chrome (standard YUV PSNR/SSIM; min finite 47 dB in the
  measured set, 17 bit-identical). Excluded: `missile_gloss.svg`,
  `missile_body.svg`, `ach/capturer.svg`, `btn_menu_credits.svg` (gradient/
  path rounding shifted renders to 23.7–41.3 dB; shipped pristine, ~5 KB).
- **Audio (revised).** MP3 → **Opus**, re-encoded from the decompiled Flash
  masters (byte-identical sources), **no trimming anywhere** (silence and
  encoder padding preserved, so loop shapes and decays are intact):
  music loops + `weapon_charging` at 48 kbps stereo; 34 dual-mono SFX
  (L/R correlation ≥0.95) as mono 32 kbps (identical channels downmix at
  exactly unity gain); other stereo SFX at smallest proxy-passing Opus
  rung ≥32 kbps; 11 micro-SFX bumped to 64 kbps and 4 dialog/scroll sounds
  to stereo 96 kbps after verification flagged them. Verification
  (`scripts/size60/verify_audio.py`, segmental SNR + LSD vs masters,
  frozen lane thresholds): **30 PASS / 17 MARGINAL / 0 FAIL**; music
  Δtrue-peak within ±0.41 dB, max |Δloudness| 0.34 LU across all files,
  loop wrap steps ~1e-4 FS (vs 0.026 under AAC-24k). Opus sole-format
  breaks older Safari (pre-18.4 Ogg-Opus) — accepted by owner decision.
  Sounds lane: 3,813,937 → 2,672,247 B raw (−29.9%; music40% of the
  previous AAC revision's saving was deliberately traded back for 48k).
- **Fonts.** `KomikaDisplayTutorial.ttf` was byte-identical to
  `KomikaDisplay.ttf` (duplicate dropped; both families load the one
  WOFF2). All fonts TTF → WOFF2, no glyph subsetting.
- **Streaming tail bundle (v3).** `scripts/stamp-sw.mjs` builds
  `dist/bundle-<stamp>.tar.gz` containing the 277 non-boot files in gameplay
  priority order (backgrounds, sounds, previews, then UI/tutorial/hats/
  sprites/icons; atlas + L1 background stay in boot). `public/sw.js`
  streams the archive through native `DecompressionStream('gzip')`, parses
  tar incrementally, and pipelines `cache.put` (concurrency 4, or 2 on
  2-core devices) without buffering the whole asset set. Old caches are
  deleted only after a clean complete warm; `.opus` validated by OggS
  signature. `src/main.ts` requests `WARM_BUNDLE`, then falls back to the
  per-file `WARM_SHELL` warm if the bundle fetch, decompression, or entry
  count fails (or on browsers without `DecompressionStream`). A warm cache
  skips the bundle download entirely (repeat-visit scenario test).
  Effective wire = boot files gzipped + bundle (not double-counting the
  per-file fallback copies served only on cache misses).

## Verification (scripts/gate_size60.mjs, one command)

PASS: cache inventory covers every shipped file; offline reload boots and
l1/l9/l45 load with zero failed requests; all 47 `.opus` decode offline;
129 image assets verified vs log hashes + PSNR/SSIM (worst 42.32 dB);
104 SVGO files hash+render verified; 47 audio hashes verified; optimize
warnings = 0. PASS bundle covers exact tail set (277 entries). PASS scenario
tests: normal (bundle fetched once, reload skips bundle), bundle-404 and
corrupt-bundle both fall back to per-file warm and complete cache.
FAIL (expected): encoded size ≤40% of baseline — see floor proof. Audio:
`scripts/size60/verify_audio.py` 30 PASS / 17 MARGINAL / 0 FAIL (above).
Also: `npm run build` ✓, `tsc --noEmit` ✓, `npm run test:sim` ✓,
`scripts/verify_browser.mjs` ✓ (final build).
Perf: headless SwiftShader FPS is not representative of real GPUs; JS
frame time averaged 0.94 ms in the gate run. Removing runtime SVG
rasterization (318–1071 ms per large asset in the decode lane) is a
startup win on real hardware. Known cost: time-to-offline-complete is
~34% slower than the old partial warm (300 files at concurrency 2);
the game is playable long before warm completes.

## Why 60% is unreachable (floor proof)

Shipped effective wire = 7,837,254 B. Target = 5,503,007 B. Shortfall = 2,334,247 B.
The shipped encodes are at (or within encoder noise of) the smallest
passing encode per asset under the binding constraints (WebP sole-format,
Opus music at mandated 48k, PSNR >42.3 search + SSIM ≥0.98). Exhaustiveness:
bg lane recorded 1,388 ladder points (46 backgrounds + 75 previews +
menu/level, WebP and AVIF, binary-searched); svg-bake lane prototyped
80/248 SVGs in both formats plus exact SVGO on all retained; audio lane
laddered Opus/AAC × 6 bitrates × 47 files, and v2 re-verified every file.

| Relaxation (each priced separately) | Saving vs shipped | Resulting total | Meets 5,503,007? |
|---|---:|---:|:--|
| PSNR ≥40 (bg lane, ladder-measured from shipped gate) | −241,026 | ~7,550,047 | No |
| AVIF sole-format, 123 bg-lane assets (measured candidates) | −1,246,339 | ~6,544,734 | No (short 1,041,727) |
| + AVIF atlas sheet (lane bound vs decoded sheet) | −177,581 more | ~6,367,153 | No (short 864,146) |
| AAC-24k music instead of Opus-48k (previous revision, measured) | −1,089,474 | ~6,701,599 | No |
| All of the above combined (estimate) | −2,754,475 | ~5,036,598 | Yes, but relaxes 3 constraints at once |
| Drop offline-complete (revert to old precache scope on final files) | cold-idle ~3.9 MB vs 5.88 MB baseline (−34%) | n/a | No |

Binding constraints: (1) WebP sole-format — AVIF is the largest lever but
breaks Safari <16.4/iOS <16 backgrounds with no fallback by decision.
(2) Opus music at 48k (owner fidelity choice; AAC-24k was the −5 dB
transient / loop-tail revision). (3) PSNR >42 per asset — 40 dB buys only
~241 KB on the image lane. (4) Offline-complete — even repricing to the
old cold-idle metric reaches only −34%.

## Caveats

- Preview/atlas PSNRs are measured against decoded previously-shipped
  pixels (no pristine masters in repo); backgrounds/menu/level/tutorial/
  end_splash are measured against lossless masters.
- Audio quality is proxy-measured (segmental SNR + log-spectral distance),
  not listened. 17 files sit at MARGINAL under the frozen thresholds
  (mostly micro-SFX transients); owner spot-check listen still applies.
  Opus masters are the Flash MP3 extractions (no lossless source exists).
- Chrome was the measured browser for Opus decode; Safari/iOS Opus
  behavior is documented-only and older Safari breakage is accepted.
- First-visit warm transfers the full package (~7.84 MB gzip) before the
  game is fully offline; interruption resumes on the next visit, and the
  old cache is retained until a warm completes cleanly (≤2× storage
  transiently). Cold first-visit warm measured ~25 s localhost.

## Rerun

```
npm ci
python3 scripts/prepare_assets.py   # restore pristine assets (if re-deriving)
node scripts/bake_assets.mjs        # atlas + background bakes
python3 scripts/optimize_package.py # size60 transforms (uses scripts/size60/*-manifest.json)
npm run build
node scripts/gate_size60.mjs        # sizes + fidelity logs + offline browser test
node scripts/gate_bundle_scenarios.mjs  # normal / 404 / corrupt bundle scenarios
python3 scripts/size60/verify_audio.py
```
