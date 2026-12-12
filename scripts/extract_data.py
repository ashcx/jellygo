#!/usr/bin/env python3
"""Deterministic extractor for JellyGo_original.swf -> buildings.json and levels.json."""

from __future__ import annotations

import json
import re
import struct
import xml.etree.ElementTree as ET
import zlib
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
SWF_PATH = ROOT / "original_flash_game" / "JellyGo_original.swf"
OUT_DIR = ROOT / "src" / "data"

BUILDING_RE = re.compile(r"^(house|barracks|fort|lab|boss)_l(\d+)_n(\d+)$")

OWNER_COLOR_MAP: dict[tuple[int, int, int], str] = {
    (0, 113, 225): "blue",
    (0, 115, 225): "blue",
    (102, 102, 102): "neutral",
    (180, 0, 0): "red",
    (0, 140, 0): "green",
    (0, 0, 0): "black",
    (255, 138, 0): "orange",
}

BOT_CID_MAP: dict[int, str] = {
    798: "easy",
    1106: "expand",
    1126: "defense",
    1134: "lab",
    1151: "smart",
    1385: "boss",
    1390: "story",
}

TUTORIAL_CIDS = {612, 683, 779, 801, 851, 955, 1030, 1087}
WALL_LOCAL_LENGTH = 385.1


class BitReader:
    def __init__(self, data: bytes, pos: int = 0) -> None:
        self.data = data
        self.pos = pos
        self.bit = 0

    def align(self) -> None:
        if self.bit:
            self.pos += 1
            self.bit = 0

    def ub(self, n: int) -> int:
        val = 0
        for _ in range(n):
            val = (val << 1) | ((self.data[self.pos] >> (7 - self.bit)) & 1)
            self.bit += 1
            if self.bit == 8:
                self.bit = 0
                self.pos += 1
        return val

    def sb(self, n: int) -> int:
        val = self.ub(n)
        if n > 0 and (val & (1 << (n - 1))):
            val -= 1 << n
        return val

    def read_matrix(self) -> dict[str, float]:
        self.align()
        a = d = 1.0
        b = c = 0.0
        if self.ub(1):
            nb = self.ub(5)
            a = self.sb(nb) / 65536.0
            d = self.sb(nb) / 65536.0
        if self.ub(1):
            nb = self.ub(5)
            b = self.sb(nb) / 65536.0
            c = self.sb(nb) / 65536.0
        nb = self.ub(5)
        tx = self.sb(nb) / 20.0
        ty = self.sb(nb) / 20.0
        self.align()
        return {
            "a": round(a, 6),
            "b": round(b, 6),
            "c": round(c, 6),
            "d": round(d, 6),
            "x": round(tx, 2),
            "y": round(ty, 2),
        }

    def read_cxform(self) -> tuple[tuple[int, int, int, int], tuple[int, int, int, int]]:
        self.align()
        has_add = self.ub(1)
        has_mul = self.ub(1)
        nb = self.ub(4)
        mul = tuple(self.sb(nb) for _ in range(4)) if has_mul else (256, 256, 256, 256)
        add = tuple(self.sb(nb) for _ in range(4)) if has_add else (0, 0, 0, 0)
        self.align()
        return mul, add  # type: ignore[return-value]


def decompress_swf(swf_path: Path) -> bytes:
    raw = swf_path.read_bytes()
    sig = raw[:3]
    if sig == b"CWS":
        return zlib.decompress(raw[8:])
    if sig == b"FWS":
        return raw[8:]
    raise ValueError(f"Unsupported SWF signature: {sig!r}")


def iter_tags(stream: bytes, start_pos: int = 0):
    pos = start_pos
    while pos < len(stream):
        tc_len = struct.unpack("<H", stream[pos : pos + 2])[0]
        pos += 2
        tag_code = tc_len >> 6
        tag_len = tc_len & 0x3F
        if tag_len == 0x3F:
            tag_len = struct.unpack("<I", stream[pos : pos + 4])[0]
            pos += 4
        body = stream[pos : pos + tag_len]
        pos += tag_len
        yield tag_code, body
        if tag_code == 0:
            break


def parse_buildings_xml(xml_bytes: bytes) -> dict[str, list[dict[str, Any]]]:
    root = ET.fromstring(xml_bytes.decode("utf-8"))
    result: dict[str, list[dict[str, Any]]] = {}
    for b_el in root.findall("building"):
        b_type = b_el.attrib["type"]
        levels: list[dict[str, Any]] = []
        for l_el in b_el.findall("level"):
            entry: dict[str, Any] = {
                "level": int(l_el.attrib["n"]),
                "cost": int(l_el.attrib.get("cost", "0")),
                "production": float(l_el.findtext("production", "0")),
                "speed": float(l_el.findtext("speed", "0")),
                "defense": float(l_el.findtext("defense", "1")),
                "capacity": int(l_el.findtext("capacity", "0")),
            }
            firerate = l_el.findtext("firerate")
            if firerate is not None:
                entry["firerate"] = float(firerate)
            weapon_el = l_el.find("weapon")
            if weapon_el is not None:
                entry["weapon"] = {
                    "name": weapon_el.attrib["name"],
                    "cost": int(weapon_el.attrib["cost"]),
                    "charge": float(weapon_el.attrib["charge"]),
                }
            levels.append(entry)
        levels.sort(key=lambda item: item["level"])
        result[b_type] = levels
    return result


def map_owner(cx: Any, context: str) -> str:
    if cx is None:
        raise ValueError(f"Missing ColorTransform on {context}")
    add_rgb = cx[1][:3]
    if add_rgb not in OWNER_COLOR_MAP:
        raise ValueError(f"Unmapped ColorTransform {cx} on {context}")
    return OWNER_COLOR_MAP[add_rgb]


def parse_levels(sprite_body: bytes, symbols: dict[int, str]) -> list[dict[str, Any]]:
    display: dict[int, dict[str, Any]] = {}
    frame = 1
    pending_label: str | None = None
    levels: list[dict[str, Any]] = []

    for tc, body in iter_tags(sprite_body, 0):
        if tc == 43:  # FrameLabel
            pending_label = body.split(b"\x00", 1)[0].decode("utf-8", "replace")
        elif tc == 28:  # RemoveObject2
            depth = struct.unpack("<H", body[:2])[0]
            display.pop(depth, None)
        elif tc in (26, 70):  # PlaceObject2 / PlaceObject3
            flags = body[0]
            if tc == 70:
                flags2 = body[1]
                depth = struct.unpack("<H", body[2:4])[0]
                br = BitReader(body, 4)
                if (flags2 & 0x10) or ((flags2 & 0x08) and (flags & 0x02)):
                    br.pos = body.index(b"\x00", br.pos) + 1
            else:
                depth = struct.unpack("<H", body[1:3])[0]
                br = BitReader(body, 3)

            entry = display.get(depth, {}).copy() if (flags & 0x01) else {}
            entry["depth"] = depth
            if flags & 0x02:
                entry["cid"] = struct.unpack("<H", body[br.pos : br.pos + 2])[0]
                br.pos += 2
            if flags & 0x04:
                entry["mat"] = br.read_matrix()
            if flags & 0x08:
                entry["cx"] = br.read_cxform()
            if flags & 0x10:
                br.pos += 2
            if flags & 0x20:
                nul = body.index(b"\x00", br.pos)
                entry["name"] = body[br.pos : nul].decode("utf-8", "replace")
                br.pos = nul + 1
            display[depth] = entry
        elif tc == 1:  # ShowFrame
            if pending_label is not None:
                lvl_id = pending_label
                lvl_index = 0 if lvl_id == "story" else int(lvl_id[1:])
                bg_id: int | None = None
                buildings: list[dict[str, Any]] = []
                walls: list[dict[str, Any]] = []
                waypoints: list[dict[str, Any]] = []
                bots_raw: list[tuple[int, Any]] = []
                tutorial_cid: int | None = None
                extras: list[dict[str, Any]] = []

                for d in sorted(display):
                    item = display[d]
                    cid = item.get("cid")
                    name = item.get("name", "")
                    mat = item.get(
                        "mat",
                        {"a": 1.0, "b": 0.0, "c": 0.0, "d": 1.0, "x": 0.0, "y": 0.0},
                    )

                    if name == "background":
                        bg_id = cid
                    elif cid == 561:
                        m = BUILDING_RE.match(name)
                        if not m:
                            raise ValueError(f"Unparsed building instance name {name!r} on level {lvl_id}")
                        owner = map_owner(item.get("cx"), f"building {name!r} in {lvl_id}")
                        buildings.append(
                            {
                                "id": f"{lvl_id}_b{len(buildings) + 1}",
                                "type": m.group(1),
                                "level": int(m.group(2)),
                                "count": int(m.group(3)),
                                "owner": owner,
                                "x": mat["x"],
                                "y": mat["y"],
                                "scale": round(mat["a"], 4),
                                "depth": d,
                            }
                        )
                    elif cid == 1136:  # Wall_mc (385.1 x 3.45 red line segment)
                        x1 = mat["x"]
                        y1 = mat["y"]
                        x2 = round(x1 + WALL_LOCAL_LENGTH * mat["a"], 2)
                        y2 = round(y1 + WALL_LOCAL_LENGTH * mat["b"], 2)
                        walls.append({"x1": x1, "y1": y1, "x2": x2, "y2": y2})
                    elif cid == 1138:  # Waypoint_mc (navigation node)
                        waypoints.append({"x": mat["x"], "y": mat["y"]})
                    elif cid in BOT_CID_MAP:
                        bots_raw.append((cid, item.get("cx")))
                    elif name == "_-4Z" or cid in TUTORIAL_CIDS:
                        tutorial_cid = cid
                    else:
                        extras.append(
                            {
                                "cid": cid,
                                "symbol": symbols.get(cid, "") if cid is not None else "",
                                "name": name,
                                "x": mat["x"],
                                "y": mat["y"],
                                "scale": round(mat["a"], 4),
                                "depth": d,
                            }
                        )

                non_blue_owners = [
                    b["owner"] for b in buildings if b["owner"] not in ("blue", "neutral")
                ]
                fallback_owner = non_blue_owners[0] if non_blue_owners else "red"
                bots: list[dict[str, str]] = []
                for bot_cid, cx in bots_raw:
                    color = (
                        map_owner(cx, f"bot cid={bot_cid} in {lvl_id}")
                        if cx is not None
                        else fallback_owner
                    )
                    bots.append({"color": color, "type": BOT_CID_MAP[bot_cid]})

                level_obj: dict[str, Any] = {
                    "id": lvl_id,
                    "index": lvl_index,
                    "frame": frame,
                    "backgroundId": bg_id,
                    "buildings": buildings,
                    "walls": walls,
                    "waypoints": waypoints,
                    "bots": bots,
                }
                if tutorial_cid is not None:
                    level_obj["tutorialCid"] = tutorial_cid
                if extras:
                    level_obj["extras"] = extras
                levels.append(level_obj)
                pending_label = None
            frame += 1

    return levels


def main() -> None:
    data = decompress_swf(SWF_PATH)
    nbits = data[0] >> 3
    header_end = (5 + 4 * nbits + 7) // 8 + 4

    symbols: dict[int, str] = {}
    buildings_xml_bytes: bytes | None = None
    levels_sprite_body: bytes | None = None

    for tc, body in iter_tags(data, header_end):
        if tc == 76:  # SymbolClass
            num = struct.unpack("<H", body[:2])[0]
            p = 2
            for _ in range(num):
                cid = struct.unpack("<H", body[p : p + 2])[0]
                p += 2
                nul = body.index(b"\x00", p)
                symbols[cid] = body[p:nul].decode("utf-8", "replace")
                p = nul + 1
        elif tc == 87:  # DefineBinaryData
            cid = struct.unpack("<H", body[:2])[0]
            if cid == 2645:
                buildings_xml_bytes = zlib.decompress(body[6:])
        elif tc == 39:  # DefineSprite
            cid = struct.unpack("<H", body[:2])[0]
            if cid == 1391:
                levels_sprite_body = body[4:]

    if buildings_xml_bytes is None:
        raise RuntimeError("DefineBinaryData id=2645 (buildings XML) not found")
    if levels_sprite_body is None:
        raise RuntimeError("DefineSprite id=1391 (levels MovieClip) not found")

    buildings = parse_buildings_xml(buildings_xml_bytes)
    levels = parse_levels(levels_sprite_body, symbols)

    by_id = {lvl["id"]: lvl for lvl in levels}
    expected = ["story"] + [f"l{i}" for i in range(1, 76)]
    missing = [lid for lid in expected if lid not in by_id]
    if missing:
        raise RuntimeError(f"Missing expected level labels: {missing}")

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    (OUT_DIR / "buildings.json").write_text(json.dumps(buildings, indent=2) + "\n", encoding="utf-8")
    (OUT_DIR / "levels.json").write_text(json.dumps(levels, indent=2) + "\n", encoding="utf-8")

    print(f"Wrote {OUT_DIR / 'buildings.json'} ({len(buildings)} building types)")
    print(f"Wrote {OUT_DIR / 'levels.json'} ({len(levels)} stages: story + l1..l75)")
    sample_ids = [f"l{i}" for i in range(1, 11)] + ["l14", "l16", "l45", "l75"]
    for lid in sample_ids:
        lvl = by_id[lid]
        print(
            f"  {lid:4s}: bg={lvl['backgroundId']}, b={len(lvl['buildings']):2d}, "
            f"walls={len(lvl['walls']):2d}, wp={len(lvl['waypoints']):2d}, "
            f"bots={lvl['bots']}, tut={lvl.get('tutorialCid')}"
        )


if __name__ == "__main__":
    main()
