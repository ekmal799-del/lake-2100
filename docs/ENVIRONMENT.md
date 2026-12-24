# Lake 2100 — Phase 0 Environment Audit

**Audited:** 2026-12-24  
**Repository:** `ekmal799-del/lake-2100` (Public, default branch `main`, GitHub Actions enabled, GitHub Pages not yet enabled — will be enabled via GitHub Actions workflow in Phase 1).

---

## 1. Cloud Development VM Hardware & OS

| Item | Verified Value |
|---|---|
| OS / Kernel | Ubuntu 24.04 (`Linux devbox 6.18.65 x86_64`) |
| CPU | 4 vCPU (`x86_64`) |
| RAM / Swap | 15 GiB RAM, 8.0 GiB Swap |
| Hardware GPU | **None** (`lspci` reports no VGA/3D device; `/dev/dri` absent) |
| Vulkan ICDs | None installed under `/usr/share/vulkan/icd.d/` (`libvulkan1 1.3.275.0` present; Chrome bundles internal SwiftShader Vulkan) |

> **Rule 5 Reminder:** Cloud VM timing has no correlation with the target OnePlus Pad 3 (Snapdragon 8 Elite / Adreno 830). Never infer or extrapolate tablet frame rates from this VM.

---

## 2. Installed Toolchain

| Tool | Verified Version / Path |
|---|---|
| Node.js | `v22.23.5` |
| npm | `12.2.2` |
| git | `2.56.1` |
| Google Chrome | `158.0.8127.36` (`/usr/bin/google-chrome`, `/usr/bin/google-chrome-stable`) |
| Playwright (Python) | Installed at `/opt/pyenv/shims/playwright` |
| GitHub CLI (`gh`) | Authenticated as `ekmal799-del` with `admin` / `push` permissions on `ekmal799-del/lake-2100` |
| KTX2 / Basis CLI (`ktx` / `toktx`) | Not preinstalled; `KhronosGroup/KTX-Software` `v4.4.2` (`KTX-Software-4.4.2-Linux-x86_64.deb`) verified reachable on GitHub Releases for Phase 2+ offline texture compression |
| Three.js bundled runtime decoders | `basis_transcoder.js`, `basis_transcoder.wasm`, `meshopt_decoder.module.js`, `meshopt_simplifier.module.js`, `ktx-parse.module.js`, `zstddec.module.js` all verified present inside `node_modules/three/examples/jsm/libs/` |

---

## 3. Browser WebGPU & WebGL 2 Capability Audit (Section 2 Requirement)

Tested `/usr/bin/google-chrome` (`158.0.8127.36`) against a secure origin (`http://127.0.0.1/`) via Playwright on 2026-12-24:

### 3.1 Default Headless Chrome (`--headless=new --no-sandbox`)
- `window.isSecureContext`: `true`
- `navigator.gpu`: present, `requestAdapter()` → `null` (no hardware GPU on VM)
- WebGL 2: available via `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`, `MAX_TEXTURE_SIZE = 8192`.

### 3.2 Headless Chrome with Software WebGPU Flags
Flags:
```text
--headless=new --no-sandbox --enable-unsafe-webgpu --enable-unsafe-swiftshader
--use-gl=angle --use-angle=swiftshader --enable-features=Vulkan
```

- **Adapter status:** Available — **Software fallback adapter** (`adapter.info.vendor = "google"`, `adapter.info.architecture = "swiftshader"`, `adapter.info.isFallbackAdapter = true`).
  - Note: In Chrome 158, `adapter.isFallbackAdapter` is `undefined`/`null`; the flag lives on `adapter.info.isFallbackAdapter`.
- **Verified WebGPU features (21):**
  - `core-features-and-limits`
  - `texture-compression-astc`, `texture-compression-astc-sliced-3d`, `texture-compression-bc`, `texture-compression-etc2`
  - `timestamp-query`, `chromium-experimental-timestamp-query-inside-passes`
  - `float32-filterable`, `float32-blendable`, `rg11b10ufloat-renderable`, `bgra8unorm-storage`, `depth32float-stencil8`, `depth-clip-control`, `clip-distances`, `indirect-first-instance`, `subgroups`, `subgroup-size-control`, `texture-component-swizzle`
- **Verified WebGPU limits (subset):**
  - `maxTextureDimension2D`: `8192`
  - `maxColorAttachments`: `8`
  - `maxStorageBuffersPerShaderStage`: `10`
  - `maxComputeInvocationsPerWorkgroup`: `256`
  - `maxBufferSize`: `1,073,741,824` (1 GiB)

### 3.3 Test-Environment Rendering Policy
Per Section 2 of the build brief:
- Because the VM provides a **software** WebGPU adapter (SwiftShader), we will use WebGPU SwiftShader for **low-resolution correctness screenshots** (e.g., `640x452` or `848x600`, preserving the Pad 3 `3392:2400` ≈ `1.413:1` aspect ratio), WGSL shader compilation verification, ASTC/KTX2 transcoding checks, and CI smoke tests.
- If a high-resolution framing/layout check is ever captured via the WebGL 2 fallback backend (`?backend=webgl`), it will be explicitly labeled **"WebGL 2 layout capture (VM)"**.
- All real-time performance measurements must come exclusively from the user's OnePlus Pad 3 (and OnePlus 15R) via the Phase 1 benchmark harness.

---

## 4. Network & External Asset Library Reachability

| Endpoint | HTTP Status | Purpose |
|---|---|---|
| `https://registry.npmjs.org/three` | `200` | Package installation |
| `https://api.polyhaven.com/assets?t=textures` | `200` | CC0 PBR textures & reference environment maps |
| `https://ambientcg.com/api/v2/full_json?limit=1` | `200` | CC0 PBR textures |
| `https://github.com/KhronosGroup/KTX-Software/releases/latest` | `302` → `v4.4.2` | Offline KTX2 (`ktx` / `toktx`) encoder |

All required CC0 libraries and tool registries are reachable from this VM.

---

## 5. Pinned Exact Package Versions (`package.json` + `package-lock.json`)

Every dependency is pinned with exact versions (no `^` or `~` ranges) and verified with `npm install` (0 peer dependency conflicts):

| Package | Pinned Version | Role & Rationale |
|---|---|---|
| `three` | `0.188.0` | Latest stable release at project start; provides `WebGPURenderer`, TSL, `RenderPipeline`, `TAAUNode`, `CSMShadowNode`, `GPUTimer`, `SkyMesh`, `BundleGroup` |
| `three-mesh-bvh` | `0.10.1` | Latest stable BVH spatial structure for zero-physics-engine capsule collision & raycasting |
| `@types/three` | `0.188.0` | Exact TypeScript definitions matching `three@0.188.0` (including `three/webgpu` & `three/tsl`) |
| `@webgpu/types` | `0.1.74` | Complete WebGPU DOM/GPU type definitions for strict TypeScript |
| `typescript` | `6.0.3` | Latest TypeScript compatible with `typescript-eslint@8.77.0` (`peerDependencies: >=4.8.4 <6.1.0`; TypeScript 7.1.2 is incompatible with `typescript-eslint@8.x`) |
| `vite` | `8.4.6` | Latest stable bundler with native ES module & static asset handling |
| `vite-plugin-pwa` | `2.0.0` | Latest stable PWA/Workbox plugin supporting `vite@^8.0.0` for offline-playable installable PWA |
| `vitest` | `5.1.2` | Latest stable unit test runner supporting `vite@^8.0.0` |
| `eslint` | `10.17.0` | Latest stable linter |
| `@eslint/js` | `10.0.1` | Official ESLint core ruleset matching ESLint 10 |
| `typescript-eslint` | `8.77.0` | Type-aware strict TypeScript linting (enforces `no-explicit-any`) |
| `@types/node` | `22.20.8` | Node 22 types for Vite/build/test scripts |
