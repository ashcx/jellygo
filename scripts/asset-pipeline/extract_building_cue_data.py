#!/usr/bin/env python3
"""Extract Flash building cue (sleep / help / idle) placement and timeline data.

Usage:
  JAVA=/home/user/ffdec-tools/jdk-21.0.13.1+2-jre/bin/java
  $JAVA -Xmx3g -jar /home/user/ffdec-tools/ffdec-cli.jar \
      -swf2xml /home/user/jellygo/decompiled/JellyGo_renamed.swf /tmp/ffx/swf.xml
  python3 extract_cue_data.py /tmp/ffx/swf.xml > building_cue_data.json

Reads DefineSprite 2204 (Building_mc). For every frame label it records the clips
placed under the instance names var_420 (sleep), var_384 (help) and var_393 (idle),
with their characterId and translate (px, twips / 20). It also records the per-frame
timeline of the cue clips (alpha and translate) so the port can copy the tweens.
"""
import json
import re
import sys

xml_path = sys.argv[1] if len(sys.argv) > 1 else "/tmp/ffx/swf.xml"
data = open(xml_path, encoding="utf-8", errors="ignore").read()

fps_m = re.search(r'frameRate="([\d.]+)"', data[:4000])
FPS = float(fps_m.group(1)) if fps_m else None


def sprite_segment(cid):
    m = re.search(r'<item type="DefineSpriteTag"[^>]*spriteId="%d"' % cid, data)
    nxt = data.find('<item type="DefineSpriteTag"', m.start() + 10)
    return data[m.start():nxt]


def num(body, key, div=1.0):
    m = re.search(r'%s="(-?\d+(?:\.\d+)?)"' % key, body)
    return float(m.group(1)) / div if m else None


def num_round(body, key, div=1.0, digits=4):
    val = num(body, key, div)
    return round(val, digits) if val is not None else None


# ---- 1. Building_mc label table with cue clip placements ----
seg = sprite_segment(2204)
frame = 1
labels = {}
disp = {}
frames = {}
tag_re = re.compile(
    r'<item type="(ShowFrameTag|FrameLabelTag|PlaceObject\dTag|RemoveObject\dTag)"([^>]*?)(?:/>|>(.*?)</item>)',
    re.S,
)
for t in tag_re.finditer(seg):
    ty, attrs, inner = t.group(1), t.group(2), t.group(3) or ""
    body = attrs + inner
    if ty == "ShowFrameTag":
        frames[frame] = {k: dict(v) for k, v in disp.items()}
        frame += 1
    elif ty == "FrameLabelTag":
        labels[frame] = re.search(r'name="([^"]*)"', attrs).group(1)
    elif ty.startswith("PlaceObject"):
        dep = num(attrs, "depth")
        if dep is None:
            continue
        dep = int(dep)
        prev = disp.get(dep, {})
        cur = dict(prev)
        cid = num(attrs, "characterId")
        if cid is not None:
            cur["char"] = int(cid)
        nm = re.search(r'name="([^"]*)"', attrs)
        if nm:
            cur["name"] = nm.group(1)
        tx, ty_ = num(body, "translateX", 20.0), num(body, "translateY", 20.0)
        if tx is not None:
            cur["x"], cur["y"] = tx, ty_
        sx, sy = num_round(body, "scaleX"), num_round(body, "scaleY")
        if sx is not None:
            cur["sx"], cur["sy"] = sx, sy
        disp[dep] = cur
    elif ty.startswith("RemoveObject"):
        dep = num(attrs, "depth")
        if dep is not None:
            disp.pop(int(dep), None)

NAMES = {"var_420": "sleep", "var_384": "help", "var_393": "idle"}
out = {"fps": FPS, "labels": {}}
by_label = {l: f for f, l in labels.items()}
for lab, f in sorted(by_label.items(), key=lambda kv: kv[1]):
    entry = {"frame": f}
    for d in frames[f].values():
        n = d.get("name")
        if n in NAMES and "char" in d:
            entry[NAMES[n]] = {
                "char": d["char"],
                "x": d.get("x"),
                "y": d.get("y"),
                "sx": d.get("sx"),
                "sy": d.get("sy"),
            }
    out["labels"][lab] = entry

# ---- 2. Cue clip timelines ----
def timeline(cid):
    s = sprite_segment(cid)
    fr = 1
    rows = []
    for t in tag_re.finditer(s):
        ty, attrs, inner = t.group(1), t.group(2), t.group(3) or ""
        body = attrs + inner
        if ty == "ShowFrameTag":
            fr += 1
        elif ty.startswith("PlaceObject"):
            cd = num(attrs, "clipDepth")
            entry = {
                "frame": fr,
                "depth": int(num(attrs, "depth")),
                "char": int(num(attrs, "characterId")) if num(attrs, "characterId") is not None else None,
                "x": num_round(body, "translateX", 20.0, 2),
                "y": num_round(body, "translateY", 20.0, 2),
                "sx": num_round(body, "scaleX"),
                "sy": num_round(body, "scaleY"),
                "r0": num_round(body, "rotateSkew0"),
                "r1": num_round(body, "rotateSkew1"),
                "alpha": (lambda a: None if a is None else round(a / 256.0, 4))(num(body, "alphaMultTerm")),
            }
            if cd is not None:
                entry["clipDepth"] = int(cd)
            rows.append(entry)
        elif ty.startswith("RemoveObject"):
            rows.append({"frame": fr, "remove": True, "depth": int(num(attrs, "depth"))})
    return {"totalFrames": fr - 1, "place": rows}


out["clips"] = {
    str(c): timeline(c)
    for c in (1635, 1645, 1653, 1883, 1923, 1954, 1992, 2024, 2094, 2136, 2175, 2201)
}
json.dump(out, sys.stdout, indent=1)
