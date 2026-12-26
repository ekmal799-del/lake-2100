# Lake 2100 — Per-Pass Render, Memory & Download Budgets

**Target Hardware:** OnePlus Pad 3 — `3392 × 2400` native (`8,140,800 px`), Snapdragon 8 Elite, **Adreno 830** (tile-based deferred renderer / TBDR), up to `144 Hz`, Chrome on Android (WebGPU).  
**Secondary Hardware:** OnePlus 15R — adapts dynamically at runtime from real viewport dimensions and GPU timing.  
**Thermal Horizon:** All budgets are tuned for **Minute 10 sustained load** (thermal equilibrium), not Minute 1 burst clocks.

> **Important Note (Rule 5):** All GPU millisecond values below are **design budgets (targets)** to guide implementation and pass structure. Actual measured timings will be populated exclusively from user-submitted OnePlus Pad 3 benchmark reports starting in Phase 1. Memory values below use decimal `MB` (`1 MB = 1,000,000 B`) with `MiB` (`1,048,576 B`) noted alongside totals so every entry matches exact `width × height × Bpp`.

---

## 1. Contract Ceilings (Section 9)

| Metric | Performance Mode | Quality Mode |
|---|---|---|
| Target frame rate (nominal / 144 Hz divisor order) | **60 fps** (`72 fps` = 144/2 if sustained, else `48 fps` = 144/3) | **30 fps** (`36 fps` = 144/4 → `28.8 fps` = 144/5 → `24 fps` = 144/6 **last resort only, flagged as FAILURE of 30 fps target**) |
| **Max GPU frame time on Pad 3** | **≤ 13.0 ms** | **≤ 27.0 ms** |
| Starting internal resolution | `1696 × 1200` (`0.50×` per axis) | `2205 × 1560` (`0.65×` per axis) |
| Dynamic resolution range (per axis) | `0.42` – `0.60` (`1425×1008` to `2035×1440`) | `0.55` – `0.80` (`1866×1320` to `2714×1920`) |
| Main-view triangles in view | **≤ 1,200,000** | **≤ 2,500,000** |
| Draw calls per frame | **≤ 250** | **≤ 400** |
| Peak GPU memory (both modes, incl. swapchain) | **≤ 900 MB** | **≤ 900 MB** |
| First playable download | **≤ 40 MB** | **≤ 40 MB** |
| Total download (all streamed assets) | **≤ 150 MB** | **≤ 150 MB** |

---

## 2. Per-Pass GPU Frame Budget Breakdown (Adreno 830 TBDR)

Every pass is structured to minimize render-target switches, preserve on-chip GMEM tile residency, keep Early-Z / LRZ intact on main-pass opaque geometry (zero fragment `discard` on opaque main-pass materials), and keep MSAA disabled (`samples: 0`, because `TAAUNode` provides temporal supersampling).

| # | Pass | Target / Resolution | Perf Budget (ms) | Quality Budget (ms) | Notes & Adreno TBDR Optimizations |
|---|---|---|---:|---:|---|
| 1 | **GPU Compute** (frustum/distance culling, wind/ripple sim, rain particles) | Storage buffers + `256²` / `512²` ripple ping-pong | `0.6` | `1.0` | Runs before render passes so compute-to-graphics barrier happens once per frame. Ripple sim skips update when camera >120 m from shore and weather is dry. |
| 2 | **Shadow Maps (Cached CSM + Heightfield Terrain Shadow)** | Perf: 3 cascades (`1024²`, `1024²`, `1024²` cached) + `512² R16F` heightfield raymarch <br> Qual: 4 cascades (`2048²`, `1536²`, `1024²` cached, `1024²` cached) + `512² R16F` | `1.5` | `3.2` | `CachedCSMShadowNode` updates cascades 0–1 live and staggers distant cascade(s). Terrain chunks do **not** cast CSM depth (`castShadow = false`); 24-hour alpine valley shadows are evaluated directly via 9-step `R16Float` heightfield raymarch (zero cascade seams across `840 m` + fast 5-step variant in lake reflections), reserving CSM strictly for architecture, boardwalk, trunks, and actors. |
| 3 | **Lake Planar Reflection** | Perf: `0.45×` of internal (`763×540` start / `916×648` max) <br> Qual: `0.58×` of internal (`1279×905` start / `1574×1114` max) | `1.2` | `2.6` | Renders `REFLECTION_LAYER` only (sky with `showSunDisc = 0`, terrain, far ridges, exterior shell, tree crowns/impostors) with readable `D32F` depth attachment for post-TAAU full-res analytical reflected sun disc occlusion + 5-tap edge-aware ridge AA. Clipping below `Y = 0` uses hardware `clip-distances` (vertex stage) or dedicated reflection-only variants — **never** a `discard` branch in main-pass materials. |
| 4 | **Main Scene Pass — Opaque + Cutout Foliage** (MRT: `output` `rg11b10ufloat` + `velocity` `rg16float` + `depth32float` reversed-Z) | Perf: `1696×1200` (DRS `0.42–0.60`) <br> Qual: `2205×1560` (DRS `0.55–0.80`) | `5.2` | `11.0` | Single render pass on Adreno GMEM. `rg11b10ufloat` color + `RGFormat` (`RG16F`) velocity halve MRT bandwidth vs `RGBA16F`. Front-to-back sorting for opaque architecture/terrain/trunks + tight leaf cluster geometry (no large transparent quads) to maximize Early-Z / LRZ. Static meshes packed into `BundleGroup`. |
| 5 | **Water Surface & Transparent Architectural Glass** | Internal resolution | `1.6` | `3.4` | Samples pre-water opaque scene color (`rg11b10ufloat`) + linear depth once for clear 2.5 m shallows refraction/absorption, combines planar reflection + Fresnel + ripple normal perturbation + traveling wind roughness patches. |
| 6 | **Ambient Occlusion (Quality only)** | Perf: baked/vertex + material AO (`0.0` pass) <br> Qual: Half-res GTAO (`2 × R8Unorm`) + bilateral blur | `0.0` | `1.8` | Eliminating a full-screen SSAO/GTAO pass in Performance mode saves 2 render-target switches and memory bandwidth on Adreno. |
| 7 | **TAAU Resolve & Upscale** (`TAAUNode`, 9-tap Lanczos2, `rg11b10ufloat` history/resolve) | Internal → Native `3392×2400` (Phase 1 benchmark also measures `0.75×` `2544×1800` for comparison) | `1.6` | `2.2` | Combines temporal anti-aliasing + upscaling in **one** pass. Phase 1 stress benchmark measures native `1.0×` vs `0.75×` output on Pad 3 before any resolution trade-off is adopted. |
| 8 | **Final Composite** (Adaptive exposure, subtle RCAS sharpen, tonemap, dithering) | Output resolution | `0.7` | `1.0` | Merged into `RenderPipeline` final `renderOutput` pass to avoid extra full-screen RT bounces. Output dithering hides 10-bit blue quantization from `rg11b10ufloat` in dark skies. |
| 9 | **Safety Headroom** (thermal drift & worst-case view margin) | — | `0.6` | `0.8` | Reserved for Minute-10 clock drop and rain/mist transitions. |
| | **TOTAL GPU BUDGET** | | **13.0 ms** | **27.0 ms** | **Meets Section 9 (`≤13 ms` / `≤27 ms`)** |

---

## 3. Draw Call & Triangle Allocation (Worst-Case Frame in View)

Main-view triangles are budgeted against Section 9 (`≤1.2M` Performance, `≤2.5M` Quality). Shadow-pass and reflection-pass triangles are tracked and reported **separately** in both the benchmark report and Phase 1 stress scene.

| Subsystem | Perf Draw Calls | Perf Main Tris | Qual Draw Calls | Qual Main Tris | Strategy |
|---|---:|---:|---:|---:|---|
| Sky, Sun/Moon, Clouds, Stars | `3` | `8,000` | `3` | `12,000` | Single `SkyMesh` + procedural stars + moon disc |
| Terrain + Stream + Far Ridges + 3 Towers | `24` | `180,000` | `32` | `320,000` | Chunked distance-LOD terrain (5-material single splat shader) + low-poly far ridge ring |
| Main Building Exterior & Interior (visible via glass / inside) | `55` | `280,000` | `85` | `620,000` | `BundleGroup` static batches, shared atlased materials, room-portal culling when exterior |
| 6 Satellite Dwellings + Robot Shelter + Path/Boardwalk/Bridge | `22` | `75,000` | `32` | `140,000` | Instanced planks/posts/stepping stones + merged per-dwelling shells |
| Trees (6 living species + dead trees, 4 individuals each, three geometry levels + far cards, fallen wood) | `5` | `500,000` | `5` | `1,000,000` | One instanced draw per detail level, fed from storage buffers; CPU culling by 28 m cells. Shadow casters: `≤ 200,000` / `≤ 560,000` over all cascades; reflection `≤ 90,000` / `≤ 180,000` |
| Undergrowth (meadow, sedge, fern, bilberry, willow, nettle, herbs, litter, moss, reeds, stones) | `5` | `200,000` | `5` | `480,000` | Two detail levels, culled beyond 45 m (Perf) / 75 m (Qual), zero shadow casting |
| Hero Lake Water surface (main pass) | `4` | `45,000` | `6` | `75,000` | Multi-band lake mesh denser near shore |
| 6 Maintenance Robots + 2–4 Flyers + Rain Particles | `13` | `42,000` | `18` | `68,000` | 1 instanced GPU particle draw for rain + articulated robots |
| **Main-Pass Worst Frame** | **`≤ 190`** | **1,152,000** | **`≤ 277`** | **2,272,000** | **Within `≤1.2M` (Perf) and `≤2.5M` (Qual)**; see the note below, the rows do not peak together |
| *Planar Reflection Pass (`REFLECTION_LAYER`, separate triangles)* | `22` | *~180,000 refl tris* | `36` | *~360,000 refl tris* | Simplified terrain + exterior shell + tree crowns/impostors only; reported separately |
| *Shadow Map Cascades Pass (depth-only, separate triangles)* | `38` | *~320,000 shadow tris* | `82` | *~700,000 shadow tris* | Opaque casters only; far cascades cached; reported separately |
| **TOTAL DRAW CALLS (All Passes)** | **250** | — | **395** | — | **Within `≤250` (Perf) and `≤400` (Qual)** |

**Phase 4 note.** Forest and building never peak in the same frame, so the ceilings are checked for two worst frames (terrain at its measured `282 K` / `377 K`):

| Worst frame | Performance | Quality |
|---|---:|---:|
| Inside dense forest: sky, terrain, dwellings, trees `500 K` / `1,000 K`, undergrowth `200 K` / `480 K`, water, robots | `1,152 K` | `2,152 K` |
| At the main building: sky, terrain, building `280 K` / `620 K`, dwellings, forest and undergrowth together `400 K` / `980 K`, water, robots | `1,132 K` | `2,272 K` |

`tests/forest-load.test.ts` runs the real culling code over the ten fixed views, 350 poses in the forest and 48 around the building site and fails when a share is exceeded. Measured maxima: dense forest trees `404 K` / `785 K`, undergrowth `138 K` / `353 K`, tree shadows `176 K` / `438 K`, tree reflection `22 K` / `53 K`; at the building `223 K` / `613 K` for both together.

---

## 4. Itemized Render-Target & Swapchain VRAM Audit + Rebalanced Memory Budget (Hard Cap: ≤ 900 MB)

### 4.1 Why Unoptimized `RGBA16F` at Native `3392 × 2400` Breaks the 900 MB Cap

With `RGBA16F` (`8 Bpp`) for all HDR buffers at native `3392 × 2400` output, render targets alone reach `279.5 MB` (Quality Start) and `335.3 MB` (Quality Max `0.80×`) **before** triple-buffered swapchain images (`97.69 MB`), totaling **`377.2 MB`–`433.0 MB`** — pushing total VRAM past `1,000 MB` with a `380 MB` texture budget.

### 4.2 Primary Rebalanced Target — Option A: `rg11b10ufloat` (`4 Bpp`) HDR Buffers + Full Native `3392 × 2400` Output (Zero Resolution Loss)

Verified in `three@0.188.0`: `RGBFormat + UnsignedInt101111Type` maps to `GPUTextureFormat.RG11B10UFloat` (`4 Bpp`, gated on `renderer.hasFeature('rg11b10ufloat-renderable')`), and neither `TAAUNode` nor `TAAUtils` (`clipAABB` / `flickerReduction`) stores state in the alpha channel. Switching opaque HDR color targets (`scenePass` output, pre-water opaque copy, planar reflection color, `TAAUNode` history & resolve) from `RGBA16F` (`8 Bpp`) to `rg11b10ufloat` (`4 Bpp`) cuts HDR RT VRAM and bandwidth in half with no reduction in output resolution:

| Render Target / Buffer | Format (Bpp) | Perf Start (`0.50×`) | Perf Max (`0.60×`) | Qual Start (`0.65×`) | Qual Max (`0.80×`) |
|---|---|---:|---:|---:|---:|
| Scene color (MRT output) | `rg11b10ufloat` (`4 B`) | `1696×1200` = `8.14 MB` | `2035×1440` = `11.72 MB` | `2205×1560` = `13.76 MB` | `2714×1920` = `20.84 MB` |
| Scene velocity (MRT) | `rg16float` (`4 B`) | `1696×1200` = `8.14 MB` | `2035×1440` = `11.72 MB` | `2205×1560` = `13.76 MB` | `2714×1920` = `20.84 MB` |
| Scene depth (reversed-Z) | `depth32float` (`4 B`) | `1696×1200` = `8.14 MB` | `2035×1440` = `11.72 MB` | `2205×1560` = `13.76 MB` | `2714×1920` = `20.84 MB` |
| Previous depth (`Reprojection`) | `depth32float` (`4 B`) | `1696×1200` = `8.14 MB` | `2035×1440` = `11.72 MB` | `2205×1560` = `13.76 MB` | `2714×1920` = `20.84 MB` |
| Pre-water opaque scene copy | `rg11b10ufloat` (`4 B`) | `1696×1200` = `8.14 MB` | `2035×1440` = `11.72 MB` | `2205×1560` = `13.76 MB` | `2714×1920` = `20.84 MB` |
| Pre-water opaque depth copy | `depth32float` (`4 B`) | `1696×1200` = `8.14 MB` | `2035×1440` = `11.72 MB` | `2205×1560` = `13.76 MB` | `2714×1920` = `20.84 MB` |
| Planar reflection (color + depth) | `rg11b10ufloat` + `D32F` (`8 B`) | `763×540` = `3.30 MB` | `916×648` = `4.75 MB` | `1279×905` = `9.26 MB` | `1574×1114` = `14.03 MB` |
| CSM shadow cascades | `depth32float` (`4 B`) | `3×1024²` = `12.58 MB` | `3×1024²` = `12.58 MB` | `2048²+1536²+2×1024²` = `34.60 MB` | `2048²+1536²+2×1024²` = `34.60 MB` |
| Terrain heightfield shadow map | `r16float` (`2 B`) | `512²` = `0.52 MB` | `512²` = `0.52 MB` | `512²` = `0.52 MB` | `512²` = `0.52 MB` |
| Half-res GTAO (2× ping-pong) | `r8unorm` (`2 × 1 B`) | — (`0.00 MB`) | — (`0.00 MB`) | `1102×780` = `1.72 MB` | `1357×960` = `2.61 MB` |
| Ripple compute ping-pong (2×) | `rgba16float` (`2 × 8 B`) | `256²` = `1.05 MB` | `256²` = `1.05 MB` | `512²` = `4.19 MB` | `512²` = `4.19 MB` |
| PMREM sky cubemap (+mips) | `rgba16float` (`8 B`) | `256²×6×1.33` = `4.19 MB` | `256²×6×1.33` = `4.19 MB` | `256²×6×1.33` = `4.19 MB` | `256²×6×1.33` = `4.19 MB` |
| TAAU history + resolve (2×) | `rg11b10ufloat` (`2 × 4 B`) | `3392×2400` = `65.13 MB` | `3392×2400` = `65.13 MB` | `3392×2400` = `65.13 MB` | `3392×2400` = `65.13 MB` |
| **Subtotal (RTs, excl. swapchain)** | | **135.62 MB** | **158.56 MB** | **202.16 MB** | **250.33 MB** |
| Swapchain (triple-buffered) | `bgra8unorm` (`3 × 4 B`) | `3392×2400` = `97.69 MB` | `3392×2400` = `97.69 MB` | `3392×2400` = `97.69 MB` | `3392×2400` = `97.69 MB` |
| **TOTAL RTs + SWAPCHAIN** | | **233.31 MB** (`222.5 MiB`) | **256.25 MB** (`244.4 MiB`) | **299.85 MB** (`286.0 MiB`) | **348.02 MB** (`331.9 MiB`) |

*(Comparison — unoptimized `RGBA16F` @ native `3392×2400`: Perf Start `216.20 MB` / `+swap 313.89 MB`; Perf Max `246.16 MB` / `+swap 343.85 MB`; Qual Start `295.35 MB` / `+swap 393.04 MB`; Qual Max `358.22 MB` / `+swap 455.91 MB`.)*

### 4.3 Trade-Off Comparison (Presented Before Any Visible Quality Reduction)

| Option | HDR Format | Output Resolution | Qual Max (`0.80×`) RT + Swapchain | ASTC Textures Budget | Other GPU Budgets (Geo+Compute+Driver) | **Peak Total VRAM (Qual Max)** | Trade-Off Summary |
|---|---|---|---:|---:|---:|---:|---|
| **Baseline (Rejected)** | `rgba16float` (`8 B`) | Native `3392×2400` (`1.0×`) | `455.91 MB` | `380 MB` | `275 MB` | **`1,110.9 MB` (FAILS)** | Exceeds `900 MB` cap by `211 MB`. |
| **Option A (Selected Primary)** | `rg11b10ufloat` (`4 B`) | **Native `3392×2400` (`1.0×`)** | **`348.02 MB`** | **`295 MB`** | **`238 MB`** | **`881.0 MB` (PASSES, 19.0 MB margin)** | **Zero resolution loss.** Requires `rg11b10ufloat-renderable` (verified on Pad 3). Subtle dark-sky 10-bit blue quantization mitigated by `RenderPipeline` dithering. Texture budget trimmed cleanly from `380 → 295 MB` by using ASTC 6×6 (3.56 bpp) for albedo/ORM/terrain and reserving ASTC 4×4 (8 bpp) for hero 50 cm normals & architecture. |
| **Option B (Optional Perf/Thermal Saver)** | `rg11b10ufloat` (`4 B`) | Capped `2544×1800` (`0.75×`) | `276.78 MB` | `295–365 MB` | `238 MB` | `809.8 MB` (PASSES, 90.2 MB margin) | Saves `71.2 MB` VRAM and `44%` TAAU resolve fill-rate (`4.58 Mpx` vs `8.14 Mpx`), but reduces screen PPI from `308` to `231`. |
| **Option C (Fallback if `rg11b10ufloat` unsupported)** | `rgba16float` (`8 B`) | Capped `2544×1800` (`0.75×`) | `360.31 MB` | `295 MB` | `238 MB` | `893.3 MB` (PASSES, 6.7 MB margin) | Preserves full `RGBA16F` HDR precision if Adreno/Chrome lacks `rg11b10ufloat-renderable`, trading native output scale (`0.75×`) to remain under `900 MB`. |

### 4.4 Full Rebalanced Peak GPU Memory Table (Option A, Quality Max `0.80×`)

| Category | Budget (MB) | Details |
|---|---:|---|
| Render Targets + Triple-Buffered Swapchain | `348.0` | Itemized in §4.2 above (`250.3 MB` RTs incl. Phase 3 pre-water depth copy & `RGBA16Float` ripple sim + `97.7 MB` swapchain at Qual Max `0.80×`; `299.9 MB` at Qual Start `0.65×`; `256.3 MB` at Perf Max `0.60×`) |
| KTX2 → ASTC Compressed Textures | `295.0` | ASTC 4×4 (8 bpp) strictly for hero interior/architecture normal maps (`~95 MB`) + ASTC 6×6 (3.56 bpp) for terrain, foliage, albedo/ORM, impostor atlases, and interior sky-visibility maps (`~200 MB`) with full mipmaps. Aligns naturally with the `≤130 MB` compressed download ceiling. |
| Static & Instanced Geometry Buffers (VBO/IBO) | `125.0` | Terrain chunks, main building exterior + interior detail, 5+ species × 4+ tree variants (LOD0/1/2), undergrowth meshes, 6 dwellings, robots (CPU-side BVH excluded from VRAM) |
| GPU Compute & Instance Transform Buffers | `38.0` | Instance matrices, previous-frame wind/instance buffers, culling indirect buffers, rain particle buffers |
| WebGPU Pipeline / Driver / Staging Overhead | `75.0` | Compiled shader pipelines, uniform ring buffers, texture upload staging |
| **TOTAL PEAK GPU MEMORY (Qual Max `0.80×`)** | **881.0 MB** | **19.0 MB safety buffer below the 900 MB ceiling** (`832.9 MB` Qual Start, `789.3 MB` Perf Max) |

---

## 5. Download & Streaming Budget (Hard Caps: ≤ 40 MB Boot, ≤ 150 MB Total)

| Tier | Budget (MB) | Contents |
|---|---:|---|
| **Tier 0 — Boot / First Playable** | **≤ 35 MB** (Cap: 40 MB) | App JS + Three.js (`~1.2 MB` gzipped), `basis_transcoder.wasm` + `meshopt_decoder` (`~0.6 MB`), terrain height/splat data (`~3 MB`), starter 1K KTX2 materials for shore/terrain/boardwalk/building exterior (`~18 MB`), boardwalk + main exterior Meshopt `.glb` (`~6 MB`), starter tree/reed variants (`~6 MB`) |
| **Tier 1 — Background Stream** | **≤ 95 MB** | 2K hero interior/architecture KTX2 textures (`~42 MB`), interior library/kitchen/furniture Meshopt `.glb` (`~16 MB`), full 20+ individual tree variants & impostor atlases (`~18 MB`), 6 satellite dwellings & robots (`~8 MB`), spatial audio stems (`~11 MB`) |
| **TOTAL DOWNLOAD** | **≤ 130 MB** | **20 MB safety buffer below the 150 MB ceiling** |

---

## 6. Per-Phase Budget Gate Policy (Section 12)

Starting in Phase 1, every phase ends with a recorded performance check:
1. Automated VM check: main/shadow/reflection triangle counts, draw call count, texture/geometry count, download payload size (`dist/` breakdown), 20× mode-switch leak check.
2. User Pad 3 check: 90-second benchmark report (separate Simple Terrain + Synthetic Stress Scene in Phase 1, measuring TAAU at both `1.0×` native and `0.75×` output) and user-selected single-mode 10-minute endurance report. If any pass exceeds its allocation above, we fix the most expensive measured pass first before starting the next phase.
