# Lake 2100 — Project Status (`STATUS.md`)

> **Rule 8:** Read this file first at the start of every session. Update at the end of every phase.

- **Current Phase:** **Phase 2 (Terrain, Sky & Light) Complete** — Deployed to GitHub Pages, awaiting OnePlus Pad 3 verification & `"كمل"`
- **Last Updated:** 2026-12-25
- **Deployed URL:** `https://ekmal799-del.github.io/lake-2100/`

---

## 1. Key Architecture & Rendering Decisions (Phases 0–2)

| Decision | Choice | Rationale & Verification |
|---|---|---|
| Three.js & Collision | `three@0.188.0` + `@types/three@0.188.0` + `three-mesh-bvh@0.10.1` (exact pins) | Native `WebGPURenderer`, `RenderPipeline`, `TAAUNode`, `CSMShadowNode`, `GPUTimer`, `ClippingGroup`, `SkyMesh`, and BVH capsule collision with zero `SharedArrayBuffer` dependency. |
| HDR Targets & TAAU | `THREE.RenderPipeline` + `TAAUNode` (`samples: 0`, `RG16F` velocity MRT, `rg11b10ufloat` HDR) + zero-allocation `resetTaauHistory()` | Verified in live WebGPU run (`hdrFormatLabel: rg11b10ufloat`). Clean single-frame history reseed on abrupt time/view jumps prevents bright edge locking across Dawn/Noon/Night transitions. |
| Quality Pacing (144 Hz) | `36 fps` (`/4`) → `28.8 fps` (`/5`) → `24 fps` (`/6`, **last resort, flagged as target failure**) | Verified in `tests/frame-pacing.test.ts`; eliminates judder on 144 Hz panels and honestly flags `<30 fps` fallback. |
| Lake Planar Reflection | `THREE.ClippingGroup` (`enabled = false` in main pass, `enabled = true` in reflection pass) + right-handed mirrored `up = (-up.x, +up.y, -up.z)` | Zero `Discard()` branches in main-pass shaders (preserves Adreno Early-Z / LRZ). Confirmed `reflectionClipMode: hardware-clip-distances`. |
| Phase 2 Eroded Terrain & PBR | `840×840 m` hydraulic+thermal eroded basin (`6×6` × `64×64` chunks), 5 CC0 Poly Haven PBR layers packed into 3 UASTC+Zstd KTX2 arrays (`ground-{albedo,normal,orm}-array.ktx2`) | Uses only 5 terrain texture bindings (safely below WebGPU's 16/stage limit). Dual-scale golden-angle sampling + triplanar granite slopes + wet shore darkening eliminate tiling. |
| Phase 2 Sky, Night Dome & Fog | 46° N June 20 solar/lunar ephemeris (`solar.ts`), `SkyMesh` (no deprecated `turbidity`), additive `CustomBlending(One, One)` night dome (3D curved waxing gibbous Moon + crisp stars + Milky Way), dynamic `PMREMGenerator` IBL, and TSL `scene.fogNode` Rayleigh + Mie + low lake mist | Strictly obeys Section 6 palette (rose-violet dawn/dusk with zero orange frame dominance; midnight navy night sky with non-black shadow fill). Compatible with 3-channel `rg11b10ufloat` without alpha blend errors. |
| Horizon & West Boardwalk | Seamless `400 m → 4.15 km` layered alpine amphitheater + 3 slender distant northern towers (`~1.6 km`, night-only summit beacons) + instanced 40-plank weathered larch landing (`-118, 30`) | Closes horizon from ground and drone views (`View 9/10`); exact BVH colliders match visual steps and boardwalk deck (`1.72 m`). |

---

## 2. Verified Phase 2 Build, Visual Review & VM Test Evidence

- **Production Footprint:**
  - `public/assets/terrain/` + `public/libs/basis/`: **`15.57 MB`** (all 5 CC0 1K UASTC KTX2 sets + baked heightfield/splat/macro-normal + offline Basis WASM transcoder).
  - Full `dist/` build: **`17 MB`** uncompressed (`333.8 kB` gzipped JS + `2.04 kB` gzipped CSS; PWA precache `17 entries`, `2.23 MiB` + Workbox `CacheFirst` runtime caching for `.ktx2` / `.bin` / `.wasm`) — well below the `40 MB` first-playable cap.
- **Code Quality & Structure:** 33 TypeScript modules under `src/`, **every file strictly `< 500` lines** (largest: `src/render/pipeline.ts` at 496 lines, `src/main.ts` at 493 lines), zero circular dependencies, zero `any`.
- **Static & Unit Checks (`npm run verify`):**
  - `eslint src tests`: **0 errors, 0 warnings**
  - `tsc --noEmit`: **0 errors**
  - `vitest run`: **19 / 19 passed** (`frame-pacing.test.ts` 5, `drs.test.ts` 3, `camera-views.test.ts` 3, `solar.test.ts` 4, `collision.test.ts` 4)
- **Visual Self-Review (Section 13 — 3 Rounds, 20 WebGPU Captures per Round at `1024×724` Quality):**
  - **Round 1 → Round 2:** Fixed inverted far-ridge triangle winding (sealed `View 9/10` sky slits), calibrated `SkyMesh` linear HDR exposure & PMREM `envIntensity`, replaced grey night sky / straight Milky Way / waffle ripples with deep alpine night + 5-octave non-orthogonal capillary waves, balanced rock-rib terrain contrast, added zero-allocation TAAU history reset.
  - **Round 2 → Round 3:** Removed flat `0.05 m` shoreline erosion shelf and smoothed coast (`generate-terrain.mjs`), expanded CSM `lightMargin` (`120 → 260 m`) & `shadow.camera.far` (`420 → 650 m`) eliminating the `View 3` left-hill shadow seam, upgraded Moon to curved 3D spherical terminator + lifted night starlight fill, warmed larch boardwalk planks, hid tower summit beacons during daytime, and tightened planar reflection clip margin (`+0.03 m`).
- **Headless Chrome 158 WebGPU Verification (`node scripts/smoke-test.mjs`, Mesa Lavapipe ICD):**
  - **Backend & Features:** `WebGPU`, `rg11b10ufloat`, `hardware-clip-distances`, `timestamp-query`, `astc`, **0 console / page / app errors**.
  - **Phase 2 Lake World Budgets (Performance `0.50×`, View 1):**
    - `main 205,094` (`≤ 1.2M`) | `shadow 329,560` | `reflection 149,796` | `draws 107` (`main 28 + shadow 54 + refl 25`, `≤ 250`) | tracked GPU memory `57.4 MB` (`39.6 MB` post-stress baseline).
  - **WebGPU Swapchain Pixel Verification (4 Times of Day, `848×600`):**
    - Morning View 1: `luma 39–249`, `92` color buckets
    - Dawn View 3: `luma 54–203`, `71` color buckets
    - Noon View 3: `luma 64–232`, `71` color buckets
    - Night View 3: `luma 2–200`, `23` color buckets
  - **20× Performance ↔ Quality Mode-Switch Zero-Leak Test:**
    - `beforeTextures: 24 → afterTextures: 24`, `beforeGeometries: 51 → afterGeometries: 51`, **`leaked: false`**.
  - **Synthetic Stress Budgets (Unbroken from Phase 1):**
    - Perf `1.0×` / `0.75×`: `main 1.015M–1.017M` | `shadow 179.6K` | `refl 133.7K–135.3K` | `draws 194–195`.
    - Qual `1.0×` / `0.75×`: `main 2.027M–2.032M` | `shadow 437.1K–495.9K` | `refl 260.9K–265.9K` | `draws 293–302`.
- **OnePlus Pad 3 / 15R Hardware Metrics:** Not yet verified — awaiting user testing of the live Phase 2 deployment.

---

## 3. Known Issues & Planned Next-Phase Scope

1. **Pad 3 Hardware Testing Pending:** Real fps, 1% lows, ASTC hardware transcoding speed, `144 Hz` cadence, and visual calibration on the Pad 3 display must be verified on device.
2. **Phase 2 Interim Lake Surface (Full Water in Phase 3):** The current lake surface renders planar reflections and subtle wind-patched ripples to support landscape evaluation; underwater refraction, Beer-Lambert depth absorption, visible shallow bed, shore foam, and grazing-angle camera-side bank masking (`View 5`/`View 8` bottom-edge shore reflection) will be implemented in **Phase 3 (Lake)**.
3. **Bare Landscape by Design (Phases 4–5):** Forest trees, reeds, shore undergrowth, and boulders arrive in **Phase 4**, and the south-shore laminated timber architecture arrives in **Phase 5**.

---

## 4. Phase 2 Deliverables

- **Offline Terrain & PBR Asset Pipeline:** `scripts/generate-terrain.mjs`, `scripts/pack-terrain-pbr.py`, `public/assets/terrain/*`, `public/libs/basis/*`
- **Sky, Lighting & Atmosphere:** `src/sky-weather/{solar,sky,aerial-fog}.ts`, `tests/solar.test.ts`
- **World, Terrain & Water Surface:** `src/world/{terrain-height,terrain-material,far-ridges,boardwalk,lake-world}.ts`, `src/water/{phase2-lake-surface,planar-reflection}.ts`
- **UI, QA & Pipeline Upgrades:** `src/ui/{time-controls,hud}.ts`, `src/debug/{qa-api,camera-views}.ts`, `src/render/{pipeline,shadows}.ts`, `scripts/smoke-test.mjs`

---

## 5. Next Step

Wait for user review of Phase 2 on OnePlus Pad 3 (dawn/noon/night lighting & sky presets, walking the west boardwalk & shore, optional benchmark report) and `"كمل"`. Then proceed to **Phase 3 (Lake)** — full Section 5 water optics, refraction, depth absorption, ripples, and shore interaction.
