import * as THREE from 'three/webgpu';
import { color, mix, screenUV, texture, float, normalWorld, positionWorld, cameraPosition, normalize, pow, clamp } from 'three/tsl';
import type { GraphicsModeConfig } from '../config/types.ts';
import { MAIN_LAYER, REFLECTION_LAYER, WORLD_CONSTANTS } from '../config/types.ts';
import { DisposableRegistry } from '../core/lifecycle.ts';
import { CachedCSMShadowNode } from '../render/shadows.ts';
import { buildStaticColliderBvh, CapsuleCollider } from '../player/collision.ts';

/**
 * Deterministic Phase 1 test terrain heightfield matching Section 3 layout:
 * - Lake basin centered on (0, 0), ~240 m E-W x 150 m N-S, max depth ~9 m
 * - Walkable perimeter shoreline (~230 m radius) rising into surrounding alpine hills
 * - Flat south-shore terrace for the future Main Building pad (X -43..+3, Z 68..84)
 * - West shore boardwalk terrace around (-118, 30)
 */
export function sampleTestTerrainHeight(x: number, z: number): number {
  // Irregular natural lake distance (elliptical ~120 m semi-major E-W, ~75 m semi-minor N-S)
  const angle = Math.atan2(z, x);
  const cove =
    1 +
    0.11 * Math.sin(angle * 3 + 0.6) +
    0.07 * Math.cos(angle * 5 - 0.9) +
    0.04 * Math.sin(angle * 2 + 1.4);
  const lakeNorm = Math.hypot(x / (120 * cove), z / (75 * cove));

  let y: number;
  if (lakeNorm < 1.0) {
    // Lake bed down to -9 m
    const depthFactor = 1 - lakeNorm * lakeNorm;
    y = -9.0 * Math.pow(depthFactor, 1.35);
  } else {
    // Gentle shoreline rising to surrounding hills (~55 m within 400 m)
    const shoreDist = (lakeNorm - 1.0) * 110;
    const undulation =
      Math.sin(x * 0.022) * Math.cos(z * 0.024) * 2.2 +
      Math.sin((x + z) * 0.011) * 1.6;
    const hillRise = Math.pow(Math.max(0, shoreDist - 12) / 260, 1.65) * 58;
    y = Math.min(2.4, shoreDist * 0.14) + hillRise + undulation * Math.min(1, shoreDist / 30);
  }

  // Flatten west-shore start terrace near (-118, 30)
  const startDist = Math.hypot(x + 118, z - 30);
  if (startDist < 22) {
    const t = Math.max(0, 1 - startDist / 22);
    const smooth = t * t * (3 - 2 * t);
    y = y * (1 - smooth) + 1.6 * smooth;
  }

  // Flatten south-shore building terrace (X -43..+3, Z 68..84)
  const bdx = Math.max(-46 - x, 0, x - 6);
  const bdz = Math.max(66 - z, 0, z - 88);
  const bDist = Math.hypot(bdx, bdz);
  if (bDist < 16) {
    const t = Math.max(0, 1 - bDist / 16);
    const smooth = t * t * (3 - 2 * t);
    y = y * (1 - smooth) + 2.1 * smooth;
  }

  return y;
}

export interface Phase1WorldHandle {
  readonly scene: THREE.Scene;
  readonly collider: CapsuleCollider;
  readonly shadowNode: CachedCSMShadowNode;
  readonly reflectionClipGroup: THREE.ClippingGroup;
  readonly sunLight: THREE.DirectionalLight;
  rebuildShadows(config: GraphicsModeConfig): void;
  update(elapsedSec: number): void;
  dispose(): void;
}

function createBoxColliderGeometry(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  rotY = 0,
  rotX = 0,
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rotX, rotY, 0, 'YXZ'));
  m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(1, 1, 1));
  g.applyMatrix4(m);
  return g;
}

/**
 * Clean Phase 1 test terrain scene:
 * - Natural basin + hills + calm reflective lake surface sampling PlanarReflectionPass
 * - West-shore boardwalk, south-shore pad markers, test stairs (0.20 m & 0.32 m), 25 deg walkable ramp,
 *   50 deg non-walkable slope, and solid stone test wall to verify all Section 8 collision rules on Pad 3.
 * - Zero Discard() branches on any main-pass material (Adreno Early-Z preserved).
 */
export function createPhase1TestWorld(
  initialConfig: GraphicsModeConfig,
  reflectionTexture: THREE.Texture | null,
): Phase1WorldHandle {
  const disposables = new DisposableRegistry();
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x95adb8);
  scene.fog = new THREE.FogExp2(0x95adb8, 0.0014);

  // Disabled during main pass (zero clipping code); enabled only during planar reflection pass
  const reflectionClipGroup = new THREE.ClippingGroup();
  reflectionClipGroup.enabled = false;
  reflectionClipGroup.clipShadows = false;
  scene.add(reflectionClipGroup);

  // Alpine early-morning lighting (neutral cool sky, soft low sun — zero heavy orange cast)
  const hemiLight = new THREE.HemisphereLight(0xbcd0dc, 0x4b5548, 1.05);
  hemiLight.layers.enable(REFLECTION_LAYER);
  scene.add(hemiLight);

  const createSunWithCsm = (
    cfg: GraphicsModeConfig,
  ): { light: THREE.DirectionalLight; csm: CachedCSMShadowNode } => {
    const light = new THREE.DirectionalLight(0xf3f1ea, 2.4);
    light.position.set(160, 110, -85);
    light.castShadow = true;
    light.shadow.mapSize.set(cfg.csmMapSizes[0] ?? 1024, cfg.csmMapSizes[0] ?? 1024);
    light.layers.enable(REFLECTION_LAYER);
    scene.add(light);
    scene.add(light.target);
    const csm = new CachedCSMShadowNode(light, cfg);
    light.shadow.shadowNode = csm;
    return { light, csm };
  };

  let activeShadowModeId = initialConfig.id;
  let { light: sunLight, csm: shadowNode } = createSunWithCsm(initialConfig);

  // 1. Walkable terrain mesh (560 m x 560 m, 140 x 140 grid -> 39,200 tris)
  const terrainSize = 560;
  const terrainSegs = 140;
  const terrainGeom = disposables.track(
    new THREE.PlaneGeometry(terrainSize, terrainSize, terrainSegs, terrainSegs),
  );
  terrainGeom.rotateX(-Math.PI / 2);

  const posAttr = terrainGeom.getAttribute('position');
  const colors = new Float32Array(posAttr.count * 3);
  const colorTmp = new THREE.Color();

  for (let i = 0; i < posAttr.count; i += 1) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    const y = sampleTestTerrainHeight(x, z);
    posAttr.setY(i, y);

    // Subtle elevation-based natural matte palette (mud/gravel shore -> moss/forest -> alpine rock)
    if (y < -0.3) {
      colorTmp.setRGB(0.22, 0.25, 0.24);
    } else if (y < 0.7) {
      colorTmp.setRGB(0.39, 0.37, 0.33);
    } else if (y < 14) {
      colorTmp.setRGB(0.28, 0.34, 0.26);
    } else {
      colorTmp.setRGB(0.36, 0.38, 0.37);
    }
    colors[i * 3] = colorTmp.r;
    colors[i * 3 + 1] = colorTmp.g;
    colors[i * 3 + 2] = colorTmp.b;
  }
  terrainGeom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  terrainGeom.computeVertexNormals();

  const terrainMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.0,
    }),
  );
  const terrainMesh = new THREE.Mesh(terrainGeom, terrainMat);
  terrainMesh.receiveShadow = true;
  terrainMesh.castShadow = true;
  terrainMesh.layers.enable(REFLECTION_LAYER);
  reflectionClipGroup.add(terrainMesh);

  // 2. Calm Phase 1 lake surface at Y = 0 sampling PlanarReflectionPass (main layer only)
  const waterGeom = disposables.track(new THREE.CircleGeometry(155, 64));
  waterGeom.rotateX(-Math.PI / 2);
  const waterMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({
      roughness: 0.08,
      metalness: 0.02,
      color: 0x1e353d,
    }),
  );

  if (reflectionTexture) {
    const viewDir = normalize(cameraPosition.sub(positionWorld));
    const ndotv = clamp(viewDir.dot(normalWorld), float(0.0), float(1.0));
    const fresnel = float(0.04).add(float(0.92).mul(pow(ndotv.oneMinus(), float(4.2))));
    const reflUv = screenUV.flipY();
    const reflColor = texture(reflectionTexture, reflUv).rgb;
    const waterBase = color(0x1b333a);
    waterMat.colorNode = mix(waterBase, reflColor, fresnel);
  }

  const waterMesh = new THREE.Mesh(waterGeom, waterMat);
  waterMesh.position.y = WORLD_CONSTANTS.waterLevelY;
  waterMesh.layers.set(MAIN_LAYER);
  waterMesh.receiveShadow = true;
  scene.add(waterMesh);

  // 3. Collision & walking test features near west start (-118, 30) + south-shore building footprint reference
  const timberMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({ color: 0x8e7c66, roughness: 0.78, metalness: 0.0 }),
  );
  const stoneMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({ color: 0x7c8180, roughness: 0.88, metalness: 0.0 }),
  );
  const ceramicMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({ color: 0xc8c4ba, roughness: 0.55, metalness: 0.0 }),
  );

  const colliderGeoms: THREE.BufferGeometry[] = [terrainGeom];

  const addStaticStructure = (
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    mat: THREE.Material,
    rotY = 0,
    rotX = 0,
    inReflection = true,
  ): void => {
    const geom = disposables.track(createBoxColliderGeometry(w, h, d, x, y, z, rotY, rotX));
    colliderGeoms.push(geom);
    const mesh = new THREE.Mesh(geom, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (inReflection) {
      mesh.layers.enable(REFLECTION_LAYER);
      reflectionClipGroup.add(mesh);
    } else {
      scene.add(mesh);
    }
  };

  // West boardwalk platform at start point (-118, 30)
  addStaticStructure(14, 0.35, 3.6, -114, 1.75, 30, timberMat);
  // Test stairs (0.20 m risers, 4 steps) leading off the boardwalk toward the east
  for (let s = 0; s < 4; s += 1) {
    addStaticStructure(0.55, 0.2, 3.2, -106.7 + s * 0.55, 1.65 - s * 0.2, 30, stoneMat);
  }
  // Test 0.32 m tall step block (within 0.35 m climb limit)
  addStaticStructure(2.4, 0.32, 2.4, -115, 2.08, 34.5, stoneMat);
  // Test 25 deg walkable ramp
  addStaticStructure(5.0, 0.25, 2.4, -112, 2.35, 24.5, timberMat, 0, -0.42);
  // Test solid wall (must block & slide smoothly without getting stuck)
  addStaticStructure(0.5, 2.8, 5.5, -123, 3.0, 30, ceramicMat);

  // South-shore architectural site marker (X -43..+3, Z 68..84, projecting north over water)
  addStaticStructure(46, 0.6, 16, -20, 2.3, 76, stoneMat);
  addStaticStructure(46, 0.45, 18, -20, 6.2, 74, ceramicMat);
  // Structural rib silhouettes along the south shore marker for visual scale across the lake
  for (let rx = -41; rx <= 1; rx += 6) {
    addStaticStructure(0.45, 3.8, 0.45, rx, 4.2, 68.5, timberMat);
  }

  // Three distant slender northern ridge silhouettes (~1.6 km north, scale reference)
  const farMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({ color: 0x62707a, roughness: 0.7, metalness: 0.1 }),
  );
  for (const [tx, tz, th] of [
    [-120, -1520, 145],
    [15, -1610, 175],
    [165, -1560, 130],
  ] as const) {
    const g = disposables.track(new THREE.CylinderGeometry(3.2, 5.5, th, 8));
    const m = new THREE.Mesh(g, farMat);
    m.position.set(tx, 62 + th * 0.5, tz);
    m.layers.enable(REFLECTION_LAYER);
    reflectionClipGroup.add(m);
  }

  const { geometry: colliderGeom, bvh } = buildStaticColliderBvh(colliderGeoms);
  const collider = new CapsuleCollider(bvh, colliderGeom);

  return {
    scene,
    collider,
    get shadowNode() {
      return shadowNode;
    },
    reflectionClipGroup,
    get sunLight() {
      return sunLight;
    },
    rebuildShadows(config: GraphicsModeConfig) {
      if (activeShadowModeId === config.id) return;
      activeShadowModeId = config.id;
      scene.remove(sunLight.target);
      scene.remove(sunLight);
      shadowNode.dispose();
      sunLight.dispose();
      const next = createSunWithCsm(config);
      sunLight = next.light;
      shadowNode = next.csm;
    },
    update(_elapsedSec: number) {
      // Static Phase 1 test terrain; wind/sky animation begins in Phase 2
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
