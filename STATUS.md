# Lake 2100 — Project Status (`STATUS.md`)

> **Rule 8:** Read this file first at the start of every session. Update at the end of every phase.

- **Current Phase:** Phase 0 approved with 4 corrections applied — starting **Phase 1 (Foundation)**
- **Last Updated:** 2026-12-24
- **Deployed URL:** Deploying to `https://ekmal799-del.github.io/lake-2100/` in Phase 1.

---

## 1. Key Phase 0 Decisions & Rationale

| Decision | Choice | Rationale |
|---|---|---|
| Three.js version | `three@0.188.0` + `@types/three@0.188.0` (exact pin) | Latest stable release on npm; provides mature `WebGPURenderer`, `RenderPipeline`, `TAAUNode`, `CSMShadowNode`, `GPUTimer`, `SkyMesh`, `MeshSSSNodeMaterial`, `lodDither`, `BundleGroup`. |
| Collision library | `three-mesh-bvh@0.10.1` (exact pin) | Meets Section 2 (no physics engine, capsule against BVH), supports `three >= 0.159.0`, requires no `SharedArrayBuffer`. |
| TypeScript & Linting | `typescript@6.0.3`, `eslint@10.17.0`, `typescript-eslint@8.77.0` | Verified peer-dependency compatibility (`typescript-eslint@8.77.0` requires `typescript < 6.1.0`; latest TS `7.1.2` conflicts). Gives strict type-aware linting with `no-explicit-any`. |
| Bundler, Test & PWA | `vite@8.4.6`, `vitest@5.1.2`, `vite-plugin-pwa@2.0.0` | Latest stable versions with zero peer conflicts; supports GitHub Pages base path `/lake-2100/` and offline-playable PWA without COOP/COEP headers. |
| Post-processing, Upscaling & HDR RT Memory | `THREE.RenderPipeline` + `TAAUNode` (`samples: 0`, `RGFormat` velocity, `rg11b10ufloat` HDR targets when supported) | Recomputed itemized RT+swapchain VRAM (`docs/RENDER-BUDGET.md` §4): `RGBA16F` at native `3392×2400` breaks the `900 MB` cap (`433 MB` RT+swapchain at Qual Max `0.80×`). Switching opaque HDR targets to `rg11b10ufloat` (`4 Bpp`, verified in `three@0.188.0` & safe for `TAAUNode`) + rebalanced `295 MB` ASTC texture budget keeps peak VRAM at `854 MB` at full native output. Phase 1 also benchmarks `1.0×` vs `0.75×` output on Pad 3. |
| Quality Pacing at 144 Hz | `36 fps` (div 4) → `28.8 fps` (div 5) → `24 fps` (div 6, **last resort, flagged as target failure**) | Eliminates judder on 144 Hz panels while trying 28.8 fps before falling to 24 fps, and honestly reports 24 fps as failing the 30 fps target. |
| GPU Profiling | `THREE.GPUTimer` | Verified in `three@0.188.0` source that `trackTimestamp` and `resolveTimestampsAsync()` were removed in r188 and replaced by `GPUTimer` (supports multiple concurrent/nested pass timers). |
| Dynamic Resolution Scaling (DRS) | Quantized discrete steps with sustained-load hysteresis | Verified in `Reprojection.js:134` that changing `scenePass` depth size resets `TAAUNode` history; quantized hysteresis avoids per-frame resets while reacting smoothly to sustained/thermal load. |
| Lake Planar Reflection Clipping | Hardware `clip-distances` (vertex stage) + reflection-only material variants (ZERO `Discard()` in main-pass materials) | Verified in `NodeMaterial.js:662-682` & `RenderObject.js:274,444`: main pass compiles with zero clipping code (preserving Adreno Early-Z / LRZ), while reflection pass uses vertex `clip-distances` when supported or isolated reflection-only materials otherwise. |
| Shadow Caching | Subclassed `CSMShadowNode` (`CachedCSMShadowNode`) | Staggers far cascade updates on camera/sun delta thresholds while keeping near cascades crisp and texel-snapped. |
| Far Tree Impostors | Custom instanced octahedral impostors + `lodDither` | Built-in `Impostor` is experimental and limits instancing to meshlet pipelines; custom instanced impostors integrate cleanly with GPU culling, reflections, and lighting. |
| VM Test Rendering | Headless Chrome 158 WebGPU SwiftShader (low-res correctness) | Verified VM has no hardware GPU; Chrome 158 with `--enable-unsafe-webgpu --enable-unsafe-swiftshader --enable-features=Vulkan` exposes software WebGPU with `texture-compression-astc`, `rg11b10ufloat-renderable`, `clip-distances`, and `timestamp-query`. |

---

## 2. Verified Phase 0 Measurements & Environment Facts

- **VM:** Ubuntu 24.04 x86_64, 4 vCPU, 15 GiB RAM, no hardware GPU.
- **Node / npm / git:** `v22.23.5` / `12.2.2` / `2.56.1`.
- **Browser:** Google Chrome `158.0.8127.36` — Software WebGPU (`google` / `swiftshader`, `info.isFallbackAdapter: true`, 21 features incl. `texture-compression-astc`, `rg11b10ufloat-renderable`, `clip-distances`, `timestamp-query`, `maxTextureDimension2D: 8192`) + WebGL 2 SwiftShader.
- **External Libraries:** `registry.npmjs.org` (200), `api.polyhaven.com` (200), `ambientcg.com` (200), `KTX-Software v4.4.2` GitHub release (302/reachable).
- **GitHub Repo:** `ekmal799-del/lake-2100` (Public, Actions enabled, `admin/push` access verified, Pages not yet enabled).
- **OnePlus Pad 3 / 15R Benchmarks:** Not yet measured (starts in Phase 1).

---

## 3. Known Issues & Open Risks

1. **GitHub Pages is not yet active** (returns 404) — activating via GitHub Actions workflow in Phase 1.
2. **No hardware GPU on VM** — VM screenshots will be low-resolution SwiftShader WebGPU correctness captures; true frame rates and thermal behavior come exclusively from the user's OnePlus Pad 3 starting in Phase 1.
3. **`KTX-Software` (`ktx` / `toktx`) is not preinstalled** — will be fetched (`v4.4.2`) in Phase 2 when PBR texture encoding begins.
4. **Native `3392 × 2400` vs `0.75×` TAAU cost, `rg11b10ufloat-renderable`, `clip-distances`, and `timestamp-query` on Pad 3 Adreno 830** are unverified until Phase 1 benchmark runs on device (see `docs/RISKS.md` Risks 1 & 4).

---

## 4. Phase 0 Deliverables

- [package.json](package.json) & [package-lock.json](package-lock.json) — exact pinned dependencies (0 conflicts)
- [.gitignore](.gitignore)
- [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md) — VM, browser WebGPU, network, and pinned-version audit
- [docs/THREE-NOTES.md](docs/THREE-NOTES.md) — verified `three@0.188.0` WebGPU/TSL (`rg11b10ufloat`, hardware `clip-distances`, `TAAUNode`, `GPUTimer`, `CSMShadowNode`) & `three-mesh-bvh@0.10.1` API reference
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — 12-module system design, lifecycle, frame pacing (`36 → 28.8 → 24 fail`), streaming, PWA, Phase 1 benchmark + synthetic stress scene + single-mode endurance test
- [docs/RENDER-BUDGET.md](docs/RENDER-BUDGET.md) — per-pass GPU ms, itemized RT+swapchain VRAM audit & rebalancing (`854 MB` peak), separate main/shadow/reflection triangles, draw calls, download budgets
- [docs/RISKS.md](docs/RISKS.md) — 9 technical risks with evidence, mitigations, and explicit fallback alternatives
- [ASSETS.md](ASSETS.md) — CC0 policy, reachability verification, texel/PBR standard, asset registry
- [STATUS.md](STATUS.md) — this project memory file

---

## 5. Next Step

Execute **Phase 1 (Foundation)**:
1. Configure TypeScript strict (`tsconfig.json`), ESLint strict (`eslint.config.js`), Vite (`base: '/lake-2100/'`, `vite-plugin-pwa`), Vitest, and GitHub Actions CI + GitHub Pages deploy workflow (`.github/workflows/deploy.yml`).
2. Implement `core`, `render` (`WebGPURenderer` + `RenderPipeline` + `TAAUNode` with `rg11b10ufloat` when supported + `GPUTimer` + quantized DRS + even-divisor pacing `36→28.8→24 fail` + device-loss recovery), WebGPU capability gate with clear Arabic fallback, minimal Arabic RTL HUD, multi-touch floating stick + look / keyboard+mouse / gamepad controls, `three-mesh-bvh` capsule walker on a clean test terrain, on-screen error panel with Copy button, 10 deterministic URL camera views, separate Simple Terrain + Labelled Synthetic Stress Scene 90 s benchmarks (measuring TAAU at `1.0×` native and `0.75×` output, reporting main/shadow/reflection triangles separately), and single-mode user-selected 10-minute endurance test.
3. Verify CI checks (lint, typecheck, unit tests, Playwright WebGPU smoke test, 20× mode-switch zero-leak test) and deploy live to `https://ekmal799-del.github.io/lake-2100/` for testing on OnePlus Pad 3.
