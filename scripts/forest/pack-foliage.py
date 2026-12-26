#!/usr/bin/env python3
"""
Packs CC0 plant scans (Poly Haven, ambientCG; see ASSETS.md) into the KTX2 texture arrays of the forest.

Usage: python3 scripts/forest/pack-foliage.py <source-dir> [plants|trees]
  <source-dir>/polyhaven/<asset>__<map>.(png|jpg) and <source-dir>/ambientcg/<asset>/ as fetched by
  fetch-sources.py. Needs numpy, Pillow and KTX-Software 4.4 (KTX_BIN, default `ktx` on PATH).

Outputs in src/assets/forest/ (FOREST_OUT_DIR):
  tree-albedo.ktx2    1024^2 x 12  sRGB colour + coverage
  tree-detail.ktx2     512^2 x 12  R,G = tangent normal, B = roughness, A = light transmission
  plant-albedo.ktx2   1024^2 x 7   sRGB colour + coverage (undergrowth)
and, for the impostor bake, <work>/tree-<layer>.rgba (linear float32, 1024^2 x 4) in FOREST_WORK_DIR.

Mip levels are built here instead of by ktx: colour is averaged premultiplied (no dark halos) and the
coverage of cut-out layers is rescaled per level, so distant foliage neither thins out nor darkens.
"""
from __future__ import annotations

import concurrent.futures as cf
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

import foliage_layers as trees
import understory_layers as under
from foliage_canvas import dilate_color, height_to_normal, linear_to_srgb

SIZE = 1024
DETAIL = 512
OUT = Path(os.environ.get("FOREST_OUT_DIR", "src/assets/forest"))
WORK = Path(os.environ.get("FOREST_WORK_DIR", Path(tempfile.gettempdir()) / "lake-2100-forest-bake"))
KTX = os.environ.get("KTX_BIN", "ktx")
ALPHA_REF = 0.45  # must equal FOLIAGE_ALPHA_REF in src/vegetation/forest-format.ts

# Layer order is shared with src/vegetation/forest-format.ts (TREE_LAYER / PLANT_LAYER).
# Third column: mean linear luminance the layer is calibrated to (reflectance of real summer foliage).
FOLIAGE = [("spruce", trees.spruce_layer, 0.050), ("larch", trees.larch_layer, 0.092), ("pine", trees.pine_layer, 0.056),
           ("birch", trees.birch_layer, 0.090), ("alder", trees.alder_layer, 0.074), ("maple", trees.maple_layer, 0.078)]
BARK = ["bark-spruce", "bark-pine", "bark-birch", "bark-grey", "deadwood", "end-grain"]
UNDER = [("fern", under.fern_layer, 0.078), ("blade", under.blade_layer, 0.100), ("clump", under.clump_layer, 0.088),
         ("shrub", under.shrub_layer, 0.074), ("herb", under.herb_layer, 0.078), ("reed", under.reed_layer, 0.110),
         ("litter", under.litter_layer, 0.050)]
LUMA = np.array([0.2126, 0.7152, 0.0722], np.float32)


def half(x: np.ndarray) -> np.ndarray:
    h, w = x.shape[0] // 2, x.shape[1] // 2
    return x.reshape(h, 2, w, 2, *x.shape[2:]).mean(axis=(1, 3))


def save(arr: np.ndarray, path: Path) -> str:
    Image.fromarray((np.clip(arr, 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA").save(path, compress_level=1)
    return str(path)


def albedo_mips(rgb: np.ndarray, a: np.ndarray, name: str, cutout: bool) -> list[str]:
    """rgb linear and straight (already bled outwards), a = coverage."""
    files, level = [], 0
    pm, cov = rgb * a[..., None], a
    target = float((a > ALPHA_REF).mean())
    spread = rgb
    while True:
        alpha = cov
        if cutout and level > 0 and target > 0:
            lo, hi = 0.25, 6.0
            for _ in range(18):
                mid = (lo + hi) / 2
                lo, hi = (mid, hi) if float((cov * mid > ALPHA_REF).mean()) < target else (lo, mid)
            alpha = np.clip(cov * (lo + hi) / 2, 0, 1)
        col = np.where(cov[..., None] > 0.02, pm / np.maximum(cov[..., None], 0.02), spread)
        files.append(save(np.dstack([linear_to_srgb(col), alpha if cutout else np.ones_like(alpha)]), WORK / f"{name}-{level}.png"))
        if pm.shape[0] == 4:
            return files
        pm, cov, spread, level = half(pm), half(cov), half(spread), level + 1


def detail_mips(n: np.ndarray, rough: np.ndarray, trans: np.ndarray, name: str) -> list[str]:
    files, level = [], 0
    while True:
        u = n / np.maximum(np.linalg.norm(n, axis=2, keepdims=True), 1e-4)
        files.append(save(np.dstack([u[..., 0] * 0.5 + 0.5, u[..., 1] * 0.5 + 0.5, rough, trans]), WORK / f"{name}-{level}.png"))
        if n.shape[0] == 4:
            return files
        n, rough, trans, level = half(n), half(rough), half(trans), level + 1


def bake_foliage(job) -> tuple[str, list[str], list[str]]:
    name, src, luma, detail = job
    fn = dict((n, f) for n, f, _ in [*FOLIAGE, *UNDER])[name]
    canvas = fn(src)
    c = canvas.downsample(2)
    rgb = dilate_color(c.rgb, c.a)
    mean = float((c.rgb @ LUMA).sum() / max(c.a.sum(), 1))
    rgb = np.clip(rgb * (luma / mean), 0, 0.8).astype(np.float32)
    cov = np.clip(c.a, 0, 1)
    albedo = albedo_mips(rgb, cov, f"albedo-{name}", True)
    if not detail:
        return name, albedo, []
    np.dstack([rgb, cov]).astype(np.float32).tofile(WORK / f"tree-{name}.rgba")
    d = c.downsample(2)
    normal = height_to_normal(d.height, 2.2)
    trans = np.clip(np.exp(-0.85 * np.maximum(d.thick / np.maximum(d.a, 0.05) - 1.0, 0.0)), 0.05, 1.0)
    return name, albedo, detail_mips(normal, np.full(d.a.shape, 0.62, np.float32), trans.astype(np.float32), f"detail-{name}")


def bake_bark(job) -> tuple[str, list[str], list[str]]:
    name, src = job
    p = "polyhaven/"
    if name == "bark-spruce":
        b, luma = trees.bark(src, p + "fir_tree_01__bark_diff.jpg", p + "fir_tree_01__bark_nor_gl.jpg", p + "fir_tree_01__bark_rough.jpg", SIZE, sat=0.75, gain=(1.0, 0.98, 0.94)), 0.085
    elif name == "bark-pine":
        b, luma = trees.bark(src, p + "pine_bark__Diffuse.jpg", p + "pine_bark__nor_gl.jpg", p + "pine_bark__Rough.jpg", SIZE, sat=0.55), 0.115
    elif name == "bark-birch":
        b, luma = trees.birch_bark(src, SIZE), 0.36
    elif name == "bark-grey":
        d = "ambientcg/Bark011/Bark011_2K-JPG_"
        b, luma = trees.bark(src, d + "Color.jpg", d + "NormalGL.jpg", d + "Roughness.jpg", SIZE, sat=0.5, gamma=1.5), 0.135
    elif name == "deadwood":
        b, luma = trees.bark(src, p + "bark_brown_01__Diffuse.jpg", p + "bark_brown_01__nor_gl.jpg", p + "bark_brown_01__Rough.jpg", SIZE, sat=0.16, gain=(1.0, 0.98, 0.95)), 0.17
    else:
        b, luma = trees.end_grain(SIZE), 0.15
    rgb = np.clip(b["rgb"] * (luma / float((b["rgb"] @ LUMA).mean())), 0, 0.85).astype(np.float32)
    one = np.ones(rgb.shape[:2], np.float32)
    np.dstack([rgb, one]).astype(np.float32).tofile(WORK / f"tree-{name}.rgba")
    return name, albedo_mips(rgb, one, f"albedo-{name}", False), detail_mips(half(b["normal"]), half(b["rough"]), np.zeros((DETAIL, DETAIL), np.float32), f"detail-{name}")


def encode(out: Path, layers: list[list[str]], srgb: bool, codec: list[str]) -> str:
    levels = len(layers[0])
    files = [layer[i] for i in range(levels) for layer in layers]  # ktx order: level, then layer
    subprocess.run([KTX, "create", "--format", "R8G8B8A8_SRGB" if srgb else "R8G8B8A8_UNORM", "--assign-tf", "srgb" if srgb else "linear",
                    "--assign-primaries", "bt709" if srgb else "none", "--layers", str(len(layers)), "--levels", str(levels),
                    *codec, *files, str(out)], check=True)
    return f"{out.name}: {out.stat().st_size / 1e6:.2f} MB"


def main() -> None:
    src = Path(sys.argv[1]).resolve()
    OUT.mkdir(parents=True, exist_ok=True)
    WORK.mkdir(parents=True, exist_ok=True)
    order = [*[n for n, _, _ in FOLIAGE], *BARK]
    only = sys.argv[2] if len(sys.argv) > 2 else ""
    trees, plants = only != "plants", only != "trees"
    with cf.ProcessPoolExecutor(os.cpu_count()) as ex:
        jobs = [ex.submit(bake_foliage, (n, src, l, True)) for n, _, l in FOLIAGE if trees]
        jobs += [ex.submit(bake_foliage, (n, src, l, False)) for n, _, l in UNDER if plants]
        jobs += [ex.submit(bake_bark, (n, src)) for n in BARK if trees]
        done = {r[0]: r for r in (j.result() for j in jobs)}
    # Colour uses the supercompressed BasisLZ codec (a quarter of the UASTC download at no visible loss on
    # leaves); the normal/roughness/transmission data needs independent channels, hence UASTC.
    colour = ["--encode", "basis-lz", "--clevel", "2", "--qlevel", os.environ.get("FOREST_QUALITY", "200")]
    data = ["--encode", "uastc", "--uastc-quality", "2", "--uastc-rdo", "--uastc-rdo-l", "0.75", "--zstd", "19"]
    if trees:
        print(encode(OUT / "tree-albedo.ktx2", [done[n][1] for n in order], True, colour))
        print(encode(OUT / "tree-detail.ktx2", [done[n][2] for n in order], False, data))
    if plants:
        print(encode(OUT / "plant-albedo.ktx2", [done[n][1] for n, _, _ in UNDER], True, colour))


if __name__ == "__main__":
    main()
