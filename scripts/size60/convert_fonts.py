#!/usr/bin/env python3
"""Fonts: dedupe KomikaDisplayTutorial (byte-identical to KomikaDisplay) and
convert all shipped TTFs to WOFF2 (full conversion, no glyph subsetting —
zero glyph risk). Requires fontTools + brotli: pip install fonttools brotli.
Run after scripts/prepare_assets.py restores the TTFs.
"""
import hashlib
import pathlib

from fontTools.ttLib import TTFont

ROOT = pathlib.Path(__file__).resolve().parents[2]
FONTS = ROOT / "public/assets/fonts"
OUT = {"KomikaDisplay.ttf": "KomikaDisplay.woff2",
       "JellyCalibriBold.ttf": "JellyCalibriBold.woff2",
       "JellyCalibriReg.ttf": "JellyCalibriReg.woff2"}


def main():
    src = FONTS / "KomikaDisplay.ttf"
    dup = FONTS / "KomikaDisplayTutorial.ttf"
    if src.exists() and dup.exists():
        assert src.read_bytes() == dup.read_bytes(), "KomikaDisplayTutorial is NOT identical; aborting dedupe"
        print("KomikaDisplayTutorial.ttf is byte-identical to KomikaDisplay.ttf; dropping duplicate")
    for ttf, woff2 in OUT.items():
        font = TTFont(str(FONTS / ttf))
        font.flavor = "woff2"
        font.save(str(FONTS / woff2))
        print(f"{ttf} -> {woff2} {woff2 and (FONTS / woff2).stat().st_size}B sha256={hashlib.sha256((FONTS / woff2).read_bytes()).hexdigest()[:12]}")
        font.close()
    for ttf in list(OUT) + ["KomikaDisplayTutorial.ttf"]:
        p = FONTS / ttf
        if p.exists():
            p.unlink()


if __name__ == "__main__":
    main()
