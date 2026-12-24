import * as THREE from 'three/webgpu';
import {
  Fn,
  color,
  float,
  mix,
  normalWorld,
  positionGeometry,
  positionLocal,
  positionPrevious,
  positionWorld,
  cameraPosition,
  normalize,
  pow,
  clamp,
  screenUV,
  sin,
  texture,
  uniform,
  vec3,
} from 'three/tsl';
import type { GraphicsModeConfig } from '../config/types.ts';
import { MAIN_LAYER, REFLECTION_LAYER, WORLD_CONSTANTS } from '../config/types.ts';
import { DisposableRegistry } from '../core/lifecycle.ts';
import { createPrng } from '../core/math.ts';
import { CachedCSMShadowNode } from '../render/shadows.ts';
import { sampleTestTerrainHeight } from '../world/test-terrain.ts';

export interface SyntheticStressSceneHandle {
  readonly scene: THREE.Scene;
  readonly shadowNode: CachedCSMShadowNode;
  readonly reflectionClipGroup: THREE.ClippingGroup;
  readonly label: string;
  readonly designedTargets: {
    readonly mainTriangles: number;
    readonly shadowTriangles: number;
    readonly reflectionTriangles: number;
    readonly totalDrawCalls: number;
  };
  update(elapsedSec: number, frozen: boolean): void;
  dispose(): void;
}

/**
 * Generates a crisp procedural alpha-cutout leaf cluster texture (DataTexture)
 * to simulate realistic alpha-tested foliage overdraw on Adreno 830 in Phase 1.
 */
function createSyntheticLeafClusterTexture(): THREE.DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  const leaves: readonly [number, number, number, number, number][] = [
    [0.5, 0.5, 0.24, 0.14, 0.2],
    [0.34, 0.42, 0.2, 0.11, -0.55],
    [0.67, 0.44, 0.2, 0.11, 0.62],
    [0.44, 0.68, 0.19, 0.11, -0.25],
    [0.62, 0.66, 0.18, 0.1, 0.4],
    [0.5, 0.28, 0.17, 0.1, 0.05],
    [0.27, 0.6, 0.15, 0.09, -0.8],
    [0.74, 0.58, 0.15, 0.09, 0.85],
  ];

  for (let y = 0; y < size; y += 1) {
    const ny = y / (size - 1);
    for (let x = 0; x < size; x += 1) {
      const nx = x / (size - 1);
      let inside = false;
      let shade = 0.0;
      for (const [cx, cy, rx, ry, ang] of leaves) {
        const dx = nx - cx;
        const dy = ny - cy;
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        const lx = (dx * c - dy * s) / rx;
        const ly = (dx * s + dy * c) / ry;
        const r2 = lx * lx + ly * ly;
        if (r2 <= 1.0) {
          inside = true;
          shade = Math.max(shade, 1.0 - r2 * 0.45);
        }
      }
      const idx = (y * size + x) * 4;
      if (inside) {
        data[idx] = Math.round(54 + shade * 42);
        data[idx + 1] = Math.round(78 + shade * 52);
        data[idx + 2] = Math.round(50 + shade * 30);
        data[idx + 3] = 255;
      } else {
        data[idx] = 48;
        data[idx + 1] = 70;
        data[idx + 2] = 44;
        data[idx + 3] = 0;
      }
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Creates a trimmed 3-crossed-plane foliage cluster mesh (24 triangles per cluster)
 * to benchmark realistic multi-layer alpha-tested foliage overdraw and wind motion vectors.
 */
function createLeafClusterGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const planes = [
    { rotY: 0, tiltX: 0.18, yOff: 0 },
    { rotY: (Math.PI * 2) / 3, tiltX: -0.15, yOff: 0.14 },
    { rotY: (Math.PI * 4) / 3, tiltX: 0.12, yOff: -0.12 },
  ];

  const seg = 2;
  let vBase = 0;
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const q = new THREE.Quaternion();

  for (const p of planes) {
    q.setFromEuler(new THREE.Euler(p.tiltX, p.rotY, 0, 'YXZ'));
    for (let iy = 0; iy <= seg; iy += 1) {
      const ty = iy / seg;
      for (let ix = 0; ix <= seg; ix += 1) {
        const tx = ix / seg;
        v.set((tx - 0.5) * 1.9, (ty - 0.5) * 1.7 + p.yOff, 0).applyQuaternion(q);
        n.set(0, 0.35, 0.93).normalize().applyQuaternion(q);
        positions.push(v.x, v.y, v.z);
        normals.push(n.x, n.y, n.z);
        uvs.push(tx, ty);
      }
    }
    for (let iy = 0; iy < seg; iy += 1) {
      for (let ix = 0; ix < seg; ix += 1) {
        const a = vBase + iy * (seg + 1) + ix;
        const b = a + 1;
        const c = a + (seg + 1);
        const d = c + 1;
        indices.push(a, b, d, a, d, c);
      }
    }
    vBase += (seg + 1) * (seg + 1);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Phase 1 Correction #4: Labelled Synthetic Stress Scene.
 * Approximates final Section 9 budgets per mode (Performance vs Quality):
 * - Main triangles (~1.14M Perf / ~2.38M Qual)
 * - Total draw calls (~238 Perf / ~382 Qual) across terrain chunks, structures, trunks, layered foliage
 * - Layered alpha-tested swaying foliage (writing both positionLocal and positionPrevious for TAAU)
 * - Active CSM shadow cascades (3 Perf / 4 Qual, casting opaque geometry)
 * - Active planar lake reflection (REFLECTION_LAYER + ClippingGroup, zero main-pass Discard)
 */
export function createSyntheticStressScene(
  config: GraphicsModeConfig,
  reflectionTexture: THREE.Texture | null,
  seed = 42,
): SyntheticStressSceneHandle {
  const disposables = new DisposableRegistry();
  const prng = createPrng(seed);
  const isQuality = config.id === 'quality';

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x90a8b4);
  scene.fog = new THREE.FogExp2(0x90a8b4, 0.0013);

  const reflectionClipGroup = new THREE.ClippingGroup();
  reflectionClipGroup.enabled = false;
  reflectionClipGroup.clipShadows = false;
  scene.add(reflectionClipGroup);

  const hemi = new THREE.HemisphereLight(0xc2d4df, 0x454f42, 1.1);
  hemi.layers.enable(REFLECTION_LAYER);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xf4f0e6, 2.5);
  sun.position.set(165, 115, -80);
  sun.castShadow = true;
  sun.shadow.mapSize.set(config.csmMapSizes[0] ?? 1024, config.csmMapSizes[0] ?? 1024);
  sun.layers.enable(REFLECTION_LAYER);
  scene.add(sun);
  scene.add(sun.target);

  const shadowNode = new CachedCSMShadowNode(sun, config);
  sun.shadow.shadowNode = shadowNode;

  // 1. Chunked terrain grid (16 chunks Perf / 25 chunks Qual)
  const chunkGrid = isQuality ? 5 : 4;
  const chunkSize = 520 / chunkGrid;
  const chunkSegs = isQuality ? 50 : 40;
  const terrainMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({ color: 0x52614d, roughness: 0.92, metalness: 0.0 }),
  );

  for (let gz = 0; gz < chunkGrid; gz += 1) {
    for (let gx = 0; gx < chunkGrid; gx += 1) {
      const cx = -260 + (gx + 0.5) * chunkSize;
      const cz = -260 + (gz + 0.5) * chunkSize;
      const geom = disposables.track(
        new THREE.PlaneGeometry(chunkSize, chunkSize, chunkSegs, chunkSegs),
      );
      geom.rotateX(-Math.PI / 2);
      const pos = geom.getAttribute('position');
      for (let i = 0; i < pos.count; i += 1) {
        const wx = pos.getX(i) + cx;
        const wz = pos.getZ(i) + cz;
        pos.setY(i, sampleTestTerrainHeight(wx, wz));
      }
      geom.computeVertexNormals();
      const mesh = new THREE.Mesh(geom, terrainMat);
      mesh.position.set(cx, 0, cz);
      mesh.receiveShadow = true;
      // Only high-relief ridge/shore chunks cast shadows (mirrors final CSM shadow policy)
      mesh.castShadow = (gx + gz) % 4 === 0;
      const chunkIdx = gz * chunkGrid + gx;
      if (chunkIdx < (isQuality ? 18 : 12)) {
        mesh.layers.enable(REFLECTION_LAYER);
        reflectionClipGroup.add(mesh);
      } else {
        scene.add(mesh);
      }
    }
  }

  // 2. Hero lake surface sampling PlanarReflectionPass (multi-band concentric mesh)
  const waterGeom = disposables.track(
    new THREE.RingGeometry(0.1, 155, isQuality ? 128 : 96, isQuality ? 48 : 32),
  );
  waterGeom.rotateX(-Math.PI / 2);
  const waterMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({ roughness: 0.07, metalness: 0.02, color: 0x1c343c }),
  );
  if (reflectionTexture) {
    const viewDir = normalize(cameraPosition.sub(positionWorld));
    const ndotv = clamp(viewDir.dot(normalWorld), float(0.0), float(1.0));
    const fresnel = float(0.05).add(float(0.92).mul(pow(ndotv.oneMinus(), float(4.0))));
    waterMat.colorNode = mix(
      color(0x193138),
      texture(reflectionTexture, screenUV.flipY()).rgb,
      fresnel,
    );
  }
  const waterMesh = new THREE.Mesh(waterGeom, waterMat);
  waterMesh.position.y = WORLD_CONSTANTS.waterLevelY;
  waterMesh.layers.set(MAIN_LAYER);
  waterMesh.receiveShadow = true;
  scene.add(waterMesh);

  // 3. Architectural shell & interior stress proxy batches on south shore (X -43..+3, Z 68..84)
  const archMatCount = isQuality ? 48 : 28;
  const archBaseGeom = disposables.track(
    new THREE.BoxGeometry(
      2.4,
      3.6,
      2.4,
      isQuality ? 10 : 8,
      isQuality ? 10 : 8,
      isQuality ? 10 : 8,
    ),
  );
  const timberMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({ color: 0x9b866d, roughness: 0.72, metalness: 0.02 }),
  );
  const ceramicMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({ color: 0xc9c6be, roughness: 0.48, metalness: 0.02 }),
  );
  const dummy = new THREE.Object3D();

  for (let b = 0; b < archMatCount; b += 1) {
    const instCount = isQuality ? 7 : 5;
    const mat = b % 2 === 0 ? timberMat : ceramicMat;
    const im = disposables.track(new THREE.InstancedMesh(archBaseGeom, mat, instCount));
    for (let i = 0; i < instCount; i += 1) {
      const rx = -43 + ((b * 3.1 + i * 5.7) % 46);
      const rz = 66 + ((b * 1.9 + i * 2.3) % 18);
      const ry = 2.4 + (i % 3) * 1.4;
      dummy.position.set(rx, ry, rz);
      dummy.rotation.set(0, (i * 0.3) % Math.PI, 0);
      dummy.scale.set(0.7 + (i % 3) * 0.35, 0.8 + (b % 3) * 0.3, 0.7 + (i % 2) * 0.4);
      dummy.updateMatrix();
      im.setMatrixAt(i, dummy.matrix);
    }
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
    im.castShadow = b < (isQuality ? 8 : 6);
    im.receiveShadow = true;
    if (b < (isQuality ? 10 : 6)) {
      im.layers.enable(REFLECTION_LAYER);
      reflectionClipGroup.add(im);
    } else {
      scene.add(im);
    }
  }

  // 4. Opaque Tree Trunks (instanced batches across shoreline ring; cast shadows & reflect)
  const trunkGeom = disposables.track(
    new THREE.CylinderGeometry(0.18, 0.42, 13.5, isQuality ? 12 : 9, isQuality ? 8 : 6),
  );
  trunkGeom.translate(0, 6.75, 0);
  const trunkMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({ color: 0x4f4338, roughness: 0.9, metalness: 0.0 }),
  );

  const trunkBatchCount = isQuality ? 42 : 28;
  const trunksPerBatch = 42;
  const treeAnchors: [number, number, number, number][] = [];

  for (let b = 0; b < trunkBatchCount; b += 1) {
    const im = disposables.track(new THREE.InstancedMesh(trunkGeom, trunkMat, trunksPerBatch));
    for (let i = 0; i < trunksPerBatch; i += 1) {
      const ang = prng() * Math.PI * 2;
      const dist = 1.06 + prng() * 0.95;
      const x = Math.cos(ang) * 124 * dist;
      const z = Math.sin(ang) * 80 * dist;
      if (x > -48 && x < 8 && z > 62 && z < 90) {
        dummy.position.set(x + 70, sampleTestTerrainHeight(x + 70, z), z);
      } else {
        dummy.position.set(x, sampleTestTerrainHeight(x, z), z);
      }
      const s = 0.75 + prng() * 0.65;
      dummy.rotation.set((prng() - 0.5) * 0.08, prng() * Math.PI * 2, (prng() - 0.5) * 0.08);
      dummy.scale.set(s, s * (0.85 + prng() * 0.35), s);
      dummy.updateMatrix();
      im.setMatrixAt(i, dummy.matrix);
      if (treeAnchors.length < config.stressTargets.foliageClusterCount) {
        treeAnchors.push([dummy.position.x, dummy.position.y + 6.5 * s, dummy.position.z, s]);
      }
    }
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
    im.castShadow = b < (isQuality ? 6 : 7);
    im.receiveShadow = true;
    if (b < (isQuality ? 10 : 8)) {
      im.layers.enable(REFLECTION_LAYER);
      reflectionClipGroup.add(im);
    } else {
      scene.add(im);
    }
  }

  // 5. Layered Alpha-Tested Swaying Foliage Clusters with Wind Motion Vectors (positionLocal + positionPrevious)
  const leafTex = disposables.track(createSyntheticLeafClusterTexture());
  const clusterGeom = disposables.track(createLeafClusterGeometry());

  const uWindTime = uniform(0);
  const uPrevWindTime = uniform(0);

  const foliageMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({
      map: leafTex,
      alphaTest: 0.45,
      side: THREE.DoubleSide,
      roughness: 0.78,
      metalness: 0.0,
    }),
  );

  // TSL wind sway: evaluates at BOTH uWindTime and uPrevWindTime so TAAU velocity MRT is exact
  const windOffsetAt = (tNode: typeof uWindTime): ReturnType<typeof vec3> => {
    const phase = positionGeometry.x.mul(1.7).add(positionGeometry.y.mul(1.3)).add(tNode.mul(2.1));
    const sway = sin(phase).mul(0.085);
    return vec3(sway, float(0), sway.mul(0.65));
  };

  foliageMat.positionNode = Fn(() => {
    positionPrevious.assign(positionGeometry.add(windOffsetAt(uPrevWindTime)));
    return positionLocal.add(windOffsetAt(uWindTime));
  })();

  const foliageBatchCount = isQuality ? 58 : 38;
  const layers = config.stressTargets.foliageLayers;
  const clustersPerBatch = isQuality ? 780 : 660;

  for (let b = 0; b < foliageBatchCount; b += 1) {
    const im = disposables.track(new THREE.InstancedMesh(clusterGeom, foliageMat, clustersPerBatch));
    const tint = new THREE.Color();
    for (let i = 0; i < clustersPerBatch; i += 1) {
      const anchor = treeAnchors[(b * clustersPerBatch + i) % Math.max(1, treeAnchors.length)];
      const layerIdx = i % layers;
      const ax = anchor ? anchor[0] : (prng() - 0.5) * 240;
      const ay = anchor ? anchor[1] : 5.0;
      const az = anchor ? anchor[2] : (prng() - 0.5) * 160;
      const as = anchor ? anchor[3] : 1.0;

      const spread = (1.6 + layerIdx * 0.55) * as;
      dummy.position.set(
        ax + (prng() - 0.5) * spread * 2,
        ay + (layerIdx - layers * 0.35) * 1.15 * as + (prng() - 0.5) * 0.8,
        az + (prng() - 0.5) * spread * 2,
      );
      dummy.rotation.set((prng() - 0.5) * 0.6, prng() * Math.PI * 2, (prng() - 0.5) * 0.6);
      const s = (0.85 + prng() * 0.65) * as;
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      im.setMatrixAt(i, dummy.matrix);
      tint.setHSL(0.28 + (prng() - 0.5) * 0.06, 0.24 + prng() * 0.1, 0.24 + prng() * 0.12);
      im.setColorAt(i, tint);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    im.castShadow = false;
    im.receiveShadow = true;
    if (b < 3) {
      im.layers.enable(REFLECTION_LAYER);
      reflectionClipGroup.add(im);
    } else {
      im.layers.set(MAIN_LAYER);
      scene.add(im);
    }
  }

  // 6. Foreground geometric stress ring (stones/ground clutter)
  const rockGeom = disposables.track(new THREE.IcosahedronGeometry(0.55, isQuality ? 3 : 2));
  const rockMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({ color: 0x676b68, roughness: 0.88, metalness: 0.0 }),
  );
  const rockBatches = isQuality ? 44 : 24;
  const rocksPerBatch = isQuality ? 6 : 28;
  for (let b = 0; b < rockBatches; b += 1) {
    const im = disposables.track(new THREE.InstancedMesh(rockGeom, rockMat, rocksPerBatch));
    for (let i = 0; i < rocksPerBatch; i += 1) {
      const ang = prng() * Math.PI * 2;
      const rDist = 0.96 + prng() * 0.45;
      const x = Math.cos(ang) * 124 * rDist;
      const z = Math.sin(ang) * 78 * rDist;
      const y = sampleTestTerrainHeight(x, z);
      dummy.position.set(x, y + 0.15, z);
      dummy.rotation.set(prng() * 3, prng() * 3, prng() * 3);
      dummy.scale.set(0.6 + prng() * 1.4, 0.4 + prng() * 0.7, 0.6 + prng() * 1.4);
      dummy.updateMatrix();
      im.setMatrixAt(i, dummy.matrix);
    }
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
    im.castShadow = false;
    im.receiveShadow = true;
    im.layers.set(MAIN_LAYER);
    scene.add(im);
  }

  let lastWindSec = 0;

  return {
    scene,
    shadowNode,
    reflectionClipGroup,
    label: `SYNTHETIC STRESS SCENE (${config.id.toUpperCase()} BUDGET PROXY)`,
    designedTargets: {
      mainTriangles: config.stressTargets.mainTriangles,
      shadowTriangles: config.stressTargets.shadowTriangles,
      reflectionTriangles: config.stressTargets.reflectionTriangles,
      totalDrawCalls: config.stressTargets.totalDrawCalls,
    },
    update(elapsedSec: number, frozen: boolean) {
      if (frozen) {
        uPrevWindTime.value = lastWindSec;
        uWindTime.value = lastWindSec;
        return;
      }
      uPrevWindTime.value = lastWindSec;
      uWindTime.value = elapsedSec;
      lastWindSec = elapsedSec;
    },
    dispose() {
      scene.remove(sun.target);
      scene.remove(sun);
      shadowNode.dispose();
      sun.dispose();
      disposables.dispose();
    },
  };
}
