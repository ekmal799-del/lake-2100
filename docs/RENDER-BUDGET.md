# Lake 2100 — Per-Pass Render, Memory & Download Budgets

**Target Hardware:** OnePlus Pad 3 — `3392 × 2400` native, Snapdragon 8 Elite, **Adreno 830** (tile-based deferred renderer / TBDR), up to `144 Hz`, Chrome on Android (WebGPU).  
**Secondary Hardware:** OnePlus 15R — adapts dynamically at runtime from real viewport dimensions and GPU timing.  
**Thermal Horizon:** All budgets are tuned for **Minute 10 sustained load** (thermal equilibrium), not Minute 1 burst clocks.

> **Important Note (Rule 5):** All GPU millisecond values below are **design budgets (targets)** to guide implementation and pass structure. Actual measured timings will be populated exclusively from user-submitted OnePlus Pad 3 benchmark reports starting in Phase 1.

---

## 1. Contract Ceilings (Section 9)

| Metric | Performance Mode | Quality Mode |
|---|---|---|
| Target frame rate (nominal / 144 Hz divisor) | **60 fps** (`72 fps` = 144/2 if sustained, else `48 fps` = 144/3) | **30 fps** (`36 fps` = 144/4 if sustained, else `24 fps` = 144/6) |
| **Max GPU frame time on Pad 3** | **≤ 13.0 ms** | **≤ 27.0 ms** |
| Starting internal resolution | `1696 × 1200` (`0.50×` per axis) | `2205 × 1560` (`0.65×` per axis) |
| Dynamic resolution range (per axis) | `0.42` – `0.60` (`1425×1008` to `2035×1440`) | `0.55` – `0.80` (`1866×1320` to `2714×1920`) |
| Triangles in view | **≤ 1,200,000** | **≤ 2,500,000** |
| Draw calls per frame | **≤ 250** | **≤ 400** |
| Peak GPU memory (both modes) | **≤ 900 MB** | **≤ 900 MB** |
| First playable download | **≤ 40 MB** | **≤ 40 MB** |
| Total download (all streamed assets) | **≤ 150 MB** | **≤ 150 MB** |

---

## 2. Per-Pass GPU Frame Budget Breakdown (Adreno 830 TBDR)

Every pass is structured to minimize render-target switches, preserve on-chip GMEM tile residency, and keep MSAA disabled (`samples: 0`, because `TAAUNode` provides temporal supersampling).

| # | Pass | Target / Resolution | Perf Budget (ms) | Quality Budget (ms) | Notes & Adreno TBDR Optimizations |
|---|---|---|---:|---:|---|
| 1 | **GPU Compute** (frustum/distance culling, wind/ripple sim, rain particles) | Storage buffers + `256²` / `512²` ripple ping-pong | `0.6` | `1.0` | Runs before render passes so compute-to-graphics barrier happens once per frame. Ripple sim skips update when camera >120 m from shore and weather is dry. |
| 2 | **Shadow Maps (Cached CSM)** | Perf: 3 cascades (`1024²`, `1024²`, `1024²` cached) <br> Qual: 4 cascades (`2048²`, `1536²`, `1024²` cached, `1024²` cached) | `1.5` | `3.2` | `CachedCSMShadowNode` updates cascades 0–1 live and staggers distant cascade(s) on camera/sun delta thresholds. Only opaque trunks/architecture/terrain cast shadows; grass & small undergrowth never cast shadows. |
| 3 | **Lake Planar Reflection** | Perf: `0.35×` (`~594×420` of internal, `HalfFloatType` / `RGBA8`) <br> Qual: `0.50×` (`~1102×780` of internal) | `1.2` | `2.6` | Renders `REFLECTION_LAYER` only (sky, terrain, far ridges, exterior shell, tree crowns/impostors; skips undergrowth, grass, interior clutter, and shadow map re-renders). Skipped completely when lake bounding box is outside camera frustum (e.g. deep interior facing south). |
| 4 | **Main Scene Pass — Opaque + Cutout Foliage** (MRT: `output` `RGBA16F` + `velocity` `RG16F` + `depth32float` reversed-Z) | Perf: `1696×1200` (DRS `0.42–0.60`) <br> Qual: `2205×1560` (DRS `0.55–0.80`) | `5.2` | `11.0` | Single render pass on Adreno GMEM! `velocity` forced to `THREE.RGFormat` (halves MRT bandwidth). Front-to-back sorting for opaque architecture/terrain/trunks + tight leaf cluster geometry (no huge alpha-transparent quads) to minimize Adreno Early-Z rejection and foliage overdraw. Static meshes packed into `BundleGroup`. |
| 5 | **Water Surface & Transparent Architectural Glass** (same render pass or minimal depth-copy resolve) | Internal resolution | `1.6` | `3.4` | Samples pre-water opaque scene color + linear depth once for clear 2.5 m shallows refraction/absorption, combines planar reflection + Fresnel + ripple normal perturbation + traveling wind roughness patches. Structural glass uses pre-integrated IBL + tinted transmission without multi-bounce RT switches. |
| 6 | **Ambient Occlusion (Quality only / lightweight contact)** | Perf: baked/vertex + material AO (`0.0` full-screen pass) <br> Qual: Half-res GTAO + bilateral blur | `0.0` | `1.8` | Eliminating a full-screen SSAO/GTAO pass in Performance mode saves 2 render-target switches and significant memory bandwidth on Adreno. |
| 7 | **TAAU Resolve & Upscale** (`TAAUNode`, 9-tap Lanczos2) | Internal → Native `3392×2400` (or capped display buffer) | `1.6` | `2.2` | Combines temporal anti-aliasing + upscaling in **one** pass. Note: If native `3392×2400` (`8.14 Mpx`) output resolve exceeds budget on Pad 3 under sustained heat, we measure first via `GPUTimer` and evaluate capping canvas DPR output to `~2544×1800` (explicitly reported if ever needed — no silent cuts). |
| 8 | **Final Composite** (Adaptive exposure, subtle RCAS sharpen, AgX/ACESFilmic tonemap, dithering, atmospheric grading) | Native output | `0.7` | `1.0` | Merged into the `RenderPipeline` final output pass (`renderOutput`) to avoid separate bloom/color-grading/sharpen full-screen bounces. Subtle bloom only if strictly needed for sun specular/night lights, never heavy. |
| 9 | **Safety Headroom** (thermal drift & worst-case view margin) | — | `0.6` | `0.8` | Reserved for Minute-10 clock drop and rain/mist transitions. |
| | **TOTAL GPU BUDGET** | | **13.0 ms** | **27.0 ms** | **Meets Section 9 (`≤13 ms` / `≤27 ms`)** |

---

## 3. Draw Call & Triangle Allocation (Worst-Case Frame in View)

Worst-case benchmark camera: looking across the lake toward the main building with dense shoreline forest and distant ridges in view simultaneously.

| Subsystem | Perf Draw Calls | Perf Triangles | Qual Draw Calls | Qual Triangles | Strategy |
|---|---:|---:|---:|---:|---|
| Sky, Sun/Moon, Clouds, Stars | `3` | `8,000` | `3` | `12,000` | Single `SkyMesh` + procedural stars + moon disc |
| Terrain + Stream + Far Ridges + 3 Towers | `24` | `180,000` | `32` | `320,000` | Chunked distance-LOD terrain (5-material single splat shader) + low-poly far ridge ring |
| Main Building Exterior & Interior (visible via glass / inside) | `55` | `280,000` | `85` | `620,000` | `BundleGroup` static batches, shared atlased materials, room-portal culling when exterior |
| 6 Satellite Dwellings + Robot Shelter + Path/Boardwalk/Bridge | `22` | `75,000` | `32` | `140,000` | Instanced planks/posts/stepping stones + merged per-dwelling shells |
| Trees (5+ species × 4+ individuals, near geometry + far impostors + dead wood) | `45` | `360,000` | `65` | `780,000` | Instanced per species-variant (`InstancedMesh` / `BatchedMesh`), GPU frustum/distance culling, octahedral impostors beyond ~90–140 m with `lodDither` |
| Undergrowth (ferns, shrubs, grass, shoreline reeds, leaf litter, stones) | `24` | `175,000` | `36` | `420,000` | GPU-instanced density patches culled beyond 45 m (Perf) / 75 m (Qual), zero shadow casting |
| Hero Lake Water + Planar Reflection Overhead | `26` | `55,000` | `42` | `95,000` | Main lake mesh + simplified `REFLECTION_LAYER` draw calls |
| Shadow Map Cascades Overhead | `38` | *(depth only)* | `82` | *(depth only)* | Culled shadow-caster subset; distant cascade(s) cached |
| 6 Maintenance Robots + 2–4 Flyers + Rain Particles | `13` | `42,000` | `18` | `68,000` | 1 instanced GPU particle draw for rain + lightweight rigged/articulated robots |
| **TOTAL (Worst Case)** | **250** | **1,175,000** | **395** | **2,455,000** | **Within `≤250 / ≤1.2M` (Perf) and `≤400 / ≤2.5M` (Qual)** |

---

## 4. GPU Memory Budget (Hard Cap: ≤ 900 MB, Both Modes)

| Category | Budget (MB) | Details |
|---|---:|---|
| Render Targets & Depth/History Buffers | `165` | Internal MRT (`RGBA16F` + `RG16F` + `D32F`), TAAU history + resolve (`2 × RGBA16F` @ output), previous depth, planar reflection RT, CSM shadow maps (3–4 cascades), GTAO RT (Qual), PMREM sky cubemap (`256²` mip chain) |
| KTX2 → ASTC Compressed Textures | `380` | ASTC 4×4 (8 bpp, hero normals/architecture) & ASTC 6×6 (3.56 bpp, terrain/foliage/interior albedo/ORM) with full mipmaps. Covers ~50 material sets at 1K–2K + tree impostor atlases + baked interior sky-visibility/light probes |
| Static & Instanced Geometry Buffers (VBO/IBO) | `140` | Terrain chunks, building exterior + interior detail, 5 species × 4+ tree variants (LOD0/1/2), undergrowth meshes, robots, BVH collision buffers (CPU-side, excluded from VRAM) |
| GPU Compute & Instance Transform Buffers | `45` | Instance matrices, previous-frame matrices/wind buffers, culling indirect buffers, ripple ping-pong textures, rain particles |
| WebGPU Pipeline / Driver / Staging Overhead | `90` | Compiled shader pipelines, uniform ring buffers, texture upload staging |
| **TOTAL PEAK GPU MEMORY** | **820 MB** | **80 MB safety buffer below the 900 MB ceiling** |

---

## 5. Download & Streaming Budget (Hard Caps: ≤ 40 MB Boot, ≤ 150 MB Total)

| Tier | Budget (MB) | Contents |
|---|---:|---|
| **Tier 0 — Boot / First Playable** | **≤ 35 MB** (Cap: 40 MB) | App JS + Three.js (`~1.2 MB` gzipped), `basis_transcoder.wasm` + `meshopt_decoder` (`~0.6 MB`), terrain height/splat data (`~3 MB`), starter 1K KTX2 materials for shore/terrain/boardwalk/building exterior (`~18 MB`), boardwalk + main exterior Meshopt `.glb` (`~6 MB`), starter tree/reed variants (`~6 MB`) |
| **Tier 1 — Background Stream** | **≤ 95 MB** | 2K hero interior/architecture KTX2 textures (`~42 MB`), interior library/kitchen/furniture Meshopt `.glb` (`~16 MB`), full 20+ individual tree variants & impostor atlases (`~18 MB`), 6 satellite dwellings & robots (`~8 MB`), spatial audio stems (Opus/WebM or procedural, `~11 MB`) |
| **TOTAL DOWNLOAD** | **≤ 130 MB** | **20 MB safety buffer below the 150 MB ceiling** |

---

## 6. Per-Phase Budget Gate Policy (Section 12)

Starting in Phase 1, every phase ends with a recorded performance check:
1. Automated VM check: draw call count, triangle count, texture/geometry count, download payload size (`dist/` breakdown), 20× mode-switch leak check.
2. User Pad 3 check: 90-second benchmark report (and 10-minute endurance report at major milestones / Phase 9). If any pass exceeds its allocation above, we fix the most expensive measured pass first before starting the next phase.
