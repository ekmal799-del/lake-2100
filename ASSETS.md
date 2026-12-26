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

All external textures below are verified **CC0 1.0 (Public Domain)** from Poly Haven, color-calibrated into one unified cool alpine palette (`scripts/pack-terrain-pbr.py`), and packed into multi-layer KTX2 texture arrays (`ktx v4.4.2`, UASTC Q2 + Zstd 18 + full mipmaps) for native hardware ASTC transcoding on Adreno 830.

### 4.1 External CC0 Source Materials (Packed into Terrain KTX2 Arrays)

| Layer Index & Role | Poly Haven Asset ID | Direct URL | License | Maps Used (`1k`) |
|---|---|---|---|---|
| Layer 0 — Forest Floor | `forrest_ground_01` | `https://polyhaven.com/a/forrest_ground_01` | CC0 1.0 | `diff`, `nor_gl`, `arm`, `disp` |
| Layer 1 — Alpine Moss / Grass | `aerial_grass_rock` | `https://polyhaven.com/a/aerial_grass_rock` | CC0 1.0 | `diff`, `nor_gl`, `arm`, `disp` |
| Layer 2 — Shore Gravel & Pebbles | `forest_ground_04` | `https://polyhaven.com/a/forest_ground_04` | CC0 1.0 | `diff`, `nor_gl`, `arm`, `disp` |
| Layer 3 — Damp Shore Mud | `mud_forest` | `https://polyhaven.com/a/mud_forest` | CC0 1.0 | `diff`, `nor_gl`, `arm`, `disp` |
| Layer 4 — Alpine Granite Rock | `rock_face_03` | `https://polyhaven.com/a/rock_face_03` | CC0 1.0 | `diff` (calibrated to cool grey granite), `nor_gl`, `arm`, `disp` |

### 4.2 Shipped Runtime Assets (`src/assets/`, content-hashed by Vite, and `public/`)

| Asset Path | Category | Type (CC0 / Procedural / Library) | Source & Script / Provenance | License | Format & Compression | Size (KB) | Phase Added |
|---|---|---|---|---|---|---:|---|
| `src/assets/terrain/ground-albedo-array.ktx2` | Terrain PBR | CC0 (5-layer array) | Poly Haven (Section 4.1) via `scripts/pack-terrain-pbr.py` | CC0 1.0 | `1024² × 5` `R8G8B8A8_SRGB`, UASTC Q2 + Zstd 18 + mips | `5,981.4` | Phase 2 |
| `src/assets/terrain/ground-normal-array.ktx2` | Terrain PBR | CC0 (5-layer array) | Poly Haven (Section 4.1) via `scripts/pack-terrain-pbr.py` | CC0 1.0 | `1024² × 5` `R8G8B8A8_UNORM` normalized, UASTC Q2 + Zstd 18 + mips | `6,307.3` | Phase 2 |
| `src/assets/terrain/ground-orm-array.ktx2` | Terrain PBR | CC0 (5-layer array) | Poly Haven (Section 4.1) via `scripts/pack-terrain-pbr.py` | CC0 1.0 | `512² × 5` `R8G8B8A8_UNORM` (`R=AO, G=Rough, B=Height`), UASTC Q2 + Zstd 18 + mips | `1,580.9` | Phase 2 |
| `src/assets/terrain/heightfield.bin` | Terrain Geometry | Original Procedural | `scripts/generate-terrain.mjs` (`480k` droplet hydraulic + granite thermal erosion, cliff bands, ~60 m hills, `840×840 m`) | Project Original | `1024×1024` `Uint16` raw heightfield, range `-12..72 m` | `2,048.0` | Phase 2 (Polished) |
| `src/assets/terrain/terrain-splat.ktx2` | Terrain Splat | Original Procedural | `scripts/generate-terrain.mjs` (`R=Moisture/flow, G=Sediment, B=Path, A=Cavity AO`) | Project Original | `1024²` `R8G8B8A8_UNORM`, UASTC + Zstd + mips | `1,190.8` | Phase 2 (Polished) |
| `src/assets/terrain/terrain-macro-normal.ktx2` | Terrain Macro | Original Procedural | `scripts/generate-terrain.mjs` (`RGB=world-space eroded normal`) | Project Original | `1024²` `R8G8B8A8_UNORM`, UASTC + Zstd + mips | `1,231.0` | Phase 2 (Polished) |
| `public/libs/basis/basis_transcoder.js` | Runtime Decoder | Bundled Library | Copied from `three@0.188.0/examples/jsm/libs/basis/` (100% offline PWA) | Apache-2.0 (Binomial LLC) | JavaScript glue | `56.2` | Phase 2 |
| `public/libs/basis/basis_transcoder.wasm` | Runtime Decoder | Bundled Library | Copied from `three@0.188.0/examples/jsm/libs/basis/` (100% offline PWA) | Apache-2.0 (Binomial LLC) | WebAssembly KTX2→ASTC/BC7 transcoder | `515.0` | Phase 2 |

**Total Phase 2 Runtime Assets:** `18.50 MiB` (`dist/` full build `20.2 MiB` / `21.2 MB` uncompressed — well under the `40 MB` first-playable cap).

