# Lake 2100 — Project Status (`STATUS.md`)

> **Rule 8:** Read this file first at the start of every session. Update at the end of every phase.

- **Current Phase:** **Phase 1 (Foundation) Complete** — Deployed to GitHub Pages, awaiting OnePlus Pad 3 verification & `"كمل"`
- **Last Updated:** 2026-12-24
- **Deployed URL:** `https://ekmal799-del.github.io/lake-2100/`

---

## 1. Key Architecture & Rendering Decisions (Phases 0–1)

| Decision | Choice | Rationale & Verification |
|---|---|---|
| Three.js & Collision | `three@0.188.0` + `@types/three@0.188.0` + `three-mesh-bvh@0.10.1` (exact pins) | Native `WebGPURenderer`, `RenderPipeline`, `TAAUNode`, `CSMShadowNode`, `GPUTimer`, `ClippingGroup`, and BVH capsule collision with zero `SharedArrayBuffer` dependency. |
| Tooling & PWA | `typescript@6.0.3`, `eslint@10.17.0`, `typescript-eslint@8.77.0`, `vite@8.4.6`, `vitest@5.1.2`, `vite-plugin-pwa@2.0.0` | Strict TS (`no-explicit-any`), offline-playable fullscreen landscape Arabic RTL PWA scoped to `/lake-2100/`. |
| HDR Targets & TAAU | `THREE.RenderPipeline` + `TAAUNode` (`samples: 0`, `RG16F` velocity MRT, `rg11b10ufloat` HDR when `rg11b10ufloat-renderable` is present) | Verified in `three@0.188.0` source & live WebGPU run (`hdrFormatLabel: rg11b10ufloat`). Rebalanced peak VRAM is `854.0 MB` at native `3392×2400` (`≤ 900 MB` cap). Phase 1 benchmarks both `1.00×` native and `0.75×` output scale on Pad 3. |
| Quality Pacing (144 Hz) | `36 fps` (`/4`) → `28.8 fps` (`/5`) → `24 fps` (`/6`, **last resort, flagged as target failure**) | Verified in `tests/frame-pacing.test.ts`; eliminates judder on 144 Hz panels and honestly flags `<30 fps` fallback. |
| Lake Planar Reflection Clipping | `THREE.ClippingGroup` (`enabled = false` in main pass, `enabled = true` in reflection pass) + reflection-only material fallback | Zero `Discard()` branches in main-pass shaders (preserves Adreno Early-Z / LRZ). Live VM WebGPU confirmed `reflectionClipMode: hardware-clip-distances`. |
| CSM Shadow Caching & Leak Fix | `CachedCSMShadowNode` (`src/render/shadows.ts`) + clean `DirectionalLight` replacement | Discovered and fixed upstream `three@0.188.0` `CSMShadowNode.dispose()` cascade texture leak and `AnalyticLightNode` shadow-node caching quirk (recorded in `docs/THREE-NOTES.md`). |
| WebGPU Photo / QA Capture | Synchronous `copyTextureToBuffer` on `backend.context.getCurrentTexture()` (`COPY_SRC`) | Works on both Android hardware GPUs and headless Linux Vulkan (where Chrome Skia cannot capture CPU-Vulkan SharedImages). |

---

## 2. Verified Phase 1 Build & VM Test Evidence

- **Production Bundle (`dist/`):** `1.05 MB` uncompressed (`279.5 kB` gzipped JS + `2.04 kB` gzipped CSS), PWA Workbox precache `13 entries` (`1002.15 KiB`) — far below the `40 MB` first-playable cap.
- **Code Quality & Structure:** 25 TypeScript modules under `src/` (largest file `486` lines, all `≤ 500` lines), zero circular dependencies, zero `any`.
- **Static & Unit Checks (`npm run verify`):**
  - `eslint src tests`: **0 errors, 0 warnings**
  - `tsc --noEmit`: **0 errors**
  - `vitest run`: **15 / 15 passed** (`frame-pacing.test.ts` 5, `drs.test.ts` 3, `camera-views.test.ts` 3, `collision.test.ts` 4 including `0.28 m` step-up climb & `0.55 m` tall-ledge block)
- **Headless Chrome 158 WebGPU Verification (`scripts/smoke-test.mjs` via Mesa Lavapipe ICD):**
  - **Backend & Features:** `WebGPU`, `rg11b10ufloat`, `hardware-clip-distances`, `GPUTimer` timestamps active, **0 console / page / app errors**.
  - **Genuine WebGPU Swapchain Pixel Verification:**
    - Simple Terrain View 1 (`848×600`): non-blank (`luma 51–165`, `39` color buckets) — lake basin, boardwalk, step-up test platform, south colonnade massing, planar lake reflection, soft PCF shadows all visually inspected.
    - Synthetic Stress Performance View 1 (`848×600`): `luma 3–162`, `91` color buckets.
    - Synthetic Stress Quality View 1 (`848×600`): `luma 2–162`, `89` color buckets.
  - **20× Performance ↔ Quality Mode-Switch Zero-Leak Test (with full 3↔4 cascade CSM rebuild):**
    - `beforeTextures: 14 → afterTextures: 14`, `beforeGeometries: 24 → afterGeometries: 24`, **`leaked: false`**.
  - **Post-Stress Benchmark Teardown Recovery:**
    - `textures: 9` (≤ 14), `geometries: 24` (exact baseline), Perf `1.0×` (`44.0 MB`) → `0.75×` (`39.4 MB`), Qual `1.0×` (`104.0 MB`) → `0.75×` (`99.5 MB`).
  - **Calibrated Synthetic Stress Scene Budgets (Separate Main / Shadow / Reflection Triangles):**
    - **Simple Terrain (Perf):** `main 39,458` | `shadow 118,128` | `reflection 39,380` | `draws 83`
    - **Synthetic Stress — Performance (`1.0×` & `0.75×`):** `main 1,013,522–1,016,722` (`≤ 1.2M`) | `shadow 179,612` | `reflection 132,096–135,296` | `draws 193–195` (`≤ 250`)
    - **Synthetic Stress — Quality (`1.0×` & `0.75×`):** `main 2,026,754–2,031,754` (`≤ 2.5M`) | `shadow 509,328–568,128` | `reflection 260,880–265,880` | `draws 302–311` (`≤ 400`)
- **OnePlus Pad 3 / 15R Hardware Metrics:** Not yet verified — awaiting user testing of the live link.

---

## 3. Known Issues & Open Items

1. **Pad 3 Hardware Testing Pending:** Real fps, 1% lows, `144 Hz` even-divisor cadence, `1.0×` vs `0.75×` TAAU cost, `rg11b10ufloat-renderable`, `clip-distances`, `timestamp-query`, touch feel, and Minute 1 vs Minute 10 thermal drift cannot be measured on the headless Linux VM and must come from the user's OnePlus Pad 3 benchmark reports.
2. **Test Terrain & Synthetic Stress Visuals Only:** Phase 1 intentionally renders a clean test terrain and a labelled synthetic stress proxy (not final PBR terrain, sky, water, forest, or architecture — those begin in Phases 2–6).
3. **`KTX-Software` (`ktx` / `toktx`)** will be integrated in Phase 2 when CC0/procedural PBR textures begin.

---

## 4. Phase 1 Deliverables

- **Tooling / PWA / CI:** `tsconfig.json`, `eslint.config.js`, `vite.config.ts`, `vitest.config.ts`, `index.html`, `public/icons/*`, `scripts/smoke-test.mjs`, `.github/workflows/deploy.yml`
- **Config & Core:** `src/config/{types,performance,quality}.ts`, `src/core/{clock,frame-pacing,gpu-check,lifecycle,math}.ts`
- **Render & Water:** `src/render/{drs,gpu-timer,pipeline,shadows}.ts`, `src/water/planar-reflection.ts`
- **World & Player:** `src/world/test-terrain.ts`, `src/player/{collision,input,walker}.ts`
- **Debug & UI:** `src/debug/{benchmark,benchmark-runner,camera-views,report-format,stress-scene}.ts`, `src/ui/{error-panel,hud}.ts`, `src/styles/app.css`, `src/main.ts`
- **Unit Tests:** `tests/{camera-views,collision,drs,frame-pacing}.test.ts`

---

## 5. Next Step

Wait for user testing on OnePlus Pad 3 (walking/touch, Synthetic Stress benchmark report comparing `1.00×` vs `0.75×` TAAU, optional single-mode 10-minute Endurance test) and `"كمل"`. Fix any measured bottleneck or Pad 3 issue first, then begin **Phase 2 (Terrain, Sky & Light)**.
