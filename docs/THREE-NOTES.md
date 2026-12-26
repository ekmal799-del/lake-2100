# Three.js `0.188.0` Verified WebGPU & TSL Notes

> **Rule 7 Contract:** Every entry below was verified directly against `node_modules/three` (`0.188.0`), `node_modules/@types/three` (`0.188.0`), `node_modules/three-mesh-bvh` (`0.10.1`), and the official `mrdoob/three.js` `r188` examples (tag `r188`, commit `8fdbde6a`). Do not write WebGPU or TSL APIs from memory; add new verified entries here before using additional APIs.

---

## 1. Module Entry Points (`three/package.json` & `@types/three/package.json`)

- Core WebGPU renderer & node materials: `import * as THREE from 'three/webgpu';` (637 exports verified)
- Three.js Shading Language (TSL): `import { ... } from 'three/tsl';` (702 exports verified)
- Addons (loaders, TSL display nodes, CSM, SkyMesh): `import { ... } from 'three/addons/...';` (maps to `./examples/jsm/*`)
- TypeScript definitions for all three entry points exist in `@types/three@0.188.0` (`build/three.webgpu.d.ts`, `build/three.tsl.d.ts`, `examples/jsm/**/*.d.ts`).

---

## 2. `WebGPURenderer` Initialization, Options & Device Loss

Verified in `node_modules/three/src/renderers/webgpu/WebGPURenderer.js`, `Renderer.js`, and `WebGPUBackend.js`:

- **Async initialization is mandatory:** Call `await renderer.init()` before calling `render()`, `compileAsync()`, `hasFeature()`, `GPUTimer.begin()`, or `KTX2Loader.detectSupport(renderer)`.
- **Key constructor options:**
  - `antialias: false`, `samples: 0` — **Required when using `TAAUNode`** (verified in `TAAUNode.js`: *"MSAA must be disabled when TAAU is in use"*). Also avoids MSAA tile memory overhead on Adreno 830.
  - `reversedDepthBuffer: true` — Supported natively in `WebGPURenderer`, `PassNode`, `ViewportDepthNode`, `TAAUtils`, `GTAONode`, and `TileShadowNode`. Eliminates Z-fighting across our `0.08 m`–`5000 m` camera range.
  - `outputBufferType: THREE.HalfFloatType` — Default HDR intermediate buffer format.
  - `powerPreference: 'high-performance'` — Passed to WebGPU adapter selection.
  - `forceWebGL: false` — Default tries `WebGPUBackend`, falling back to `WebGLBackend` if WebGPU init fails.
    - **App requirement (Section 2):** Because `WebGPURenderer` silently falls back to WebGL 2 when WebGPU is unavailable, our app MUST probe `window.isSecureContext`, `navigator.gpu`, and `await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })` **before** constructing `WebGPURenderer`, and display the Arabic unsupported-WebGPU message unless a developer QA query parameter (`?backend=webgl`) explicitly requests WebGL 2.
- **Automatic feature requests:** `WebGPUBackend` automatically requests all adapter-supported `GPUFeatureName` values (including `timestamp-query`, `texture-compression-astc`, `float32-filterable`, `rg11b10ufloat-renderable`, etc.).
- **Device loss, uncaptured GPU errors & swapchain capture:**
  - `WebGPUBackend` listens to `device.lost` (ignoring intentional `reason === 'destroyed'` during `dispose()`) and calls `renderer.onDeviceLost(info)` with `{ api, message, reason, originalEvent }`.
  - `WebGPUBackend` (`three.webgpu.js:50948`) also wires `device.onuncapturederror` to `renderer.onError({ api, type, message, originalEvent })`. Note: `@types/three@0.188.0` declares `onError: (errorMessage: string) => void`, so runtime handlers should accept `unknown` and format both string and object payloads cleanly.
  - `WebGPUBackend` (`three.webgpu.js:51037`) configures the canvas `GPUCanvasContext` with `usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC`. Reading back `backend.context.getCurrentTexture()` synchronously right after `render()` via `copyTextureToBuffer` provides lossless PNG capture across both hardware Android GPUs and headless Linux Vulkan (where Chrome's Skia compositor cannot import CPU-Vulkan SharedImages).
  - Override `renderer.onDeviceLost` and `renderer.onError` to surface the on-screen error panel.
  - Check `renderer.backend.isWebGPUBackend` / `renderer.backend.isWebGLBackend` after `init()` to confirm the active backend.
- **Deprecated/removed methods to AVOID:**
  - `renderer.hasFeatureAsync()` → **deprecated r181**; use `renderer.hasFeature(name)` after `await renderer.init()`.
  - `renderer.resolveTimestampsAsync()` → **removed r188**; use `THREE.GPUTimer`.
  - `new WebGPURenderer({ trackTimestamp: true })` → **removed r188**; use `THREE.GPUTimer`.

---

## 3. `RenderPipeline` (Replaces Deprecated `PostProcessing`)

Verified in `node_modules/three/src/renderers/common/PostProcessing.js` and `RenderPipeline.js`:

- `THREE.PostProcessing` is **deprecated since r183**. Always use `new THREE.RenderPipeline(renderer)`.
- Usage pattern (verified in `examples/webgpu_upscaling_taau.html`):
  ```ts
  const renderPipeline = new THREE.RenderPipeline(renderer);
  renderPipeline.outputNode = finalNode;
  renderPipeline.needsUpdate = true;
  // In frame loop:
  renderPipeline.render();
  ```
- By default `renderPipeline.outputColorTransform = true`, which automatically wraps `outputNode` in `renderOutput(outputNode, toneMapping, outputColorSpace, dithering)`.
- When applying post-tonemap operations (e.g., sRGB sharpening or LUT if post-tonemap), set `renderPipeline.outputColorTransform = false` and invoke `renderOutput(...)` explicitly at the right stage.
- Remember to call `renderPipeline.dispose()` on teardown/mode switch.

---

## 4. GPU Timing with `GPUTimer` (Section 10 Benchmark)

Verified in `node_modules/three/src/renderers/common/GPUTimer.js` and `TimestampQueryPool.js`:

- `THREE.GPUTimer` is exported directly from `three/webgpu`.
- Requires `timestamp-query` (WebGPU) or `EXT_disjoint_timer_query_webgl2` (WebGL 2). If unavailable, `end()` resolves to `null`.
- **Multiple concurrent/nested timers are supported:** `TimestampQueryPool` tracks an active `Set` of timers and attributes every render/compute pass timestamp to all currently active timers.
- Usage:
  ```ts
  const timer = new THREE.GPUTimer(renderer);
  timer.begin();
  renderPipeline.render();
  const timing = await timer.end(); // { start, end, delta } in ms, or null
  ```
- **Non-blocking readback:** `timer.begin()` can be started on the next frame before the previous `end()` Promise resolves. In the benchmark loop, track pending promises in a fixed-size ring buffer without stalling the render loop or allocating per-frame arrays.

---

## 5. `TAAUNode` (Temporal Anti-Aliasing + Upscaling) & Motion Vectors

Verified in `node_modules/three/examples/jsm/tsl/display/TAAUNode.js`, `TAAUtils.js`, `Reprojection.js`, `VelocityNode.js`, and `examples/webgpu_upscaling_taau.html`:

- **Import:** `import { taau } from 'three/addons/tsl/display/TAAUNode.js';` and optionally `import { sharpen } from 'three/addons/tsl/display/SharpenNode.js';`
- **Setup:**
  ```ts
  const scenePass = pass(scene, camera);
  scenePass.setResolutionScale(modeConfig.startingResolutionScale);
  scenePass.setMRT(mrt({ output, velocity }));

  // Halves velocity attachment memory bandwidth on Adreno TBDR (RG16F vs RGBA16F)
  const velocityTexture = scenePass.getTexture('velocity');
  velocityTexture.format = THREE.RGFormat;

  const scenePassColor = scenePass.getTextureNode('output');
  const scenePassDepth = scenePass.getTextureNode('depth');
  const scenePassVelocity = scenePass.getTextureNode('velocity');

  const taauNode = taau(scenePassColor, scenePassDepth, scenePassVelocity, camera);
  ```
- **What `TAAUNode` handles automatically:**
  - Halton subpixel camera jitter via `OnBeforeRenderPipeline` / `OnAfterRenderPipeline` (`viewOffsetOwner`).
  - Single-pass 9-tap Lanczos2 reconstruction from low-res `scenePass` to full drawing-buffer resolution.
  - `reversedDepthBuffer: true` support (verified in `TAAUtils.js:91` and `ViewportDepthNode.js:178,228`).
  - Clean history seeding (bilinear upscale instead of black flash) whenever `needsRestart` triggers.
- **CRITICAL DRS Finding (`Reprojection.js:134-143`):**
  - `Reprojection.needsHistoryReset()` checks whether the **input** depth texture dimensions changed (`previousDepth.image.width !== depth.image.width`).
  - Therefore, changing `scenePass.setResolutionScale(newScale)` triggers a 1-frame history reseed in `TAAUNode`.
  - **Design implication:** Dynamic Resolution Scaling MUST use **quantized discrete steps** with **sustained-load hysteresis and cooldown** (e.g., ≥2.5 s above budget to step down, ≥6 s well below budget to step up, ≥3 s cooldown) — NEVER continuous per-frame scale oscillation.
- **Custom Vertex Motion Vectors (`VelocityNode.js` & `Position.js`):**
  - `VelocityNode` computes `ndcPositionCurrent - ndcPositionPrevious` using `positionLocal` (current frame) and `positionPrevious` (previous frame).
  - `InstancedMesh`, `BatchedMesh`, `Skinning`, and `Morph` automatically transform `positionPrevious` by previous-frame matrices.
  - **For custom TSL vertex displacement (wind sway on trees/grass/reeds, water surface displacement):** our TSL vertex displacement function MUST evaluate at both `windTime` (updating `positionLocal`) and `prevWindTime` (assigning `positionPrevious`) so swaying thin branches and water write exact motion vectors into the `velocity` MRT and avoid TAAU ghosting!
- **Verified `rg11b10ufloat` HDR Render-Target Support (`WebGPUTextureUtils.js:1699`, `WebGPUConstants.js:340`, `TAAUtils.js`):**
  - `{ format: THREE.RGBFormat, type: THREE.UnsignedInt101111Type }` maps directly to `GPUTextureFormat.RG11B10UFloat` (`4 Bpp` instead of `8 Bpp` for `RGBA16F`), gated on `renderer.hasFeature('rg11b10ufloat-renderable')`.
  - Verified in `TAAUNode.js` and `TAAUtils.js` (`clipAABB` / `flickerReduction`): neither node stores persistent state in the alpha channel — all luma and variance clipping operate strictly on `.rgb`.
  - Default `TAAUNode` allocates `_historyRenderTarget` and `_resolveRenderTarget` as `HalfFloatType` (`RGBA16F`, `8 Bpp` = `130.25 MB` at `3392×2400`). Switching HDR scene color, pre-water opaque copy, planar reflection color, and `TAAUNode` history/resolve targets to `RGBFormat + UnsignedInt101111Type` when `rg11b10ufloat-renderable` is supported cuts HDR RT VRAM and bandwidth in half (`65.13 MB` for TAAU history+resolve at `3392×2400`).
  - **Important MRT gotcha verified in `PassNode.js:999` & Chrome 158 WebGPU:** `PassNode._setupRenderTarget()` overwrites attachment 0 (`output`)'s `.type` with `this.options.type` on setup, while leaving extra MRT attachments intact. Therefore, pass `{ format: THREE.RGBFormat, type: THREE.UnsignedInt101111Type, samples: 0 }` to `pass()` when `rg11b10ufloat-renderable` is supported, then explicitly set `velocityTex.format = THREE.RGFormat; velocityTex.type = THREE.HalfFloatType` on `scenePass.getTexture('velocity')`.
- **Key TSL screen/viewport nodes in r188 (`ScreenNode.js`):**
  - `viewportResolution` does **not** exist in r188.
  - Use `screenSize`, `screenUV`, `screenCoordinate`, `screenDPR`, `viewport`, `viewportSize`, `viewportUV`, `viewportCoordinate`.

---

## 6. Shadows & `CSMShadowNode`

Verified in `node_modules/three/examples/jsm/csm/CSMShadowNode.js` and `examples/webgpu_shadowmap_csm.html`:

- **Shadow map type:** `THREE.PCFSoftShadowMap` has been **removed** in `WebGPURenderer` r188 — always use `THREE.PCFShadowMap`.

- **Import:** `import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';`
- **Attachment:** Assign to `directionalLight.shadow.shadowNode = csm;` (before `compileAsync`).
- **Built-in features:**
  - Creates `csm.lights[0..cascades-1]` (`LwLight` instances added as siblings of the main directional light).
  - Supports `mode: 'uniform' | 'logarithmic' | 'practical' | 'custom'` (`customSplitsCallback`), `maxFar`, `lightMargin`, and `fade` (note: official example comments that toggling `fade` live requires toggling shadows, so set `fade: true` at init time).
  - Texel-snaps each cascade center (`Math.floor(_center.x / texelWidth) * texelWidth`) to prevent shadow-edge swimming.
- **Cached distant cascades strategy:**
  - Default `CSMShadowNode.updateBefore()` updates every cascade's light transform every frame.
  - We subclass `CSMShadowNode` in `src/render/shadows.ts` (`CachedCSMShadowNode`) so near cascades (0–1) update every frame while far cascades (cascade 2 in Performance; cascades 2–3 in Quality) set `shadow.autoUpdate = false` and only reposition + flag `shadow.needsUpdate = true` when camera translation, sun direction delta, or frame interval exceeds a threshold.
- **Verified upstream disposal & light-node caching quirks (`CSMShadowNode.js:588-606`, `AnalyticLightNode.js:205-229`):**
  - `CSMShadowNode.dispose()` removes cascade lights from their parent and calls `super.dispose()` (`ShadowBaseNode`), but **does not dispose `this._shadowNodes[i]` or `this.lights[i].shadow`**, leaking 3–4 cascade depth textures per rebuild. `CachedCSMShadowNode.dispose()` explicitly disposes every child `_shadowNodes` entry and cascade `LightShadow` before calling `super.dispose()`.
  - `AnalyticLightNode.setupShadow()` permanently caches `this.shadowNode` and `this.shadowColorNode` on the `DirectionalLightNode` keyed by the `DirectionalLight` object. When rebuilding CSM cascades for a mode switch, remove and dispose the old `DirectionalLight` and attach a fresh `DirectionalLight` + `CachedCSMShadowNode` rather than mutating `sunLight.shadow.shadowNode` in place.

---

## 7. Planar Reflections (`ReflectorNode` vs Dedicated Lake Reflection Pass & Hardware `clip-distances`)

Verified in `node_modules/three/src/nodes/utils/ReflectorNode.js`, `NodeMaterial.js:625-685`, `ClippingNode.js`, `WGSLNodeBuilder.js:1863,1893,2747`, and `RenderObject.js:274,444`:

- Built-in `reflector({ resolutionScale, bounces: false, depth })` renders the **entire** main scene using an oblique clip plane computed only for standard depth (`WebGPUCoordinateSystem` vs WebGL), **without `reversedDepthBuffer` handling** and without layer filtering for a simplified scene.
- **Why main-pass materials MUST NEVER include a `Discard()` clipping branch:** On Adreno TBDR GPUs, ANY fragment-stage `discard` instruction (even behind a uniform branch that evaluates to `false`) can disable hardware Early-Z / LRZ rejection for that shader pipeline.
- **Verified Native Hardware Clipping in Three.js `0.188.0` (`ClippingGroup.js`, `NodeMaterial.js:662-682`, `Renderer.js:854`):**
  - `WebGPURenderer` does **not** expose `renderer.clippingPlanes` or `renderer.shadowMap.autoUpdate`. Instead, clipping state is encoded in the scene graph via **`THREE.ClippingGroup`** (`clipGroup.clippingPlanes = [waterClipPlane]`, `clipGroup.enabled = true | false`, `clipGroup.clipShadows = false`), and `renderer.shadowMap` exposes `{ enabled, transmitted, type }`.
  - `NodeMaterial.setupHardwareClipping(builder)` checks `builder.clippingContext.unionPlanes.length` (`1..8`) and `builder.isAvailable('clipDistance')` (`renderer.hasFeature('clip-distances')`).
  - When `clip-distances` is supported (confirmed present in `WebGPUConstants.js:344` and VM Chrome 158; checked at runtime on Pad 3), Three.js automatically emits vertex-stage `enable clip_distances;` and `@builtin(clip_distances)` (`ClippingNode.HARDWARE`) — **zero fragment `discard` is emitted!**
  - Furthermore, `RenderObject` includes `clippingContext.cacheKey` in its pipeline cache key (`RenderObject.js:274,444`): when `clipGroup.enabled = false` in the main pass, `unionPlanes.length === 0` so the main-pass shader compiles with **zero clipping instructions** (neither `discard` nor `clip_distances`).
- **Architectural decision (`src/water/planar-reflection.ts`):**
  - Render only `REFLECTION_LAYER` (sky, terrain, far ridges, exterior shell, tree crowns/impostors — omitting undergrowth, grass, small clutter, and interior props) with unjittered reflected camera and `renderer.shadowMap.enabled = false`.
  - **Clipping policy:**
    1. Set `clipGroup.enabled = true` ONLY during the reflection pass (restored to `false` immediately after) so devices with `clip-distances` clip purely in the vertex shader with zero fragment `discard`.
    2. When `clip-distances` is absent, set `scene.overrideMaterial` to a dedicated reflection-only material variant during the reflection pass so clipping stays strictly isolated to reflection-only shaders — **no main-pass material ever contains a `Discard()` clipping branch.**
  - Run at configurable reduced resolution (`0.45×` of internal in Performance, `0.58×` of internal in Quality) in `rg11b10ufloat` when supported, paired with a `FloatType` `DepthTexture` for post-TAAU sun occlusion and edge-aware 5-tap silhouette anti-aliasing.

---

## 8. Physically Based Sky, Aerial Fog, PMREM IBL, Foliage & Batching

- **`SkyMesh` & `SkyNode`** (`three/addons/objects/SkyMesh.js`, verified in source lines 82–939):
  - `turbidity` is **deprecated since r188** (*"Multiply `mieCoefficient` by `turbidity / 2` instead"*). Do NOT set `sky.turbidity.value` (it emits `warnOnce`).
  - Active uniforms: `sunPosition`, `rayleigh`, `mieCoefficient`, `mieDirectionalG`, `mieDirectionalGSpread`, `mieColor`, `mieAlbedo`, `absorptionScale`, `absorptionColor`, `sunSize`, `showSunDisc`, plus built-in volumetric 3D cloud slab (`cloudScale`, `cloudSpeed`, `cloudCoverage`, `cloudDensity`, `cloudElevation`).
  - `SkyMesh` sets `material.fog = false`, `depthWrite = false`, and pushes clip-space `z` to `reversedDepthBuffer ? 0 : position.w`, working natively with `reversedDepthBuffer: true`.
  - When baking IBL with `PMREMGenerator.fromScene(skyEnvScene)`, set `showSunDisc.value = 0` to prevent bright specular fireflies, then restore `1`.
  - Tune `absorptionScale` (ozone Chappuis band) and cool-rose `mieColor` at low solar angles so sunrise/sunset lean rose and soft violet with warmth strictly near the sun (Section 6).
- **Custom Aerial Perspective & Height Mist (`scene.fogNode`, verified in `Fog.js:84-97` & `NodeManager.js:406`):**
  - `WebGPURenderer` supports arbitrary TSL fog nodes via `scene.fogNode = fog(colorNode, factorNode)` (imported from `three/tsl`).
  - Combine distance Rayleigh haze + sun-direction Mie glow + analytical exponential low lake mist (`Y = 0..14 m`) in one single TSL node; `SkyMesh` ignores it via `material.fog = false`.
- **Environment IBL (`PMREMGenerator`, verified in `three.webgpu.js:23652-23740`):**
  - `fromSceneAsync()` is **deprecated since r181**. After `await renderer.init()`, call `pmrem.fromScene(envScene, sigma)` synchronously and dispose the previous `RenderTarget` before replacing `scene.environment`.
- **Backlit foliage (`MeshSSSNodeMaterial`):**
  - Exported from `three/webgpu`; provides `thicknessColorNode`, `thicknessDistortionNode`, `thicknessAmbientNode`, `thicknessAttenuationNode`, `thicknessPowerNode`, `thicknessScaleNode` for physically plausible leaf translucency without flat unlit cards.
- **Pop-free LOD cross-fading (`lodDither`):**
  - `lodDither` is exported from `three/tsl` (verified in `examples/webgpu_lod_transition.html`). Enables screen-door dithered LOD transitions that resolve cleanly under `TAAUNode`.
- **Far impostors (`Impostor` / `ImpostorAtlas`):**
  - Present in `three/addons/objects/Impostor.js` and `three/addons/utils/ImpostorAtlas.js`, marked **experimental** (and instanced impostors are limited to `MeshletDrawingPipeline`).
  - **Decision:** For Phase 4 far trees, implement a dedicated instanced octahedral impostor system in `src/vegetation/impostors.ts`.
- **Static rendering optimization (`BundleGroup` & `object.static`):**
  - `THREE.BundleGroup` (`three/webgpu`) records WebGPU `GPURenderBundle`s to minimize CPU command encoding for static geometry.
- **Interior bounce lighting (`LightProbeGrid` & `LightProbeGridVoxelBaker`):**
  - Verified in `three/addons/lighting/LightProbeGrid.js` and `LightProbeGridVoxelBaker.js`.

---

## 9. Asset Loaders, Compression & Pipeline Precompilation

- **`KTX2Loader` & Multi-Layer `CompressedArrayTexture`** (`three/addons/loaders/KTX2Loader.js:462,725-785`, `WGSLNodeBuilder.js:2473`):
  - `detectSupportAsync()` is **deprecated since r181**. Call `await renderer.init()` first, then `ktx2Loader.detectSupport(renderer)`.
  - Multi-layer `.ktx2` files (`ktx create --layers N --encode uastc --zstd 18 --generate-mipmap`) are transcoded per-mip, per-layer into a native `THREE.CompressedArrayTexture` (`texture_2d_array<f32>` in WGSL, sampled in TSL via `texture(arrayTex, uv).depth(layerIndex)`).
  - Packing all 5 terrain ground materials into 3 texture arrays (`albedo`, `normal`, `orm`) uses only **3 texture bindings** instead of 15, staying safely below WebGPU's `16`-texture-per-stage limit alongside CSM shadows and PMREM IBL.
  - Local `basis_transcoder.{js,wasm}` live in `public/libs/basis/` (zero external CDN dependency, 100% offline PWA).
- **`MeshoptDecoder`** (`three/addons/libs/meshopt_decoder.module.js`):
  - Bundled inside `three@0.188.0`; attach via `gltfLoader.setMeshoptDecoder(MeshoptDecoder)` for Meshopt-compressed `.glb` assets.
- **Shader/pipeline precompilation (`renderer.compileAsync`):**
  - Verified signature in `Renderer.js:1065`: `await renderer.compileAsync(scene, camera, targetScene = null, onProgress = null)`.
  - Run during initial loading screen AND on streamed chunks before attaching them to the live scene (`compileAsync(chunkRoot, camera, scene)`) to eliminate first-view stutters (Section 9).

---

## 10. Collision (`three-mesh-bvh@0.10.1`)

Verified in `node_modules/three-mesh-bvh/src/index.d.ts`:
- Supports `MeshBVH`, `SAH` / `CENTER` / `AVERAGE` split strategies, `shapecast` (`intersectsBounds`, `intersectsRange`, `intersectsTriangle`), `closestPointToPoint`, and `StaticGeometryGenerator` (for merging static world/architecture colliders into one single BVH).
- Does **not** require `SharedArrayBuffer` (`useSharedArrayBuffer` defaults to `false`), complying with Section 2.

---

## 11. Phase 2 Verified WebGPU & TSL Findings

1. **Additive Blending on 3-Channel `rg11b10ufloat` HDR Render Targets (`src/sky-weather/sky.ts`):**
   - `THREE.AdditiveBlending` configures `BlendFactor::SrcAlpha`, which fails WebGPU pipeline validation on `rg11b10ufloat` targets (*"BlendFactor::SrcAlpha is reading alpha but it is missing from fragment output"*).
   - **Verified fix:** For additive HDR overlays (such as the night star/Milky Way/Moon sky dome), use `THREE.CustomBlending` with `blendSrc = THREE.OneFactor`, `blendDst = THREE.OneFactor`, `blendSrcAlpha = THREE.OneFactor`, `blendDstAlpha = THREE.OneFactor`, `blendEquation = THREE.AddEquation`, and a `vec3` `colorNode` (no alpha dependence).
2. **Planar Reflection Right-Handed Camera Basis (`src/water/planar-reflection.ts`):**
   - Mirroring `virtualCamera.position` and `camForward` across `Y = waterLevelY` requires mirroring `virtualCamera.up` as `(-up.x, +up.y, -up.z)` (`-M(up)`). This preserves screen-right (`+X` stays `+X`) while inverting only screen-up so `screenUV.flipY()` aligns reflection pixels accurately at every camera pitch/yaw angle.
3. **Zero-Allocation `TAAUNode` History Reset on Instant Time/View Jumps (`src/render/pipeline.ts`):**
   - `TAAUNode`'s `thinFeature` depth lock evaluates frame-to-frame depth change; when a stationary camera jumps abruptly from Noon to Night (or teleports between fixed views), locked bright horizon edges can bleed across frames.
   - **Verified fix:** Wrap `taauNode._reprojection.needsHistoryReset` with a one-shot boolean flag (`RenderEngine.resetTaauHistory()`) that returns `true` for one frame to cleanly re-seed history via `_seedMaterial` with zero allocations or shader recompilation.
4. **`SkyMesh` Linear HDR Exposure & Heightfield Terrain Self-Shadowing (`src/sky-weather/solar.ts`, `src/render/shadows.ts`, `src/render/heightfield-shadow.ts`):**
   - Three.js `r188` `SkyMesh` emits physically scaled linear HDR radiance requiring lower camera exposure (`~0.44` noon, `~0.58` morning, `~0.70` dawn/dusk, `~0.98` night) and restrained `scene.environmentIntensity` (`0.28–0.38`) so PMREM IBL does not wash out shadowed mountain slopes.
   - `material.receivedShadowNode` inside `CSMShadowNode` only executes for cascades within `csmMaxFar`; it does not run beyond `maxFar`. Overriding `CachedCSMShadowNode.setup(builder)` and multiplying the `vec4` output of `super.setup(builder)` once per pixel by a 9-step `512×512` `R16Float` heightfield raymarch (`buildHeightfieldShadowNode`) applies crisp, frustum-seam-free 24-hour alpine terrain shadows across the entire `840 m` basin on direct directional light only (preserving Hemisphere/PMREM ambient 100%) while allowing all 36 high-detail terrain chunks to disable `castShadow` and tighten CSM `lightMargin` to `95 m` / `camera.far` to `380 m`.
   - `THREE.DataTexture(uint16HalfArray, 512, 512, THREE.RedFormat, THREE.HalfFloatType)` maps directly to `GPUTextureFormat.R16Float` (`WebGPUTextureUtils.js:1739`, `512 KB` VRAM), which is universally linear-filterable in WebGPU without 16-bit byte-split seams.
5. **Readable Reversed-Depth Attachment on `PlanarReflectionPass` (`src/water/planar-reflection.ts`):**
   - With `reversedDepthBuffer: true`, attaching `new THREE.DepthTexture(w, h, THREE.FloatType)` (`minFilter = magFilter = THREE.NearestFilter`) to the planar reflection `RenderTarget` exposes scene reflection depth to TSL via `.load(ivec2(...))` (never `.sample()`). `SkyMesh` writes exact `0.0` reversed depth while hills and `4.15 km` far ridges write `> 8.6e-6`, so `step(depth, 0.000002)` cleanly separates open sky from mountain/architecture/foliage occluders. Always call `depthTexture.dispose()` explicitly on resize/dispose.
6. **`TAAUNode` Reflected Sun Disc Ghosting & Post-TAAU Analytic Pass (`src/water/reflected-sun-pass.ts`, `src/water/water-waves.ts`):**
   - Verified empirically (A/B capture): `SkyMesh` emits linear HDR sun radiance up to `60,800` (`SkyMesh.js:424`). Inside `PlanarReflectionPass`, the reflected disc travels across the lake at mirror-ray angular velocity rather than water-surface velocity; on flat water depth (`|closestDepth - previousDepth| < 0.0005`), `TAAUNode` enables `canLock` (`TAAUNode.js:582`), and bright ridge/ripple contrast drives `thinFeature` `lock → 1.0`, bypassing `clipAABB` and trailing a fainter ghost sun disc via `flickerReduction` until motion stops.
   - **Verified fix:** Set `sky.showSunDisc = 0` during `PlanarReflectionPass` and evaluate the reflected sun disc analytically at full output resolution **after `TAAUNode` and before AgX tone mapping**, sharing the exact 5-octave `evalLakeWaveNormal` wave field (`src/water/water-waves.ts`), a 3×3 Gaussian PCF sky-visibility test against `PlanarReflectionPass`'s `DepthTexture`, and double-locked water masking:
     - **Never unproject `clip.z = 0.5` with `uInvViewProj` on `reversedDepthBuffer`:** With `near = 0.08 m`, `z = 0.5` unprojects only `0.16 m` ahead of the camera — any 1-frame lag between `camera.position` and `camera.matrixWorldInverse` swings rays by `37°–180°` during live walking. Always call `camera.updateMatrixWorld(true)` in `syncCamera()`, reconstruct unjittered rays directly from `camera.matrixWorld`'s orthonormal basis (`uCamFwd`, `uCamRight * tanHalfFov * aspect`, `uCamUp * tanHalfFov`) using `screenUV`, test foreground occlusion via linear-meter `sceneY` reconstructed at the exact loaded `depthTexelUv` center (`sceneViewZ = (near * far) / (depth * (far - near) + near)`), and lock strictly to submerged pixels via the shared `512×512 R16Float` terrain heightfield (`waterDepthM = waterLevelY - groundY`).



---

## 12. Phase 3 Verified WebGPU & TSL Findings (Hero Lake Water & Compute Ripples)

1. **`ViewportDepthTextureNode` Format Mismatch Under `reversedDepthBuffer: true` (`Textures.js:167`, `ViewportDepthTextureNode.js`, `WebGPUBackend.js:3241`):**
   - `Textures.js:167` automatically upgrades `renderTarget.depthTexture.type` to `THREE.FloatType` (`depth32float`) whenever `renderer.reversedDepthBuffer === true`, **but** `viewportDepthTexture()`'s default singleton `_sharedDepthbuffer = new DepthTexture()` is created without a `renderTarget` (`type = UnsignedIntType` → `depth24plus`).
   - Calling bare `viewportDepthTexture(screenUV)` in a `reversedDepthBuffer: true` `PassNode` aborts `WebGPUBackend.copyFramebufferToTexture` every frame with `Source and destination formats do not match. depth32float depth24plus`, leaving the copied depth texture at `0.0` (far plane) everywhere.
   - **Verified fix (`src/water/lake-surface.ts`):** Pass an explicit `new THREE.DepthTexture(1, 1, reversedDepthBuffer ? THREE.FloatType : THREE.UnsignedIntType)` into `viewportTexture(screenUV, null, bgDepthTex)` (type-safe with `@types/three` and identical to `ViewportDepthTextureNode` when a texture is supplied). For a second refracted depth tap (`bgDepthBase.sample(refrUv)`), set `bgDepthRefr.updateBeforeType = THREE.NodeUpdateType.NONE` so only **one** pre-water depth copy occurs per frame.
2. **Bilinear Pre-Water Refraction on `rg11b10ufloat` (`FramebufferTexture.js:58,67`, `ViewportTextureNode.js`, `WebGPUTextureUtils.js:335`):**
   - `viewportSharedTexture()` wraps a default `FramebufferTexture` whose `minFilter` and `magFilter` default to `THREE.NearestFilter`, producing blocky pixelated underwater refraction.
   - **Verified fix (`src/water/lake-surface.ts`):** Create a dedicated `new THREE.FramebufferTexture()` with `minFilter = magFilter = THREE.LinearFilter` and `generateMipmaps = false`, and pass it to `viewportTexture(finalRefrUv, null, linearBgFb)`. `WebGPUTextureUtils.js:335` matches `scenePass`'s `rg11b10ufloat` format automatically, and `ViewportTextureNode` caches per-`renderTarget` clones and disposes them cleanly on `renderTarget.dispose` (verified `32 → 32` textures across 20× Perf ↔ Qual mode switches).
3. **WebGPU Compute Wave-Equation Ping-Pong (`src/water/ripple-sim.ts`):**
   - A pair of `THREE.StorageTexture` (`RGBA16Float`, `256²` Perf / `512²` Qual; `48 m` / `64 m` camera-centered texel-snapped window) updated in **two CFL-stable half-steps (`A→B→A`)** per frame via `Fn().computeKernel([8, 8, 1])` with `textureLoad(readTex, ivec2)` + `textureStore(writeTex, uvec2, vec4).toWriteOnly()` keeps `texA` permanently bound as the water shader's sampled texture with zero pipeline rebuilds, zero read/write hazards, and single-tap precomputed normal slopes.
   - On Performance ↔ Quality mode switches (`256² ↔ 512²`), dispose both `StorageTexture`s and compute nodes, recreate the pair, and call `lakeWater.syncRippleTexture(rippleSim.getOutputTexture())` (verified zero leaks across 20× switches).
4. **Smooth Welded Procedural Boulders (`src/world/shore-rocks.ts`):**
   - `THREE.IcosahedronGeometry` generates non-indexed triangles (unshared vertices), so `computeVertexNormals()` produces flat low-poly facets even after displacement. Welding via `mergeVertices(raw, 1e-4)` (`three/addons/utils/BufferGeometryUtils.js`) before displacement and `computeVertexNormals()` restores smooth shared normals while triplanar sampling `groundArrays.normal` (`layer = 4`) adds crisp granite micro-relief with `0 KB` extra download.

---

## 13. Phase 3 Polish Findings (60 m Hills, Far Ridges, Dynamic Resolution)

1. **Never feed the present interval to DRS or frame pacing as if it were GPU time (`src/render/frame-load.ts`):**
   - Under an integer vsync divisor every on-time frame lasts exactly one frame budget (`13.9 ms` at 72 fps), which is above the `13.0 ms` GPU budget. Without `timestamp-query`, the old fallback therefore read an idle GPU as overloaded: resolution fell to its minimum and fps from 72 to 48 (Performance) or 36 to 24 (Quality) and never recovered (reproduced by simulation).
   - `FrameLoadEstimator` accepts only missed vsync slots as overload and uses `queue.onSubmittedWorkDone()` as (slightly pessimistic) evidence of headroom.
2. **`TAAUNode` needs about 110 rendered frames to settle after a history reset:** with `currentFrameWeight = 0.025`, silhouettes keep the stair-steps of the bilinear seed until then (~1.5 s at 72 fps). Judge edges only on settled frames. `PassNode` and `TAAUNode` render once per `nodeFrame.frameId`, so calling `renderFrame()` in a loop outside `requestAnimationFrame` re-presents the same frame unless `renderer._nodes.nodeFrame.update()` is called.
3. **Mip bias for temporal upscaling (`src/render/texture-lod.ts`):** `TextureNode.bias()` (`TextureNode.js:863`) survives `.depth(layer)` and compiles to `textureSampleBias`. Ground textures use `log2(internal / output)`, and zero in the planar reflection, which is not upscaled.
4. **Unhashed URLs + `CacheFirst` pin old assets for 30 days:** terrain files now live in `src/assets/terrain` and are imported with `?url`, so each bake gets a new filename. This matters for correctness, not only freshness: `heightfield.bin` stores heights relative to `TERRAIN_MIN_H/MAX_H`, so new code decoding an old cached file would build a wrong valley.

---

## 14. Phase 4 Findings (Forest: storage-fed instancing, shadows, foliage light)

All read in the installed `three@0.188.0` source.

1. **`CSMShadowNode` creates its cascade lights in `_init(builder)`, on the first `setup`, not in the constructor.** Map sizes, camera layers and `autoUpdate` set in a subclass constructor silently do nothing; `CachedCSMShadowNode` now applies them in an overridden `_init`. The per-cascade sizes and caching documented for Phase 3 were therefore not active before Phase 4.
2. **Layers separate passes, so no camera may enable all of them.** `ShadowNode` keeps `shadow.camera.layers.mask` as soon as a layer above 0 is set, otherwise it copies the main camera's. Shadow-only casters live on layer `10 + cascade`, reflected trees on `REFLECTION_LAYER`. The main camera must stay on layer 0: with `layers.enableAll()` every helper mesh was drawn in the main view (`StandardDrawingPipeline.js:187` tests `object.layers` against the camera).
3. **Shadow pass of a node material:** only `maskShadowNode || maskNode` is evaluated, and positions come from `castShadowPositionNode || positionNode`. Leaving the previous-frame sway out of `castShadowPositionNode` makes foliage shadows much cheaper.
4. **`material.receivedShadowPositionNode` replaces the point where shadows are looked up.** A tree whose shadow is cast by a flat card looks it up in front of that card, otherwise the card's plane cuts a straight edge across its own crown.
5. **`VelocityNode` reads `positionLocal` and `positionPrevious`.** A `positionNode` that moves vertices must also assign `positionPrevious` with the previous frame's wind, or temporal upscaling smears leaves.
6. **Instanced drawing without `InstancedMesh`:** vertices and instances are read from storage buffers; the only vertex attribute is the instance id. `AttributeNode` warns when a geometry has no `position`, so the id attribute is registered under that name too. Storage buffers are freed only by the attribute's `dispose` event.
7. **`lodDither` fades whole objects** (per-object uniform). Per-instance fades need their own mask with `interleavedGradientNoise`; both levels of a boundary must compare against the same noise value with opposite signs, so that together they cover every pixel exactly once.
8. **`EnvironmentNode` filters the sky map per pixel.** Leaves evaluate it per vertex with `varying(env.context({ getUV, getTextureLevel }))` (`LeafSkyNode`).
9. **`renderer.compileAsync(scene, camera)` skips invisible objects and the reflection, shadow and MRT variants.** `LakeWorld.warmUp` renders one hidden frame with every draw list holding one plant instead.
10. **`TextureNode.bias()` needs a node** in the typings: `.bias(float(0.6))`.
11. **`MeshStandardNodeMaterial.setupSpecular()` assigns `specularColor`, `specularColorBlended` and `specularF90`** (all exported by `three/tsl`). `aoNode` does not reduce the grazing Fresnel term enough: rough ground mirrored the whole sky and looked like grey plaster. `GroundNodeMaterial` overrides the method and scales all three by one node.
