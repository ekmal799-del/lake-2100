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

All external textures below are verified **CC0 1.0 (Public Domain)** from Poly Haven and ambientCG, color-calibrated into one unified cool alpine palette (`scripts/pack-terrain-pbr.py`), and packed into multi-layer KTX2 texture arrays (`ktx v4.4.2`, UASTC Q2 + Zstd 18 + full mipmaps) for native hardware ASTC transcoding on Adreno 830.

### 4.1 External CC0 Source Materials (Packed into Terrain KTX2 Arrays)

| Layer Index & Role | Asset ID | Direct URL | License | Maps Used (`1k`) |
|---|---|---|---|---|
| Layer 0 — Forest Floor | `forest_leaves_04` (Poly Haven) | `https://polyhaven.com/a/forest_leaves_04` | CC0 1.0 | `diff` (desaturated, evened out), `nor_gl`, `arm`, `disp` |
| Layer 1 — Moss & Woodland Soil | `Ground037` (ambientCG) | `https://ambientcg.com/a/Ground037` | CC0 1.0 | `Color` (evened out), `NormalGL`, `AmbientOcclusion`, `Roughness`, `Displacement` |
| Layer 2 — Shore Gravel & Pebbles | `forest_ground_04` | `https://polyhaven.com/a/forest_ground_04` | CC0 1.0 | `diff`, `nor_gl`, `arm`, `disp` |
| Layer 3 — Damp Shore Mud | `mud_forest` | `https://polyhaven.com/a/mud_forest` | CC0 1.0 | `diff`, `nor_gl`, `arm`, `disp` |
| Layer 4 — Alpine Granite Rock | `rock_face_03` | `https://polyhaven.com/a/rock_face_03` | CC0 1.0 | `diff` (calibrated to cool grey granite), `nor_gl`, `arm`, `disp` |

### 4.2 Shipped Runtime Assets (`src/assets/`, content-hashed by Vite, and `public/`)

| Asset Path | Category | Type (CC0 / Procedural / Library) | Source & Script / Provenance | License | Format & Compression | Size (KB) | Phase Added |
|---|---|---|---|---|---|---:|---|
| `src/assets/terrain/ground-albedo-array.ktx2` | Terrain PBR | CC0 (5-layer array) | Poly Haven + ambientCG (Section 4.1) via `scripts/pack-terrain-pbr.py` | CC0 1.0 | `1024² × 5` `R8G8B8A8_SRGB`, UASTC Q2 + Zstd 18 + mips | `5,988.4` | Phase 2 (layers 0–1 replaced in Phase 4) |
| `src/assets/terrain/ground-normal-array.ktx2` | Terrain PBR | CC0 (5-layer array) | Poly Haven + ambientCG (Section 4.1) via `scripts/pack-terrain-pbr.py` | CC0 1.0 | `1024² × 5` `R8G8B8A8_UNORM` normalized, UASTC Q2 + Zstd 18 + mips | `6,250.5` | Phase 2 (layers 0–1 replaced in Phase 4) |
| `src/assets/terrain/ground-orm-array.ktx2` | Terrain PBR | CC0 (5-layer array) | Poly Haven + ambientCG (Section 4.1) via `scripts/pack-terrain-pbr.py` | CC0 1.0 | `512² × 5` `R8G8B8A8_UNORM` (`R=AO, G=Rough, B=Height`), UASTC Q2 + Zstd 18 + mips | `1,533.7` | Phase 2 (layers 0–1 replaced in Phase 4) |
| `src/assets/terrain/heightfield.bin` | Terrain Geometry | Original Procedural | `scripts/generate-terrain.mjs` (`480k` droplet hydraulic + granite thermal erosion, cliff bands, ~60 m hills, `840×840 m`) | Project Original | `1024×1024` `Uint16` raw heightfield, range `-12..72 m` | `2,048.0` | Phase 2 (Polished) |
| `src/assets/terrain/terrain-splat.ktx2` | Terrain Splat | Original Procedural | `scripts/generate-terrain.mjs` (`R=Moisture/flow, G=Sediment, B=Path, A=Cavity AO`) | Project Original | `1024²` `R8G8B8A8_UNORM`, UASTC + Zstd + mips | `1,190.8` | Phase 2 (Polished) |
| `src/assets/terrain/terrain-macro-normal.ktx2` | Terrain Macro | Original Procedural | `scripts/generate-terrain.mjs` (`RGB=world-space eroded normal`) | Project Original | `1024²` `R8G8B8A8_UNORM`, UASTC + Zstd + mips | `1,231.0` | Phase 2 (Polished) |
| `public/libs/basis/basis_transcoder.js` | Runtime Decoder | Bundled Library | Copied from `three@0.188.0/examples/jsm/libs/basis/` (100% offline PWA) | Apache-2.0 (Binomial LLC) | JavaScript glue | `56.2` | Phase 2 |
| `public/libs/basis/basis_transcoder.wasm` | Runtime Decoder | Bundled Library | Copied from `three@0.188.0/examples/jsm/libs/basis/` (100% offline PWA) | Apache-2.0 (Binomial LLC) | WebAssembly KTX2→ASTC/BC7 transcoder | `515.0` | Phase 2 |


### 4.3 External CC0 Plant Scans (Phase 4, packed by `scripts/forest/`)

Downloaded by `scripts/forest/fetch-sources.py`; the scans themselves are not shipped, only the packed arrays in 4.4.

| Asset | Source | Direct URL | License | Used for |
|---|---|---|---|---|
| `fir_tree_01` | Poly Haven | `https://polyhaven.com/a/fir_tree_01` | CC0 1.0 | spruce twigs and bark |
| `pine_tree_01` | Poly Haven | `https://polyhaven.com/a/pine_tree_01` | CC0 1.0 | pine twigs |
| `fern_02` | Poly Haven | `https://polyhaven.com/a/fern_02` | CC0 1.0 | fern fronds |
| `grass_medium_02` | Poly Haven | `https://polyhaven.com/a/grass_medium_02` | CC0 1.0 | dry grass and straw blades |
| `shrub_04` | Poly Haven | `https://polyhaven.com/a/shrub_04` | CC0 1.0 | shrub shoots |
| `periwinkle_plant` | Poly Haven | `https://polyhaven.com/a/periwinkle_plant` | CC0 1.0 | shrub shoots |
| `nettle_plant` | Poly Haven | `https://polyhaven.com/a/nettle_plant` | CC0 1.0 | nettles |
| `searsia_lucida` | Poly Haven | `https://polyhaven.com/a/searsia_lucida` | CC0 1.0 | fallen twigs |
| `moss_01` | Poly Haven | `https://polyhaven.com/a/moss_01` | CC0 1.0 | moss cushions |
| `pine_bark` | Poly Haven | `https://polyhaven.com/a/pine_bark` | CC0 1.0 | pine bark |
| `sakura_bark` | Poly Haven | `https://polyhaven.com/a/sakura_bark` | CC0 1.0 | birch bark relief |
| `bark_brown_01` | Poly Haven | `https://polyhaven.com/a/bark_brown_01` | CC0 1.0 | dead wood |
| `LeafSet001` | ambientCG | `https://ambientcg.com/a/LeafSet001` | CC0 1.0 | birch, shrub and fallen leaves |
| `LeafSet004` | ambientCG | `https://ambientcg.com/a/LeafSet004` | CC0 1.0 | heart-shaped herb leaves |
| `LeafSet010` | ambientCG | `https://ambientcg.com/a/LeafSet010` | CC0 1.0 | maple leaves |
| `LeafSet014` | ambientCG | `https://ambientcg.com/a/LeafSet014` | CC0 1.0 | birch leaves |
| `LeafSet018` | ambientCG | `https://ambientcg.com/a/LeafSet018` | CC0 1.0 | ribbed herb leaves |
| `LeafSet024` | ambientCG | `https://ambientcg.com/a/LeafSet024` | CC0 1.0 | alder and fallen leaves |
| `LeafSet026` | ambientCG | `https://ambientcg.com/a/LeafSet026` | CC0 1.0 | lobed herb leaves |
| `Foliage001` | ambientCG | `https://ambientcg.com/a/Foliage001` | CC0 1.0 | green grass, sedge and reed blades |
| `Foliage002` | ambientCG | `https://ambientcg.com/a/Foliage002` | CC0 1.0 | seed heads |
| `Foliage003` | ambientCG | `https://ambientcg.com/a/Foliage003` | CC0 1.0 | seed heads |
| `PineNeedles001` | ambientCG | `https://ambientcg.com/a/PineNeedles001` | CC0 1.0 | needle litter |
| `Bark011` | ambientCG | `https://ambientcg.com/a/Bark011` | CC0 1.0 | alder and maple bark |

### 4.4 Shipped Forest Assets (`src/assets/forest/`)

Tree, undergrowth and dead-wood shapes are generated in the browser from code (`src/vegetation/generator/`); no model files are downloaded. Larch needles are drawn by code.

| File | Content | Script | Format | Size (KB) |
|---|---|---|---|---:|
| `tree-albedo.ktx2` | 12 layers: six foliage sprays, four barks, dead wood, end grain | `pack-foliage.py` | `1024²` sRGB, BasisLZ | `2,678.5` |
| `tree-detail.ktx2` | same layers: normal, roughness, light transmission | `pack-foliage.py` | `512²`, UASTC + Zstd | `2,263.2` |
| `plant-albedo.ktx2` | 7 layers: fern, blades, tufts, shrubs, herbs, reeds, litter | `pack-foliage.py` | `1024²` sRGB, BasisLZ | `1,588.7` |
| `impostor-albedo.ktx2` | far trees: 28 individuals × 8 azimuths × 3 elevations | `bake-impostors.ts`, `pack-impostors.py` | `1024×768 × 28` sRGB | `3,891.4` |
| `impostor-normal.ktx2` | far trees: normal and crown visibility | `bake-impostors.ts`, `pack-impostors.py` | `512×384 × 28` | `4,027.3` |
| `forest-layout.dat` | 17 thousand trees, 380 pieces of dead wood, undergrowth cover map | `layout.ts` | gzip binary | `381.5` |

**Whole build (Phase 4):** `36.3 MB` on disk (`dist/`, uncompressed), of which `15.2 MB` forest and `18.7 MB` terrain; limit for the first playable download is `40 MB`.
