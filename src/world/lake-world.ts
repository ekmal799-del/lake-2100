import * as THREE from 'three/webgpu';
import { uniform } from 'three/tsl';
import type { GraphicsModeConfig } from '../config/types.ts';
import { REFLECTION_LAYER } from '../config/types.ts';
import { DisposableRegistry } from '../core/lifecycle.ts';
import { damp } from '../core/math.ts';
import { WindField } from '../core/wind.ts';
import type { WeatherId } from '../debug/camera-views.ts';
import { buildStaticColliderBvh, CapsuleCollider } from '../player/collision.ts';
import type { HeightfieldShadowConfig } from '../render/heightfield-shadow.ts';
import { CachedCSMShadowNode } from '../render/shadows.ts';
import { AtmosphereSystem } from '../sky-weather/sky.ts';
import type { AtmosphereLightingState } from '../sky-weather/solar.ts';
import { buildForestColliders, createCanopyTexture, Forest, loadForestLayout } from '../vegetation/forest.ts';
import { createLakeSurface } from '../water/lake-surface.ts';
import { LakeRippleSimulation } from '../water/ripple-sim.ts';
import { buildWestShoreBoardwalk } from './boardwalk.ts';
import { createFarRidgesAndTowers } from './far-ridges.ts';
import { buildAlpineShoreRocks } from './shore-rocks.ts';
import {
  TERRAIN_HALF_SPAN,
  TERRAIN_WORLD_SPAN,
  TerrainHeightfield,
} from './terrain-height.ts';
import { createTerrainMaterial } from './terrain-material.ts';

/** Share by which the exposure rises under a closed canopy. */
const SHADE_ADAPTATION = 0.35;

export interface LakeWorldHandle {
  readonly scene: THREE.Scene;
  readonly collider: CapsuleCollider;
  readonly heightfield: TerrainHeightfield;
  readonly gpuHeightTexture: THREE.DataTexture;
  readonly atmosphere: AtmosphereSystem;
  readonly wind: WindField;
  readonly rippleSim: LakeRippleSimulation;
  readonly forest: Forest;
  readonly shadowNode: CachedCSMShadowNode;
  readonly reflectionClipGroup: THREE.ClippingGroup;
  readonly sunLight: THREE.DirectionalLight;
  setInReflectionPass(active: boolean): void;
  setTimeAndWeather(
    timeHours: number,
    weather: WeatherId,
    camera: THREE.Camera,
    renderer: THREE.WebGPURenderer,
    forceBakeEnv?: boolean,
  ): AtmosphereLightingState;
  rebuildForMode(config: GraphicsModeConfig, renderer: THREE.WebGPURenderer): void;
  /** Builds every pipeline of the current mode by rendering one hidden frame. */
  warmUp(camera: THREE.Camera, render: () => void): void;
  update(
    elapsedSec: number,
    frozen: boolean,
    camera: THREE.Camera,
    renderer: THREE.WebGPURenderer,
    dtSec?: number,
  ): void;
  dispose(): void;
}

/**
 * Builds a single crack-free terrain chunk displaced from the exact CPU heightfield.
 * Shared edge coordinates match neighboring chunks bit-for-bit with continuous analytical normals.
 */
function buildTerrainChunkGeometry(
  heightfield: TerrainHeightfield,
  x0: number,
  z0: number,
  span: number,
  segs: number,
): { geometry: THREE.BufferGeometry; maxY: number } {
  const vertsPerRow = segs + 1;
  const vertCount = vertsPerRow * vertsPerRow;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const nTmp = new THREE.Vector3();
  let maxY = -Infinity;

  for (let iz = 0; iz <= segs; iz += 1) {
    const wz = z0 + (iz / segs) * span;
    for (let ix = 0; ix <= segs; ix += 1) {
      const wx = x0 + (ix / segs) * span;
      const wy = heightfield.sampleHeight(wx, wz);
      if (wy > maxY) maxY = wy;
      heightfield.sampleNormal(wx, wz, nTmp);

      const vIdx = (iz * vertsPerRow + ix) * 3;
      positions[vIdx] = wx;
      positions[vIdx + 1] = wy;
      positions[vIdx + 2] = wz;
      normals[vIdx] = nTmp.x;
      normals[vIdx + 1] = nTmp.y;
      normals[vIdx + 2] = nTmp.z;
    }
  }

  const indices = new Uint32Array(segs * segs * 6);
  let ptr = 0;
  for (let iz = 0; iz < segs; iz += 1) {
    for (let ix = 0; ix < segs; ix += 1) {
      const a = iz * vertsPerRow + ix;
      const b = a + 1;
      const c = a + vertsPerRow;
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return { geometry, maxY };
}

/**
 * Builds the Phase 2 Lake 2100 hero alpine landscape:
 * - Baked hydraulic + thermal eroded 840 m heightfield rendered in frustum-culled 6x6 chunks
 * - Unified zero-tiling 5-material KTX2/ASTC PBR terrain shader (Forest, Moss, Gravel, Mud, Rock)
 * - Physically based 46° N June 20 sky, volumetric clouds, stars, waxing gibbous Moon, PMREM IBL
 * - Aerial perspective + delicate early-morning low lake mist via scene.fogNode
 * - Layered 400 m -> 4 km alpine ridge amphitheater + 3 slender distant northern towers (~1.6 km)
 * - Calm reflective alpine lake surface sampling HDR PlanarReflectionPass with depth-softened shore
 * - Weathered alpine larch west-shore start boardwalk with BVH collision
 */
export async function createLakeWorld(
  initialConfig: GraphicsModeConfig,
  renderer: THREE.WebGPURenderer,
  reflectionTexture: THREE.Texture | null,
  reflectionDepthTexture: THREE.DepthTexture | null,
  baseUrl: string,
  initialTimeHours: number,
  initialWeather: WeatherId,
): Promise<LakeWorldHandle> {
  const disposables = new DisposableRegistry();
  const scene = new THREE.Scene();

  const [heightfield, forestLayout] = await Promise.all([TerrainHeightfield.load(), loadForestLayout()]);
  const canopyTexture = disposables.track(createCanopyTexture(forestLayout));
  const gpuHeightTex = disposables.track(heightfield.createGpuHeightTexture(512));
  const uShadowKeyDir = uniform(new THREE.Vector3(0.6, 0.35, -0.7));
  const uHeightShadowStrength = uniform(1.0);
  const heightShadowConfig: HeightfieldShadowConfig = {
    heightTexture: gpuHeightTex,
    uKeyDir: uShadowKeyDir,
    uStrength: uHeightShadowStrength,
  };

  const terrainMatBundle = await createTerrainMaterial(renderer, baseUrl, heightShadowConfig, canopyTexture);
  disposables.track(terrainMatBundle);

  const forest = disposables.track(
    await Forest.load(renderer, baseUrl, forestLayout, canopyTexture, heightfield, initialConfig.vegetation),
  );
  scene.add(forest.group);

  // Reflection clipping group: disabled in main pass (zero Discard/clip overhead on Adreno Early-Z),
  // enabled strictly in PlanarReflectionPass using WebGPU hardware clip-distances.
  const reflectionClipGroup = new THREE.ClippingGroup();
  reflectionClipGroup.enabled = false;
  reflectionClipGroup.clipShadows = false;
  scene.add(reflectionClipGroup);

  const atmosphere = disposables.track(new AtmosphereSystem(initialTimeHours, initialWeather));
  atmosphere.attachToScene(scene);

  const hemiLight = new THREE.HemisphereLight(0xb2c9dc, 0x3b4438, 0.88);
  hemiLight.layers.enable(REFLECTION_LAYER);
  scene.add(hemiLight);

  const createKeyLightWithCsm = (
    cfg: GraphicsModeConfig,
  ): { light: THREE.DirectionalLight; csm: CachedCSMShadowNode } => {
    const light = new THREE.DirectionalLight(0xf6f3ee, 2.2);
    light.position.set(160, 110, -85);
    light.castShadow = true;
    light.shadow.mapSize.set(cfg.csmMapSizes[0] ?? 1024, cfg.csmMapSizes[0] ?? 1024);
    light.shadow.bias = -0.00035;
    light.shadow.normalBias = 0.04;
    light.layers.enable(REFLECTION_LAYER);
    scene.add(light);
    scene.add(light.target);
    const csm = new CachedCSMShadowNode(light, cfg, heightShadowConfig);
    csm.onCascadeRefresh = (cascade, cascadeLight, camera) =>
      forest.updateShadowCascade(cascade, { light: cascadeLight, camera });
    light.shadow.shadowNode = csm;
    return { light, csm };
  };

  let activeModeId = initialConfig.id;
  let { light: sunLight, csm: shadowNode } = createKeyLightWithCsm(initialConfig);

  // Build frustum-culled 6x6 eroded terrain chunks once (shared cleanly across Perf & Quality modes
  // so mode switches swap CSM/DRS/reflection buffers in milliseconds with zero geometry churn).
  // Terrain self-shadowing runs via 24h R16Float heightfield raymarch -> castShadow = false saves ~99% CSM tris!
  const terrainGroup = new THREE.Group();
  terrainGroup.name = 'Lake2100 / TerrainChunks';
  const chunksPerSide = 6;
  const segsPerChunk = 64;
  const chunkSpan = TERRAIN_WORLD_SPAN / chunksPerSide;

  for (let cz = 0; cz < chunksPerSide; cz += 1) {
    for (let cx = 0; cx < chunksPerSide; cx += 1) {
      const x0 = -TERRAIN_HALF_SPAN + cx * chunkSpan;
      const z0 = -TERRAIN_HALF_SPAN + cz * chunkSpan;
      const { geometry } = buildTerrainChunkGeometry(
        heightfield,
        x0,
        z0,
        chunkSpan,
        segsPerChunk,
      );
      disposables.track(geometry);
      const chunkMesh = new THREE.Mesh(geometry, terrainMatBundle.material);
      chunkMesh.name = `TerrainChunk_${cx}_${cz}`;
      chunkMesh.receiveShadow = true;
      chunkMesh.castShadow = false;
      chunkMesh.layers.enable(REFLECTION_LAYER);
      terrainGroup.add(chunkMesh);
    }
  }
  reflectionClipGroup.add(terrainGroup);

  // Seamless 400 m -> 4 km alpine ridge amphitheater + 3 slender northern towers (~1.6 km)
  const farRidges = disposables.track(
    createFarRidgesAndTowers(heightfield, terrainMatBundle.groundArrays, terrainMatBundle.relief),
  );
  reflectionClipGroup.add(farRidges.group);

  // Shared world wind field (drives water patches, ripples, and Phase 4+ trees/reeds)
  const wind = new WindField(initialWeather);
  const rippleSim = disposables.track(new LakeRippleSimulation(initialConfig));

  // Hero Phase 3 refractive alpine lake surface (MAIN_LAYER only, pre-water depth & color refraction)
  const lakeWater = createLakeSurface(
    heightfield,
    reflectionTexture,
    reflectionDepthTexture,
    rippleSim,
    renderer.reversedDepthBuffer,
    disposables,
  );
  scene.add(lakeWater.mesh);

  // BVH walkable collider from exact heightfield ([-260, +260] m) + boardwalk + shoreline granite rocks
  const colliderGeoms: THREE.BufferGeometry[] = [];
  const walkableBuild = buildTerrainChunkGeometry(heightfield, -260, -260, 520, 160);
  disposables.track(walkableBuild.geometry);
  colliderGeoms.push(walkableBuild.geometry);

  const boardwalk = buildWestShoreBoardwalk(heightfield, disposables, colliderGeoms);
  reflectionClipGroup.add(boardwalk);

  const shoreRocks = buildAlpineShoreRocks(
    heightfield,
    terrainMatBundle.groundArrays,
    disposables,
    colliderGeoms,
  );
  reflectionClipGroup.add(shoreRocks.group);
  forest.addStones(shoreRocks.material, heightfield);

  for (const geometry of buildForestColliders(forestLayout, heightfield, 250)) {
    colliderGeoms.push(disposables.track(geometry));
  }

  const { geometry: colliderGeom, bvh } = buildStaticColliderBvh(colliderGeoms);
  const collider = new CapsuleCollider(bvh, colliderGeom);

  // Zero-allocation scratch state for per-frame water optics & wading wakes
  const tmpSunDir = new THREE.Vector3(0.6, 0.35, -0.7);
  const tmpSunColor = new THREE.Color(0xfff4e2);
  let cachedCausticsStrength = 0.0;
  let cachedRainWetness = 0.0;
  let shadeAdaptation = 0;
  let lastElapsedSec = 0.0;
  let lastWadeX = Number.NaN;
  let lastWadeZ = Number.NaN;

  const syncWaterOpticsToMaterials = (timeSec: number): void => {
    terrainMatBundle.setWaterOptics(
      timeSec,
      tmpSunDir,
      tmpSunColor,
      cachedCausticsStrength,
      cachedRainWetness,
    );
    shoreRocks.setWaterOptics(
      timeSec,
      tmpSunDir,
      tmpSunColor,
      cachedCausticsStrength,
      cachedRainWetness,
    );
  };

  return {
    scene,
    collider,
    heightfield,
    gpuHeightTexture: gpuHeightTex,
    atmosphere,
    wind,
    rippleSim,
    forest,
    get shadowNode() {
      return shadowNode;
    },
    reflectionClipGroup,
    get sunLight() {
      return sunLight;
    },
    setInReflectionPass(active: boolean) {
      terrainMatBundle.setInReflectionPass(active);
    },
    setTimeAndWeather(
      timeHours: number,
      weather: WeatherId,
      camera: THREE.Camera,
      rend: THREE.WebGPURenderer,
      forceBakeEnv = false,
    ): AtmosphereLightingState {
      const st = atmosphere.applyTimeAndWeather(
        timeHours,
        weather,
        camera,
        scene,
        rend,
        sunLight,
        hemiLight,
        forceBakeEnv,
      );
      wind.setWeather(weather, forceBakeEnv);
      uShadowKeyDir.value.set(st.keyDirection.x, st.keyDirection.y, st.keyDirection.z).normalize();
      forest.uniforms.keyDir.value.copy(uShadowKeyDir.value);
      forest.uniforms.moonlit.value = 1 - THREE.MathUtils.smoothstep(st.celestial.sunAltitudeDeg, -8, -1);
      const keyAlt = st.celestial.isNightKeyLight
        ? st.celestial.moonAltitudeDeg
        : st.celestial.sunAltitudeDeg;
      uHeightShadowStrength.value = THREE.MathUtils.smoothstep(keyAlt, 0.5, 5.5);

      const sun = st.celestial.sunDirection;
      tmpSunDir.set(sun.x, sun.y, sun.z).normalize();
      tmpSunColor.setRGB(st.keyColor.r, st.keyColor.g, st.keyColor.b);
      const sunFactor = st.celestial.isNightKeyLight
        ? 0.0
        : THREE.MathUtils.smoothstep(st.celestial.sunAltitudeDeg, 3.0, 22.0);
      const cloudAtten = THREE.MathUtils.clamp(
        1.0 - st.cloudCoverage * st.cloudDensity * 1.15,
        0.08,
        1.0,
      );
      cachedCausticsStrength = sunFactor * cloudAtten;
      cachedRainWetness = wind.getState().rainIntensity;
      syncWaterOpticsToMaterials(lastElapsedSec);

      lakeWater.applyAtmosphere(st);
      lakeWater.updateSimulationUniforms(lastElapsedSec, lastElapsedSec, wind.getState());
      if (forceBakeEnv) {
        rippleSim.prewarm(rend, camera.position, wind.getState().rainIntensity, 28);
      }
      farRidges.updateNightBeacons(st.starVisibility);
      return st;
    },
    rebuildForMode(config: GraphicsModeConfig, rend: THREE.WebGPURenderer) {
      if (activeModeId === config.id) return;
      activeModeId = config.id;

      // Replace DirectionalLight + CSM cleanly (avoids AnalyticLightNode shadowNode cache & leaks)
      scene.remove(sunLight.target);
      scene.remove(sunLight);
      shadowNode.dispose();
      sunLight.dispose();

      const next = createKeyLightWithCsm(config);
      sunLight = next.light;
      shadowNode = next.csm;
      forest.setConfig(config.vegetation);

      if (rippleSim.rebuildForMode(config)) {
        lakeWater.syncRippleTexture(rippleSim.getOutputTexture());
      }

      const st = atmosphere.getState();
      sunLight.position.set(st.keyDirection.x * 220, st.keyDirection.y * 220, st.keyDirection.z * 220);
      sunLight.color.setRGB(st.keyColor.r, st.keyColor.g, st.keyColor.b);
      sunLight.intensity = st.keyIntensity;
      rend.toneMappingExposure = st.exposure;
    },
    warmUp(camera: THREE.Camera, render: () => void) {
      forest.warmUp(camera, wind.getState(), render);
      shadowNode.markDirty();
    },
    update(
      elapsedSec: number,
      frozen: boolean,
      camera: THREE.Camera,
      rend: THREE.WebGPURenderer,
      dtSec = 1 / 60,
    ) {
      const prevTime = frozen ? elapsedSec : lastElapsedSec;
      lastElapsedSec = elapsedSec;
      const windState = frozen ? wind.getState() : wind.step(dtSec);
      cachedRainWetness = windState.rainIntensity;

      // Emit gentle wading ripples if player steps into shallow shoreline water
      if (!frozen) {
        const cx = camera.position.x;
        const cz = camera.position.z;
        const groundY = heightfield.sampleHeight(cx, cz);
        if (groundY < 0.04 && groundY > -1.5) {
          if (Number.isNaN(lastWadeX) || Math.hypot(cx - lastWadeX, cz - lastWadeZ) > 0.28) {
            rippleSim.emitWake(cx, cz, 0.45, 0.11);
            lastWadeX = cx;
            lastWadeZ = cz;
          }
        }
      }

      rippleSim.step(rend, camera.position, windState.rainIntensity, dtSec, frozen);
      lakeWater.updateSimulationUniforms(elapsedSec, prevTime, windState);
      if (!frozen) syncWaterOpticsToMaterials(elapsedSec);
      forest.update(camera, windState, elapsedSec, frozen);
      // Eyes adapt to the dimmer light between the trees
      const shade = forest.shadeAround(camera.position.x, camera.position.z);
      shadeAdaptation = frozen ? shade : damp(shadeAdaptation, shade, 0.9, dtSec);
      rend.toneMappingExposure = atmosphere.getState().exposure * (1 + SHADE_ADAPTATION * shadeAdaptation);
      atmosphere.nightDomeMesh.position.copy(camera.position);
    },
    dispose() {
      scene.remove(sunLight.target);
      scene.remove(sunLight);
      shadowNode.dispose();
      sunLight.dispose();
      collider.dispose();
      disposables.dispose();
    },
  };
}
