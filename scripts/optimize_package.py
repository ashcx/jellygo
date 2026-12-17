#!/usr/bin/env python3
"""Optimize application assets after prepare_assets.py and bake_assets.mjs.
Run `npm run build` after the optimizer finishes.

Pipeline order: prepare_assets.py -> bake_assets.mjs -> optimize_package.py -> build.

Transforms are configured by the manifests in scripts/asset-pipeline/:
  images   encode WebP assets at the configured quality and compare them with
           rasterized SVG masters or decoded source images.
  audio    encode source masters as Opus and correct large loudness differences.
  svgo     optimize retained SVGs and compare their renders with the originals.
  deletes  remove fallbacks and replaced assets listed in the deletion manifest.

The script prints warnings and keeps temporary working data under the OS temp
folder. Requires ffmpeg, google-chrome, and the installed SVGO dependency.
"""
import gzip
import hashlib
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
ASSET_PIPELINE = ROOT / "scripts" / "asset-pipeline"
PSNR_MIN = 42.3
RGB_PSNR_MIN = 40.0
WORST_TILE_PSNR_MIN = 33.5
AVIF_SSIM_MIN = 0.985
PREVIEW_RGB_PSNR_MIN = 33.5
PREVIEW_WORST_TILE_PSNR_MIN = 21.5
PREVIEW_AVIF_SSIM_MIN = 0.970
WEBP_QUALITY_MIN = 60
SSIM_MIN = 0.98
LOG = {"images": {}, "audio": {}, "svgo": {}, "deleted": [], "warnings": []}
TMP = pathlib.Path(tempfile.mkdtemp(prefix="jellygo-assets-"))


def run(cmd, **kw):
    return subprocess.run(cmd, capture_output=True, text=True, **kw)


def sha256(p):
    return hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest()


def gz_len(p):
    return len(gzip.compress(pathlib.Path(p).read_bytes(), 9))


PREMULT = ("format=rgba,split[s{n}a][s{n}b];[s{n}b]alphaextract[alp{n}];"
           "[s{n}a][alp{n}]premultiply,format=rgba[p{n}]")


def _decode_rgba(path):
    """Decode any raster image to accurate full-range RGBA uint8 HxWx4 array."""
    pr = run([
        "ffprobe", "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=width,height", "-of", "csv=p=0", str(path),
    ])
    if pr.returncode != 0 or "," not in pr.stdout:
        raise RuntimeError(f"ffprobe failed {path}: {pr.stderr[-200:]}")
    w_str, h_str = pr.stdout.strip().splitlines()[0].split(",")[:2]
    w, h = int(w_str), int(h_str)
    r = subprocess.run([
        "ffmpeg", "-v", "error", "-i", str(path),
        "-vf", "scale=flags=bicubic+accurate_rnd+full_chroma_int",
        "-f", "rawvideo", "-pix_fmt", "rgba", "-",
    ], capture_output=True, check=True)
    return np.frombuffer(r.stdout, dtype=np.uint8).reshape(h, w, 4).astype(np.float32)


def metrics(ref, cand, premult=False):
    """Accurate RGB24 + worst-64x64-tile PSNR and full-range YUV444 SSIM (or premult RGBA for alpha assets)."""
    ref_arr = _decode_rgba(ref)
    cand_arr = _decode_rgba(cand)
    if premult:
        ref_rgb = ref_arr[:, :, :3] * (ref_arr[:, :, 3:4] / 255.0)
        cand_rgb = cand_arr[:, :, :3] * (cand_arr[:, :, 3:4] / 255.0)
    else:
        ref_rgb = ref_arr[:, :, :3]
        cand_rgb = cand_arr[:, :, :3]

    diff_sq = (ref_rgb - cand_rgb) ** 2
    mse = float(np.mean(diff_sq))
    rgb_psnr = float("inf") if mse == 0.0 else float(10.0 * np.log10((255.0 ** 2) / mse))

    h, w, _ = ref_rgb.shape
    ts = min(64, h, w)
    ys = list(range(0, h - ts + 1, ts))
    if not ys or ys[-1] != h - ts:
        ys.append(h - ts)
    xs = list(range(0, w - ts + 1, ts))
    if not xs or xs[-1] != w - ts:
        xs.append(w - ts)
    max_tile_mse = max(
        float(np.mean(diff_sq[y:y + ts, x:x + ts]))
        for y in ys
        for x in xs
    )
    worst_tile_psnr = float("inf") if max_tile_mse == 0.0 else float(10.0 * np.log10((255.0 ** 2) / max_tile_mse))

    out = {"rgb_psnr": rgb_psnr, "worst_tile_psnr": worst_tile_psnr}
    if premult:
        graph = ("[0:v]" + PREMULT.format(n=0) + ";[1:v]" + PREMULT.format(n=1) +
                 ";[p0][p1]{filt}")
        r_psnr = run(["ffmpeg", "-hide_banner", "-i", str(ref), "-i", str(cand),
                      "-filter_complex", graph.format(filt="psnr"), "-f", "null", "-"])
        m_p = re.findall(r"average:\s*([0-9.]+|inf)", r_psnr.stderr)
        out["psnr"] = float("inf") if m_p and m_p[-1] == "inf" else (float(m_p[-1]) if m_p else rgb_psnr)
        r_ssim = run(["ffmpeg", "-hide_banner", "-i", str(ref), "-i", str(cand),
                      "-filter_complex", graph.format(filt="ssim"), "-f", "null", "-"])
        m_s = re.findall(r"All:\s*([0-9.]+(?:\.[0-9]*)?)", r_ssim.stderr)
        out["ssim"] = float(m_s[-1]) if m_s else None
    else:
        has_alpha = bool(np.any(ref_arr[:, :, 3] < 255) or np.any(cand_arr[:, :, 3] < 255))
        if has_alpha:
            rgba_mse = float(np.mean((ref_arr - cand_arr) ** 2))
            out["psnr"] = float("inf") if rgba_mse == 0.0 else float(10.0 * np.log10((255.0 ** 2) / rgba_mse))
        else:
            out["psnr"] = rgb_psnr
        ssim_graph = (
            "[0:v]scale=out_color_matrix=bt601:out_range=full:flags=bicubic+accurate_rnd+full_chroma_int,format=yuv444p[a];"
            "[1:v]scale=out_color_matrix=bt601:out_range=full:flags=bicubic+accurate_rnd+full_chroma_int,format=yuv444p[b];"
            "[a][b]ssim"
        )
        r_ssim = run(["ffmpeg", "-hide_banner", "-i", str(ref), "-i", str(cand),
                      "-filter_complex", ssim_graph, "-f", "null", "-"])
        m_s = re.findall(r"All:\s*([0-9.]+(?:\.[0-9]*)?)", r_ssim.stderr)
        out["ssim"] = float(m_s[-1]) if m_s else None
    return out


RESUME_LOG = pathlib.Path(tempfile.gettempdir()) / "jellygo-optimize-resume.log"


def parse_resume_log():
    """Run-1 stdout lines: '<rel> q=<q> psnr=<p> ssim=<s> (->|->) <bytes>B'."""
    done = {}
    if not RESUME_LOG.exists():
        return done
    for line in RESUME_LOG.read_text().splitlines():
        m = re.match(r"\s*(assets/\S+) q=(\d+) psnr=([0-9.]+) ssim=([0-9.]+)(?: ->|->) (\d+)B", line)
        if m:
            rel, q, psnr, ssim, size = m.groups()
            done[rel] = {"quality": int(q), "psnr": float(psnr), "ssim": float(ssim),
                         "bytes_after": int(size)}
    return done


def encode_webp(ref_png, out_path, quality):
    out_path = pathlib.Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    r = run(["ffmpeg", "-v", "error", "-y", "-i", str(ref_png), "-c:v", "libwebp",
             "-quality", str(quality), "-preset", "picture", "-frames:v", "1", str(out_path)])
    if r.returncode != 0:
        raise RuntimeError(f"webp encode failed {out_path}: {r.stderr[-300:]}")


def encode_avif(ref_png, out_path, crf, cpu_used=4):
    """Encode lossless RGBA/RGB PNG to 8-bit 4:2:0 full-range AVIF with explicit BT.601/sRGB CICP."""
    out_path = pathlib.Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    r = run([
        "ffmpeg", "-v", "error", "-y", "-i", str(ref_png),
        "-vf", "scale=out_color_matrix=bt601:out_range=full",
        "-pix_fmt", "yuv420p",
        "-color_range", "pc", "-colorspace", "bt470bg",
        "-color_primaries", "bt709", "-color_trc", "iec61966-2-1",
        "-c:v", "libaom-av1", "-still-picture", "1",
        "-crf", str(crf), "-b:v", "0", "-cpu-used", str(cpu_used),
        "-frames:v", "1", str(out_path),
    ])
    if r.returncode != 0:
        raise RuntimeError(f"avif encode failed {out_path}: {r.stderr[-300:]}")


def decode_png(src, out_png):
    r = run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-frames:v", "1", str(out_png)])
    if r.returncode != 0:
        raise RuntimeError(f"decode failed {src}: {r.stderr[-300:]}")


def rasterize(jobs, out_subdir):
    """jobs: list of dicts src/out/width/height. Writes refs under TMP/out_subdir."""
    outdir = TMP / out_subdir
    outdir.mkdir(parents=True, exist_ok=True)
    jobs_path = TMP / f"jobs-{out_subdir}.json"
    jobs_path.write_text(json.dumps(jobs))
    r = run(["node", str(ASSET_PIPELINE / "rasterize.mjs"), str(jobs_path), str(outdir)], timeout=1800)
    if r.returncode != 0:
        raise RuntimeError(f"rasterize failed: {r.stdout[-500:]} {r.stderr[-500:]}")
    return outdir


def viewbox_size(svg_path):
    txt = pathlib.Path(svg_path).read_text(errors="ignore")
    m = re.search(r'viewBox="[\d.\-]+\s+([\d.]+)\s+([\d.]+)"', txt)
    if m:
        return int(float(m.group(1))), int(float(m.group(2)))
    mw = re.search(r'<svg[^>]*\bwidth="([\d.]+)', txt)
    mh = re.search(r'<svg[^>]*\bheight="([\d.]+)', txt)
    if mw and mh:
        return int(float(mw.group(1))), int(float(mh.group(1)))
    return None


def phase_images():
    manifest = json.loads((ASSET_PIPELINE / "image-manifest.json").read_text())["assets"]
    deletions = json.loads((ASSET_PIPELINE / "deletion-manifest.json").read_text())
    print(f"[images] {len(manifest)} manifest assets")

    # References from SVG masters at shipped size (backgrounds/menu/level 1600x1200,
    # end_splash 1600x1200 = 2x its 800x600 intrinsic, matching the svg-bake lane).
    raster_jobs = []
    ref_png_for = {}
    for rel in manifest:
        if rel.endswith(".avif") and "backgrounds/" in rel:
            svg_rel = rel[:-len(".avif")] + ".svg"
            out_rel = rel.replace("assets/", "", 1)[:-len(".avif")] + ".png"
            raster_jobs.append({"src": svg_rel, "out": out_rel, "width": 1600, "height": 1200})
            ref_png_for[rel] = out_rel
        elif rel.endswith(".webp") and ("backgrounds/" in rel or rel in
                                         ("assets/ui/menu_bg.webp", "assets/ui/level_screen_bg.webp")):
            svg_rel = rel[:-len(".webp")] + ".svg"
            out_rel = rel.replace("assets/", "", 1)[:-len(".webp")] + ".png"
            raster_jobs.append({"src": svg_rel, "out": out_rel, "width": 1600, "height": 1200})
            ref_png_for[rel] = out_rel
    raster_jobs.append({"src": "assets/ui/end_splash.svg", "out": "ui/end_splash.png",
                        "width": 1600, "height": 1200})
    refs = rasterize(raster_jobs, "refs-bg")
    print(f"[images] rasterized {len(raster_jobs)} master refs")

    def encode_and_verify(rel, ref_png, meta, note):
        target = PUBLIC / rel
        is_avif = meta.get("codec") == "avif" or rel.endswith(".avif")
        is_preview = "previews/" in rel
        rgb_min = PREVIEW_RGB_PSNR_MIN if is_preview else RGB_PSNR_MIN
        tile_min = PREVIEW_WORST_TILE_PSNR_MIN if is_preview else WORST_TILE_PSNR_MIN
        avif_ssim_min = PREVIEW_AVIF_SSIM_MIN if is_preview else AVIF_SSIM_MIN
        tmp_out = TMP / ("enc.avif" if is_avif else "enc.webp")
        if is_avif:
            crf = meta["crf"]
            encode_avif(ref_png, tmp_out, crf)
            m = metrics(ref_png, tmp_out)
            before = target.stat().st_size if target.exists() else None
            shutil.copyfile(tmp_out, target)
            target.with_suffix(".webp").unlink(missing_ok=True)
            LOG["images"][rel] = {
                "codec": "avif", "crf": crf, "rgb_psnr": m["rgb_psnr"],
                "worst_tile_psnr": m["worst_tile_psnr"], "ssim": m["ssim"],
                "bytes_before": before, "bytes_after": target.stat().st_size,
                "gzip_after": gz_len(target), "sha256": sha256(target), "note": note,
            }
            ok = (m["rgb_psnr"] >= rgb_min and
                  m["worst_tile_psnr"] >= tile_min and
                  m["ssim"] is not None and m["ssim"] >= avif_ssim_min)
            if not ok:
                LOG["warnings"].append(
                    f"image gate miss {rel}: rgb={m['rgb_psnr']:.2f} w64={m['worst_tile_psnr']:.2f} ssim={m['ssim']}"
                )
            print(f"  {rel} crf={crf} rgb={m['rgb_psnr']:.2f} w64={m['worst_tile_psnr']:.2f} ssim={m['ssim']} -> {target.stat().st_size}B")
            return ok

        quality = meta["quality"]
        encode_webp(ref_png, tmp_out, quality)
        m = metrics(ref_png, tmp_out)
        before = target.stat().st_size if target.exists() else None
        shutil.copyfile(tmp_out, target)
        LOG["images"][rel] = {
            "quality": quality, "psnr": m["psnr"], "rgb_psnr": m["rgb_psnr"],
            "worst_tile_psnr": m["worst_tile_psnr"], "ssim": m["ssim"],
            "bytes_before": before, "bytes_after": target.stat().st_size,
            "gzip_after": gz_len(target), "sha256": sha256(target), "note": note,
        }
        ok = (quality >= WEBP_QUALITY_MIN and
              m["rgb_psnr"] >= rgb_min and
              m["worst_tile_psnr"] >= tile_min and
              m["ssim"] is not None and m["ssim"] >= SSIM_MIN)
        if not ok:
            LOG["warnings"].append(
                f"image gate miss {rel}: q={quality} rgb={m['rgb_psnr']:.2f} w64={m['worst_tile_psnr']:.2f} ssim={m['ssim']}"
            )
        print(f"  {rel} q={quality} rgb={m['rgb_psnr']:.2f} w64={m['worst_tile_psnr']:.2f} ssim={m['ssim']} -> {target.stat().st_size}B")
        return ok

    done1 = parse_resume_log()

    def already(rel, meta, note):
        e = done1.get(rel)
        tgt = PUBLIC / rel
        if e and tgt.exists() and tgt.stat().st_size == meta["expected_bytes"] == e["bytes_after"]:
            LOG["images"][rel] = {**e, "bytes_before": None, "gzip_after": gz_len(tgt),
                                  "sha256": sha256(tgt), "note": note + " (resumed run1)"}
            print(f"  {rel} resumed (run1 metrics psnr={e['psnr']} ssim={e['ssim']})")
            return True
        return False

    # Master-sourced assets (backgrounds, menu, level_screen)
    for rel, meta in sorted(manifest.items()):
        if rel in ref_png_for and not already(rel, meta, "svg-master"):
            encode_and_verify(rel, refs / ref_png_for[rel], meta, "svg-master")

    # Previews: reference is the currently shipped WebP decoded (no pristine master in repo).
    for rel, meta in sorted(manifest.items()):
        if rel not in ref_png_for and not already(rel, meta, "decoded-shipped-preview"):
            ref = TMP / "preview-ref.png"
            decode_png(PUBLIC / rel, ref)
            encode_and_verify(rel, ref, meta, "decoded-shipped-preview")

    # end_splash: photographic UI embedding base64 raster; bake to WebP (svg-bake lane winner).
    def search_webp(rel, ref_png, premult=False):
        target = PUBLIC / rel
        best = None
        for q in (60, 70, 75, 80, 85, 90, 95):  # low->high: first pass = smallest passing above floor
            tmp_out = TMP / "search.webp"
            encode_webp(ref_png, tmp_out, q)
            m = metrics(ref_png, tmp_out, premult)
            if (m["psnr"] is not None and m["psnr"] >= PSNR_MIN and
                    (premult or m["worst_tile_psnr"] >= WORST_TILE_PSNR_MIN) and (m["ssim"] or 0) >= SSIM_MIN):
                best = (q, tmp_out.stat().st_size)
                break
        if best is None:
            raise RuntimeError(f"no passing quality for {rel}")
        q, size = best
        shutil.copyfile(TMP / "search.webp", target)
        m = metrics(ref_png, target, premult)
        LOG["images"][rel] = {"quality": q, "psnr": m["psnr"], "ssim": m["ssim"],
                              "bytes_after": size, "gzip_after": gz_len(target),
                              "sha256": sha256(target), "note": "searched"}
        print(f"  {rel} searched q={q} psnr={m['psnr']} ssim={m['ssim']} -> {size}B")
        return q

    _es = done1.get("assets/ui/end_splash.webp")
    _es_path = PUBLIC / "assets/ui/end_splash.webp"
    if _es and _es_path.exists() and _es_path.stat().st_size == _es["bytes_after"]:
        LOG["images"]["assets/ui/end_splash.webp"] = {**_es, "gzip_after": gz_len(_es_path),
                                                      "sha256": sha256(_es_path), "note": "searched (resumed run1)"}
        print("  assets/ui/end_splash.webp resumed")
    else:
        search_webp("assets/ui/end_splash.webp", refs / "ui/end_splash.png")

    # Atlas sheet: searched against decoded current sheet (optimistic bound, documented).
    atlas_rel = "assets/atlas/core-atlas-0.webp"
    ref = TMP / "atlas-ref.png"
    decode_png(PUBLIC / atlas_rel, ref)
    search_webp(atlas_rel, ref, premult=True)
    LOG["images"][atlas_rel]["note"] = "decoded-shipped-atlas"

    # Tutorial PNGs -> WebP, reference = the PNG itself (lossless master).
    for rel in deletions["tutorial_png_replaced"]:
        png = PUBLIC / rel
        webp_rel = rel[:-len(".png")] + ".webp"
        search_webp(webp_rel, png, premult=True)


def loudness_i(path):
    r = run(["ffmpeg", "-hide_banner", "-i", str(path), "-af", "loudnorm=print_format=json", "-f", "null", "-"])
    m = re.search(r'"input_i"\s*:\s*"([-\d.]+)"', r.stderr)
    return float(m.group(1)) if m else None


def duration(path):
    r = run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)])
    return float(r.stdout.strip())


def phase_audio():
    """Opus re-encode from the decompiled Flash masters. NO trimming (silence
    and padding are preserved so loops and decays keep their shape). One
    loudness-correction re-encode if |delta I| > 0.5 LU after the first pass.
    Loudness is checked during encoding; shipping settings are in the asset manifest."""
    manifest = json.loads((ASSET_PIPELINE / "audio-manifest.json").read_text())["files"]
    src_dir = PUBLIC / "assets/sounds"
    masters = ROOT / "decompiled/sounds"
    if not masters.exists():
        # decompiled/ is untracked SWF-extraction output; in a git worktree it
        # may only exist in the sibling main checkout.
        alt = ROOT.parent / "jellygo/decompiled/sounds"
        if alt.exists():
            masters = alt
    print(f"[audio] {len(manifest)} files (Opus from masters, no trims)")

    def encode(src, dst, meta, gain_db=0.0):
        cmd = ["ffmpeg", "-v", "error", "-y", "-i", str(src)]
        if meta["channels"] == 1:
            cmd += ["-ac", "1"]
        if gain_db:
            cmd += ["-af", f"volume={10 ** (gain_db / 20):.4f}"]
        cmd += ["-c:a", "libopus", "-b:a", f"{meta['kbps']}k", "-vbr", "constrained", str(dst)]
        r = run(cmd)
        if r.returncode != 0:
            raise RuntimeError(f"opus encode failed {dst}: {r.stderr[-300:]}")

    for name, meta in sorted(manifest.items()):
        src = masters / meta["master"]
        dst = src_dir / f"{name}.opus"
        if not src.exists():
            raise RuntimeError(f"master missing: {src}")
        encode(src, dst, meta)
        li_src, li_dst = loudness_i(src), loudness_i(dst)
        delta = (li_dst - li_src) if (li_src is not None and li_dst is not None) else None
        gain_applied = 0.0
        if delta is not None and abs(delta) > 0.5:
            gain_applied = -delta
            encode(src, dst, meta, gain_applied)
            li_dst2 = loudness_i(dst)
            if li_dst2 is not None and li_src is not None:
                delta = li_dst2 - li_src
        LOG["audio"][name] = {"kbps": meta["kbps"], "mode": meta["mode"],
                              "channels": meta["channels"], "gain_db": gain_applied,
                              "bytes_after": dst.stat().st_size, "sha256": sha256(dst),
                              "loudness_delta": delta,
                              "duration_delta_s": round(duration(dst) - duration(src), 3)}
        if delta is not None and abs(delta) > 0.5:
            LOG["warnings"].append(f"audio loudness delta {name}: {delta:.2f} LU")
        print(f"  {name}.opus {meta['kbps']}k ch={meta['channels']} -> {dst.stat().st_size}B (ΔI={delta})")
    # Remove previous-generation sources only after every encode succeeded.
    for name in manifest:
        for ext in ("mp3", "m4a"):
            old = src_dir / f"{name}.{ext}"
            if old.exists():
                old.unlink()


def phase_deletions_and_svgo():
    deletions = json.loads((ASSET_PIPELINE / "deletion-manifest.json").read_text())
    groups = (deletions["background_svg_fallbacks"] + deletions["ui_onerror_svg_fallbacks"] +
              deletions["atlas_fallback_svgs"] + deletions["never_referenced"] +
              deletions["replaced_by_webp"] + deletions["tutorial_png_replaced"])
    for rel in groups:
        p = PUBLIC / rel
        if p.exists():
            p.unlink()
            LOG["deleted"].append(rel)
    print(f"[delete] {len(LOG['deleted'])} files")

    svgo = ROOT / "node_modules/.bin/svgo"
    if not svgo.exists():
        raise RuntimeError("svgo not found; run: npm i -D svgo@4.1.0")
    # Excluded from SVGO (ship pristine):
    # - missile_gloss.svg: SVGO cleanupIds renames its `gradient1` id.
    # - missile_body.svg: bake_assets input; SVGO path rounding shifts its render.
    # - ach/capturer.svg, btn_menu_credits.svg: SVGO gradient-stop rounding
    #   shifts renders below the 42.3 dB gate (measured 31.6 / 41.3 dB).
    excluded = {"missile_gloss.svg", "missile_body.svg", "capturer.svg", "btn_menu_credits.svg"}
    retained = [p for p in sorted(PUBLIC.rglob("*.svg")) if p.name not in excluded]
    print(f"[svgo] {len(retained)} retained SVGs")

    # Rasterize originals at viewBox size for render verification.
    jobs, sizes = [], {}
    tmpdir = PUBLIC / "_svgo_tmp"
    tmpdir.mkdir(exist_ok=True)
    for i, p in enumerate(retained):
        rel = "assets/" + str(p.relative_to(PUBLIC / "assets")) if str(p).startswith(str(PUBLIC / "assets")) else str(p.relative_to(PUBLIC))
        size = viewbox_size(p)
        if size is None:
            continue
        w, h = size
        tmp_svg = tmpdir / f"{i}.svg"
        shutil.copyfile(p, tmp_svg)
        r = run([str(svgo), "--multipass", "-i", str(tmp_svg), "-o", str(tmp_svg)])
        if r.returncode != 0:
            LOG["warnings"].append(f"svgo failed {rel}")
            tmp_svg.unlink(missing_ok=True)
            continue
        jobs.append({"src": rel, "out": f"orig/{i}.png", "width": w, "height": h})
        jobs.append({"src": f"_svgo_tmp/{i}.svg", "out": f"svgo/{i}.png", "width": w, "height": h})
        sizes[i] = (rel, tmp_svg, p)
    refs = rasterize(jobs, "refs-svgo")
    for i, (rel, tmp_svg, p) in sorted(sizes.items()):
        m = metrics(refs / f"orig/{i}.png", refs / f"svgo/{i}.png")
        shutil.copyfile(tmp_svg, p)
        tmp_svg.unlink(missing_ok=True)
        LOG["svgo"][rel] = {"psnr_vs_original": m["psnr"], "ssim": m["ssim"],
                            "bytes_after": p.stat().st_size, "sha256": sha256(p)}
        if m["psnr"] is None or m["psnr"] < PSNR_MIN:
            LOG["warnings"].append(f"svgo render diff {rel}: psnr={m['psnr']}")
    shutil.rmtree(tmpdir, ignore_errors=True)
    print(f"[svgo] verified {len(LOG['svgo'])} files")


def main():
    phases = sys.argv[1:] or ["images", "audio", "svgo"]
    if "images" in phases:
        phase_images()
    if "audio" in phases:
        phase_audio()
    if "svgo" in phases:
        phase_deletions_and_svgo()
    print(f"[done] warnings={len(LOG['warnings'])}")
    for w in LOG["warnings"][:20]:
        print("  WARN", w)


if __name__ == "__main__":
    main()
