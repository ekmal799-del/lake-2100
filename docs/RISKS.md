# Lake 2100 — Phase 0 Technical Risk Register

Each risk includes verified Phase 0 evidence, concrete mitigation, and (per Rule 3) explicit fallback alternatives if a constraint cannot be met as initially planned.

---

## Risk 1: Native `3392 × 2400` Output Fill-Rate & VRAM Cost of TAAU on Adreno 830
- **Severity:** High | **Likelihood:** Medium-High
- **Context / Evidence:** Two `RGBA16F` (`8 Bpp`) TAAU buffers at `3392 × 2400` (`8.14 Mpx`) alone consume `130.25 MB`, pushing Quality Max (`0.80×`) RT + swapchain VRAM to `433.0 MB` (breaking the `900 MB` cap). Even with `rg11b10ufloat` (`4 Bpp`, cutting TAAU history+resolve to `65.13 MB` and Quality Max total peak to `854 MB`), resolving `8.14 Mpx` with 9-tap Lanczos2 at `72 fps` (144 Hz / 2) consumes substantial Adreno 830 bandwidth under Minute-10 heat.
- **Primary Mitigation:**
  - Use `rg11b10ufloat` (`RGBFormat + UnsignedInt101111Type`, `4 Bpp`) for opaque HDR targets (`scenePass` color, pre-water copy, planar reflection color, `TAAUNode` history/resolve) whenever `rg11b10ufloat-renderable` is supported, plus `RGFormat` (`RG16F`) velocity and `samples: 0`.
  - Merge tonemapping/dithering into `RenderPipeline`'s final `renderOutput` pass with zero extra native full-screen passes.
  - Measure exact `TAAUNode` ms at **both `1.0×` native (`3392×2400`) and `0.75×` (`2544×1800`)** on the OnePlus Pad 3 in the Phase 1 synthetic stress benchmark before adopting any resolution trade-off.
- **Fallback Alternatives (if Pad 3 benchmark shows native resolve exceeds budget or lacks `rg11b10ufloat-renderable`):**
  1. Cap output pixel ratio to `0.75×` native (`2544 × 1800`, 231 PPI on 13.2") in Performance Mode (or both modes if `rg11b10ufloat-renderable` is unavailable — Option B/C in `docs/RENDER-BUDGET.md`), cutting TAAU fill-rate by `44%` and saving `71–100 MB` VRAM.
  2. Replace `TAAUNode` Lanczos2 resolve with a lighter bilinear+RCAS spatial-temporal resolve shader in Performance Mode while keeping full `TAAUNode` in Quality Mode.

---

## Risk 2: `TAAUNode` History Reset During Dynamic Resolution Scaling (DRS)
- **Severity:** High | **Likelihood:** Confirmed in Source (`Reprojection.js:134-143`)
- **Context / Evidence:** Verified in `node_modules/three/examples/jsm/utils/Reprojection.js`: `needsHistoryReset()` returns `true` whenever `depth.image.width` or `height` changes, causing `TAAUNode` to reseed history with a 1-frame bilinear upscale. Continuous DRS would cause visible shimmer.
- **Primary Mitigation:**
  - Implement quantized DRS steps (5 discrete levels across `0.42–0.60` in Perf, `0.55–0.80` in Quality) driven by sustained 2.5–6.0 s rolling windows and a ≥3 s cooldown so resolution only changes under true sustained/thermal load shifts.
- **Fallback Alternatives:**
  1. Keep `scenePass` allocation fixed at the mode's max DRS target and render into a dynamic sub-viewport (requires a custom viewport-aware `TAAUNode` fork in `src/render/`), eliminating all texture reallocations and history resets during DRS.
  2. Lock resolution during short camera pans and apply quantized DRS steps strictly during low-motion or sustained thermal transitions.

---

## Risk 3: Foliage Overdraw & Ghosting on Thin Swaying Branches (Adreno TBDR + TAAU)
- **Severity:** High | **Likelihood:** High
- **Context / Evidence:** Alpha-tested/dithered foliage causes heavy Early-Z disable and overdraw on mobile tile-based GPUs; furthermore, if wind-displaced vertices don't populate `positionPrevious`, `VelocityNode` writes zero motion vectors and TAAU ghosts heavily on swaying twigs/leaves against the bright sky.
- **Primary Mitigation:**
  - Model tight leaf-cluster cards/meshes (trimmed polygons around leaf clusters, never large mostly-transparent squares) and sort opaque trunks/branches front-to-back before foliage.
  - Evaluate our unified wind field at both `windTime` (`positionLocal`) and `prevWindTime` (`positionPrevious`) in TSL so every branch and reed writes exact NDC velocity into `velocity` MRT.
  - Use `lodDither` (`three/tsl`) for pop-free LOD transitions and baked octahedral impostors beyond ~90–140 m.
- **Fallback Alternatives:**
  1. Increase `TAAUNode.currentFrameWeight` selectively via a foliage-mask/velocity boost on high-frequency leaf clusters to eliminate residual ghosting.
  2. Use tighter alpha-cutout distance thresholds and slightly earlier LOD1→impostor transition distances in Performance Mode.

---

## Risk 4: Chrome on Android WebGPU Driver Quirks (`timestamp-query`, `rg11b10ufloat-renderable`, `clip-distances`, `ASTC`, `reversedDepthBuffer`)
- **Severity:** Medium-High | **Likelihood:** Medium
- **Context / Evidence:** While VM Chrome 158 SwiftShader exposes `timestamp-query`, `rg11b10ufloat-renderable`, `clip-distances`, `texture-compression-astc`, and `float32-filterable`, Android Chrome / Adreno 830 driver builds may restrict optional features or exhibit Vulkan driver edge cases on `reversedDepthBuffer`.
- **Primary Mitigation:**
  - Phase 1 benchmark reports exact `adapter.info`, `adapter.features` (specifically logging `timestamp-query`, `rg11b10ufloat-renderable`, `clip-distances`, `texture-compression-astc`), `adapter.limits`, and whether `GPUTimer` returns non-null timings.
  - If `clip-distances` is absent, lake reflection clipping uses reflection-only material variants (never adding a `discard` branch to main-pass materials).
  - If `rg11b10ufloat-renderable` is absent, automatically fall back to `HalfFloatType` and surface Option C memory telemetry clearly in the report.
  - Handle `GPUTimer.end() === null` gracefully without crashing or inventing GPU ms.
- **Fallback Alternatives:**
  1. If `timestamp-query` is unavailable on Pad 3 Chrome, add an optional per-pass isolation diagnostic mode in the benchmark (toggling individual passes on a frozen camera) to measure marginal frame-time cost per pass on device.
  2. If `reversedDepthBuffer` triggers any Adreno driver artifact in Phase 1/2, switch cleanly to standard depth with calibrated `near = 0.25 m`, `far = 4500 m`.

---

## Risk 5: Cloud VM Has No Hardware GPU (Visual QA Only at Low-Res Software WebGPU)
- **Severity:** Medium | **Likelihood:** Confirmed in Phase 0
- **Context / Evidence:** VM has 4 vCPUs, 0 GPUs; Chrome 158 runs WebGPU on SwiftShader CPU emulation. Rendering `3392 × 2400` in SwiftShader is extremely slow.
- **Primary Mitigation:**
  - Follow Section 2 strictly: capture deterministic 10-view correctness/review screenshots on VM WebGPU SwiftShader at low resolution (`848 × 600` or `640 × 452`, exact Pad 3 aspect ratio `1.413:1`), and use WebGL 2 (`?backend=webgl`) only if fast layout checks are needed (explicitly labeled).
  - Rely on the user's OnePlus Pad 3 for real-time fluidity, visual crispness at full resolution, and all benchmark/endurance metrics.
- **Fallback Alternatives:**
  1. Render high-resolution single-frame offline captures on SwiftShader with an extended Playwright timeout strictly for Phase 6 (50 cm interior inspection) and Phase 10 final verification.
  2. Use the Pad 3's built-in Photo Mode (Section 8) when full-resolution hardware screenshots are helpful for verification.

---

## Risk 6: Interior Indirect Lighting Without Light Leaks Across 25 Time/Weather States
- **Severity:** High | **Likelihood:** Medium
- **Context / Evidence:** Section 6 mandates: *"Interior light must respond to the time of day. Use baked sky visibility and bounce data modulated by live sun and sky, or a better method you can justify. Light leaks through walls are a failure."* Real-time SSGI/VXGI is too expensive for 13 ms on mobile Adreno 830.
- **Primary Mitigation:**
  - Use baked spatial **sky-visibility + directional sun-bounce data** (authored/baked offline or via `LightProbeGridVoxelBaker` constrained to interior room bounds with wall-normal occlusion checks + watertight wall thickness ≥0.25 m) modulated in real time by current sun radiance, sky zenith/horizon color, and interior 3500–4000 K luminous ceiling intensity.
  - Enforce solid double-sided/thick interior-exterior shells and zero unsealed seams at roof ribs, window frames, and floor slabs so shadow cascades cannot leak through joints.
- **Fallback Alternatives:**
  1. Per-room localized SH LightProbes (great room, sunken lounge, library, kitchen, upper gallery, water court) with smooth analytical room-bounds blending + baked AO maps in UV2, guaranteeing zero exterior-to-interior wall bleeding.
  2. Bake a dedicated dual-channel interior irradiance lightmap (Channel A: normalized sky visibility, Channel B: directional sun bounce) in UV2 for all static architecture meshes, multiplied live by sky/sun color at near-zero GPU cost.

---

## Risk 7: 10-Minute Thermal Throttling on Snapdragon 8 Elite
- **Severity:** High | **Likelihood:** High
- **Context / Evidence:** Mobile SoCs sustain high clocks for 1–3 minutes before stepping down GPU/CPU frequency by 20–35% at Minute 10.
- **Primary Mitigation:**
  - Include the 10-minute Endurance Test in Phase 1 so thermal equilibrium is measured early and continuously.
  - Design Performance Mode (`≤13 ms`) and Quality Mode (`≤27 ms`) with safety headroom, quantized DRS, and integer-divisor pacing (`72 → 48 fps` on 144 Hz) so thermal step-down stays judder-free.
- **Fallback Alternatives:**
  1. Add a thermal-aware vegetation & reflection LOD bias that gently tightens far-grass draw distance and reflection update cadence if sustained GPU load remains above ceiling at minimum DRS.
  2. Step cleanly from `72 fps` (divisor 2) to `48 fps` (divisor 3) on 144 Hz panels rather than dropping to uneven ~58 fps cadence.

---

## Risk 8: Offline Texture Compression (`ktx` / `toktx`) Not Preinstalled on VM
- **Severity:** Low-Medium | **Likelihood:** Confirmed in Phase 0
- **Context / Evidence:** `ktx` / `toktx` is not preinstalled in the VM image, though `KhronosGroup/KTX-Software` `v4.4.2` (`KTX-Software-4.4.2-Linux-x86_64.deb`) is directly reachable on GitHub Releases and `sudo apt-get` is available (or tar.bz2 extraction in user space).
- **Primary Mitigation:**
  - In Phase 2 (when the first PBR textures enter the pipeline), install `KTX-Software v4.4.2` into the asset build toolchain (and document exact reproducible build script under `scripts/encode-assets.mjs`) to encode all CC0 and procedural textures into KTX2 (UASTC/ETC1S) with mipmaps.
- **Fallback Alternatives:**
  1. Use `ktx2-encoder` (npm / WASM Basis Universal encoder, verified available at `0.6.0`) inside Node build scripts if binary installation is ever restricted.
  2. Run `@gltf-transform/cli` (`4.5.1`) with extracted `KTX-Software-4.4.2-Linux-x86_64.tar.bz2` in user space (requires zero root privileges).

---

## Risk 9: GitHub Pages Initial Activation & `main` Push Policy
- **Severity:** Low | **Likelihood:** Medium
- **Context / Evidence:** GitHub Pages currently returns `404` (not yet enabled on `ekmal799-del/lake-2100`), though the repo is Public, GitHub Actions is enabled, and our token has `admin: true` and `push: true`.
- **Primary Mitigation:**
  - In Phase 1, add `.github/workflows/deploy.yml` with `actions/configure-pages@v5` (`enablement: true`) + `actions/deploy-pages@v4` (or enable workflow-based Pages via `gh api`) and verify the live HTTPS URL `https://ekmal799-del.github.io/lake-2100/` serves the app cleanly with correct `/lake-2100/` asset paths and PWA manifest scope.
- **Fallback Alternatives:**
  1. If GitHub API forbids automatic Pages enablement from the workflow token, provide the user a single one-click instruction to toggle **Settings → Pages → Source: GitHub Actions** (only if API activation fails).
  2. Use a `gh-pages` branch deploy action if workflow-based Pages is unavailable.
