# Lake 2100 — Project Status (`STATUS.md`)

> **Rule 8:** Read this file first at the start of every session. Update at the end of every phase.

- **Current Phase:** **Phase 4 (Forest), `0.4.0-phase4`** — built and reviewed; waiting for the user's check on OnePlus Pad 3 and `"كمل"`
- **Last Updated:** 2026-12-26
- **Deployed URL:** `https://ekmal799-del.github.io/lake-2100/`

---

## 1. Key Architecture & Rendering Decisions (Phases 0–4)

| Decision | Choice | Rationale & Verification |
|---|---|---|
| Three.js & Collision | `three@0.188.0` + `@types/three@0.188.0` + `three-mesh-bvh@0.10.1` (exact pins) | Native `WebGPURenderer`, `RenderPipeline`, `TAAUNode`, `CSMShadowNode`, `GPUTimer`, `ClippingGroup`, `SkyMesh`, WebGPU Compute `StorageTexture`, and BVH capsule collision with zero `SharedArrayBuffer` dependency. |
| HDR Targets & TAAU | `THREE.RenderPipeline` + `TAAUNode` (`samples: 0`, `RG16F` velocity MRT, `rg11b10ufloat` HDR) + zero-allocation `resetTaauHistory()` | Verified in live WebGPU run (`hdrFormatLabel: rg11b10ufloat`). Peak Quality Max VRAM `881.0 MB` (`19.0 MB` under `900 MB` cap). |
| Quality Pacing (144 Hz) | `36 fps` (`/4`) → `28.8 fps` (`/5`) → `24 fps` (`/6`, **last resort, flagged as target failure**) | Verified in `tests/frame-pacing.test.ts`; eliminates judder on 144 Hz panels and honestly flags `<30 fps` fallback. |
| Shared Wind Field (`src/core/wind.ts`) | Single calm-default alpine wind field (`~1.05–1.25 m/s`, weather-reactive, continuously integrated advection `(advectX, advectZ)`, zero per-frame allocations) | Drives Phase 3 water breeze bands, capillary ripples, and post-TAAU sun shimmer, and is ready to drive Phase 4 trees, reeds, and grass in lockstep. |
| Hero Phase 3 Lake Surface (`src/water/lake-surface.ts`) | `168×126` mesh (`42,336` tris, 1 draw call), `transparent: true` + `blending: NoBlending` + `depthWrite: true`, single-copy bilinear pre-water refraction (`LinearFilter FramebufferTexture` + explicit `FloatType DepthTexture` matching `reversedDepthBuffer` `depth32float`), above-water & sky depth rejection, alpine Beer-Lambert extinction (`vec3(0.44, 0.19, 0.24)`), physical Schlick Fresnel (`F0 = 0.02`), `positionLocal`/`positionPrevious` TAAU vertex motion vectors, distance-faded contact meniscus, and zero-seam `14 cm` shoreline feathering | Eliminates the Three.js `r188` `depth32float` vs `depth24plus` copy mismatch and `NearestFilter` refraction blockiness. Renders crystal-clear washed alpine pebble shallows, submerged boulders, submerged pilings, and albedo-modulated sunlit caustics down to `~2.5 m`, grading smoothly into glacial alpine teal-slate and accurate planar reflections across all 5 times of day. |
| WebGPU Compute Ripple Simulation (`src/water/ripple-sim.ts`) | `RGBA16Float` ping-pong `StorageTexture` pair (`256²` Perf / `512²` Qual; `48 m` / `64 m` camera-centered texel-snapped window), 2 CFL-stable half-steps (`A→B→A`) per frame via `Fn().computeKernel([8, 8, 1])` storing `(h_curr, h_prev, dh/dx, dh/dz)` | Single bilinear texture tap in water shader for live concentric raindrop splashes (`light-rain`), `emitWake()` API (Phase 8 water robots & shallow wading), and deterministic `prewarm()`. Auto-skips compute when dry and `>120 m` from shore; zero leaks across 20× Perf ↔ Qual rebuilds. |
| Shoreline Granite Boulders, Submerged Pilings & Wet Bed (`src/world/{shore-rocks,boardwalk,terrain-material}.ts`) | 5 welded smooth granite boulder variants (`mergeVertices` + triplanar `groundArrays.normal` reuse, `0 KB` extra download) split into emergent shadow/reflection casters vs submerged/small main-pass-only cobbles; extended west boardwalk (`x = -121 → -105`) with wet-waterline vertical-grain timber pilings & 3 shallow mooring posts; physically matte underwater bed (`roughness 0.86`, washed alpine pebbles `0 .. -2.8 m`) vs glossy emergent wet shore (`roughness 0.24`, `0 .. +0.62 m`) with distance-faded (`7–32 m`) albedo-modulated caustics | Zero faceted low-poly rock triangles, zero underwater sky-mirror glare, zero hard shoreline seam, zero drone caustic speckles, and `shadowTriangles` kept lean (`34.8K` Perf / `46.5K` Qual). |
| Lake Planar Reflection & Post-TAAU Reflected Sun (`src/water/{planar-reflection,reflected-sun-pass}.ts`) | `THREE.ClippingGroup` (`hardware-clip-distances`), `0.45×`/`0.58×` reflection + `D32F` readable depth, `sky.showSunDisc = 0` in reflection, full-res post-TAAU analytical reflected sun sharing live `WindField` + `evalLakeWaveNormal` + `3×3 PCF` ridge occlusion + `R16Float` heightfield shoreline lock | Zero ghosting, zero disc pixelation, zero dry-land bleed during live walking/turning. |
| Trees (`src/vegetation/generator/`, `tree-system.ts`) | 6 living species (spruce, pine, larch, birch, alder, maple) and dead trees, 4 individuals each, generated from code in the browser; scale, lean, yaw, hue and health differ per tree; placement baked offline (`scripts/forest/layout.ts`) | No model downloads; the layout rejects neighbouring copies of one individual (`tests/forest-layout.test.ts`). |
| Detail levels | Three meshes plus baked impostors (8 azimuths × 3 elevations), per-tree dithered cross-fade in the shader; both sides of a boundary share one noise value | Changes are spread over several metres of walking instead of happening in one frame. |
| Tree shadows & reflection | Near trees cast their mesh, farther ones a card that faces the light; the reflection uses the lightest mesh and impostors; each on its own layer | Shadows were about 70 % of the frame in the software renderer before this. |
| One ground surface (`src/world/terrain-surface.ts`) | Plants, stones, trunk colliders and the walker use the drawn triangles, not the finer heightfield | Nothing floats or sinks where the mesh cuts through bumps. |
| Undergrowth (`understory-*.ts`) | 7 plant textures, density from moisture, light and shore distance; drawn to 45 m / 75 m, no shadows | Matches the brief's culling rule. |
| Ground (`terrain-material.ts`, `ground-node-material.ts`) | New scans for moss and forest floor; reflection scaled per pixel by surface and shade | With the standard material, soil under trees mirrored the whole sky and looked like grey plaster. |

---

## 2. Phase 4 (Forest) Evidence

**Pass condition: "Ten views with no visible repetition or popping."**

- **Repetition:** the ten fixed views were reviewed in three rounds; no recognisable pair of trees was found by eye, and a test rejects neighbouring copies of one individual. There is no automatic image check for repetition.
- **Popping:** view 1 with a still camera and all detail distances shifted. Shift of 2 % (about 1.5 m of walking): the most changed 20 px block differs by 3.9 of 255 levels (noise floor 0.3); 4 %: 7.2; 8 %: 14.2. The change is gradual. Not measured: refresh of the shadow cascades and the fade of undergrowth while walking.

**Visual review (ten fixed views, Quality, plus close-ups, night, rain, mist)**

- **Round 1, worst first:** (1) far trees looked slanted, (2) grey bare ground between plants, (3) grass and herbs like cabbage heads, (4) coarse reeds with large orange plumes, (5) dead trees standing out on ridges. Cause of (1): the main camera had every layer enabled and drew the light-facing shadow cards and the mirrored trees. All five fixed.
- **Round 2, worst first:** (1) moss and litter scans blurred at eye height, (2) soil mirroring the sky, (3) trunks meeting the soil in a clean line, (4) fallen leaves large and red-brown, (5) leaves washed out in full sun and green by moonlight. All five fixed.
- **Round 3, worst first:** (1) in rugged places plants hung in the air: 237 of 5,323 trees near the walker stood up to 1.3 m above the drawn ground, because the drawn mesh is coarser than the heightfield they were placed on, (2) the walker used a third, coarser mesh and floated or sank by half a metre there, (3) stones under trees shone blue, (4) a moss patch like spilled paint beside the start landing, (5) fallen leaves tilted out of the ground. All five fixed; plants, walker and drawing now share `src/world/terrain-surface.ts`. (1) and (2) were found by a new walking test, not by eye: the ten fixed views do not show those places.
- **Walking (`tests/forest-walk.test.ts`):** the game's own walker and collision mesh; 248 runs into 62 trunks from four sides: never through a trunk, never on top of one.

**Load (triangles, `tests/forest-load.test.ts`, 408 poses; Performance / Quality)**

| Share | Measured maximum | Limit |
|---|---:|---:|
| Trees, main pass | `404 K` / `785 K` | `500 K` / `1,000 K` |
| Undergrowth, main pass | `139 K` / `354 K` | `200 K` / `480 K` |
| Tree shadows | `176 K` / `438 K` | `200 K` / `560 K` |
| Tree reflection | `22 K` / `53 K` | `90 K` / `180 K` |
| Forest and undergrowth at the main building site | `223 K` / `613 K` | `400 K` / `980 K` |

- **Wind:** view 8, fixed sampling, 0.9 s apart: foliage changes by 2.7–3.1 of 255 levels (0.0–0.7 at the same instant), the sky by 0.0.
- **Build:** `36.3 MB` on disk (limit for the first playable download: `40 MB`).
- **Checks:** `npm run lint` 0 errors, `tsc` 0 errors, `vitest` 58 / 58.
- **GitHub run `52000231231` (commit `195fedf`, Mesa Lavapipe, 848×600):** passed. 0 errors, 4 pixel checks. Performance, view 1: main `331,928` triangles, shadow `83,538`, reflection `239,182`, `106` draw calls, tracked GPU memory `161 MB`. 20× mode switch `leaked: false` (textures `38 → 38`, geometries `80 → 82`); a separate local run of 18 switches kept both counts constant, so the two geometries are late first uses, not a leak. The previous run failed because this test exceeded its 120 s limit; measured cause: shader compilation on the CPU of the software renderer.
- **Not measured:** frame rate, GPU time and loading time on OnePlus Pad 3.
- **Benchmark:** the route now leads through dense forest, so reports from Phase 3 and Phase 4 cannot be compared directly.

---

## 2b. Phase 3 Evidence (Lake)

- **Production Footprint:**
  - `src/assets/terrain/` (was `public/assets/terrain/`) + `public/libs/basis/`: **`18.50 MiB`** (`0 KB` added in Phase 3 — shore boulders reuse the CC0 Poly Haven granite KTX2 arrays).
  - Full `dist/` build: **`21.2 MB` (`20.2 MiB` uncompressed)** (`346.47 kB` gzipped JS + `2.04 kB` gzipped CSS; PWA precache `17 entries`, `2.26 MiB`) — well below the `40 MB` first-playable cap.
- **Code Quality & Structure:** 43 TypeScript modules under `src/`, **every file strictly `< 500` lines** (largest: `src/main.ts` at `492`, `src/debug/stress-scene.ts` at `489`, `src/ui/hud.ts` at `482`, `src/render/pipeline.ts` at `479`), zero circular dependencies, zero `any`.
- **Static & Unit Checks (`npm run verify`):**
  - `eslint src tests`: **0 errors, 0 warnings**
  - `tsc --noEmit`: **0 errors**
  - `vitest run`: **23 / 23 passed** (`frame-pacing.test.ts` 5, `drs.test.ts` 3, `camera-views.test.ts` 3, `solar.test.ts` 4, `collision.test.ts` 4, `reflected-sun-math.test.ts` 2, `wind.test.ts` 2)
- **Visual Self-Review (Section 13 — 4 Rounds, 21 Shots: 10 Fixed Views + 5 Times of Day + 3 Optics Close-ups):**
  - **Round 1 → Round 2:** Welded boulder vertices (`mergeVertices`) + triplanar granite normals, fixed vertical piling grain, removed protruding south steps and isolated mid-water blobs, switched to `LinearFilter FramebufferTexture`, split emergent vs submerged rocks (cutting `shadowTris` from `100.6K` to `46.5K`), fixed underwater glossy bed roughness bug (`0.18 → 0.86` below `Y = 0`), upgraded washed shallow gravel shelf.
  - **Round 2 → Round 3:** Diagnosed and fixed upstream Three.js `depth32float` vs `depth24plus` `copyFramebufferToTexture` mismatch (`0` console errors!), unlocking real per-pixel `waterColM` refraction, `~2.5 m` clear alpine shallows, zero-seam feathered shoreline (eliminating View 6 / View 1 Night polygon stair-stepping), and tightened calm specular highlight.
  - **Round 3 → Round 4:** Added `7–32 m` camera-distance fade and physical bed-albedo modulation to underwater caustics, completely eliminating high-altitude drone caustic speckles (`View 9`, `View 10`) and swimming-pool glare (`View 2`, `View 3 Noon`) while preserving delicate sunlit caustics around boardwalk pilings and near boulders.
- **Headless Chrome 158 WebGPU Verification (`node scripts/smoke-test.mjs`, Mesa Lavapipe ICD):**
  - **Backend & Features:** `WebGPU`, `rg11b10ufloat`, `hardware-clip-distances`, `timestamp-query`, `astc`, **0 console / page / app errors**.
  - **Phase 3 Lake World Budgets:**
    - Performance (`0.50×`, View 1): `main 228,382` (`≤ 1.2M`) | `shadow 34,848` | `reflection 175,064` | `draws 94` (`main 36 + shadow 30 + refl 28`, `≤ 250`) | tracked GPU memory `61.4 MB`.
    - Quality (`0.65×`, 21-view review): `main 236,574` (`≤ 2.5M`) | `shadow 46,464` | `reflection 183,256` | `draws 106` (`≤ 400`).
  - **WebGPU Swapchain Pixel Verification (4 Automated Times of Day + 5 Visual Review Times of Day, `848×600`):**
    - Morning View 1: `luma 18–249`, `111` color buckets
    - Dawn View 3: `luma 46–200`, `73` color buckets
    - Noon View 3: `luma 55–232`, `74` color buckets
    - Night View 3: `luma 2–197`, `24` color buckets
  - **20× Performance ↔ Quality Mode-Switch Zero-Leak Test:**
    - `beforeTextures: 32 → afterTextures: 32`, `beforeGeometries: 49 → afterGeometries: 49`, **`leaked: false`** (verifies `StorageTexture` `256² ↔ 512²` ripple sim rebuild, `LinearFilter FramebufferTexture`, and `FloatType DepthTexture` dispose with zero leaks).
- **OnePlus Pad 3 / 15R Hardware Metrics:** Not yet verified on the Phase 3 build — awaiting user device check.

### 2b.1 Phase 3 Polish (`0.3.1-phase3`)

- **Hills lowered to the Section 3 layout (`scripts/generate-terrain.mjs`):** peak `119.5 m → 62.2 m`; median at 200 m from the lake `53 → 27 m`, at 350 m `84 → 45 m`. Broad valley floor, granite cliff bands, a north saddle that reveals the three towers, a real slope under the eastern dwelling terraces. Lake, shore path, building bench (`2.25 m`) and start landing (`1.45 m`) are unchanged.
- **Far ridges (`src/world/far-ridges.ts`, `far-ridge-material.ts`):** 8 frustum-culled sectors (`768 × 88` ring, `135 K` tris in total) instead of one `30.7 K` mesh; gullies, crags and forest cover come from textures already in memory (no extra download).
- **Ground shader:** mip bias matched to temporal upscaling, triplanar rock normals (no smearing on cliffs), organic heath / meadow patches, slope albedo rebalanced against haze.
- **Light:** direct sun raised only while the sun is above 8°; clear-weather haze `0.00022 → 0.00016`.
- **Dynamic resolution without GPU timestamps (`src/render/frame-load.ts`):** an idle GPU was read as overloaded, dropping resolution and fps permanently. Whether Pad 3 Chrome lacks `timestamp-query`, and so was affected, is unknown.
- **Menu title** and every report / file label read `src/config/version.ts`.
- **Terrain files are content-hashed** (`src/assets/terrain`), so devices that visited before do not keep the old mountains from the 30-day cache.
- **Eye-level views 4, 6, 7, 8** were lowered with the ground.
- **CI smoke test (run `51978510983`, Mesa Lavapipe):** 0 errors, 4 pixel checks passed, 20× mode switch `leaked: false` (textures `32 → 32`, geometries `55 → 55`). Performance View 1: main `282,142`, shadow `34,848`, reflection `228,824`, draws `102`, tracked GPU memory `62.4 MB`. `vitest`: 39 / 39.
- **Not measured:** performance on OnePlus Pad 3.

---

## 3. Known Issues

1. **No benchmark report from OnePlus Pad 3 is recorded in this repository.** Frame rate and smoothness of water and forest there are unknown.
2. **Strong midday sun** makes the moss ground lean towards yellow-green.
3. **Changing the graphics mode** rebuilds 17 shaders; the program's own share is about 0.4 s, the share of the tablet's graphics driver is unknown.
4. **Rain:** the lake shows drop rings and plants darken, falling rain streaks follow in Phase 7.
5. **`eslint .` reports errors in Node scripts under `scripts/`;** the project's own command (`eslint src tests`) has never covered them.

---

## 4. Phase 4 Deliverables

- **Forest runtime:** `src/vegetation/` (generators, instance tables, culling grid, tree / impostor / undergrowth materials, layout, collision)
- **Asset pipeline:** `scripts/forest/` (scan download, foliage atlases, impostor bake, layout), `scripts/pack-terrain-pbr.py`
- **Assets:** `src/assets/forest/`, new ground arrays in `src/assets/terrain/`
- **Tests:** `forest-geometry`, `forest-layout`, `forest-load`, `forest-walk`
- **Docs:** `ASSETS.md` 4.1–4.4, `docs/THREE-NOTES.md` section 14, `docs/RENDER-BUDGET.md` section 3

---

## 5. Next Step

Wait for the user's check of Phase 4 on OnePlus Pad 3 and `"كمل"`. Then **Phase 5 (Architecture)**.
