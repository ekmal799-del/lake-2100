# Lake 2100 — Project Status (`STATUS.md`)

> **Rule 8:** Read this file first at the start of every session. Update at the end of every phase.

- **Current Phase:** **Phase 2 (Terrain, Sky & Light) + Pre-Phase-3 Polish Pass Complete** — Deployed to GitHub Pages, awaiting OnePlus Pad 3 verification & `"كمل"`
- **Last Updated:** 2026-12-26
- **Deployed URL:** `https://ekmal799-del.github.io/lake-2100/`

---

## 1. Key Architecture & Rendering Decisions (Phases 0–2 + Polish)

| Decision | Choice | Rationale & Verification |
|---|---|---|
| Three.js & Collision | `three@0.188.0` + `@types/three@0.188.0` + `three-mesh-bvh@0.10.1` (exact pins) | Native `WebGPURenderer`, `RenderPipeline`, `TAAUNode`, `CSMShadowNode`, `GPUTimer`, `ClippingGroup`, `SkyMesh`, and BVH capsule collision with zero `SharedArrayBuffer` dependency. |
| HDR Targets & TAAU | `THREE.RenderPipeline` + `TAAUNode` (`samples: 0`, `RG16F` velocity MRT, `rg11b10ufloat` HDR) + zero-allocation `resetTaauHistory()` | Verified in live WebGPU run (`hdrFormatLabel: rg11b10ufloat`). Clean single-frame history reseed on abrupt time/view jumps prevents bright edge locking across Dawn/Noon/Night transitions. |
| Quality Pacing (144 Hz) | `36 fps` (`/4`) → `28.8 fps` (`/5`) → `24 fps` (`/6`, **last resort, flagged as target failure**) | Verified in `tests/frame-pacing.test.ts`; eliminates judder on 144 Hz panels and honestly flags `<30 fps` fallback. |
| Lake Planar Reflection & Post-TAAU Reflected Sun (Option ج) | `THREE.ClippingGroup` (`hardware-clip-distances`), `0.45×`/`0.58×` reflection + `D32F` readable `DepthTexture`, `sky.showSunDisc = 0` in reflection, full-res post-TAAU analytical reflected sun (`reflected-sun-pass.ts`) using direct orthonormal `camera.matrixWorld` basis rays (`camera.updateMatrixWorld(true)`), `R16Float` heightfield shoreline lock, linear-meter `depthTexelUv` `sceneY` foreground masking, shared `evalLakeWaveNormal` (`water-waves.ts`), + 3×3 Gaussian PCF ridge occlusion + 5-tap edge-aware ridge AA | A/B proof (`ab-1..ab-4`) confirmed `TAAUNode` (`60,800` HDR radiance + flat-water `canLock`/`thinFeature` + velocity mismatch) caused the moving ghost sun disc. Option ج eliminates ghosting and disc pixelation 100%, stays mathematically locked during live walking/strafing/turning, cannot bleed onto dry land or boardwalk, and smooths mountain ridge reflections. |
| Phase 2 Eroded Terrain (`1024²`) & PBR | `840×840 m` hydraulic (`480k` droplets) + granite thermal eroded `1024×1024` heightfield with Musgrave crags (`6×6` chunks), 5 CC0 Poly Haven PBR layers packed into 3 UASTC+Zstd KTX2 arrays (`ground-{albedo,normal,orm}-array.ktx2`) | Uses only 5 terrain texture bindings (`<16` WebGPU limit). Dual-scale golden-angle sampling + strong triplanar granite rock relief + deeper cavity AO (`0.24..1.0`) deliver crisp alpine ridges while keeping shoreline, west boardwalk `(-118, 30) = 1.45 m`, and south bench `(-20, 76) = 2.25 m` locked. |
| 24-Hour Heightfield Terrain Self-Shadowing + Lightweight CSM | `512×512` `R16Float` GPU heightfield (`512 KB`) + 9-step direct-light raymarch inside `CachedCSMShadowNode.setup()` + 5-step reflection-pass heightfield shadow; all 36 terrain chunks `castShadow = false` (`receiveShadow = true`) | Cuts Phase 2 `shadowTriangles` by **99.1%** (`329,560 → 2,820`) and `shadowDrawCalls` by **61.1%** (`54 → 21`), eliminates CSM cascade seams across the full `840 m` valley, preserves Hemisphere/PMREM ambient 100%, AND adds real alpine valley shadows inside the lake reflection. |
| Phase 2 Sky, Night Dome & Fog | 46° N June 20 solar/lunar ephemeris (`solar.ts`), `SkyMesh` (no deprecated `turbidity`), additive `CustomBlending(One, One)` night dome (3D curved waxing gibbous Moon + crisp stars + Milky Way), dynamic `PMREMGenerator` IBL, and TSL `scene.fogNode` Rayleigh + Mie + low lake mist | Strictly obeys Section 6 palette (rose-violet dawn/dusk with zero orange frame dominance; midnight navy night sky with non-black shadow fill). Compatible with 3-channel `rg11b10ufloat` without alpha blend errors. |
| Horizon & West Boardwalk | Seamless `400 m → 4.15 km` sharper Musgrave alpine amphitheater (`240×64` Qual / `180×48` Perf + procedural rocky facet normals) + 3 slender distant northern towers (`~1.6 km`, night-only summit beacons) + instanced 40-plank weathered larch landing (`-118, 30`) | Closes horizon from ground and drone views (`View 9/10`); exact BVH colliders match visual steps and boardwalk deck (`1.72 m`). |

---

## 2. Verified Phase 2 + Polish Build, Visual Review & VM Test Evidence

- **Production Footprint:**
  - `public/assets/terrain/` + `public/libs/basis/`: **`18.50 MiB`** (`1024×1024` heightfield `2.0 MB` + sharper `1024²` splat/macro-normal + all 5 CC0 1K UASTC KTX2 sets + offline Basis WASM transcoder).
  - Full `dist/` build: **`20.2 MiB` (`21.2 MB` uncompressed)** (`337.84 kB` gzipped JS + `2.04 kB` gzipped CSS; PWA precache `17 entries`, `2.24 MiB` + Workbox `CacheFirst` runtime caching for `.ktx2` / `.bin` / `.wasm`) — well below the `40 MB` first-playable cap.
- **Code Quality & Structure:** 40 TypeScript modules under `src/`, **every file strictly `< 500` lines** (largest: `src/main.ts` at `498` lines, `src/debug/stress-scene.ts` at `489`, `src/ui/hud.ts` at `482`, `src/render/pipeline.ts` at `479`), zero circular dependencies, zero `any`.
- **Static & Unit Checks (`npm run verify`):**
  - `eslint src tests`: **0 errors, 0 warnings**
  - `tsc --noEmit`: **0 errors**
  - `vitest run`: **21 / 21 passed** (`frame-pacing.test.ts` 5, `drs.test.ts` 3, `camera-views.test.ts` 3, `solar.test.ts` 4, `collision.test.ts` 4, `reflected-sun-math.test.ts` 2)
- **Visual Self-Review & Empirical A/B Proof (Section 13):**
  - **Rounds 1–3 (20 captures/round):** Sealed far-ridge seams, calibrated `SkyMesh` linear HDR exposure & PMREM IBL, deep alpine night + 3D Moon + 5-octave capillary ripples, smooth shoreline.
  - **Polish Pass (A/B Proof + Round 4 + Live-Walking Fix):**
    - A/B captures (`ab-1..ab-6`) reproduced the exact Pad 3 ghost disc under `TAAU ON`, proved 100% disappearance under `TAAU OFF`, and verified Option (ج) delivers a crisp, circular, softly-rippled full-resolution reflected sun disc with zero ghosting and smooth `3×3 PCF` mountain occlusion.
    - Live-walking & dry-land tests (`walk-1..walk-7`, including `KeyW`/`KeyD` interactive walking, boardwalk edge cut, dry shore, and `0.75×` output scale) verified zero lag/jump during movement and zero bleed onto dry land or boardwalk planks.
    - Round 4 (`view01`, `view03` morning/noon/night, `view08`, `view09`, `0` errors) verified dramatically sharper alpine rock facets and seamless diagonal valley shadows on both terrain and lake reflections.
- **Headless Chrome 158 WebGPU Verification (`node scripts/smoke-test.mjs`, Mesa Lavapipe ICD):**
  - **Backend & Features:** `WebGPU`, `rg11b10ufloat`, `hardware-clip-distances`, `timestamp-query`, `astc`, **0 console / page / app errors**.
  - **Phase 2 Lake World Budgets (Performance `0.50×`, View 1):**
    - `main 219,686` (`≤ 1.2M`) | **`shadow 2,820`** (down **99.1%** from `329,560`!) | `reflection 164,388` | **`draws 74`** (`main 28 + shadow 21 + refl 25`, down **30.8%** from `107`, `≤ 250`) | tracked GPU memory `59.4 MB`.
  - **WebGPU Swapchain Pixel Verification (4 Times of Day, `848×600`):**
    - Morning View 1: `luma 28–249`, `98` color buckets
    - Dawn View 3: `luma 50–199`, `73` color buckets
    - Noon View 3: `luma 58–232`, `72` color buckets
    - Night View 3: `luma 2–182`, `24` color buckets
  - **20× Performance ↔ Quality Mode-Switch Zero-Leak Test:**
    - `beforeTextures: 25 → afterTextures: 25`, `beforeGeometries: 46 → afterGeometries: 46`, **`leaked: false`** (verifies `PlanarReflectionPass` `DepthTexture` and `R16Float` heightfield texture cleanly dispose).
- **OnePlus Pad 3 / 15R Hardware Metrics:** Not yet verified on the updated polish build — awaiting user re-test on device.

---

## 3. Known Issues & Planned Next-Phase Scope

1. **Pad 3 Hardware Testing Pending:** Re-verify reflected sun motion smoothness, mountain ridge sharpness, shadow performance savings, and thermal stability on OnePlus Pad 3.
2. **Phase 2 Interim Lake Surface (Full Water in Phase 3):** The current lake surface renders planar reflections, post-TAAU reflected sun disc, and 5-octave wind-patched ripples; underwater refraction, Beer-Lambert depth absorption, visible shallow bed, shore foam, and grazing-angle shore masking arrive in **Phase 3 (Lake)**.
3. **Bare Landscape by Design (Phases 4–5):** Forest trees, reeds, shore undergrowth, and boulders arrive in **Phase 4**, and the south-shore laminated timber architecture arrives in **Phase 5**.

---

## 4. Phase 2 + Polish Deliverables

- **Offline Terrain & PBR Asset Pipeline:** `scripts/generate-terrain.mjs` (`1024²`), `scripts/pack-terrain-pbr.py`, `public/assets/terrain/*`, `public/libs/basis/*`
- **Sky, Lighting, Shadows & Atmosphere:** `src/sky-weather/{solar,sky,aerial-fog}.ts`, `src/render/{shadows,heightfield-shadow,pipeline,swapchain-capture}.ts`, `tests/solar.test.ts`
- **World, Terrain & Water Surface:** `src/world/{terrain-height,terrain-material,far-ridges,boardwalk,lake-world}.ts`, `src/water/{water-waves,phase2-lake-surface,planar-reflection,reflected-sun-pass}.ts`
- **UI & QA:** `src/ui/{time-controls,hud}.ts`, `src/debug/{qa-api,camera-views}.ts`, `scripts/smoke-test.mjs`

---

## 5. Next Step

Wait for user verification of the Phase 2 polish pass on OnePlus Pad 3 (moving reflection check with zero ghosting, sharpened mountains, and lighter shadow load) and `"كمل"`. Then proceed to **Phase 3 (Lake)** — full Section 5 water optics, refraction, depth absorption, ripples, and shore interaction.
