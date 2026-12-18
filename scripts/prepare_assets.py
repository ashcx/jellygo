#!/usr/bin/env python3
"""Prepare 1:1 Flash vector SVGs, fonts, palettes, visual metadata, and audio for Jelly Go!."""

from __future__ import annotations

import copy
import json
import re
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
SWF_PATH = ROOT / "original_flash_game" / "JellyGo_original.swf"
FFDEC_JAR = Path("/home/user/.local/tools/ffdec/ffdec.jar")
JAVA_BIN = Path("/home/user/.local/tools/jre21/bin/java")
DECOMP = (
    ROOT / "decompiled"
    if (ROOT / "decompiled").exists()
    else ROOT.parent / "jellygo" / "decompiled"
)
SVG_SRC = DECOMP / "sprites_svg"
SND_SRC = DECOMP / "sounds"
FONT_SRC = DECOMP / "fonts"
PUB = ROOT / "public" / "assets"
DATA_DIR = ROOT / "src" / "data"

SVG_NS = "http://www.w3.org/2000/svg"
XLINK_NS = "http://www.w3.org/1999/xlink"
FFDEC_NS = "https://www.free-decompiler.com/flash"

ET.register_namespace("", SVG_NS)
ET.register_namespace("xlink", XLINK_NS)
ET.register_namespace("ffdec", FFDEC_NS)

XL_HREF = f"{{{XLINK_NS}}}href"
FF_CHAR_ID = f"{{{FFDEC_NS}}}characterId"

BUILDING_FRAMES: dict[str, int] = {
    "house_l0": 2,
    "barracks_l0": 13,
    "barracks_l1": 22,
    "barracks_l2": 31,
    "barracks_l3": 40,
    "barracks_l4": 49,
    "fort_l0": 57,
    "fort_l1": 66,
    "fort_l2": 75,
    "fort_l3": 84,
    "fort_l4": 93,
    "lab_l0": 101,
    "lab_l1": 111,
    "lab_l2": 121,
    "boss_l0": 130,
}

HAT_FRAMES: dict[str, int] = {
    "headband": 1,
    "horns": 2,
    "angel": 3,
    "gentleman": 4,
    "viking": 5,
    "comrad": 6,
    "emo": 7,
    "pirate": 8,
    "king": 9,
    "student": 10,
    "napoleon": 11,
    "america": 12,
    "fbi": 13,
    "wizard": 14,
    "cowboy": 15,
    "helmet": 16,
}

SOUND_MAP: dict[str, str] = {
    "228_Game_loop1_snd": "music1.mp3",
    "224_Game_loop2_snd": "music2.mp3",
    "233_Game_loop3_snd": "music3.mp3",
    "237_Building_shoot1_snd": "shoot1.mp3",
    "226_Building_shoot2_snd": "shoot2.mp3",
    "234_Building_fight1_snd": "fight1.mp3",
    "214_Building_fight2_snd": "fight2.mp3",
    "209_Building_captured_snd": "captured.mp3",
    "216_Building_upgrade_snd": "upgrade.mp3",
    "205_Building_transform_snd": "transform.mp3",
    "239_Building_upgrade_arrow_snd": "upgrade_arrow.mp3",
    "199_Fort_shoot_snd": "fort_shoot.mp3",
    "222_Jelly_burst_snd": "jelly_burst.mp3",
    "208_Weapon_started_snd": "weapon_started.mp3",
    "201_Weapon_charging_snd": "weapon_charging.mp3",
    "244_Weapon_loaded_snd": "weapon_loaded.mp3",
    "213_Weapon_unloaded_snd": "weapon_unloaded.mp3",
    "240_Weapon_freeze_snd": "weapon_freeze.mp3",
    "238_Weapon_infect_snd": "weapon_infect.mp3",
    "227_Weapon_capture_snd": "weapon_capture.mp3",
    "203_Bonus_created_snd": "bonus_created.mp3",
    "236_Bonus_landed_snd": "bonus_landed.mp3",
    "221_Bonus_activated_snd": "bonus_activated.mp3",
    "210_Boss_idle_snd": "boss_idle.mp3",
    "218_Victory_snd": "victory.mp3",
    "245_Defeat_snd": "defeat.mp3",
    "235_Error_snd": "error.mp3",
    "232_Button_down_snd": "btn_down.mp3",
    "217_Button_over_snd": "btn_over.mp3",
    "200_Scroll_right_snd": "scroll_right.mp3",
    "219_Scroll_left_snd": "scroll_left.mp3",
    "202_Building_over_snd": "building_over.mp3",
    "223_Building_rejoice_snd": "building_rejoice.mp3",
    "231_Building_help1_snd": "building_help1.mp3",
    "242_Building_help2_snd": "building_help2.mp3",
    "229_Dialog_show_snd": "dialog_show.mp3",
    "215_Dialog_hide_snd": "dialog_hide.mp3",
    "206_Button_error_snd": "button_error.mp3",
    "230_Button_paper_over_snd": "button_paper_over.mp3",
    "207_Button_paper_down_snd": "button_paper_down.mp3",
    "211_Menu_screen_snd": "menu_screen.mp3",
    "225_Level_screen_snd": "level_screen.mp3",
    "241_Story_music_snd": "story_music.mp3",
    "243_Restar_message_snd": "restart_message.mp3",
    "204_Result_tick_snd": "result_tick.mp3",
    "212_Achievement_snd": "achievement.mp3",
    "220_Good_snd": "good.mp3",
}


def parse_matrix(tf: str | None) -> tuple[float, float, float, float, float, float]:
    m = re.search(r"matrix\(([^)]+)\)", tf or "")
    if not m:
        return (1.0, 0.0, 0.0, 1.0, 0.0, 0.0)
    vals = [float(x.strip()) for x in m.group(1).split(",")]
    return tuple(vals[:6])  # type: ignore[return-value]


def mul_tf(
    t1: tuple[float, float, float, float, float, float],
    t2: tuple[float, float, float, float, float, float],
) -> tuple[float, float, float, float, float, float]:
    a1, b1, c1, d1, tx1, ty1 = t1
    a2, b2, c2, d2, tx2, ty2 = t2
    return (
        a1 * a2 + c1 * b2,
        b1 * a2 + d1 * b2,
        a1 * c2 + c1 * d2,
        b1 * c2 + d1 * d2,
        a1 * tx2 + c1 * ty2 + tx1,
        b1 * tx2 + d1 * ty2 + ty1,
    )


def collect_pts(
    el: ET.Element, tf: tuple[float, float, float, float, float, float], defs: dict[str, ET.Element]
) -> list[tuple[float, float]]:
    tag = el.tag.split("}")[-1]
    cur = mul_tf(tf, parse_matrix(el.attrib.get("transform")))
    pts: list[tuple[float, float]] = []
    if tag == "use":
        ref = el.attrib.get(XL_HREF, "")
        if ref.startswith("#") and ref[1:] in defs:
            pts.extend(collect_pts(defs[ref[1:]], cur, defs))
    elif tag == "path":
        d = el.attrib.get("d", "")
        nums = [float(x) for x in re.findall(r"-?\d+(?:\.\d+)?", d)]
        for i in range(0, len(nums) - 1, 2):
            x, y = nums[i], nums[i + 1]
            pts.append((cur[0] * x + cur[2] * y + cur[4], cur[1] * x + cur[3] * y + cur[5]))
    else:
        for ch in el:
            pts.extend(collect_pts(ch, cur, defs))
    return pts


def collect_ys(
    el: ET.Element, tf: tuple[float, float, float, float, float, float], defs: dict[str, ET.Element]
) -> list[float]:
    return [p[1] for p in collect_pts(el, tf, defs)]


def get_bbox(
    el: ET.Element, defs: dict[str, ET.Element], tf: tuple[float, float, float, float, float, float] = (1, 0, 0, 1, 0, 0)
) -> tuple[float, float, float, float]:
    pts = collect_pts(el, tf, defs)
    if not pts:
        return (0.0, 0.0, 32.0, 32.0)
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    minx, maxx = min(xs), max(xs)
    miny, maxy = min(ys), max(ys)
    return (minx, miny, max(1.0, maxx - minx), max(1.0, maxy - miny))


def write_svg(tree_root: ET.Element, out_path: Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    xml_bytes = ET.tostring(tree_root, encoding="utf-8")
    out_path.write_bytes(b'<?xml version="1.0" encoding="UTF-8"?>\n' + xml_bytes + b"\n")


def set_svg_viewport(root: ET.Element, vx: float, vy: float, vw: float, vh: float) -> None:
    root.attrib["viewBox"] = f"{vx:g} {vy:g} {vw:g} {vh:g}"
    root.attrib["width"] = f"{vw:g}"
    root.attrib["height"] = f"{vh:g}"


def prune_unused_defs(root: ET.Element) -> None:
    defs = root.find(f"{{{SVG_NS}}}defs")
    if defs is None:
        return
    by_id = {el.attrib["id"]: el for el in defs if "id" in el.attrib}
    needed: set[str] = set()

    def scan(el: ET.Element) -> None:
        for attr_val in el.attrib.values():
            for ref in re.findall(r"#([A-Za-z0-9_:-]+)", attr_val):
                if ref not in needed and ref in by_id:
                    needed.add(ref)
                    scan(by_id[ref])
        for ch in el:
            scan(ch)

    for ch in root:
        if ch is not defs:
            scan(ch)

    for ch in list(defs):
        if ch.attrib.get("id") not in needed:
            defs.remove(ch)


def recolor_subtree_white(el: ET.Element, defs: dict[str, ET.Element], visited: set[str]) -> None:
    tag = el.tag.split("}")[-1]
    if tag == "use":
        ref = el.attrib.get(XL_HREF, "")
        if ref.startswith("#") and ref[1:] in defs and ref[1:] not in visited:
            visited.add(ref[1:])
            recolor_subtree_white(defs[ref[1:]], defs, visited)
    elif tag == "path":
        fill = el.attrib.get("fill")
        if fill and fill != "none":
            el.attrib["fill"] = "#ffffff"
    for ch in el:
        recolor_subtree_white(ch, defs, visited)


def rgb_from_hex(hex_color: str) -> tuple[int, int, int]:
    h = hex_color.lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def parse_px(val: str | None) -> float:
    if not val:
        return 0.0
    m = re.search(r"-?\d+(?:\.\d+)?", val)
    return float(m.group(0)) if m else 0.0


def _is_saturated(hex_color: str) -> bool:
    if not hex_color.startswith("#") or len(hex_color) != 7:
        return False
    r, g, b = rgb_from_hex(hex_color)
    return max(r, g, b) - min(r, g, b) > 14


def _overlay_over_gray(hex_color: str, base_gray: float = 0.36) -> str:
    """Approximate SVG mix-blend-mode: overlay over the dark gray cavern base."""
    r, g, b = (c / 255.0 for c in rgb_from_hex(hex_color))

    def ov(a: float, b_ch: float) -> int:
        v = (2 * a * b_ch) if a < 0.5 else (1.0 - 2.0 * (1.0 - a) * (1.0 - b_ch))
        return max(0, min(255, int(round(v * 255))))

    return f"#{ov(base_gray, r):02x}{ov(base_gray, g):02x}{ov(base_gray, b):02x}"


def extract_bg_palette(root: ET.Element) -> dict[str, str]:
    defs = root.find(f"{{{SVG_NS}}}defs")
    best_stops: list[str] = []

    if defs is not None:
        for el in defs:
            tag = el.tag.split("}")[-1]
            if tag in ("linearGradient", "radialGradient"):
                stops = [
                    s.attrib.get("stop-color", "")
                    for s in el
                    if s.tag.split("}")[-1] == "stop" and float(s.attrib.get("stop-opacity", "1")) > 0.7
                ]
                if any(_is_saturated(c) for c in stops):
                    best_stops = [c for c in stops if c.startswith("#")]

    if len(best_stops) >= 2:
        c0 = _overlay_over_gray(best_stops[0], 0.32)
        cmid = _overlay_over_gray(best_stops[len(best_stops) // 2], 0.30)
        c1 = _overlay_over_gray(best_stops[-1], 0.24)
        return {"top": cmid, "bottom": c1, "left": c0, "right": c1}

    return {"top": "#122448", "bottom": "#081229", "left": "#0f2245", "right": "#081229"}


def prepare_fonts() -> None:
    if (
        not (FONT_SRC / "120_Komika Display.ttf").exists()
        or not (FONT_SRC / "635_Calibri.ttf").exists()
        or not (FONT_SRC / "2491_Calibri.ttf").exists()
    ):
        if FFDEC_JAR.exists() and SWF_PATH.exists():
            FONT_SRC.mkdir(parents=True, exist_ok=True)
            subprocess.run(
                [str(JAVA_BIN), "-jar", str(FFDEC_JAR), "-export", "font", str(FONT_SRC), str(SWF_PATH)],
                check=True,
            )
    out_dir = PUB / "fonts"
    out_dir.mkdir(parents=True, exist_ok=True)
    # 120_Komika Display.ttf has all 96 ASCII glyphs with advanceWidth=357 for U+0020;
    # 588_Komika Display.ttf is a 54-glyph SWF subset with adv=100 space width (collapses word spacing).
    komika_src = FONT_SRC / "120_Komika Display.ttf"
    shutil.copy2(komika_src, out_dir / "KomikaDisplay.ttf")
    shutil.copy2(komika_src, out_dir / "KomikaDisplayTutorial.ttf")
    shutil.copy2(FONT_SRC / "635_Calibri.ttf", out_dir / "JellyCalibriBold.ttf")
    shutil.copy2(FONT_SRC / "2491_Calibri.ttf", out_dir / "JellyCalibriReg.ttf")
    stale_font = out_dir / "JellyCalibri.ttf"
    if stale_font.exists():
        stale_font.unlink()
    print("Prepared Flash fonts (KomikaDisplay.ttf, KomikaDisplayTutorial.ttf, JellyCalibriBold.ttf, JellyCalibriReg.ttf)")


def prepare_backgrounds(levels: list[dict[str, Any]]) -> None:
    bg_ids = sorted({lvl["backgroundId"] for lvl in levels if lvl.get("backgroundId")})
    palettes: dict[str, dict[str, str]] = {}

    for cid in bg_ids:
        src = SVG_SRC / f"DefineSprite_{cid}" / "1.svg"
        if not src.exists():
            raise FileNotFoundError(f"Missing background SVG: {src}")
        tree = ET.parse(src)
        root = tree.getroot()
        main_g = root.find(f"{{{SVG_NS}}}g")
        if main_g is None:
            raise RuntimeError(f"Background {cid} missing root <g>")
        _, _, _, _, tx, ty = parse_matrix(main_g.attrib.get("transform"))
        set_svg_viewport(root, tx, ty, 800, 600)
        palettes[str(cid)] = extract_bg_palette(root)
        write_svg(root, PUB / "backgrounds" / f"bg_{cid}.svg")

    (DATA_DIR / "bg_palettes.json").write_text(json.dumps(palettes, indent=2) + "\n", encoding="utf-8")
    print(f"Prepared {len(bg_ids)} backgrounds + bg_palettes.json")


def _extract_jelly_shell(tree_root: ET.Element, out_path: Path) -> None:
    shell_root = copy.deepcopy(tree_root)
    set_svg_viewport(shell_root, -95, -95, 190, 190)
    sh_defs_el = shell_root.find(f"{{{SVG_NS}}}defs")
    s_defs = {el.attrib["id"]: el for el in sh_defs_el if "id" in el.attrib}  # type: ignore[union-attr]
    s_g = shell_root.find(f"{{{SVG_NS}}}g")
    s_g.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"  # type: ignore[union-attr]
    for ch in list(s_g):  # type: ignore[arg-type]
        if ch.attrib.get("id") != "jelly":
            s_g.remove(ch)  # type: ignore[union-attr]
    s_ju = next(iter(s_g))  # type: ignore[arg-type]
    s_jg = s_defs[s_ju.attrib[XL_HREF][1:]]
    for ch in list(s_jg):
        if ch.attrib.get("id", "") in ("fill", "ice", "slime", "hats"):
            s_jg.remove(ch)
    prune_unused_defs(shell_root)
    write_svg(shell_root, out_path)


def prepare_buildings_and_overlays() -> None:
    src_dir = SVG_SRC / "DefineSprite_2204_Building_mc_get%20"
    visuals: dict[str, dict[str, float]] = {}

    # Measure reference headband minY from 1671/1.svg centered at local (0, 0)
    r1671 = ET.parse(SVG_SRC / "DefineSprite_1671" / "1.svg").getroot()
    d1671 = {el.attrib["id"]: el for el in r1671.find(f"{{{SVG_NS}}}defs") if "id" in el.attrib}  # type: ignore[union-attr]
    g1671 = r1671.find(f"{{{SVG_NS}}}g")
    ref_hat_min_y = min(collect_ys(next(iter(g1671)), (1, 0, 0, 1, 0, 0), d1671))  # type: ignore[arg-type]

    for key, frame_no in BUILDING_FRAMES.items():
        src = src_dir / f"{frame_no}.svg"
        tree = ET.parse(src)
        root = tree.getroot()
        defs_el = root.find(f"{{{SVG_NS}}}defs")
        main_g = root.find(f"{{{SVG_NS}}}g")
        if defs_el is None or main_g is None:
            raise RuntimeError(f"Missing defs/g in {src}")
        defs = {el.attrib["id"]: el for el in defs_el if "id" in el.attrib}

        # Geometry extraction straight from SWF transforms
        jelly_use = next(u for u in main_g if u.attrib.get("id") == "jelly")
        j_tf = parse_matrix(jelly_use.attrib.get("transform"))
        jelly_grp = defs[jelly_use.attrib[XL_HREF][1:]]
        fill_use = next(c for c in jelly_grp if c.attrib.get("id") == "fill")
        fill_grp = defs[fill_use.attrib[XL_HREF][1:]]
        color_use = next(c for c in fill_grp if c.attrib.get("id") == "color")

        fill_ys = collect_ys(color_use, mul_tf(j_tf, parse_matrix(fill_use.attrib.get("transform"))), defs)
        hat_use = next((c for c in jelly_grp if c.attrib.get("id") == "hats"), None)
        hat_scale = parse_matrix(hat_use.attrib.get("transform"))[0] if hat_use is not None else 1.0
        hat_ys = collect_ys(hat_use, j_tf, defs) if hat_use is not None else [ref_hat_min_y]
        hat_offset_y = min(hat_ys) - ref_hat_min_y * hat_scale

        shadow_use = next((c for c in main_g if c.attrib.get("id") == "_-If"), None)
        shadow_scale = parse_matrix(shadow_use.attrib.get("transform"))[0] if shadow_use is not None else 1.0

        ring_use = next((c for c in main_g if c.attrib.get("id") == "_-DE"), None)
        ring_scale = parse_matrix(ring_use.attrib.get("transform"))[0] if ring_use is not None else 0.7

        upg_use = next((c for c in main_g if c.attrib.get("id") == "upgrade_status_mc"), None)
        upg_tf = parse_matrix(upg_use.attrib.get("transform")) if upg_use is not None else (1.0, 0, 0, 1.0, -26.1, -2.95)

        num_use = next((c for c in main_g if c.attrib.get("id") == "number_txt"), None)
        num_ty = parse_matrix(num_use.attrib.get("transform"))[5] if num_use is not None else -7.0
        # Flash glyph visual baseline in 1629/1871/2191 sits around local y=12.2 relative to number_txt ty
        num_y = num_ty + 12.2

        rk_use = next((c for c in main_g if c.attrib.get("id") == "_-Rk"), None)
        rk_tf = parse_matrix(rk_use.attrib.get("transform")) if rk_use is not None else (1, 0, 0, 1, -0.35, 29.0)
        fe_use = next((c for c in main_g if c.attrib.get("id") == "_-FE"), None)
        fe_tf = parse_matrix(fe_use.attrib.get("transform")) if fe_use is not None else (1, 0, 0, 1, 0.0, 5.0)

        visuals[key] = {
            "fillTopY": round(min(fill_ys), 2),
            "fillBottomY": round(max(fill_ys), 2),
            "numY": round(num_y, 2),
            "shadowScale": round(shadow_scale, 4),
            "ringScale": round(ring_scale, 4),
            "upgX": round(upg_tf[4], 2),
            "upgY": round(upg_tf[5], 2),
            "upgScale": round(upg_tf[0], 4),
            "hatOffsetY": round(hat_offset_y, 2),
            "hatScale": round(hat_scale, 4),
            "labBarX": round(rk_tf[4], 2),
            "labBarY": round(rk_tf[5], 2),
            "labGlowY": round(fe_tf[5], 2),
            "labGlowScale": round(fe_tf[0], 4),
        }

        # 1) <key>_color.svg (pure white fill silhouette for exact faction tinting)
        color_root = copy.deepcopy(root)
        set_svg_viewport(color_root, -95, -95, 190, 190)
        c_defs_el = color_root.find(f"{{{SVG_NS}}}defs")
        c_defs = {el.attrib["id"]: el for el in c_defs_el if "id" in el.attrib}  # type: ignore[union-attr]
        c_g = color_root.find(f"{{{SVG_NS}}}g")
        c_g.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"  # type: ignore[union-attr]
        for ch in list(c_g):  # type: ignore[arg-type]
            if ch.attrib.get("id") != "jelly":
                c_g.remove(ch)  # type: ignore[union-attr]
        c_ju = next(iter(c_g))  # type: ignore[arg-type]
        c_jg = c_defs[c_ju.attrib[XL_HREF][1:]]
        for ch in list(c_jg):
            if ch.attrib.get("id") != "fill":
                c_jg.remove(ch)
        c_fu = next(iter(c_jg))
        c_fg = c_defs[c_fu.attrib[XL_HREF][1:]]
        for ch in list(c_fg):
            if ch.attrib.get("id") != "color":
                c_fg.remove(ch)
        recolor_subtree_white(next(iter(c_fg)), c_defs, set())
        prune_unused_defs(color_root)
        write_svg(color_root, PUB / "buildings" / f"{key}_color.svg")

        # 2) <key>_glow.svg (ONLY jelly->fill->glow without CSS mix-blend-mode so Canvas 2D overlay can composite it strictly inside color!)
        glow_root = copy.deepcopy(root)
        set_svg_viewport(glow_root, -95, -95, 190, 190)
        gl_defs_el = glow_root.find(f"{{{SVG_NS}}}defs")
        gl_defs = {el.attrib["id"]: el for el in gl_defs_el if "id" in el.attrib}  # type: ignore[union-attr]
        gl_g = glow_root.find(f"{{{SVG_NS}}}g")
        gl_g.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"  # type: ignore[union-attr]
        for ch in list(gl_g):  # type: ignore[arg-type]
            if ch.attrib.get("id") != "jelly":
                gl_g.remove(ch)  # type: ignore[union-attr]
        gl_ju = next(iter(gl_g))  # type: ignore[arg-type]
        gl_jg = gl_defs[gl_ju.attrib[XL_HREF][1:]]
        for ch in list(gl_jg):
            if ch.attrib.get("id") != "fill":
                gl_jg.remove(ch)
        gl_fu = next(iter(gl_jg))
        gl_fg = gl_defs[gl_fu.attrib[XL_HREF][1:]]
        for ch in list(gl_fg):
            if ch.attrib.get("id") != "glow":
                gl_fg.remove(ch)
            else:
                ch.attrib.pop("style", None)
        prune_unused_defs(glow_root)
        write_svg(glow_root, PUB / "buildings" / f"{key}_glow.svg")

        _extract_jelly_shell(root, PUB / "buildings" / f"{key}_shell.svg")

        # 4) Per-building custom-fitted ice & slime overlays (each building shape has its own ice/slime geometry!)
        for overlay_id in ("ice", "slime"):
            if any(c.attrib.get("id") == overlay_id for c in jelly_grp):
                ov_root = copy.deepcopy(root)
                set_svg_viewport(ov_root, -95, -95, 190, 190)
                o_defs_el = ov_root.find(f"{{{SVG_NS}}}defs")
                o_defs = {el.attrib["id"]: el for el in o_defs_el if "id" in el.attrib}  # type: ignore[union-attr]
                o_g = ov_root.find(f"{{{SVG_NS}}}g")
                o_g.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"  # type: ignore[union-attr]
                for ch in list(o_g):  # type: ignore[arg-type]
                    if ch.attrib.get("id") != "jelly":
                        o_g.remove(ch)  # type: ignore[union-attr]
                o_ju = next(iter(o_g))  # type: ignore[arg-type]
                o_jg = o_defs[o_ju.attrib[XL_HREF][1:]]
                for ch in list(o_jg):
                    if ch.attrib.get("id") != overlay_id:
                        o_jg.remove(ch)
                prune_unused_defs(ov_root)
                write_svg(ov_root, PUB / "buildings" / f"{key}_{overlay_id}.svg")

    (DATA_DIR / "building_visuals.json").write_text(json.dumps(visuals, indent=2) + "\n", encoding="utf-8")
    print(f"Prepared 1:1 buildings (color+glow+shell+per-building overlays) & building_visuals.json")


def prepare_hats() -> None:
    for name, frame_no in HAT_FRAMES.items():
        src = SVG_SRC / "DefineSprite_1671" / f"{frame_no}.svg"
        tree = ET.parse(src)
        root = tree.getroot()
        mg = root.find(f"{{{SVG_NS}}}g")
        if mg is not None:
            mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
        set_svg_viewport(root, -55, -55, 110, 110)
        write_svg(root, PUB / "hats" / f"{name}.svg")

    # Boss-tailored pirate hat (DefineSprite_1839/8.svg)
    boss_hat = ET.parse(SVG_SRC / "DefineSprite_1839" / "8.svg").getroot()
    bh_mg = boss_hat.find(f"{{{SVG_NS}}}g")
    if bh_mg is not None:
        bh_mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
    set_svg_viewport(boss_hat, -60, -60, 120, 120)
    write_svg(boss_hat, PUB / "hats" / "boss_pirate.svg")
    print(f"Prepared {len(HAT_FRAMES)} hat SVGs + boss_pirate.svg")


def _extract_single_element_svg(
    src_svg: Path,
    keep_ids: set[str],
    out_svg: Path,
    up_only_button: bool = False,
    padding: float = 0.0,
    drop_nested_ids: set[str] | None = None,
) -> None:
    root = ET.parse(src_svg).getroot()
    defs_el = root.find(f"{{{SVG_NS}}}defs")
    defs = {el.attrib["id"]: el for el in defs_el if "id" in el.attrib} if defs_el is not None else {}
    mg = root.find(f"{{{SVG_NS}}}g")
    if mg is None:
        raise RuntimeError(f"Missing root <g> in {src_svg}")
    mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"

    for ch in list(mg):
        if ch.attrib.get("id") not in keep_ids:
            mg.remove(ch)

    if up_only_button or drop_nested_ids:
        def strip_frames(el: ET.Element, visited: set[str]) -> None:
            tag = el.tag.split("}")[-1]
            if tag == "use":
                ref = el.attrib.get(XL_HREF, "")
                if ref.startswith("#") and ref[1:] in defs and ref[1:] not in visited:
                    visited.add(ref[1:])
                    strip_frames(defs[ref[1:]], visited)
            for child in list(el):
                cls = child.attrib.get("class", "")
                cid = child.attrib.get("id", "")
                if (up_only_button and "button-frame" in cls and "button-frame-up" not in cls) or (
                    drop_nested_ids and cid in drop_nested_ids
                ):
                    el.remove(child)
                else:
                    strip_frames(child, visited)

        for ch in mg:
            strip_frames(ch, set())

    minx, miny, w, h = get_bbox(mg, defs)
    set_svg_viewport(root, minx - padding, miny - padding, w + 2 * padding, h + 2 * padding)
    prune_unused_defs(root)
    write_svg(root, out_svg)


def prepare_sprites_and_icons() -> None:
    src_dir = SVG_SRC / "DefineSprite_2204_Building_mc_get%20"

    # 1. Shared Building Shadow (_-If from barracks_l0 13.svg, placed at local (0,0) with y=23 applied by renderer or centered)
    # Keep at local (0, 23) so renderer scales by shadowScale cleanly around building origin (0,0)?
    # Even cleaner: keep local transform (0,0) centered at (-35, -10, 70, 20) and place at y = 23 * shadowScale in renderer!
    sh_root = ET.parse(src_dir / "13.svg").getroot()
    sh_defs = {el.attrib["id"]: el for el in sh_root.find(f"{{{SVG_NS}}}defs") if "id" in el.attrib}  # type: ignore[union-attr]
    sh_mg = sh_root.find(f"{{{SVG_NS}}}g")
    sh_mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"  # type: ignore[union-attr]
    for ch in list(sh_mg):  # type: ignore[arg-type]
        if ch.attrib.get("id") != "_-If":
            sh_mg.remove(ch)  # type: ignore[union-attr]
        else:
            ch.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
    set_svg_viewport(sh_root, -35, -10, 70, 20)
    prune_unused_defs(sh_root)
    write_svg(sh_root, PUB / "sprites" / "building_shadow.svg")

    # 2. Original Flash Selection Halo Ring (_-DE cid=1521 from 13.svg, viewBox -50 -50 100 100)
    rg_root = ET.parse(src_dir / "13.svg").getroot()
    rg_mg = rg_root.find(f"{{{SVG_NS}}}g")
    rg_mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"  # type: ignore[union-attr]
    for ch in list(rg_mg):  # type: ignore[arg-type]
        if ch.attrib.get("id") != "_-DE":
            rg_mg.remove(ch)  # type: ignore[union-attr]
        else:
            ch.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
    set_svg_viewport(rg_root, -50, -50, 100, 100)
    prune_unused_defs(rg_root)
    write_svg(rg_root, PUB / "sprites" / "selection_ring.svg")

    # 3. FortRange_mc (2585)
    fr_root = ET.parse(SVG_SRC / "DefineSprite_2585_FortRange__-RK" / "1.svg").getroot()
    set_svg_viewport(fr_root, 0, 0, parse_px(fr_root.attrib.get("width")), parse_px(fr_root.attrib.get("height")))
    write_svg(fr_root, PUB / "sprites" / "fort_range.svg")

    # 4. Per-weapon Lab Progress Bar Casings (_-Rk cid=2086 from 101=infect, 102=freeze, 103=capture),
    #    separated cleanly into casing+drips, top glass specular gloss, vibrant gradient capsule fills,
    #    and peak charged energy flare sprites (2079/2082/2085).
    for fno, wname in ((101, "infect"), (102, "freeze"), (103, "capture")):
        lb_root = ET.parse(src_dir / f"{fno}.svg").getroot()
        lb_defs = {el.attrib["id"]: el for el in lb_root.find(f"{{{SVG_NS}}}defs") if "id" in el.attrib}  # type: ignore[union-attr]
        lb_mg = lb_root.find(f"{{{SVG_NS}}}g")
        lb_mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"  # type: ignore[union-attr]
        for ch in list(lb_mg):  # type: ignore[arg-type]
            if ch.attrib.get("id") != "_-Rk":
                lb_mg.remove(ch)  # type: ignore[union-attr]
            else:
                ch.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
        rk_use = next(iter(lb_mg))  # type: ignore[arg-type]
        rk_grp = lb_defs[rk_use.attrib[XL_HREF][1:]]
        for ch in list(rk_grp):
            if (
                ch.attrib.get("id") in ("infect", "freeze", "capture")
                or ch.tag.split("}")[-1] == "clipPath"
                or ch.attrib.get(FF_CHAR_ID) in ("2067", "2068")
            ):
                rk_grp.remove(ch)
        minx, miny, bw, bh = get_bbox(lb_mg, lb_defs)  # type: ignore[arg-type]
        half_x = max(abs(minx), abs(minx + bw)) + 1.0
        set_svg_viewport(lb_root, -half_x, -0.9, half_x * 2.0, max(bh + 2.0, 36.8))
        prune_unused_defs(lb_root)
        write_svg(lb_root, PUB / "sprites" / f"lab_bar_{wname}.svg")

    # 4b. Top glass specular highlight overlay for Lab bar (cid=2068 from 101.svg)
    gl_root = ET.parse(src_dir / "101.svg").getroot()
    gl_defs = {el.attrib["id"]: el for el in gl_root.find(f"{{{SVG_NS}}}defs") if "id" in el.attrib}  # type: ignore[union-attr]
    gl_mg = gl_root.find(f"{{{SVG_NS}}}g")
    gl_mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"  # type: ignore[union-attr]
    for ch in list(gl_mg):  # type: ignore[arg-type]
        if ch.attrib.get("id") != "_-Rk":
            gl_mg.remove(ch)  # type: ignore[union-attr]
        else:
            ch.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
    gl_use = next(iter(gl_mg))  # type: ignore[arg-type]
    gl_grp = gl_defs[gl_use.attrib[XL_HREF][1:]]
    for ch in list(gl_grp):
        if ch.attrib.get(FF_CHAR_ID) != "2068":
            gl_grp.remove(ch)
    set_svg_viewport(gl_root, -30.0, -0.9, 60.0, 14.0)
    prune_unused_defs(gl_root)
    write_svg(gl_root, PUB / "sprites" / "lab_bar_gloss.svg")

    # 4c. Vibrant glossy inner capsule fills for Lab bars
    lab_fill_specs = {
        "infect": ("#d4ffcf", "#3cff4b", "#00d91a", "#008f0d"),
        "freeze": ("#d8fbff", "#3ee8ff", "#00a6ff", "#005ec4"),
        "capture": ("#ffd2d2", "#ff4a4a", "#e60000", "#990000"),
    }
    for wname, (c0, c1, c2, c3) in lab_fill_specs.items():
        fill_svg = f"""<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="52.2" height="10.7" viewBox="-26.1 -5.35 52.2 10.7">
  <defs>
    <linearGradient id="g" x1="0" y1="-5.35" x2="0" y2="5.35" gradientUnits="userSpaceOnUse">
      <stop offset="0.0" stop-color="{c0}"/>
      <stop offset="0.22" stop-color="{c1}"/>
      <stop offset="0.65" stop-color="{c2}"/>
      <stop offset="1.0" stop-color="{c3}"/>
    </linearGradient>
  </defs>
  <rect x="-26.1" y="-5.35" width="52.2" height="10.7" rx="5.35" ry="5.35" fill="url(#g)"/>
</svg>
"""
        out_path = PUB / "sprites" / f"lab_bar_fill_{wname}.svg"
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(fill_svg, encoding="utf-8")

    # 4d. Peak charged energy flare sprites across Lab bar (frame 10 of 2079/2082/2085)
    charged_dirs = {
        "infect": SVG_SRC / "DefineSprite_2079_Jelly_fla.Infect_charged_mc_256__-1M.throw" / "10.svg",
        "freeze": SVG_SRC / "DefineSprite_2082_Jelly_fla.Freeze_charged_mc_258__-1M._-F6" / "10.svg",
        "capture": SVG_SRC / "DefineSprite_2085_Jelly_fla.Capture_charged_mc_260__-1M._-3K" / "10.svg",
    }
    for wname, src_p in charged_dirs.items():
        ch_root = ET.parse(src_p).getroot()
        ch_mg = ch_root.find(f"{{{SVG_NS}}}g")
        if ch_mg is not None:
            ch_mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
        set_svg_viewport(ch_root, -152.0, -18.0, 304.0, 36.0)
        write_svg(ch_root, PUB / "sprites" / f"lab_bar_charged_{wname}.svg")

    # 5. Lab Charged Weapon Auras (_-FE Sprite 2056 labels: 2=infect frame 102, 3=freeze frame 103, 4=capture frame 104)
    for fno, wname in ((102, "infect"), (103, "freeze"), (104, "capture")):
        lg_root = ET.parse(src_dir / f"{fno}.svg").getroot()
        lg_mg = lg_root.find(f"{{{SVG_NS}}}g")
        lg_mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"  # type: ignore[union-attr]
        for ch in list(lg_mg):  # type: ignore[arg-type]
            if ch.attrib.get("id") != "_-FE":
                lg_mg.remove(ch)  # type: ignore[union-attr]
            else:
                ch.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
        set_svg_viewport(lg_root, -85, -85, 170, 170)
        prune_unused_defs(lg_root)
        write_svg(lg_root, PUB / "sprites" / f"lab_glow_{wname}.svg")

    # 6. Moving Jelly Bubble fill + glass + gloss (2598 & 2600)
    j_src = SVG_SRC / "DefineSprite_2598_Jelly_mc__-Cs" / "1.svg"
    j_fill = ET.parse(j_src).getroot()
    set_svg_viewport(j_fill, 0, 0, 23, 23)
    j_defs = {el.attrib["id"]: el for el in j_fill.find(f"{{{SVG_NS}}}defs") if "id" in el.attrib}  # type: ignore[union-attr]
    j_g = j_fill.find(f"{{{SVG_NS}}}g")
    for ch in list(j_g):  # type: ignore[arg-type]
        if ch.attrib.get("id") != "color":
            j_g.remove(ch)  # type: ignore[union-attr]
    recolor_subtree_white(next(iter(j_g)), j_defs, set())  # type: ignore[arg-type]
    prune_unused_defs(j_fill)
    write_svg(j_fill, PUB / "sprites" / "jelly_fill.svg")

    j_glass = ET.parse(j_src).getroot()
    set_svg_viewport(j_glass, 0, 0, 23, 23)
    jg_g = j_glass.find(f"{{{SVG_NS}}}g")
    for ch in list(jg_g):  # type: ignore[arg-type]
        if ch.attrib.get("id") == "color":
            jg_g.remove(ch)  # type: ignore[union-attr]
    prune_unused_defs(j_glass)
    write_svg(j_glass, PUB / "sprites" / "jelly_glass.svg")

    jb_root = ET.parse(SVG_SRC / "DefineSprite_2600_JellyBubble_mc__-Af" / "1.svg").getroot()
    set_svg_viewport(jb_root, 0, 0, 23, 22.95)
    write_svg(jb_root, PUB / "sprites" / "jelly_bubble.svg")

    # 7. Simple single-frame sprites + centered Power-Up bonuses & badges
    simple = [
        (SVG_SRC / "DefineSprite_2489_Missile_mc__-Nm" / "1.svg", PUB / "sprites" / "missile.svg"),
        (SVG_SRC / "DefineSprite_1628_UpgradeStatus__-G7" / "1.svg", PUB / "sprites" / "upgrade_arrow.svg"),
    ]
    for src, dst in simple:
        root = ET.parse(src).getroot()
        w = parse_px(root.attrib.get("width"))
        h = parse_px(root.attrib.get("height"))
        set_svg_viewport(root, 0, 0, w, h)
        write_svg(root, dst)

    missile_src = SVG_SRC / "DefineSprite_2489_Missile_mc__-Nm" / "1.svg"
    missile_root = ET.parse(missile_src).getroot()
    mw = parse_px(missile_root.attrib.get("width"))
    mh = parse_px(missile_root.attrib.get("height"))

    def missile_part(keep_color: bool, dst: Path) -> None:
        part = copy.deepcopy(missile_root)
        sprite1 = next(el for el in part.iter(f"{{{SVG_NS}}}g") if el.attrib.get("id") == "sprite1")
        for ch in list(sprite1):
            is_color = ch.attrib.get("id") == "color"
            if is_color != keep_color:
                sprite1.remove(ch)
        prune_unused_defs(part)
        set_svg_viewport(part, 0, 0, mw, mh)
        write_svg(part, dst)

    missile_part(True, PUB / "sprites" / "missile_body.svg")
    missile_part(False, PUB / "sprites" / "missile_gloss.svg")

    # Bonus_mc (2583): 1=lightning(speed), 2=shield(defense), 3=plus(production).
    # Strip the 87px `bubbles` tail so the golden icon is dead-centered at (0, 0)!
    bonus_map = ((1, "speed"), (2, "defense"), (3, "production"))
    for fno, stat in bonus_map:
        b_src = SVG_SRC / "DefineSprite_2583_Bonus_mc__-4J" / f"{fno}.svg"
        # Floating glowing orb + icon
        orb_root = ET.parse(b_src).getroot()
        orb_mg = orb_root.find(f"{{{SVG_NS}}}g")
        if orb_mg is not None:
            orb_mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
            for ch in list(orb_mg):
                if ch.attrib.get("id") == "bubbles":
                    orb_mg.remove(ch)
        set_svg_viewport(orb_root, -19.0, -19.0, 38.0, 38.0)
        prune_unused_defs(orb_root)
        write_svg(orb_root, PUB / "sprites" / f"bonus_{stat}.svg")

        # Icon-only for circular HUD countdown center
        ico_root = ET.parse(b_src).getroot()
        ico_mg = ico_root.find(f"{{{SVG_NS}}}g")
        if ico_mg is not None:
            ico_mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
            for ch in list(ico_mg):
                if ch.attrib.get(XL_HREF) != "#shape0":
                    ico_mg.remove(ch)
        set_svg_viewport(ico_root, -12.0, -12.0, 24.0, 24.0)
        prune_unused_defs(ico_root)
        write_svg(ico_root, PUB / "sprites" / f"bonus_icon_{stat}.svg")

    # Per-building active bonus badge (_-3y cid=1626 in Building_mc 101=speed, 102=defense, 103=production)
    for fno, stat in ((101, "speed"), (102, "defense"), (103, "production")):
        bg_root = ET.parse(src_dir / f"{fno}.svg").getroot()
        bg_mg = bg_root.find(f"{{{SVG_NS}}}g")
        if bg_mg is not None:
            bg_mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
            for ch in list(bg_mg):
                if ch.attrib.get("id") != "_-3y":
                    bg_mg.remove(ch)
                else:
                    ch.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
        set_svg_viewport(bg_root, -12.0, -12.0, 24.0, 24.0)
        prune_unused_defs(bg_root)
        write_svg(bg_root, PUB / "sprites" / f"bonus_badge_{stat}.svg")

    # 8. Radial / Transform / Lab action icons (fixed: 2576_lab_seek2=green=infect, 2562_lab_angry2=red=capture)
    icons = [
        ("DefineSprite_2506_up_btn__-Sc", "icon_upgrade.svg"),
        ("DefineSprite_2527_upgrade_barracks_btn__-SX", "icon_barracks.svg"),
        ("DefineSprite_2517_upgrade_fort_btn__-75", "icon_fort.svg"),
        ("DefineSprite_2535_upgrade_lab_btn__-PM", "icon_lab.svg"),
        ("DefineSprite_2549_lab_freez2_btn__-7c", "icon_freeze.svg"),
        ("DefineSprite_2576_lab_seek2_btn__-2R", "icon_infect.svg"),
        ("DefineSprite_2562_lab_angry2_btn__-Sf", "icon_capture.svg"),
    ]
    for folder, out_name in icons:
        root = ET.parse(SVG_SRC / folder / "1.svg").getroot()
        mg = root.find(f"{{{SVG_NS}}}g")
        if mg is not None:
            mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
            for ch in list(mg):
                cid = ch.attrib.get("id", "")
                fchar = ch.attrib.get(FF_CHAR_ID, "")
                href = ch.attrib.get(XL_HREF, "")
                w_attr = parse_px(ch.attrib.get("width"))
                h_attr = parse_px(ch.attrib.get("height"))
                is_coin = abs(w_attr - 16.6) < 0.15 and abs(h_attr - 16.6) < 0.15
                if (
                    cid in ("price_mc", "_-2E")
                    or href in ("#shape4", "#shape6")
                    or fchar in ("2501", "2538", "2551", "2564")
                    or is_coin
                ):
                    mg.remove(ch)
        set_svg_viewport(root, -18, -18, 36, 36)
        prune_unused_defs(root)
        write_svg(root, PUB / "sprites" / out_name)

    print("Prepared 1:1 gameplay sprites & original overlay assets")


def prepare_ui_assets() -> None:
    ui_out = PUB / "ui"

    # 1. Victory panel (VictoryMenu_mc 1478 without interactive buttons/dynamic text placeholders/stars/new_hats)
    v_src = SVG_SRC / "DefineSprite_1478_VictoryMenu_mc__-A5" / "1.svg"
    v_root = ET.parse(v_src).getroot()
    vw = parse_px(v_root.attrib.get("width"))
    vh = parse_px(v_root.attrib.get("height"))
    set_svg_viewport(v_root, 0, 0, vw, vh)
    v_mg = v_root.find(f"{{{SVG_NS}}}g")
    drop_ids = {
        "quit_btn",
        "hats_btn",
        "moregames_btn",
        "next_btn",
        "left_txt",
        "killed_txt",
        "upgrades_txt",
        "_-J-",
        "stars_mc",
        "score_txt",
        "new_hats_mc",
    }
    for ch in list(v_mg):  # type: ignore[arg-type]
        if ch.attrib.get("id") in drop_ids:
            v_mg.remove(ch)  # type: ignore[union-attr]
    prune_unused_defs(v_root)
    write_svg(v_root, ui_out / "victory_panel.svg")

    # 2. Defeat panel (DefeatMenu_mc 405 without buttons)
    d_src = SVG_SRC / "DefineSprite_405_DefeatMenu_mc__-K7" / "1.svg"
    d_root = ET.parse(d_src).getroot()
    set_svg_viewport(d_root, 0, 0, parse_px(d_root.attrib.get("width")), parse_px(d_root.attrib.get("height")))
    d_mg = d_root.find(f"{{{SVG_NS}}}g")
    for ch in list(d_mg):  # type: ignore[arg-type]
        if ch.attrib.get("id") in ("skip_btn", "moregames_btn", "quit_btn", "restart_btn", "next_btn"):
            d_mg.remove(ch)  # type: ignore[union-attr]
    prune_unused_defs(d_root)
    write_svg(d_root, ui_out / "defeat_panel.svg")

    # 3. Pause panel (PauseMenu_mc 1438 frame cid=1425 only)
    p_src = SVG_SRC / "DefineSprite_1438_PauseMenu_mc__-9S" / "1.svg"
    p_root = ET.parse(p_src).getroot()
    p_defs = {el.attrib["id"]: el for el in p_root.find(f"{{{SVG_NS}}}defs") if "id" in el.attrib}  # type: ignore[union-attr]
    p_mg = p_root.find(f"{{{SVG_NS}}}g")
    p_mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"  # type: ignore[union-attr]
    for ch in list(p_mg):  # type: ignore[arg-type]
        if ch.attrib.get(FF_CHAR_ID) != "1425":
            p_mg.remove(ch)  # type: ignore[union-attr]
    px, py, pw, ph = get_bbox(p_mg, p_defs)  # type: ignore[arg-type]
    set_svg_viewport(p_root, px, py, pw, ph)
    prune_unused_defs(p_root)
    write_svg(p_root, ui_out / "pause_panel.svg")

    # 4. Individual SWF Buttons (up-frame only, clean tight viewBox!)
    _extract_single_element_svg(v_src, {"next_btn"}, ui_out / "btn_play_next.svg", up_only_button=True, padding=0.5)
    _extract_single_element_svg(v_src, {"quit_btn"}, ui_out / "btn_quit.svg", up_only_button=True, padding=0.5)
    _extract_single_element_svg(d_src, {"restart_btn"}, ui_out / "btn_restart.svg", up_only_button=True, padding=0.5)
    _extract_single_element_svg(p_src, {"resume_btn"}, ui_out / "btn_resume.svg", up_only_button=True, padding=0.5)
    _extract_single_element_svg(p_src, {"achievements_btn"}, ui_out / "btn_pause_achievements.svg", up_only_button=True, padding=0.5)
    _extract_single_element_svg(p_src, {"next_btn"}, ui_out / "btn_pause_next.svg", up_only_button=True, padding=0.5)
    _extract_single_element_svg(
        p_src,
        {"skip_btn"},
        ui_out / "btn_pause_skip.svg",
        up_only_button=True,
        padding=0.5,
        drop_nested_ids={"skip_txt"},
    )

    # hats_btn keeps new_hats_mc frame 1 (golden crown icon left of "Hats")
    _extract_single_element_svg(v_src, {"hats_btn"}, ui_out / "btn_hats.svg", up_only_button=False, padding=0.5)

    # 5. Corner Quick Restart & Pause buttons from GameScreen 547/1.svg
    g_src = SVG_SRC / "DefineSprite_547_GameScreen__-2T" / "1.svg"
    _extract_single_element_svg(g_src, {"quick_restart_btn"}, ui_out / "btn_quick_restart.svg", up_only_button=True)
    _extract_single_element_svg(g_src, {"pause_btn"}, ui_out / "btn_pause.svg", up_only_button=True)

    # 6. Golden Star (DefineSprite_1466_UI_fla.Star_anim_175__-1r._-78/9.svg)
    st_root = ET.parse(SVG_SRC / "DefineSprite_1466_UI_fla.Star_anim_175__-1r._-78" / "9.svg").getroot()
    set_svg_viewport(st_root, 0, 0, parse_px(st_root.attrib.get("width")), parse_px(st_root.attrib.get("height")))
    write_svg(st_root, ui_out / "star.svg")

    # 7. Glossy Power Bar Frame (DefineSprite_2592_JellyBar_mc__-61/1.svg #shape1 only)
    jb_root = ET.parse(SVG_SRC / "DefineSprite_2592_JellyBar_mc__-61" / "1.svg").getroot()
    set_svg_viewport(jb_root, 0, 0, parse_px(jb_root.attrib.get("width")), parse_px(jb_root.attrib.get("height")))
    jb_mg = jb_root.find(f"{{{SVG_NS}}}g")
    for ch in list(jb_mg):  # type: ignore[arg-type]
        if ch.attrib.get(FF_CHAR_ID) != "2588":
            jb_mg.remove(ch)  # type: ignore[union-attr]
    prune_unused_defs(jb_root)
    write_svg(jb_root, ui_out / "jellybar_frame.svg")

    # 8. Hover Info Card (DefineSprite_2496_Info_mc__-EO/1.svg without text placeholders)
    in_root = ET.parse(SVG_SRC / "DefineSprite_2496_Info_mc__-EO" / "1.svg").getroot()
    set_svg_viewport(in_root, 0, 0, parse_px(in_root.attrib.get("width")), parse_px(in_root.attrib.get("height")))
    in_mg = in_root.find(f"{{{SVG_NS}}}g")
    for ch in list(in_mg):  # type: ignore[arg-type]
        if ch.attrib.get("id") in ("production_txt", "speed_txt", "defense_txt", "capacity_txt"):
            in_mg.remove(ch)  # type: ignore[union-attr]
    prune_unused_defs(in_root)
    write_svg(in_root, ui_out / "info_card.svg")

    def extract_filtered(
        src_svg: Path,
        out_svg: Path,
        *,
        drop_ids: set[str] | None = None,
        drop_cids: set[str] | None = None,
        keep_cids: set[str] | None = None,
        fixed_vb: tuple[float, float, float, float] | None = None,
        padding: float = 1.0,
    ) -> None:
        r = ET.parse(src_svg).getroot()
        defs_el = r.find(f"{{{SVG_NS}}}defs")
        defs = {el.attrib["id"]: el for el in defs_el if "id" in el.attrib} if defs_el is not None else {}
        mg = r.find(f"{{{SVG_NS}}}g")
        if mg is None:
            raise RuntimeError(f"Missing root <g> in {src_svg}")
        if fixed_vb is None:
            mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
        for ch in list(mg):
            cid_attr = ch.attrib.get("id", "")
            fchar = ch.attrib.get(FF_CHAR_ID, "")
            remove = False
            if keep_cids is not None and fchar not in keep_cids:
                remove = True
            if drop_ids and cid_attr in drop_ids:
                remove = True
            if drop_cids and fchar in drop_cids:
                remove = True
            if remove:
                mg.remove(ch)
        if fixed_vb is not None:
            set_svg_viewport(r, *fixed_vb)
        else:
            vx, vy, vw, vh = get_bbox(mg, defs)
            set_svg_viewport(r, vx - padding, vy - padding, vw + 2 * padding, vh + 2 * padding)
        prune_unused_defs(r)
        write_svg(r, out_svg)

    menu_src = SVG_SRC / "DefineSprite_113_MenuScreen__-Sm" / "1.svg"
    menu_tx, menu_ty = parse_matrix(ET.parse(menu_src).getroot().find(f"{{{SVG_NS}}}g").attrib.get("transform"))[4:6]  # type: ignore[union-attr]
    extract_filtered(
        menu_src,
        ui_out / "menu_bg.svg",
        drop_ids={"sponsor_btn", "more_games_btn", "start_btn", "credits_btn", "music_btn", "sound_btn"},
        drop_cids={"112", "87", "92", "100"},
        fixed_vb=(menu_tx, menu_ty, 800.0, 600.0),
    )
    _extract_single_element_svg(menu_src, {"start_btn"}, ui_out / "btn_menu_start.svg", up_only_button=True, padding=1.0)
    _extract_single_element_svg(menu_src, {"credits_btn"}, ui_out / "btn_menu_credits.svg", up_only_button=True, padding=1.0)
    _extract_single_element_svg(menu_src, {"music_btn"}, ui_out / "btn_audio_music.svg", up_only_button=True, padding=1.0)
    _extract_single_element_svg(menu_src, {"sound_btn"}, ui_out / "btn_audio_sound.svg", up_only_button=True, padding=1.0)

    cred_src = SVG_SRC / "DefineSprite_130_Credits_mc__-3c" / "1.svg"
    extract_filtered(
        cred_src,
        ui_out / "credits_panel.svg",
        drop_ids={"avox_btn", "_-It", "close_btn"},
        drop_cids={"122", "125", "129", "119"},
        padding=2.0,
    )
    _extract_single_element_svg(cred_src, {"close_btn"}, ui_out / "btn_close.svg", up_only_button=True, padding=1.0)

    ls_src = SVG_SRC / "DefineSprite_2466_LevelScreen__-PH" / "1.svg"
    extract_filtered(
        ls_src,
        ui_out / "level_screen_bg.svg",
        drop_ids={
            "sponsor_btn",
            "moregames_btn",
            "hats_btn",
            "achievements_btn",
            "menu_btn",
            "play_btn",
            "sound_btn",
            "music_btn",
            "new_hats_mc",
            "_-0p",
            "_-Nj",
            "_-Sh",
            "_-R9",
            "_-7X",
        },
        drop_cids={"112", "2257", "2465"},
        fixed_vb=(0.0, 0.0, 800.0, 600.0),
    )
    for btn_id, out_n in (
        ("menu_btn", "btn_ls_menu.svg"),
        ("play_btn", "btn_ls_play.svg"),
        ("hats_btn", "btn_ls_hats.svg"),
        ("achievements_btn", "btn_ls_ach.svg"),
        ("sound_btn", "btn_ls_sound.svg"),
        ("music_btn", "btn_ls_music.svg"),
    ):
        _extract_single_element_svg(ls_src, {btn_id}, ui_out / out_n, up_only_button=True, padding=1.0)
    _extract_single_element_svg(ls_src, {"new_hats_mc"}, ui_out / "ls_new_badge.svg", up_only_button=False, padding=0.5)

    lock_r = ET.parse(ls_src).getroot()
    lock_defs_el = lock_r.find(f"{{{SVG_NS}}}defs")
    lock_mg = lock_r.find(f"{{{SVG_NS}}}g")
    if lock_defs_el is None or lock_mg is None:
        raise RuntimeError(f"Missing <defs> or root <g> in {ls_src}")
    lock_defs = {el.attrib["id"]: el for el in lock_defs_el if "id" in el.attrib}
    lock_mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
    nj_use = next(c for c in lock_mg if c.attrib.get("id") == "_-Nj")
    nj_grp = lock_defs[nj_use.attrib[XL_HREF][1:]]
    lock_use = copy.deepcopy(next(c for c in nj_grp if c.attrib.get("id") == "lock_mc"))
    lock_use.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
    for ch in list(lock_mg):
        lock_mg.remove(ch)
    lock_mg.append(lock_use)
    lx, ly, lw, lh = get_bbox(lock_mg, lock_defs)
    set_svg_viewport(lock_r, lx - 2.0, ly - 2.0, lw + 4.0, lh + 4.0)
    prune_unused_defs(lock_r)
    write_svg(lock_r, ui_out / "ls_lock.svg")

    hats_src = SVG_SRC / "DefineSprite_372_HatsMenu_mc__-4U" / "1.svg"
    extract_filtered(
        hats_src,
        ui_out / "hats_panel.svg",
        drop_ids={"sponsor_btn", "scroll_right_btn", "scroll_left_btn", "close_btn", "select_btn", "_-2d", "_-M3", "_-4G"},
        drop_cids={"112", "371"},
        padding=2.0,
    )
    _extract_single_element_svg(hats_src, {"select_btn"}, ui_out / "btn_hats_select.svg", up_only_button=True, padding=1.0)
    _extract_single_element_svg(hats_src, {"scroll_left_btn"}, ui_out / "btn_hats_left.svg", up_only_button=True, padding=1.0)
    _extract_single_element_svg(hats_src, {"scroll_right_btn"}, ui_out / "btn_hats_right.svg", up_only_button=True, padding=1.0)
    h_root = ET.parse(hats_src).getroot()
    for keep_cid, out_n in (("322", "hats_polaroid.svg"), ("323", "hats_jelly.svg")):
        sub_r = copy.deepcopy(h_root)
        s_defs = {el.attrib["id"]: el for el in sub_r.find(f"{{{SVG_NS}}}defs") if "id" in el.attrib}  # type: ignore[union-attr]
        s_mg = sub_r.find(f"{{{SVG_NS}}}g")
        s_mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"  # type: ignore[union-attr]
        for ch in list(s_mg):  # type: ignore[arg-type]
            if ch.attrib.get("id") != "_-2d":
                s_mg.remove(ch)  # type: ignore[union-attr]
            else:
                ch.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
        sub_grp = s_defs[next(iter(s_mg)).attrib[XL_HREF][1:]]  # type: ignore[arg-type]
        for sc in list(sub_grp):
            if sc.attrib.get(FF_CHAR_ID) != keep_cid:
                sub_grp.remove(sc)
        vx, vy, vw, vh = get_bbox(s_mg, s_defs)  # type: ignore[arg-type]
        set_svg_viewport(sub_r, vx - 2, vy - 2, vw + 4, vh + 4)
        prune_unused_defs(sub_r)
        write_svg(sub_r, ui_out / out_n)

    ach_src = SVG_SRC / "DefineSprite_1518_AchievementsMenu_mc__-JF" / "1.svg"
    extract_filtered(
        ach_src,
        ui_out / "ach_panel.svg",
        drop_ids={"scroll_right_btn", "scroll_left_btn", "close_btn", "page_indicator_mc", "_-L6"},
        padding=2.0,
    )
    _extract_single_element_svg(ach_src, {"scroll_left_btn"}, ui_out / "btn_scroll_left.svg", up_only_button=True, padding=1.0)
    _extract_single_element_svg(ach_src, {"scroll_right_btn"}, ui_out / "btn_scroll_right.svg", up_only_button=True, padding=1.0)
    a_root = ET.parse(ach_src).getroot()
    a_defs = {el.attrib["id"]: el for el in a_root.find(f"{{{SVG_NS}}}defs") if "id" in el.attrib}  # type: ignore[union-attr]
    a_l6 = next(c for c in a_root.find(f"{{{SVG_NS}}}g") if c.attrib.get("id") == "_-L6")  # type: ignore[union-attr]
    a_l6_grp = a_defs[a_l6.attrib[XL_HREF][1:]]
    for card_el in a_l6_grp:
        slug = card_el.attrib.get("id", "").lower()
        if not slug:
            continue
        ic_r = copy.deepcopy(a_root)
        ic_defs = {el.attrib["id"]: el for el in ic_r.find(f"{{{SVG_NS}}}defs") if "id" in el.attrib}  # type: ignore[union-attr]
        ic_mg = ic_r.find(f"{{{SVG_NS}}}g")
        ic_mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"  # type: ignore[union-attr]
        for ch in list(ic_mg):  # type: ignore[arg-type]
            if ch.attrib.get("id") != "_-L6":
                ic_mg.remove(ch)  # type: ignore[union-attr]
            else:
                ch.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
        ic_l6_grp = ic_defs[next(iter(ic_mg)).attrib[XL_HREF][1:]]  # type: ignore[arg-type]
        for c2 in list(ic_l6_grp):
            if c2.attrib.get("id", "").lower() != slug:
                ic_l6_grp.remove(c2)
            else:
                c2.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
        slot_grp = ic_defs[next(iter(ic_l6_grp)).attrib[XL_HREF][1:]]
        for c3 in list(slot_grp):
            if c3.attrib.get("id") != "image_mc":
                slot_grp.remove(c3)
            else:
                c3.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
        vx, vy, vw, vh = get_bbox(ic_mg, ic_defs)  # type: ignore[arg-type]
        set_svg_viewport(ic_r, vx - 2, vy - 2, vw + 4, vh + 4)
        prune_unused_defs(ic_r)
        write_svg(ic_r, ui_out / "ach" / f"{slug}.svg")

    end_src = SVG_SRC / "DefineSprite_198_EndScreen__-3M" / "1.svg"
    extract_filtered(end_src, ui_out / "end_splash.svg", keep_cids={"132"}, fixed_vb=(0.0, 0.0, 800.0, 600.0))
    end_r = ET.parse(end_src).getroot()
    end_defs = {el.attrib["id"]: el for el in end_r.find(f"{{{SVG_NS}}}defs") if "id" in el.attrib}  # type: ignore[union-attr]
    end_mg = end_r.find(f"{{{SVG_NS}}}g")
    end_mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"  # type: ignore[union-attr]
    for ch in list(end_mg):  # type: ignore[arg-type]
        if ch.attrib.get("id") != "_-Lk":
            end_mg.remove(ch)  # type: ignore[union-attr]
        else:
            ch.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
    lk_grp = end_defs[next(iter(end_mg)).attrib[XL_HREF][1:]]  # type: ignore[arg-type]
    for ch in list(lk_grp):
        el_id = ch.attrib.get("id", "")
        if el_id == "close_btn" or el_id.endswith("_txt"):
            lk_grp.remove(ch)
    ex, ey, ew, eh = get_bbox(end_mg, end_defs)  # type: ignore[arg-type]
    set_svg_viewport(end_r, ex - 2, ey - 2, ew + 4, eh + 4)
    prune_unused_defs(end_r)
    write_svg(end_r, ui_out / "end_stats_panel.svg")

    pre_dir = SVG_SRC / "DefineSprite_2222_UI_fla.PreStory_mc_155__-1r._-81"
    s0 = ET.parse(pre_dir / "1.svg").getroot()
    s0_mg = s0.find(f"{{{SVG_NS}}}g")
    if s0_mg is not None:
        for ch in s0_mg:
            if ch.attrib.get(FF_CHAR_ID) == "2206":
                ch.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 400.0, 301.0)"
    set_svg_viewport(s0, 0.0, 0.0, parse_px(s0.attrib.get("width")), parse_px(s0.attrib.get("height")))
    write_svg(s0, ui_out / "story_0.svg")
    for idx, fno in ((1, 150), (2, 270), (3, 380), (4, 560)):
        story_dst = ui_out / f"story_{idx}.svg"
        if not story_dst.exists() or 'height="270"' in story_dst.read_text(encoding="utf-8"):
            sr = ET.parse(pre_dir / f"{fno}.svg").getroot()
            set_svg_viewport(sr, 0.0, 0.0, parse_px(sr.attrib.get("width")), parse_px(sr.attrib.get("height")))
            write_svg(sr, story_dst)
    after_dst = ui_out / "story_after.svg"
    if not after_dst.exists() or 'height="270"' in after_dst.read_text(encoding="utf-8"):
        after_swf = DECOMP / "JellyGo_renamed.swf"
        if not after_swf.exists():
            after_swf = SWF_PATH
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            subprocess.run(
                [
                    str(JAVA_BIN),
                    "-Xmx2g",
                    "-jar",
                    str(FFDEC_JAR),
                    "-selectid",
                    "2235",
                    "-format",
                    "sprite:svg",
                    "-export",
                    "sprite",
                    str(tmp_dir / "sprites"),
                    str(after_swf),
                ],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            after_dir = next((tmp_dir / "sprites").glob("DefineSprite_2235*"))
            sa_r = ET.parse(after_dir / "341.svg").getroot()
            set_svg_viewport(sa_r, 0.0, 0.0, parse_px(sa_r.attrib.get("width")), parse_px(sa_r.attrib.get("height")))
            write_svg(sa_r, after_dst)

    print("Prepared 1:1 Flash UI art (menus, buttons, credits, hats, 18 ach icons, endscreen, story)")


def prepare_building_cues() -> None:
    cue_json_src = ROOT / "docs" / "audit-report" / "building_cue_data.json"
    if not cue_json_src.exists():
        raise FileNotFoundError(f"Missing {cue_json_src}")
    shutil.copy2(cue_json_src, DATA_DIR / "building_cues.json")
    cue_data = json.loads(cue_json_src.read_text(encoding="utf-8"))

    src_dir = SVG_SRC / "DefineSprite_2204_Building_mc_get%20"
    for key in BUILDING_FRAMES:
        for state in ("sleep", "help", "idle"):
            info = cue_data["labels"].get(f"{key}_{state}")
            if not info or (key == "boss_l0" and state != "idle"):
                continue
            frame_svg = src_dir / f"{info['frame']}.svg"
            if frame_svg.exists():
                _extract_jelly_shell(ET.parse(frame_svg).getroot(), PUB / "buildings" / f"{key}_{state}_shell.svg")

    swf_src = DECOMP / "JellyGo_renamed.swf"
    if not swf_src.exists():
        swf_src = SWF_PATH
    cues_out = PUB / "cues"
    cues_out.mkdir(parents=True, exist_ok=True)

    def write_centered_def(src_svg: Path, ref_idx: int, out_path: Path, opaque_gradient: bool = False) -> None:
        r = ET.parse(src_svg).getroot()
        defs_el = r.find(f"{{{SVG_NS}}}defs")
        defs = {el.attrib["id"]: el for el in defs_el if "id" in el.attrib} if defs_el is not None else {}
        mg = r.find(f"{{{SVG_NS}}}g")
        if mg is None:
            raise RuntimeError(f"Missing <g> in {src_svg}")
        uses = list(mg)
        target_use = copy.deepcopy(uses[ref_idx])
        target_use.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
        for ch in list(mg):
            mg.remove(ch)
        mg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
        mg.append(target_use)
        if opaque_gradient and defs_el is not None:
            for stop in defs_el.iter(f"{{{SVG_NS}}}stop"):
                stop.attrib.pop("stop-opacity", None)
        pts = collect_pts(mg, (1, 0, 0, 1, 0, 0), defs)
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        half_w = max(abs(min(xs)), abs(max(xs))) + 2.0
        half_h = max(abs(min(ys)), abs(max(ys))) + 2.0
        set_svg_viewport(r, -half_w, -half_h, half_w * 2.0, half_h * 2.0)
        prune_unused_defs(r)
        write_svg(r, out_path)

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        subprocess.run(
            [
                str(JAVA_BIN),
                "-Xmx2g",
                "-jar",
                str(FFDEC_JAR),
                "-selectid",
                "1635,1645,2201",
                "-format",
                "sprite:svg",
                "-export",
                "sprite",
                str(tmp_dir / "sprites"),
                str(swf_src),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        subprocess.run(
            [
                str(JAVA_BIN),
                "-Xmx2g",
                "-jar",
                str(FFDEC_JAR),
                "-selectid",
                "1651",
                "-export",
                "shape",
                str(tmp_dir / "shapes"),
                str(swf_src),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        write_centered_def(tmp_dir / "sprites" / "DefineSprite_1635" / "15.svg", 0, cues_out / "sleep_z.svg", opaque_gradient=True)
        write_centered_def(tmp_dir / "sprites" / "DefineSprite_1645" / "20.svg", 0, cues_out / "help_bubble.svg")
        write_centered_def(tmp_dir / "sprites" / "DefineSprite_1645" / "20.svg", 1, cues_out / "help_text.svg")
        write_centered_def(tmp_dir / "sprites" / "DefineSprite_2201" / "20.svg", 0, cues_out / "boss_bubble.svg")
        write_centered_def(tmp_dir / "sprites" / "DefineSprite_2201" / "20.svg", 1, cues_out / "boss_text.svg")

        pr = ET.parse(tmp_dir / "shapes" / "1651.svg").getroot()
        pmg = pr.find(f"{{{SVG_NS}}}g")
        if pmg is not None:
            pmg.attrib["transform"] = "matrix(1.0, 0.0, 0.0, 1.0, 0.0, 0.0)"
        pts = collect_pts(pr, (1, 0, 0, 1, 0, 0), {})
        half_w = max(abs(p[0]) for p in pts) + 2.0
        half_h = max(abs(p[1]) for p in pts) + 2.0
        set_svg_viewport(pr, -half_w, -half_h, half_w * 2.0, half_h * 2.0)
        write_svg(pr, cues_out / "idle_pupil.svg")

    print("Prepared 1:1 Flash building cues (_sleep/_help shells, sleep_z, help/boss bubbles+texts, idle_pupil, building_cues.json)")


def prepare_sounds() -> None:
    snd_out = PUB / "sounds"
    snd_out.mkdir(parents=True, exist_ok=True)
    copied = 0
    for f in SND_SRC.glob("*.mp3"):
        for prefix, target_name in SOUND_MAP.items():
            if f.name.startswith(prefix):
                shutil.copy2(f, snd_out / target_name)
                copied += 1
                break
    missing = set(SOUND_MAP.values()) - {p.name for p in snd_out.glob("*.mp3")}
    if missing:
        raise RuntimeError(f"Missing expected sounds: {missing}")
    print(f"Prepared {copied} sound files in {snd_out}")


def prepare_pwa_icons() -> None:
    """Create crisp SVG + 192/512 PNG app icons using the original Barracks emblem."""
    icon_dir = PUB / "icons"
    icon_dir.mkdir(parents=True, exist_ok=True)

    # Read extracted blue Barracks l0 shape+shell paths cleanly as data or nested image
    icon_svg = """<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#6e44b8"/>
      <stop offset="55%" stop-color="#3f2180"/>
      <stop offset="100%" stop-color="#220f4f"/>
    </linearGradient>
    <radialGradient id="halo" cx="50%" cy="48%" r="44%">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="jelly" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#60d5ff"/>
      <stop offset="45%" stop-color="#008cff"/>
      <stop offset="100%" stop-color="#0044b8"/>
    </linearGradient>
    <linearGradient id="spec" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.72"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect x="16" y="16" width="480" height="480" rx="108" fill="url(#bg)" stroke="#ffffff" stroke-width="18"/>
  <circle cx="256" cy="256" r="210" fill="url(#halo)"/>
  <!-- Blue Jelly droplet -->
  <path d="M256 98 C256 98 378 214 378 308 C378 378 324 420 256 420 C188 420 134 378 134 308 C134 214 256 98 256 98 Z" fill="url(#jelly)" stroke="#bceaff" stroke-width="10"/>
  <ellipse cx="222" cy="225" rx="46" ry="26" transform="rotate(-24 222 225)" fill="url(#spec)"/>
  <!-- Cute original-style Jelly eyes -->
  <ellipse cx="224" cy="272" rx="22" ry="27" fill="#ffffff" stroke="#082458" stroke-width="5"/>
  <ellipse cx="288" cy="272" rx="22" ry="27" fill="#ffffff" stroke="#082458" stroke-width="5"/>
  <circle cx="230" cy="274" r="10" fill="#091326"/>
  <circle cx="294" cy="274" r="10" fill="#091326"/>
  <circle cx="234" cy="269" r="3.5" fill="#ffffff"/>
  <circle cx="298" cy="269" r="3.5" fill="#ffffff"/>
</svg>
"""
    svg_path = icon_dir / "icon.svg"
    svg_path.write_text(icon_svg, encoding="utf-8")

    # Rasterize 192x192 & 512x512 PNGs via headless Chrome --screenshot if available
    chrome_bin = Path("/usr/bin/google-chrome")
    if chrome_bin.exists():
        import base64
        import os
        import tempfile
        import time

        def _x_ready(n: int) -> bool:
            if Path(f"/tmp/.X11-unix/X{n}").exists():
                return True
            try:
                return f"@/tmp/.X11-unix/X{n}\n" in Path("/proc/net/unix").read_text(errors="ignore")
            except OSError:
                return False

        chrome_env = dict(os.environ)
        chrome_env["GALLIUM_DRIVER"] = "d3d12"
        xvfb = None
        existing = re.match(r":(\d+)$", chrome_env.get("DISPLAY", ""))
        if not (existing and _x_ready(int(existing.group(1)))):
            for n in range(99, 130):
                if _x_ready(n):
                    continue
                try:
                    os.kill(int(Path(f"/tmp/.X{n}-lock").read_text().strip()), 0)
                    continue
                except (OSError, ValueError):
                    pass
                candidate = subprocess.Popen(
                    ["Xvfb", f":{n}", "-ac", "-screen", "0", "1280x1024x24"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    start_new_session=True,
                )
                deadline = time.time() + 5
                while time.time() < deadline and candidate.poll() is None and not _x_ready(n):
                    time.sleep(0.05)
                if candidate.poll() is None and _x_ready(n):
                    chrome_env["DISPLAY"] = f":{n}"
                    xvfb = candidate
                    break
                candidate.kill()
            if xvfb is None:
                raise RuntimeError("No usable X display for D3D12 Chrome; refusing SwiftShader fallback")

        b64 = base64.b64encode(icon_svg.encode("utf-8")).decode("ascii")
        html = f"""<!doctype html><html><body style="margin:0;background:transparent;"><img src="data:image/svg+xml;base64,{b64}" style="width:100vw;height:100vh;display:block;"/></body></html>"""
        with tempfile.NamedTemporaryFile("w", suffix=".html", delete=False) as tf:
            tf.write(html)
            html_path = Path(tf.name)
        try:
            for sz in (192, 512):
                out_png = icon_dir / f"icon-{sz}.png"
                subprocess.run(
                    [
                        str(chrome_bin),
                        "--headless=new",
                        "--no-sandbox",
                        "--disable-dev-shm-usage",
                        "--no-first-run",
                        "--use-gl=angle",
                        "--use-angle=gl",
                        "--default-background-color=00000000",
                        f"--window-size={sz},{sz}",
                        f"--screenshot={out_png}",
                        html_path.as_uri(),
                    ],
                    check=True,
                    env=chrome_env,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
        finally:
            html_path.unlink(missing_ok=True)
            if xvfb is not None:
                xvfb.terminate()
        print(f"Prepared PWA icons in {icon_dir}")


def _extract_svg_elements(
    src_rel: str,
    mode: str,
    indices: list[int],
    out_path: Path,
    pad: float = 1.5,
) -> None:
    """Extract selected vector children from a Flash sprite SVG with tight viewBox."""
    root = ET.parse(SVG_SRC / src_rel).getroot()
    defs = {
        el.attrib["id"]: el
        for el in root.findall(f".//{{{SVG_NS}}}defs/*")
        if "id" in el.attrib
    }
    g0 = root.find(f"{{{SVG_NS}}}g")
    if g0 is None:
        raise RuntimeError(f"Missing root <g> in {src_rel}")

    if mode == "whole":
        if len(indices) == 1 and len(g0) == 1:
            g0[0].attrib["transform"] = "matrix(1,0,0,1,0,0)"
    else:
        parent_el = g0
        if mode in ("text_mc", "actions_mc"):
            holder = next((c for c in g0 if c.attrib.get("id") == mode), None)
            if holder is None:
                raise RuntimeError(f"Missing {mode} in {src_rel}")
            parent_el = defs[holder.attrib[XL_HREF][1:]]
        picked = [copy.deepcopy(parent_el[i]) for i in indices]
        for ch in list(g0):
            g0.remove(ch)
        for el in picked:
            if len(picked) == 1 and mode != "whole":
                el.attrib["transform"] = "matrix(1,0,0,1,0,0)"
            g0.append(el)

    prune_unused_defs(root)
    vx, vy, vw, vh = get_bbox(g0, defs)
    set_svg_viewport(root, vx - pad, vy - pad, vw + pad * 2, vh + pad * 2)
    write_svg(root, out_path)


def prepare_tutorial_insets() -> None:
    """Extract pure Flash vector tutorial cards, polaroids, pills, and Good badge."""
    tut_dir = PUB / "tutorial"
    specs: list[tuple[str, str, str, list[int]]] = [
        (
            "good_badge.svg",
            "DefineSprite_608_Jelly_fla.Good_anim_389__-1M._-B-/20.svg",
            "whole",
            [0],
        ),
        (
            "l3_upgrades_banner.svg",
            "DefineSprite_764_Jelly_fla.UpgradeEvolution_anim_436__-1M._-Kj/15.svg",
            "whole",
            [0],
        ),
        (
            "l3_polaroids.svg",
            "DefineSprite_779_Jelly_fla.Tutorial2_mc_423__-1M._-Et/15.svg",
            "text_mc",
            [1],
        ),
        (
            "l3_price_pill.svg",
            "DefineSprite_779_Jelly_fla.Tutorial2_mc_423__-1M._-Et/15.svg",
            "actions_mc",
            [2],
        ),
        (
            "l3_production_pill.svg",
            "DefineSprite_713_Jelly_fla.Tutorial_production_mc_434__-1M._-AG/20.svg",
            "whole",
            [],
        ),
        (
            "l5_strong_defense_card.svg",
            "DefineSprite_848_Jelly_fla.fort_textes_anim_mc_460__-1M._-19/75.svg",
            "g0",
            [3],
        ),
        (
            "l5_fort_pills.svg",
            "DefineSprite_848_Jelly_fla.fort_textes_anim_mc_460__-1M._-19/75.svg",
            "g0",
            [0, 1, 2],
        ),
        (
            "l5_range_pill.svg",
            "DefineSprite_851_Jelly_fla.Tutorial3_mc_454__-1M._-NB/15.svg",
            "actions_mc",
            [1],
        ),
        (
            "l5_polaroids.svg",
            "DefineSprite_851_Jelly_fla.Tutorial3_mc_454__-1M._-NB/15.svg",
            "text_mc",
            [1],
        ),
        (
            "l8_polaroids.svg",
            "DefineSprite_955_Jelly_fla.Tutorial4_mc_478__-1M._-K3/15.svg",
            "text_mc",
            [11],
        ),
        (
            "l8_weapons.svg",
            "DefineSprite_955_Jelly_fla.Tutorial4_mc_478__-1M._-K3/15.svg",
            "text_mc",
            [2, 3, 4, 5, 6, 7, 8, 9, 10],
        ),
        (
            "l10_polaroids.svg",
            "DefineSprite_1085_Jelly_fla.BuildingsPic_anim_549__-1M._-B3/51.svg",
            "whole",
            [],
        ),
    ]
    for name, src_rel, mode, indices in specs:
        _extract_svg_elements(src_rel, mode, indices, tut_dir / name)
    print(f"Prepared {len(specs)} Flash vector tutorial insets in {tut_dir}")


def main() -> None:
    levels = json.loads((DATA_DIR / "levels.json").read_text(encoding="utf-8"))
    prepare_fonts()
    prepare_backgrounds(levels)
    prepare_buildings_and_overlays()
    prepare_building_cues()
    prepare_hats()
    prepare_sprites_and_icons()
    prepare_ui_assets()
    prepare_tutorial_insets()
    prepare_sounds()
    prepare_pwa_icons()


if __name__ == "__main__":
    main()
