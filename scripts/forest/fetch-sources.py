#!/usr/bin/env python3
"""
Downloads the CC0 plant scans that pack-foliage.py needs (see ASSETS.md) into <source-dir>.

Usage: python3 scripts/forest/fetch-sources.py <source-dir>
  Writes <source-dir>/polyhaven/<asset>__<map>.<ext> and <source-dir>/ambientcg/<asset>/. Files that
  exist already are kept.
"""
from __future__ import annotations

import concurrent.futures as cf
import io
import json
import sys
import urllib.request
import zipfile
from pathlib import Path

HEADERS = {"User-Agent": "generic-client"}
# asset: (resolution, format, maps)
POLY_HAVEN = {
    "fir_tree_01": [("2k", "png", ("twig_diff", "twig_alpha")), ("1k", "jpg", ("bark_diff", "bark_nor_gl", "bark_rough"))],
    "pine_tree_01": [("2k", "png", ("twig_diff", "twig_alpha"))],
    "fern_02": [("2k", "png", ("Diffuse", "Alpha"))],
    "shrub_04": [("2k", "png", ("Diffuse", "Alpha"))],
    "searsia_lucida": [("2k", "png", ("Diffuse", "Alpha"))],
    "grass_medium_02": [("1k", "png", ("Diffuse", "Alpha"))],
    "nettle_plant": [("1k", "png", ("Diffuse", "Alpha"))],
    "periwinkle_plant": [("1k", "png", ("Diffuse", "opacity"))],
    "moss_01": [("1k", "png", ("Diffuse", "Alpha"))],
    "pine_bark": [("1k", "jpg", ("Diffuse", "nor_gl", "Rough"))],
    "sakura_bark": [("1k", "jpg", ("Diffuse", "nor_gl", "Rough"))],
    "bark_brown_01": [("1k", "jpg", ("Diffuse", "nor_gl", "Rough"))],
}
AMBIENT_CG = ("LeafSet001", "LeafSet004", "LeafSet010", "LeafSet014", "LeafSet018", "LeafSet024", "LeafSet026",
              "Foliage001", "Foliage002", "Foliage003", "PineNeedles001", "Bark011")


def get(url: str) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=120) as r:
        return r.read()


def poly_haven(out: Path, asset: str) -> list[str]:
    listing = json.loads(get(f"https://api.polyhaven.com/files/{asset}"))
    done = []
    for resolution, fmt, maps in POLY_HAVEN[asset]:
        for name in maps:
            path = out / f"{asset}__{name}.{fmt}"
            if not path.exists():
                path.write_bytes(get(listing[name][resolution][fmt]["url"]))
            done.append(path.name)
    return done


def ambient_cg(out: Path, asset: str) -> list[str]:
    folder = out / asset
    if not folder.exists():
        with zipfile.ZipFile(io.BytesIO(get(f"https://ambientcg.com/get?file={asset}_2K-JPG.zip"))) as z:
            names = [n for n in z.namelist() if n.endswith(".jpg")]
            folder.mkdir()
            for n in names:
                (folder / Path(n).name).write_bytes(z.read(n))
    return [asset]


def main() -> None:
    root = Path(sys.argv[1])
    ph, acg = root / "polyhaven", root / "ambientcg"
    ph.mkdir(parents=True, exist_ok=True)
    acg.mkdir(parents=True, exist_ok=True)
    with cf.ThreadPoolExecutor(6) as ex:
        jobs = [ex.submit(poly_haven, ph, a) for a in POLY_HAVEN] + [ex.submit(ambient_cg, acg, a) for a in AMBIENT_CG]
        for job in cf.as_completed(jobs):
            print(*job.result())


if __name__ == "__main__":
    main()
