#!/usr/bin/env python3
"""
Packs 5 verified CC0 1.0 ground PBR texture sets into 3 multi-layer KTX2 2D texture arrays
(UASTC + Zstd, full mipmaps) for WebGPU hardware ASTC transcoding. Scans missing from the source
folder (PBR_SRC_DIR) are downloaded first; KTX_BIN names the KTX-Software `ktx` program.
  Layer 0: forest_floor (Poly Haven forest_leaves_04: needles, twigs, dead leaves)
  Layer 1: moss         (ambientCG Ground037: mossy woodland soil)
  Layer 2: gravel       (forest_ground_04)
  Layer 3: mud          (mud_forest)
  Layer 4: rock         (rock_face_03, calibrated to cool alpine granite)

Outputs in src/assets/terrain/:
  - ground-albedo-array.ktx2  (1024x1024 x 5, R8G8B8A8_SRGB, UASTC + Zstd)
  - ground-normal-array.ktx2  (1024x1024 x 5, R8G8B8A8_UNORM, UASTC + Zstd, normalized)
  - ground-orm-array.ktx2     (512x512  x 5, R8G8B8A8_UNORM, R=AO, G=Roughness, B=Height)
"""
import concurrent.futures as cf
import io
import os
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image

KTX_BIN = os.environ.get("KTX_BIN", "ktx")
SRC_ROOT = Path(os.environ.get("PBR_SRC_DIR", "pbr-src"))
WORK_DIR = SRC_ROOT / "_packed_png"
OUT_DIR = Path("src/assets/terrain")

MAPS = ("diff", "nor_gl", "arm", "disp")
# (layer_name, asset_id, (r_mul, g_mul, b_mul), desat_amount, rough_bias)
# Subtle calibration unifies all 5 CC0 sources into one cool alpine summer palette
# with physically plausible reflectance and zero orange/yellow dominance (Section 6 & 11).
LAYERS = [
    ("00_forest", "forest_leaves_04", (1.0, 1.0, 1.0), 0.58, 0.04),
    ("01_moss", "Ground037", (1.0, 1.0, 1.0), 0.25, 0.42),  # scanned roughness is as glossy as wet stone
    ("02_gravel", "forest_ground_04", (0.94, 0.96, 1.00), 0.22, 0.02),
    ("03_mud", "mud_forest", (0.94, 0.95, 0.98), 0.12, -0.04),
    ("04_rock", "rock_face_03", (0.94, 0.98, 1.06), 0.68, 0.03),
]
# Layers seen from eye height: mean sRGB colour after calibration, and gain on fine contrast.
# Broad light and dark areas are evened out, or the eye finds the repeat of the tile at once.
CLOSE_UP = {"00_forest": ((98, 88, 68), 1.15), "01_moss": ((86, 91, 48), 1.1)}


def fetch(asset_id: str) -> None:
    folder = SRC_ROOT / asset_id
    folder.mkdir(parents=True, exist_ok=True)

    def get(url: str) -> bytes:
        request = urllib.request.Request(url, headers={"User-Agent": "generic-client"})
        with urllib.request.urlopen(request, timeout=120) as r:
            return r.read()

    paths = {m: folder / f"{asset_id}_{m}_1k.jpg" for m in MAPS}
    if all(p.exists() for p in paths.values()):
        return
    if asset_id.islower():
        for m, path in paths.items():
            path.write_bytes(get(f"https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/{asset_id}/{path.name}"))
        return
    with zipfile.ZipFile(io.BytesIO(get(f"https://ambientcg.com/get?file={asset_id}_1K-JPG.zip"))) as z:
        read = lambda name: z.read(f"{asset_id}_1K-JPG_{name}.jpg")  # noqa: E731
        paths["diff"].write_bytes(read("Color"))
        paths["nor_gl"].write_bytes(read("NormalGL"))
        paths["disp"].write_bytes(read("Displacement"))
        ao, rough = (Image.open(io.BytesIO(read(n))).convert("L") for n in ("AmbientOcclusion", "Roughness"))
        Image.merge("RGB", (ao, rough, Image.new("L", ao.size, 0))).save(paths["arm"], quality=95)


def broad(channel: np.ndarray, sigma: float) -> np.ndarray:
    """Gaussian blur of a tile that wraps around its edges."""
    h, w = channel.shape
    fy, fx = np.fft.fftfreq(h)[:, None], np.fft.fftfreq(w)[None, :]
    return np.real(np.fft.ifft2(np.fft.fft2(channel) * np.exp(-2 * (np.pi * sigma) ** 2 * (fx * fx + fy * fy))))


def close_up(img: Image.Image, mean, gain: float) -> Image.Image:
    a = np.asarray(img.convert("RGB"), dtype=np.float64)
    out = np.empty_like(a)
    for c in range(3):
        low = broad(a[..., c], a.shape[0] / 9)
        ratio = a[..., c] / np.maximum(low, 1) * (low / low.mean()) ** 0.3
        out[..., c] = mean[c] * (1 + (ratio / ratio.mean() - 1) * gain)
    return Image.fromarray(np.clip(out, 10, 215).astype(np.uint8)).convert("RGBA")


def level_height(img: Image.Image) -> Image.Image:
    """Even relief with a spread that lets needles and moss interlock where two layers meet."""
    a = np.asarray(img.convert("L"), dtype=np.float64)
    a = a - broad(a, a.shape[0] / 9)
    return Image.fromarray(np.clip(127 + a / max(a.std(), 1e-6) * 44, 0, 255).astype(np.uint8))


def calibrate_albedo(img: Image.Image, rgb_mul, desat: float) -> Image.Image:
    rgb = img.convert("RGB")
    px = rgb.load()
    w, h = rgb.size
    rm, gm, bm = rgb_mul
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            # Subtle desaturation toward luma to eliminate warm sandstone/olive cast
            luma = 0.299 * r + 0.587 * g + 0.114 * b
            r = r + (luma - r) * desat
            g = g + (luma - g) * desat
            b = b + (luma - b) * desat
            # Channel balance + physically plausible dielectric clamp [12..210] sRGB
            r = max(12, min(210, int(r * rm)))
            g = max(12, min(210, int(g * gm)))
            b = max(12, min(210, int(b * bm)))
            px[x, y] = (r, g, b)
    return rgb.convert("RGBA")


def pack_orm_height(arm_img: Image.Image, disp_img: Image.Image, rough_bias: float, size: int) -> Image.Image:
    arm = arm_img.convert("RGB").resize((size, size), Image.Resampling.LANCZOS)
    disp = disp_img.convert("L").resize((size, size), Image.Resampling.LANCZOS)
    ao_ch, rough_ch, _ = arm.split()
    if abs(rough_bias) > 1e-4:
        bias_u8 = int(round(rough_bias * 255.0))
        rough_ch = rough_ch.point(lambda v: max(35, min(248, v + bias_u8)))
    alpha = Image.new("L", (size, size), 255)
    return Image.merge("RGBA", (ao_ch, rough_ch, disp, alpha))


def run_ktx(args: list[str]) -> None:
    cmd = [KTX_BIN, "create", *args]
    print("Running:", " ".join(cmd[:10]), "...")
    subprocess.run(cmd, check=True)


def main() -> None:
    if shutil.which(KTX_BIN) is None:
        sys.exit(f"Missing ktx program: {KTX_BIN}")
    with cf.ThreadPoolExecutor(5) as pool:
        list(pool.map(fetch, [layer[1] for layer in LAYERS]))
    WORK_DIR.mkdir(parents=True, exist_ok=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    albedo_pngs: list[str] = []
    normal_pngs: list[str] = []
    orm_pngs: list[str] = []

    for label, asset_id, rgb_mul, desat, rough_bias in LAYERS:
        folder = SRC_ROOT / asset_id
        diff_src = Image.open(folder / f"{asset_id}_diff_1k.jpg")
        nor_src = Image.open(folder / f"{asset_id}_nor_gl_1k.jpg")
        arm_src = Image.open(folder / f"{asset_id}_arm_1k.jpg")
        disp_src = Image.open(folder / f"{asset_id}_disp_1k.jpg")

        albedo_out = WORK_DIR / f"{label}_albedo.png"
        normal_out = WORK_DIR / f"{label}_normal.png"
        orm_out = WORK_DIR / f"{label}_orm.png"

        albedo = calibrate_albedo(diff_src.resize((1024, 1024), Image.Resampling.LANCZOS), rgb_mul, desat)
        if label in CLOSE_UP:
            albedo = close_up(albedo, *CLOSE_UP[label])
            disp_src = level_height(disp_src)
        albedo.save(albedo_out, optimize=True)
        nor_src.convert("RGBA").resize((1024, 1024), Image.Resampling.LANCZOS).save(
            normal_out, optimize=True
        )
        pack_orm_height(arm_src, disp_src, rough_bias, 512).save(orm_out, optimize=True)

        albedo_pngs.append(str(albedo_out))
        normal_pngs.append(str(normal_out))
        orm_pngs.append(str(orm_out))
        print(f"Prepared layer {label} ({asset_id})")

    jobs = [[
        "--format", "R8G8B8A8_SRGB",
        "--assign-tf", "srgb",
        "--assign-primaries", "bt709",
        "--layers", "5",
        "--generate-mipmap",
        "--encode", "uastc",
        "--uastc-quality", "2",
        "--zstd", "18",
        *albedo_pngs,
        str(OUT_DIR / "ground-albedo-array.ktx2"),
    ], [
        "--format", "R8G8B8A8_UNORM",
        "--assign-tf", "linear",
        "--assign-primaries", "none",
        "--layers", "5",
        "--generate-mipmap",
        "--normalize",
        "--encode", "uastc",
        "--uastc-quality", "2",
        "--zstd", "18",
        *normal_pngs,
        str(OUT_DIR / "ground-normal-array.ktx2"),
    ], [
        "--format", "R8G8B8A8_UNORM",
        "--assign-tf", "linear",
        "--assign-primaries", "none",
        "--layers", "5",
        "--generate-mipmap",
        "--encode", "uastc",
        "--uastc-quality", "2",
        "--zstd", "18",
        *orm_pngs,
        str(OUT_DIR / "ground-orm-array.ktx2"),
    ]]
    with cf.ThreadPoolExecutor(3) as pool:
        list(pool.map(run_ktx, jobs))

    print("\nEncoded KTX2 terrain arrays:")
    for f in sorted(OUT_DIR.glob("ground-*.ktx2")):
        print(f"  {f.name}: {f.stat().st_size / 1024:.1f} KB")


if __name__ == "__main__":
    main()
