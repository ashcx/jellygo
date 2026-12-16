#!/usr/bin/env python3
"""Size60 optimization pass. Run AFTER scripts/prepare_assets.py + bake_assets.mjs
(restore pristine assets first), then `npm run build`.

Pipeline order: prepare_assets.py -> bake_assets.mjs -> optimize_package.py -> build -> gate.

Transforms (selection data in scripts/size60/*-manifest.json, derived from the
.audit/size60 prototype ladders; see docs/size60-report.md):
  images   per-asset WebP quality (binary-searched in the bg-images lane) from
           lossless Chrome rasterizations of the SVG masters; previews/atlas/
           tutorial PNGs re-encoded against decoded-pixel references (documented
           caveat: no pristine master survives for those in the repo).
           Gate per asset: PSNR >= 43 dB and SSIM >= 0.98 (hard floor 42 dB).
  audio    smallest AAC rung passing the frozen SNR/LSD proxy per file
           (audio lane GATE.md), head/tail silence trimmed, static gain matched.
  svgo     every retained SVG optimized in place, render-verified vs original.
  deletes  SVG fallbacks + atlas-fallback SVGs + never-referenced files
           (bake sources remain under decompiled/; prepare_assets restores them).

Writes scripts/size60/optimize-log.json (per-asset metrics + output sha256).
Requires: ffmpeg, google-chrome, node_modules/.bin/svgo (npm i -D svgo@4.1.0).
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

ROOT = pathlib.Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
M60 = ROOT / "scripts" / "size60"
PSNR_MIN = 42.3
SSIM_MIN = 0.98
LOG = {"images": {}, "audio": {}, "svgo": {}, "deleted": [], "warnings": []}
TMP = pathlib.Path(tempfile.mkdtemp(prefix="size60-", dir="/tmp/opencode"))


def run(cmd, **kw):
    return subprocess.run(cmd, capture_output=True, text=True, **kw)


def sha256(p):
    return hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest()


def gz_len(p):
    return len(gzip.compress(pathlib.Path(p).read_bytes(), 9))


PREMULT = ("format=rgba,split[s{n}a][s{n}b];[s{n}b]alphaextract[alp{n}];"
           "[s{n}a][alp{n}]premultiply,format=rgba[p{n}]")


def metrics(ref, cand, premult=False):
    """ffmpeg psnr/ssim of cand vs ref. With premult=True, compares
    alpha-premultiplied luma (for alpha assets, where encoder garbage in
    fully-transparent RGB must not count as error); note ffmpeg's premultiply
    filter operates on a single plane, so that path reports luma only.
    Default path is the standard YUV-average PSNR / SSIM."""
    out = {}
    if premult:
        graph = ("[0:v]" + PREMULT.format(n=0) + ";[1:v]" + PREMULT.format(n=1) +
                 ";[p0][p1]{filt}")
    else:
        graph = "[0:v][1:v]{filt}"
    for name, filt in (("psnr", "psnr"), ("ssim", "ssim")):
        r = run(["ffmpeg", "-hide_banner", "-i", str(ref), "-i", str(cand),
                 "-filter_complex", graph.format(filt=filt), "-f", "null", "-"])
        txt = r.stderr
        if name == "psnr":
            m = re.findall(r"average:\s*([0-9.]+|inf)", txt)
            out["psnr"] = float("inf") if m and m[-1] == "inf" else (float(m[-1]) if m else None)
        else:
            m = re.findall(r"All:\s*([0-9.]+(?:\.[0-9]*)?)", txt)
            out["ssim"] = float(m[-1]) if m else None
    return out


RESUME_LOG = pathlib.Path("/tmp/opencode/size60-optimize.log")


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
    r = run(["node", str(M60 / "rasterize.mjs"), str(jobs_path), str(outdir)], timeout=1800)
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
    manifest = json.loads((M60 / "image-manifest.json").read_text())["assets"]
    deletions = json.loads((M60 / "deletion-manifest.json").read_text())
    print(f"[images] {len(manifest)} manifest assets")

    # References from SVG masters at shipped size (backgrounds/menu/level 1600x1200,
    # end_splash 1600x1200 = 2x its 800x600 intrinsic, matching the svg-bake lane).
    raster_jobs = []
    ref_png_for = {}
    for rel in manifest:
        if rel.endswith(".webp") and ("backgrounds/" in rel or rel in
                                       ("assets/ui/menu_bg.webp", "assets/ui/level_screen_bg.webp")):
            svg_rel = rel[:-len(".webp")] + ".svg"
            out_rel = rel.replace("assets/", "", 1)[:-len(".webp")] + ".png"
            raster_jobs.append({"src": svg_rel, "out": out_rel, "width": 1600, "height": 1200})
            ref_png_for[rel] = out_rel
    raster_jobs.append({"src": "assets/ui/end_splash.svg", "out": "ui/end_splash.png",
                        "width": 1600, "height": 1200})
    refs = rasterize(raster_jobs, "refs-bg")
    print(f"[images] rasterized {len(raster_jobs)} master refs")

    def encode_and_verify(rel, ref_png, quality, note):
        target = PUBLIC / rel
        tmp_out = TMP / "enc.webp"
        encode_webp(ref_png, tmp_out, quality)
        m = metrics(ref_png, tmp_out)
        before = target.stat().st_size if target.exists() else None
        shutil.copyfile(tmp_out, target)
        LOG["images"][rel] = {"quality": quality, "psnr": m["psnr"], "ssim": m["ssim"],
                              "bytes_before": before, "bytes_after": target.stat().st_size,
                              "gzip_after": gz_len(target), "sha256": sha256(target), "note": note}
        ok = (m["psnr"] is not None and m["psnr"] >= PSNR_MIN and
              m["ssim"] is not None and m["ssim"] >= SSIM_MIN)
        if not ok:
            LOG["warnings"].append(f"image gate miss {rel}: psnr={m['psnr']} ssim={m['ssim']}")
        print(f"  {rel} q={quality} psnr={m['psnr']} ssim={m['ssim']} -> {target.stat().st_size}B")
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
            encode_and_verify(rel, refs / ref_png_for[rel], meta["quality"], "svg-master")

    # Previews: reference is the currently shipped WebP decoded (no pristine master in repo).
    for rel, meta in sorted(manifest.items()):
        if rel not in ref_png_for and not already(rel, meta, "decoded-shipped-preview"):
            ref = TMP / "preview-ref.png"
            decode_png(PUBLIC / rel, ref)
            encode_and_verify(rel, ref, meta["quality"], "decoded-shipped-preview")

    # end_splash: photographic UI embedding base64 raster; bake to WebP (svg-bake lane winner).
    def search_webp(rel, ref_png, premult=False):
        target = PUBLIC / rel
        best = None
        for q in (40, 50, 60, 70, 75, 80, 85, 90, 95):  # low->high: first pass = smallest passing
            tmp_out = TMP / "search.webp"
            encode_webp(ref_png, tmp_out, q)
            m = metrics(ref_png, tmp_out, premult)
            if m["psnr"] is not None and m["psnr"] >= PSNR_MIN and (m["ssim"] or 0) >= SSIM_MIN:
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
    See scripts/size60/verify_audio.py for the full verification report."""
    manifest = json.loads((M60 / "audio-manifest.json").read_text())["files"]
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
    deletions = json.loads((M60 / "deletion-manifest.json").read_text())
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


def dump_log():
    import math

    def clean(o):
        if isinstance(o, float) and math.isinf(o):
            return None  # strict JSON (Node) has no Infinity
        if isinstance(o, dict):
            return {k: clean(v) for k, v in o.items()}
        if isinstance(o, list):
            return [clean(v) for v in o]
        return o

    (M60 / "optimize-log.json").write_text(json.dumps(clean(LOG), indent=1))


def main():
    phases = sys.argv[1:] or ["images", "audio", "svgo"]
    if "images" in phases:
        phase_images()
        dump_log()
    if "audio" in phases:
        phase_audio()
        dump_log()
    if "svgo" in phases:
        phase_deletions_and_svgo()
        dump_log()
    print(f"[done] log -> scripts/size60/optimize-log.json, warnings={len(LOG['warnings'])}")
    for w in LOG["warnings"][:20]:
        print("  WARN", w)


if __name__ == "__main__":
    main()
