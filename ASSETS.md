# Lake 2100 — Assets Ledger (`ASSETS.md`)

## 1. Licensing & Provenance Policy (Section 11)

- Every external asset MUST be **CC0 (Public Domain)** from trusted sources (e.g., [Poly Haven](https://polyhaven.com), [ambientCG](https://ambientcg.com)) or **original procedural/authored** in this repository.
- No assets with ambiguous licences, attribution-incompatible terms, watermarks, or copied real-world buildings/logos/book titles.
- Every external asset added from Phase 2 onward MUST be recorded in Section 4 below with exact name, source, direct URL, license, compression format, and byte size.

## 2. Verified Library Reachability (Phase 0 Check — 2026-12-24)

| Source | Endpoint Checked | HTTP Status | License |
|---|---|---:|---|
| Poly Haven | `https://api.polyhaven.com/assets?t=textures` | `200 OK` | CC0 1.0 |
| ambientCG | `https://ambientcg.com/api/v2/full_json?limit=1` | `200 OK` | CC0 1.0 |

## 3. Unified Scale, Texel Density & Material Calibration Standard

To prevent any asset from looking foreign to the scene (Section 11):
- **Scale:** `1.0 unit = 1.0 m`, Y-up, real-world dimensions verified against 1.70 m eye height.
- **Texel Density Targets:**
  - Hero interior surfaces (50 cm inspection: timber slab, hearth stone, mineral ceramic, fabrics, bronze): `~1024 px/m` (`2048²` KTX2 UASTC → ASTC 4×4).
  - Exterior architecture & boardwalk: `~512 px/m` (`1024²`–`2048²` KTX2 UASTC → ASTC 4×4/6×6).
  - Terrain ground materials (forest floor, moss, gravel, mud, rock): `~256 px/m` macro + micro detail blending (zero visible tiling via stochastic/triplanar & dual-scale mixing).
  - Foliage & far impostors: `1024²` KTX2 ETC1S/UASTC atlases with alpha-coverage preserved mipmaps.
- **PBR Albedo Calibration:**
  - Natural dielectric albedo clamped to physically plausible reflectance (`sRGB ~0.04–0.80`; dark soil/bark never crushed pure black, pale ceramic/stone never clipped white).
  - Neutral/cool alpine color harmony (natural greens, blue-greys, pale laminated timber, local stone; no oversaturated orange/yellow casts).
- **Compression:**
  - Geometry: `.glb` with Meshopt (`EXT_meshopt_compression`).
  - Textures: `.ktx2` (UASTC + Zstd for normals/ORM/hero albedo; ETC1S for secondary/far textures), transcoded at runtime to native ASTC by `KTX2Loader`.

## 4. Asset Registry

*Phase 0 complete — no scene assets added yet. Entries will be added starting in Phase 2.*

| Asset ID | Category | Type (CC0 / Procedural) | Source & Direct URL | License | Format & Compression | Size (KB) | Phase Added |
|---|---|---|---|---|---|---:|---|
| *(none yet)* | — | — | — | — | — | `0` | — |
