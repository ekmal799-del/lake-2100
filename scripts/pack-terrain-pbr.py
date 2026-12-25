#!/usr/bin/env python3
"""
Packs 5 verified CC0 1.0 Poly Haven alpine ground PBR texture sets into 3 multi-layer
KTX2 2D texture arrays (UASTC + Zstd, full mipmaps) for WebGPU hardware ASTC transcoding:
  Layer 0: forest_floor (forrest_ground_01)
  Layer 1: moss         (aerial_grass_rock)
  Layer 2: gravel       (forest_ground_04)
  Layer 3: mud          (mud_forest)
  Layer 4: rock         (rock_face_03, calibrated to cool alpine granite)

Outputs in public/assets/terrain/:
  - ground-albedo-array.ktx2  (1024x1024 x 5, R8G8B8A8_SRGB, UASTC + Zstd)
  - ground-normal-array.ktx2  (1024x1024 x 5, R8G8B8A8_UNORM, UASTC + Zstd, normalized)
  - ground-orm-array.ktx2     (512x512  x 5, R8G8B8A8_UNORM, R=AO, G=Roughness, B=Height)
"""
import os
import subprocess
import sys
from pathlib import Path
from PIL import Image

KTX_BIN = os.environ.get("KTX_BIN", "/home/antigravity/.local/ktx/bin/ktx")
SRC_ROOT = Path(
    os.environ.get(
        "PBR_SRC_DIR",
        "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/3ef1a5be-612b-4172-824e-4b7a76e090d9/scratch/pbr-src",
    )
)
WORK_DIR = SRC_ROOT / "_packed_png"
OUT_DIR = Path("public/assets/terrain")

# (layer_name, polyhaven_id, (r_mul, g_mul, b_mul), desat_amount, rough_bias)
# Subtle calibration unifies all 5 CC0 sources into one cool alpine summer palette
# with physically plausible reflectance and zero orange/yellow dominance (Section 6 & 11).
LAYERS = [
    ("00_forest", "forrest_ground_01", (0.86, 0.94, 0.88), 0.14, 0.04),
    ("01_moss", "aerial_grass_rock", (0.76, 0.94, 0.84), 0.12, 0.04),
    ("02_gravel", "forest_ground_04", (0.94, 0.96, 1.00), 0.22, 0.02),
    ("03_mud", "mud_forest", (0.94, 0.95, 0.98), 0.12, -0.04),
    ("04_rock", "rock_face_03", (0.94, 0.98, 1.06), 0.68, 0.03),
]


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
    if not Path(KTX_BIN).exists():
        sys.exit(f"Missing ktx binary at {KTX_BIN}")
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

        calibrate_albedo(diff_src.resize((1024, 1024), Image.Resampling.LANCZOS), rgb_mul, desat).save(
            albedo_out, optimize=True
        )
        nor_src.convert("RGBA").resize((1024, 1024), Image.Resampling.LANCZOS).save(
            normal_out, optimize=True
        )
        pack_orm_height(arm_src, disp_src, rough_bias, 512).save(orm_out, optimize=True)

        albedo_pngs.append(str(albedo_out))
        normal_pngs.append(str(normal_out))
        orm_pngs.append(str(orm_out))
        print(f"Prepared layer {label} ({asset_id})")

    run_ktx([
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
    ])

    run_ktx([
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
    ])

    run_ktx([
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
    ])

    print("\nEncoded KTX2 terrain arrays:")
    for f in sorted(OUT_DIR.glob("ground-*.ktx2")):
        print(f"  {f.name}: {f.stat().st_size / 1024:.1f} KB")


if __name__ == "__main__":
    main()
