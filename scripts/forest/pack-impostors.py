#!/usr/bin/env python3
"""
Packs the raw far-tree atlas written by bake-impostors.ts into KTX2 arrays (28 layers, 4 mip levels).

Usage: python3 scripts/forest/pack-impostors.py
Outputs in src/assets/forest/ (FOREST_OUT_DIR):
  impostor-albedo.ktx2   1024x768 x 28  sRGB colour + coverage
  impostor-normal.ktx2    512x384 x 28  R,G = view-space normal, B = visibility inside the crown
"""
from __future__ import annotations

import concurrent.futures as cf
import os
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

OUT = Path(os.environ.get("FOREST_OUT_DIR", "src/assets/forest"))
WORK = Path(os.environ.get("FOREST_WORK_DIR", Path(tempfile.gettempdir()) / "lake-2100-forest-bake")) / "impostor"
KTX = os.environ.get("KTX_BIN", "ktx")
W, H, LAYERS, LEVELS = 1024, 768, 28, 4


def to_png(kind: str, layer: int, level: int) -> str:
    raw = np.fromfile(WORK / f"{kind}-{layer:02d}-{level}.raw", np.uint8).reshape(H >> level, W >> level, 4)
    path = WORK / f"{kind}-{layer:02d}-{level}.png"
    Image.fromarray(raw, "RGBA").save(path, compress_level=1)
    return str(path)


def encode(kind: str, first: int, srgb: bool, codec: list[str]) -> str:
    levels = range(first, LEVELS)
    files = [to_png(kind, layer, level) for level in levels for layer in range(LAYERS)]
    out = OUT / f"impostor-{kind}.ktx2"
    subprocess.run([KTX, "create", "--format", "R8G8B8A8_SRGB" if srgb else "R8G8B8A8_UNORM", "--assign-tf", "srgb" if srgb else "linear",
                    "--assign-primaries", "bt709" if srgb else "none", "--layers", str(LAYERS), "--levels", str(len(levels)),
                    *codec, *files, str(out)], check=True)
    return f"{out.name}: {out.stat().st_size / 1e6:.2f} MB"


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    colour = ["--encode", "basis-lz", "--clevel", "2", "--qlevel", "200"]
    data = ["--encode", "uastc", "--uastc-quality", "1", "--uastc-rdo", "--uastc-rdo-l", "2.0", "--zstd", "19"]
    with cf.ThreadPoolExecutor(2) as pool:
        for job in [pool.submit(encode, "albedo", 0, True, colour), pool.submit(encode, "normal", 1, False, data)]:
            print(job.result())
