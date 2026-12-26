# Lake 2100 — System Architecture

## 1. World Coordinate System & Spatial Layout (Section 3 Contract)

- **Units:** Metres (`1.0 unit = 1.0 m`).
- **Axes:** `+X` = East, `+Z` = South, `+Y` = Up.
- **Water Datum:** Lake surface sits at `Y = 0.0`.
- **Geographic / Astronomical Reference:** Latitude `46° N`, date `20 June` (summer solstice; high solar arc, long twilight, astronomical azimuth/altitude computed analytically for any 0–24 h local solar time).

```text
                         North (-Z)
             [3 Slender Far Towers on Ridge, ~1.6 km]
                  [Forested Ridges to 4 km]
                           |
             [Hills rising to ~60 m within 400 m]
                      (Stream NE)
               ______,--~~~^~~~--._
              /   Reed bed    Rocky \
   West (-X) |     LAKE (0,0)  point | [6 Buried Dwellings]  East (+X)
 [Start Pt]  |  ~240 m E-W x 150 m   |  (Eastern Slope)
 (-118, 30)  \   max depth 9 m      /
  Boardwalk   `--.__          __.--'   [Robot Shelter SE]
                    `--------'
            [Main Building: X -43..+3, Z 68..84]
            (North deck cantilevers ~7 m over lake)
             [Water Court 8x6 m on South side]
                         South (+Z)
```

- **Walkable Boundary:** ~`230 m` radius loop (~`670 m` path: boardwalk, compacted gravel, stepping stones) naturally bounded by steep rock faces, dense forest growth, and deep lake water — zero invisible walls in open ground.

---

## 2. Module Structure & Dependency Rules (Section 11 Contract)

Strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`, ESLint `@typescript-eslint/no-explicit-any: error`). No UI framework, no game engine, no physics engine. Target ≤ ~500 lines per file. Zero circular imports (enforced by layered DAG below).

```text
src/
├── main.ts                 # Entry: WebGPU capability gate, Arabic fallback UI, bootstrap
├── config/
│   ├── types.ts            # Strongly typed GraphicsModeConfig, WorldConstants, CameraPresets
│   ├── performance.ts      # Performance Mode config (all budgets, scales, LODs, shadow splits)
│   └── quality.ts          # Quality Mode config
├── core/                   # Layer 0 — Engine-agnostic lifecycle, clock, pacing, math, events
│   ├── lifecycle.ts        # System interface { init, update, dispose }, DisposableRegistry
│   ├── clock.ts            # Fixed-step simulation accumulator (1/60 s) + render alpha
│   ├── frame-pacing.ts     # Refresh-rate detector + even/integer-divisor presentation governor
│   ├── gpu-check.ts        # Secure-context & WebGPU adapter probe + Arabic diagnostics
│   ├── streaming.ts        # Tiered asset loader (<=40 MB boot pack, background streaming)
│   ├── wind.ts             # Unified 3D/2D wind field state (CPU + GPU uniform sync)
│   └── math.ts             # Deterministic PRNG (Mulberry32), smooth damping, zero-alloc pools
├── render/                 # Layer 1 — WebGPU renderer, pipeline, TAAU, DRS, shadows, shaders
│   ├── renderer.ts         # WebGPURenderer wrapper, device-loss recovery, resize, visibility
│   ├── pipeline.ts         # THREE.RenderPipeline, scenePass MRT (output + RG16F velocity), TAAU, tonemap
│   ├── drs.ts              # Sustained-load hysteresis Dynamic Resolution Scaling controller
│   ├── shadows.ts          # CachedCSMShadowNode (staggered distant cascades)
│   ├── exposure.ts         # Interior/exterior smooth auto-exposure adaptation
│   ├── gpu-timer.ts        # Ring-buffered THREE.GPUTimer per-pass profiler
│   └── material-utils.ts   # Shared TSL nodes: wetness/puddle darkening, triplanar, wind+prevPos, dither
├── sky-weather/            # Layer 2 — Astronomical sun/moon, sky, stars, clouds, 5 weathers
│   ├── solar.ts            # Pure-TS solar & lunar ephemeris (46° N, 20 June) — unit-tested
│   ├── weather-state.ts    # Pure-TS 5-weather blender (45 s / 4 s), wetness & drying curves — unit-tested
│   ├── sky-system.ts       # SkyMesh + starfield + moon + aerial perspective fog + PMREM env update
│   └── precipitation.ts    # GPU compute rain streaks + roof-drip masking (no rain indoors/under roof)
├── world/                  # Layer 2 — Terrain heightfield, erosion, 5-material blend, paths, far ridges
│   ├── terrain-data.ts     # Deterministic terrain/bathymetry/moisture/slope field & height queries
│   ├── terrain-surface.ts  # Drawn terrain triangles: chunk meshes, plant heights, walkable collision mesh
│   ├── path-system.ts      # 670 m loop: timber boardwalk, compacted gravel, stepping stones, footbridge
│   ├── stream.ts           # North-east rocky stream channel & flowing water ribbons
│   └── backdrop.ts         # Layered forested ridges (400 m–4 km) & 3 distant northern towers (1.6 km)
├── water/                  # Layer 2 — Hero lake surface, refraction, depth absorption, ripples
│   ├── planar-reflection.ts# Dedicated simplified-scene planar reflection pass (REFLECTION_LAYER)
│   ├── ripple-sim.ts       # GPU compute ping-pong ripple heightfield (rain drops + water robots)
│   └── lake-surface.ts     # TSL water material: Fresnel, sky/planar reflection, 2.5 m shallows, wind patches
├── architecture/           # Layer 2 — Main building (ext + int), 6 dwellings, robot shelter
│   ├── materials.ts        # Calibrated laminated timber, mineral ceramic, glass, stone, dark bronze
│   ├── main-exterior.ts    # Curved planted roof (3.2–7.4 m, 2.5 m overhang), 1.5 m ribs, 3 m glass, PV slope, deck
│   ├── main-interior.ts    # Water court (8x6 m), great room (20x11 m), sunken lounge, 9 m library, kitchen/5 m slab, gallery
│   ├── interactive-tech.ts # Electrochromic glass tinting, 2 m sliding doors, luminous ceiling, ink lake/weather table
│   ├── interior-light.ts   # Baked sky-visibility + bounce SH/LightProbeGrid modulated by live sun/sky (zero light leaks)
│   └── satellite-buildings.ts # 6 partly buried eastern dwellings (exterior only) + SE robot shelter
├── vegetation/             # Layer 2 — 5+ species, 4+ individuals each, undergrowth, wind, impostors
│   ├── species-catalog.ts  # Conifer & broadleaf procedural/CC0 specs, age/health/lean variation
│   ├── tree-system.ts      # Instanced trees + dead wood/trunks/stumps + MeshSSS backlit leaves + lodDither
│   ├── impostors.ts        # Baked octahedral impostor atlas for distant forest + seamless crossfade
│   ├── undergrowth.ts      # GPU-instanced ferns, shrubs, grasses, shoreline reeds, leaf litter, stones
│   └── gpu-cull.ts         # GPU compute frustum/distance/occlusion culling & indirect/compacted draw buffers
├── agents/                 # Layer 3 — 6 maintenance robots + 2–4 distant flying vehicles
│   ├── robot-fsm.ts        # Pure-TS behaviour loop (travel, inspect, work, return, charge) & 2.5 m yield — unit-tested
│   ├── robot-system.ts     # 3 gardeners, 2 water keepers (feed ripple-sim), 1 building keeper; foot/wheel sync
│   └── flyers.ts           # 2–4 distant curved-spline vehicles (>600 m away, 150–400 m alt, banking, nav lights)
├── player/                 # Layer 3 — Collision BVH, walking capsule, drone controller, input
│   ├── collision.ts        # Pure-TS + three-mesh-bvh capsule solver (0.3 m radius, 0.35 m step, 40° slope) — unit-tested
│   ├── walker.ts           # First-person walking (1.70 m eye, 2.2 / 4.5 m/s, smooth accel, optional head-bob)
│   ├── drone.ts            # Launch/return drone (12 m/s, inertia, banking, 1–120 m alt, 350 m soft limit, 24/35/50 mm)
│   └── input.ts            # Multi-touch floating left stick + right look, keyboard/mouse, Gamepad API
├── audio/                  # Layer 3 — Web Audio procedural/sample spatial soundscape
│   ├── sound-engine.ts     # Gesture-unlocked AudioContext, interior low-pass muffling filter
│   └── emitters.ts         # Wind, leaves, shore waves, stream, rain (leaves/roof/water), surface footsteps, robots, distant flyers
├── ui/                     # Layer 4 — Minimal Arabic RTL vanilla DOM HUD (no framework)
│   ├── hud.ts              # Single trigger button, 4 s auto-fade, 48 dp+ targets, env(safe-area-inset-*)
│   ├── control-panel.ts    # Time slider/presets/speed, weather & blend speed, walk/drone, mode, audio, settings
│   ├── photo-mode.ts       # Hide HUD, lens selector, PNG/WebP capture & download
│   └── error-panel.ts      # Always-available Arabic error/shader-failure overlay + "Copy" button
└── debug/                  # Layer 4 — Device testing & QA harness (built in Phase 1)
    ├── camera-views.ts     # 10 fixed deterministic camera views via URL params (?view=1..10&time=...&weather=...&mode=...&seed=...)
    ├── benchmark.ts        # 90 s fixed route (both modes) + 10 min endurance test + Copy Report UI
    └── report-format.ts    # Structured plain-text/JSON benchmark & device telemetry formatter
```

### Strict Dependency Direction
`config` → `core` → `render` → (`sky-weather`, `world`, `water`, `architecture`, `vegetation`) → (`agents`, `player`, `audio`) → (`ui`, `debug`) → `main`.
No lower layer may import from a higher layer. Cross-domain queries (e.g., `agents` reading terrain height or `water` reading `wind`) pass through narrow read-only interfaces defined in `core/` or `world/terrain-data.ts`.

---

## 3. Lifecycle & Mode-Switch Zero-Leak Invariant (Section 11)

Every subsystem implements:
```ts
export interface SystemLifecycle {
  init(ctx: EngineContext): Promise<void> | void;
  update(fixedDt: number, state: ReadonlyFrameState): void;
  dispose(): void;
}
```
- **Mode switching (Performance ↔ Quality):** Never recreates the `WebGPURenderer` or reloads world geometry unnecessarily; disposes and rebuilds only mode-dependent GPU resources (shadow cascades, reflection render target, TAAU targets, vegetation density buffers, LOD bias uniforms) through `DisposableRegistry`.
- **Verification:** Phase 1+ automated test exercises switching Performance ↔ Quality 20 consecutive times and asserts `renderer.info.memory` (geometries, textures) returns to baseline with zero monotonic growth.

---

## 4. Simulation Loop, Zero-Allocation Policy & Even Frame Pacing

### 4.1 Fixed-Step Simulation with Interpolated Rendering
- Fixed simulation step: `FIXED_DT = 1 / 60` s (`16.6667 ms`), accumulator clamped to `0.1 s` to prevent spiral-of-death after tab resume.
- Dynamic transforms (player eye/drone pose, robot positions/legs/wheels, sliding doors, flying vehicles) store `(prevState, currState)` in pre-allocated typed structs and interpolate by `alpha = accumulator / FIXED_DT` before rendering.
- **Per-frame zero-allocation rule:** All `Vector3`, `Quaternion`, `Matrix4`, `Box3`, `Ray`, and uniform update scratch buffers are pre-allocated at module/class init. No `new`, `.clone()`, array literals, or string formatting in the hot render loop (HUD text updates are throttled to ≤4 Hz and skipped when hidden).

### 4.2 Even-Divisor Frame Pacing (Section 9)
On high-refresh-rate mobile displays (OnePlus Pad 3 at `144 Hz`, or `120 Hz` / `90 Hz` / `60 Hz` depending on OS power mode), presenting 60 fps on a 144 Hz panel produces 2-3-2-3 frame judder (`144 / 60 = 2.4`).

1. **Refresh-Rate Detection:** Measure `requestAnimationFrame` delta median over the first 45 frames (and re-measure on `visibilitychange` / resize), snapping to standard panel rates (`60`, `90`, `120`, `144` Hz) within ±3% tolerance, while logging the raw measured Hz.
2. **Integer Divisor Selection (`presentRate = refreshHz / divisor`):**

| Detected Panel Rate | Performance Mode Target | Quality Mode Target |
|---|---|---|
| **144 Hz** (Pad 3 max) | `divisor = 2` (**72 fps**, 13.89 ms) if sustained; else `divisor = 3` (**48 fps**, 20.83 ms) | `divisor = 4` (**36 fps**, 27.78 ms) → `divisor = 5` (**28.8 fps**, 34.72 ms) → `divisor = 6` (**24 fps**, 41.67 ms) **last resort only, flagged as FAILURE of the 30 fps target** |
| **120 Hz** | `divisor = 2` (**60 fps**, 16.67 ms); fallback `divisor = 3` (**40 fps**) | `divisor = 4` (**30 fps**, 33.33 ms) |
| **90 Hz** | `divisor = 2` (**45 fps**, 22.22 ms) or `1` if light | `divisor = 3` (**30 fps**, 33.33 ms) |
| **60 Hz** | `divisor = 1` (**60 fps**, 16.67 ms) | `divisor = 2` (**30 fps**, 33.33 ms) |

3. **Sustained Pacing Governor:** Uses a rolling 3-second p90 frame-time window (never single spikes) to step divisor up/down with hysteresis (≥3 s to step down, ≥10 s sustained headroom to step up) and always displays the **real** active target and measured fps in the benchmark/telemetry report (explicitly flagging Quality Mode `24 fps` fallback as a failure of the 30 fps target).

---

## 5. Streaming, Asset Pipeline & PWA Offline Architecture

- **Two-Stage Loading (Section 9: ≤40 MB first playable, ≤150 MB total):**
  1. **Tier 0 — Boot Pack (target ≤35 MB, hard cap 40 MB):** Core JS bundle, local `basis_transcoder.{js,wasm}` + `meshopt_decoder`, sky/terrain heightfields, starter 1K KTX2 ground/timber/stone textures, west-shore boardwalk, exterior shell of main building, basic conifer/broadleaf LODs near start point `(-118, 30)`.
  2. **Tier 1 — Background Stream (target ≤95 MB additional, total hard cap ≤150 MB):** High-res 2K interior textures, detailed library/kitchen/gallery furniture meshes, remaining tree species variants, satellite dwellings, robot models, ambient audio stems. Each streamed chunk runs `await renderer.compileAsync(chunk, camera, scene)` across idle frames before insertion so walking never hitches.
- **Compression Standards:**
  - All external/authored meshes: `.glb` compressed with **Meshopt** (`EXT_meshopt_compression`) via `@gltf-transform` / `meshoptimizer`.
  - All textures: **KTX2** (`UASTC` + Zstd supercompression for normal maps, roughness/AO/metallic, hero architectural albedo; `ETC1S` for secondary/far albedo & impostors), transcoded to native **ASTC** on Adreno 830 by `KTX2Loader`.
- **GitHub Pages & PWA:**
  - Vite configured with `base: '/lake-2100/'`.
  - Deployed on every push to `main` via `.github/workflows/deploy.yml` (runs `lint` → `typecheck` → `unit tests` → `vite build` → `playwright WebGPU smoke test` → `actions/deploy-pages`). A failing check blocks deployment.
  - `vite-plugin-pwa` generates a landscape fullscreen web manifest (`display: "fullscreen"`, `orientation: "landscape"`) and a Workbox service worker that precaches Tier 0 and runtime-caches Tier 1 assets (`CacheFirst`) so the entire experience runs offline after first load without requiring `SharedArrayBuffer` or COOP/COEP headers.

---

## 6. Device Verification & Testing Architecture (Section 10)

Built in **Phase 1** and maintained through Phase 10:

1. **90-Second Benchmark (Reported Separately for Simple Terrain and Labelled Synthetic Stress Scene in Phase 1):**
   - Deterministic spline camera/player route traversing four zones: (a) Lake overview, (b) Dense foliage/forest walk, (c) Interior enclosure walkthrough, (d) High drone orbit.
   - **Simple Terrain Benchmark:** Measures the baseline Phase 1 walking terrain in both Performance and Quality modes.
   - **Labelled Synthetic Stress Scene Benchmark (Phase 1 budget proxy before final assets exist):** Approximates the final Section 9 budgets per mode — main-view triangles (`~1.15M` Perf / `~2.40M` Qual), draw calls (`~245` Perf / `~390` Qual), layered alpha-tested swaying foliage clusters, active CSM shadow cascades (3 Perf / 4 Qual), active planar reflection pass (`REFLECTION_LAYER` with hardware `clip-distances` / reflection-only material variants), and `TAAUNode` resolve — and measures **TAAU at both `1.0×` native output (`3392×2400`) and `0.75×` output (`2544×1800`)** so Adreno 830 fill-rate is quantified before choosing any trade-off.
   - Reports average FPS, 1% low FPS, GPU time per pass (via `GPUTimer` when `timestamp-query` is supported), CPU frame time, internal resolution & output scale, detected refresh rate & pacing divisor (explicitly flagging Quality 24 fps as a target failure), **main / shadow / reflection triangles listed separately**, draw calls, GPU feature availability (`rg11b10ufloat-renderable`, `clip-distances`, `timestamp-query`, `texture-compression-astc`), estimated VRAM, and errors — with one large **"نسخ التقرير" (Copy Report)** button.
2. **10-Minute Endurance Test (Single User-Selected Mode):** Runs the benchmark route for 10 minutes in **one mode at a time**, selected by the user (Performance or Quality, on either Simple Terrain or Synthetic Stress Scene), reporting Minute 1 vs Minute 10 average FPS, 1% low, GPU ms, DRS scale, and pacing divisor.
3. **On-Screen Error Panel:** Global hooks on `window.onerror`, `unhandledrejection`, `renderer.onDeviceLost`, WebGPU `device.onuncapturederror`, and shader compilation failures. Never fails silently; always shows readable diagnostics + **Copy** button.
4. **Ten Deterministic Fixed Camera Views:** Controlled purely by URL query parameters (`?view=1..10&time=6.5&weather=mist&mode=quality&seed=42&freeze=1`), freezing wind/water/robots/clock so before/after visual review screenshots (Section 13) are pixel-comparable across rounds.
