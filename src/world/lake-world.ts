import * as THREE from 'three/webgpu';
import type { GraphicsModeConfig } from '../config/types.ts';
import { REFLECTION_LAYER } from '../config/types.ts';
import { DisposableRegistry } from '../core/lifecycle.ts';
import type { WeatherId } from '../debug/camera-views.ts';
import { buildStaticColliderBvh, CapsuleCollider } from '../player/collision.ts';
import { CachedCSMShadowNode } from '../render/shadows.ts';
import { AtmosphereSystem } from '../sky-weather/sky.ts';
import type { AtmosphereLightingState } from '../sky-weather/solar.ts';
import { createPhase2LakeSurface } from '../water/phase2-lake-surface.ts';
import { buildWestShoreBoardwalk } from './boardwalk.ts';
import { createFarRidgesAndTowers } from './far-ridges.ts';
import {
  TERRAIN_HALF_SPAN,
  TERRAIN_WORLD_SPAN,
  TerrainHeightfield,
} from './terrain-height.ts';
import { createTerrainMaterial } from './terrain-material.ts';

export interface LakeWorldHandle {
  readonly scene: THREE.Scene;
  readonly collider: CapsuleCollider;
  readonly heightfield: TerrainHeightfield;
  readonly atmosphere: AtmosphereSystem;
  readonly shadowNode: CachedCSMShadowNode;
  readonly reflectionClipGroup: THREE.ClippingGroup;
  readonly sunLight: THREE.DirectionalLight;
  setTimeAndWeather(
    timeHours: number,
    weather: WeatherId,
    camera: THREE.Camera,
    renderer: THREE.WebGPURenderer,
    forceBakeEnv?: boolean,
  ): AtmosphereLightingState;
  rebuildForMode(config: GraphicsModeConfig, renderer: THREE.WebGPURenderer): void;
  update(
    elapsedSec: number,
    frozen: boolean,
    camera: THREE.Camera,
    renderer: THREE.WebGPURenderer,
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
  baseUrl: string,
  initialTimeHours: number,
  initialWeather: WeatherId,
): Promise<LakeWorldHandle> {
  const disposables = new DisposableRegistry();
  const scene = new THREE.Scene();

  const [heightfield, terrainMatBundle] = await Promise.all([
    TerrainHeightfield.load(`${baseUrl}assets/terrain/heightfield.bin`),
    createTerrainMaterial(renderer, baseUrl),
  ]);
  disposables.track(terrainMatBundle);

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
    const csm = new CachedCSMShadowNode(light, cfg);
    light.shadow.shadowNode = csm;
    return { light, csm };
  };

  let activeModeId = initialConfig.id;
  let { light: sunLight, csm: shadowNode } = createKeyLightWithCsm(initialConfig);

  // Build frustum-culled 6x6 eroded terrain chunks once (shared cleanly across Perf & Quality modes
  // so mode switches swap CSM/DRS/reflection buffers in milliseconds with zero geometry churn).
  const terrainGroup = new THREE.Group();
  terrainGroup.name = 'Lake2100 / TerrainChunks';
  const chunksPerSide = 6;
  const segsPerChunk = 64;
  const chunkSpan = TERRAIN_WORLD_SPAN / chunksPerSide;

  for (let cz = 0; cz < chunksPerSide; cz += 1) {
    for (let cx = 0; cx < chunksPerSide; cx += 1) {
      const x0 = -TERRAIN_HALF_SPAN + cx * chunkSpan;
      const z0 = -TERRAIN_HALF_SPAN + cz * chunkSpan;
      const { geometry, maxY } = buildTerrainChunkGeometry(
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
      chunkMesh.castShadow = maxY > 0.5;
      chunkMesh.layers.enable(REFLECTION_LAYER);
      terrainGroup.add(chunkMesh);
    }
  }
  reflectionClipGroup.add(terrainGroup);

  // Seamless 400 m -> 4 km alpine ridge amphitheater + 3 slender northern towers (~1.6 km)
  const farRidges = disposables.track(createFarRidgesAndTowers(heightfield, true));
  reflectionClipGroup.add(farRidges.group);

  // Calm Phase 2 lake water surface (MAIN_LAYER only, sampling HDR planar reflection)
  const lakeWater = createPhase2LakeSurface(heightfield, reflectionTexture, disposables);
  scene.add(lakeWater.mesh);

  // BVH walkable collider from exact heightfield ([-260, +260] m) + weathered timber west boardwalk
  const colliderGeoms: THREE.BufferGeometry[] = [];
  const walkableBuild = buildTerrainChunkGeometry(heightfield, -260, -260, 520, 160);
  disposables.track(walkableBuild.geometry);
  colliderGeoms.push(walkableBuild.geometry);

  const boardwalk = buildWestShoreBoardwalk(heightfield, disposables, colliderGeoms);
  reflectionClipGroup.add(boardwalk);

  const { geometry: colliderGeom, bvh } = buildStaticColliderBvh(colliderGeoms);
  const collider = new CapsuleCollider(bvh, colliderGeom);

  return {
    scene,
    collider,
    heightfield,
    atmosphere,
    get shadowNode() {
      return shadowNode;
    },
    reflectionClipGroup,
    get sunLight() {
      return sunLight;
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
      lakeWater.applyAtmosphere(st);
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

      const st = atmosphere.getState();
      sunLight.position.set(st.keyDirection.x * 220, st.keyDirection.y * 220, st.keyDirection.z * 220);
      sunLight.color.setRGB(st.keyColor.r, st.keyColor.g, st.keyColor.b);
      sunLight.intensity = st.keyIntensity;
      rend.toneMappingExposure = st.exposure;
    },
    update(
      elapsedSec: number,
      frozen: boolean,
      camera: THREE.Camera,
      _rend: THREE.WebGPURenderer,
    ) {
      if (!frozen) {
        lakeWater.setTimeSec(elapsedSec);
      }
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
