#!/usr/bin/env python3
"""Verify re-encoded audio against the decompiled masters.

Per file: decode success, duration delta, integrated loudness delta (ffmpeg
loudnorm), true-peak delta, segmental SNR (per-50ms optimal gain, mono mix),
log-spectral distance (1s Hann excerpts, 50Hz-8kHz, -40dB floor), and for loop
tracks the wrap step (last->first sample, native rate, per channel).
Gate thresholds: the audio lane's frozen GATE.md (PASS/MARGINAL by class).
Writes scripts/size60/audio-verify.json and prints a summary table.
"""
import json
import pathlib
import re
import subprocess

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[2]
MANIFEST = json.loads((ROOT / "scripts/size60/audio-manifest.json").read_text())["files"]
MASTERS = ROOT / "decompiled/sounds"
if not MASTERS.exists():
    _alt = ROOT.parent / "jellygo/decompiled/sounds"
    if _alt.exists():
        MASTERS = _alt
SOUNDS = ROOT / "public/assets/sounds"
GATE = {"MUSIC-LOOP": (10, 1.5, 6, 2.5), "SFX": (8, 2.0, 5, 3.0), "CHARGING-LOOP": (8, 2.0, 5, 3.0)}


def run(cmd):
    return subprocess.run(cmd, capture_output=True, text=True)


def decode_mono(path, sr):
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(sr),
                        "-f", "f32le", "-"], capture_output=True)
    return np.frombuffer(r.stdout, dtype=np.float32).astype(np.float64)


def decode_stereo(path):
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-ac", "2",
                        "-f", "f32le", "-"], capture_output=True)
    a = np.frombuffer(r.stdout, dtype=np.float32).reshape(-1, 2)
    return a


def probe(path):
    r = run(["ffprobe", "-v", "error", "-select_streams", "a:0",
             "-show_entries", "stream=sample_rate,channels", "-show_entries", "format=duration",
             "-of", "json", str(path)])
    d = json.loads(r.stdout)
    return float(d["format"]["duration"]), int(d["streams"][0]["sample_rate"]), int(d["streams"][0]["channels"])


def loudness(path):
    r = run(["ffmpeg", "-hide_banner", "-i", str(path), "-af", "loudnorm=print_format=json", "-f", "null", "-"])
    m = re.search(r'"input_i"\s*:\s*"([^"]+)"', r.stderr)
    tp = re.search(r'"input_tp"\s*:\s*"([^"]+)"', r.stderr)
    f = lambda x: float(x) if x and x != "-inf" else None
    return f(m.group(1)) if m else None, f(tp.group(1)) if tp else None


def seg_snr(s, c, sr):
    seg = max(1, int(sr * 0.05))
    n = min(len(s), len(c)) // seg
    if n == 0:
        return None
    ps = pc = 0.0
    for i in range(n):
        ss = s[i * seg:(i + 1) * seg]
        cc = c[i * seg:(i + 1) * seg]
        denom = float(cc @ cc)
        g = float(ss @ cc) / denom if denom > 0 else 0.0
        err = ss - g * cc
        ps += float(ss @ ss)
        pc += float(err @ err)
    return 10 * np.log10(ps / pc) if pc > 0 else float("inf")


def lsd(s, c, sr):
    n = min(len(s), len(c))
    ex = max(1, min(int(sr * 1.0), n))
    if n <= ex:
        starts = [0]
    else:
        starts = np.linspace(0, n - ex, 10).astype(int)
    win = np.hanning(ex)
    freqs = np.fft.rfftfreq(ex, 1 / sr)
    band = (freqs >= 50) & (freqs <= 8000)
    vals = []
    for st in starts:
        S = np.abs(np.fft.rfft(s[st:st + ex] * win))[band]
        C = np.abs(np.fft.rfft(c[st:st + ex] * win))[band]
        floor = 1e-2 * max(S.max(), C.max(), 1e-12)
        d = 20 * np.log10(np.maximum(S, floor) / np.maximum(C, floor))
        vals.append(float(np.sqrt(np.mean(d * d))))
    return float(np.mean(vals))


def rating(cls, snr, lcd):
    ps, pl, ms, ml = GATE[cls]
    if snr is not None and lcd is not None and snr >= ps and lcd <= pl:
        return "PASS"
    if snr is not None and lcd is not None and snr >= ms and lcd <= ml:
        return "MARGINAL"
    return "FAIL"


def main():
    out = {}
    for name, meta in sorted(MANIFEST.items()):
        src = MASTERS / meta["master"]
        dst = SOUNDS / f"{name}.opus"
        if not dst.exists():
            out[name] = {"error": "missing dst"}
            continue
        dur_s, sr, _ = probe(src)
        dur_d, _, ch_d = probe(dst)
        s = decode_mono(src, sr)
        c = decode_mono(dst, sr)
        snr = seg_snr(s, c, sr)
        lcd = lsd(s, c, sr)
        li_s, tp_s = loudness(src)
        li_d, tp_d = loudness(dst)
        row = {
            "mode": meta["mode"], "kbps": meta["kbps"], "channels_dst": ch_d,
            "duration_delta_s": round(dur_d - dur_s, 3),
            "snr_db": round(float(snr), 2) if snr is not None else None,
            "lsd_db": round(lcd, 2),
            "rating": rating(meta["class"], snr, lcd),
            "delta_I": round(li_d - li_s, 2) if (li_s is not None and li_d is not None) else None,
            "delta_TP": round(tp_d - tp_s, 2) if (tp_s is not None and tp_d is not None) else None,
        }
        if meta["class"] in ("MUSIC-LOOP", "CHARGING-LOOP"):
            a_s = decode_stereo(src)
            a_d = decode_stereo(dst)
            row["wrap_src"] = [round(float(abs(a_s[-1, 0] - a_s[0, 0])), 6), round(float(abs(a_s[-1, 1] - a_s[0, 1])), 6)]
            row["wrap_dst"] = [round(float(abs(a_d[-1, 0] - a_d[0, 0])), 6), round(float(abs(a_d[-1, 1] - a_d[0, 1])), 6)]
        out[name] = row
        print(f"{name:18s} {meta['mode']:12s} {meta['kbps']:3d}k snr={row['snr_db']} lsd={row['lsd_db']} "
              f"{row['rating']:8s} dI={row['delta_I']} dTP={row['delta_TP']} ddur={row['duration_delta_s']}")
    (ROOT / "scripts/size60/audio-verify.json").write_text(json.dumps(out, indent=1))
    from collections import Counter
    print(Counter(r.get("rating", "ERR") for r in out.values()))
    worst_tp = sorted(((abs(r["delta_TP"]), n) for n, r in out.items() if r.get("delta_TP") is not None), reverse=True)[:5]
    print("worst |dTP|:", worst_tp)
    print("max |ddur| s:", max(abs(r["duration_delta_s"]) for r in out.values() if "duration_delta_s" in r))


if __name__ == "__main__":
    main()
