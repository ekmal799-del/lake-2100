import * as THREE from 'three/webgpu';
import {
  Fn,
  clamp,
  cos,
  float,
  mix,
  normalWorld,
  normalize,
  positionWorld,
  sin,
  smoothstep,
  transformNormalToView,
  uniform,
  vec3,
} from 'three/tsl';
import { REFLECTION_LAYER } from '../config/types.ts';
import { DisposableRegistry } from '../core/lifecycle.ts';
import { TERRAIN_HALF_SPAN, type TerrainHeightfield } from './terrain-height.ts';

export interface FarRidgesHandle {
  readonly group: THREE.Group;
  updateNightBeacons(starVisibility: number): void;
  dispose(): void;
}

function hash2(ix: number, iz: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + 1442695041;
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function vnoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function ridgedAlpine(x: number, z: number, octaves = 6, power = 2.4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  let weight = 1.0;
  let px = x;
  let pz = z;
  for (let i = 0; i < octaves; i += 1) {
    const raw = 1 - Math.abs(vnoise(px * freq, pz * freq) * 2 - 1);
    const n = Math.pow(raw, power) * weight;
    weight = Math.min(1.0, Math.max(0.28, n * 1.9));
    sum += amp * n;
    norm += amp;
    const nx = px * 0.8 - pz * 0.6;
    const nz = px * 0.6 + pz * 0.8;
    px = nx + 19.7;
    pz = nz - 11.3;
    freq *= 2.1;
    amp *= 0.5;
  }
  return sum / norm;
}

/**
 * Evaluates seamless layered alpine mountain ridges from the 420 m edge of the hero
 * heightfield all the way out to 4,000 m in every direction (360° horizon closure, Section 3).
 */
export function sampleFarRidgeHeight(
  wx: number,
  wz: number,
  heightfield: TerrainHeightfield,
): number {
  const edgeH = heightfield.sampleEdgeHeightAt(wx, wz);
  const maxCoord = Math.max(Math.abs(wx), Math.abs(wz));
  const distFromBox = Math.max(0, maxCoord - (TERRAIN_HALF_SPAN - 12));
  const rad = Math.hypot(wx, wz);

  // Smooth blend from exact heightfield edge (0..180 m outside box) into layered mountain chains
  const outerBlend = Math.min(1, distFromBox / 220);
  const smoothBlend = outerBlend * outerBlend * (3 - 2 * outerBlend);

  const ang = Math.atan2(wz, wx);
  // Three concentric overlapping alpine ridge waves (~1.0 km, ~1.8 km, ~3.3 km)
  const wave1 = Math.exp(-Math.pow((rad - 1020) / 360, 2)) * 136.0;
  const wave2 = Math.exp(-Math.pow((rad - 1820) / 520, 2)) * 275.0;
  const wave3 = Math.exp(-Math.pow((rad - 3350) / 920, 2)) * 455.0;

  // Preserve a graceful saddle on the direct north axis at ~1.0 km so the 1.6 km northern ridge
  // and its three slender towers stand clearly framed from the south shore & boardwalk
  const northAngDiff = Math.atan2(Math.sin(ang + Math.PI * 0.5), Math.cos(ang + Math.PI * 0.5));
  const northMidSaddle = 1.0 - 0.42 * Math.exp(-Math.pow(northAngDiff / 0.36, 2));

  const ridgeShape = ridgedAlpine(wx * 0.00086 + 3.1, wz * 0.00086 - 2.4, 6, 2.4);
  const spurDetail = ridgedAlpine(wx * 0.0024 - 5.2, wz * 0.0024 + 4.1, 4, 2.65) * 0.45;
  const peakCrests = ridgedAlpine(wx * 0.0052 + 7.1, wz * 0.0052 - 3.3, 3, 2.5) * 0.16;
  const mountainH =
    (wave1 * northMidSaddle + wave2 + wave3) * (0.36 + 0.94 * ridgeShape + spurDetail + peakCrests) +
    Math.min(140, distFromBox * 0.045);

  return edgeH * (1 - smoothBlend) + Math.max(edgeH * 0.65, mountainH) * smoothBlend;
}

/**
 * Builds the 400 m -> 4,000 m layered alpine mountain amphitheater + the three very slender
 * distant towers on the northern ridge at ~1.6 km (Section 3: "quiet silhouettes, not a skyline").
 */
export function createFarRidgesAndTowers(
  heightfield: TerrainHeightfield,
  isQuality: boolean,
): FarRidgesHandle {
  const disposables = new DisposableRegistry();
  const group = new THREE.Group();
  group.name = 'Lake2100 / FarRidgesAndTowers';

  // 1. Annular radial mountain mesh seamlessly overlapping the 840 m square terrain border
  const angularSegs = isQuality ? 240 : 180;
  const radialSegs = isQuality ? 64 : 48;

  const positions: number[] = [];
  const indices: number[] = [];

  for (let ir = 0; ir <= radialSegs; ir += 1) {
    const t = ir / radialSegs;
    const rScale = Math.pow(t, 1.88);
    for (let ia = 0; ia <= angularSegs; ia += 1) {
      const theta = (ia / angularSegs) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      const boxDenom = Math.max(Math.abs(cosT), Math.abs(sinT), 1e-4);
      const innerR = (TERRAIN_HALF_SPAN - 14) / boxDenom;
      const outerR = 4150;
      const r = innerR + (outerR - innerR) * rScale;

      const wx = cosT * r;
      const wz = sinT * r;
      let wy = sampleFarRidgeHeight(wx, wz, heightfield);
      if (ir === 0) wy -= 0.45;
      positions.push(wx, wy, wz);
    }
  }

  const ringStride = angularSegs + 1;
  for (let ir = 0; ir < radialSegs; ir += 1) {
    for (let ia = 0; ia < angularSegs; ia += 1) {
      const a = ir * ringStride + ia;
      const b = a + 1;
      const c = a + ringStride;
      const d = c + 1;
      // Counter-clockwise when viewed from +Y so vertex normals point UP and front faces render cleanly
      indices.push(a, b, c, b, d, c);
    }
  }

  const ridgeGeom = disposables.track(new THREE.BufferGeometry());
  ridgeGeom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  ridgeGeom.setIndex(indices);
  ridgeGeom.computeVertexNormals();
  ridgeGeom.computeBoundingSphere();

  // TSL forested-alpine ridge shader: chiseled sunlit granite facets & deep spruce-pine slopes
  const ridgeMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0.0 }),
  );
  ridgeMat.colorNode = Fn(() => {
    const y = positionWorld.y;
    const slope = clamp(float(1.0).sub(normalWorld.y), 0.0, 1.0);
    const strata = sin(
      positionWorld.y
        .mul(0.085)
        .add(cos(positionWorld.x.mul(0.007).add(positionWorld.z.mul(0.006))).mul(3.2)),
    )
      .mul(0.5)
      .add(0.5);
    const facet = sin(positionWorld.x.mul(0.024).sub(positionWorld.z.mul(0.019)))
      .mul(cos(positionWorld.x.mul(0.017).add(positionWorld.z.mul(0.027))))
      .mul(0.5)
      .add(0.5);
    const canopyPatch = sin(positionWorld.x.mul(0.011).sub(positionWorld.z.mul(0.009)))
      .mul(cos(positionWorld.x.mul(0.019).add(positionWorld.z.mul(0.017))))
      .mul(0.5)
      .add(0.5);

    const darkConifer = vec3(0.036, 0.06, 0.04);
    const midConifer = vec3(0.066, 0.096, 0.06);
    const forestCol = mix(darkConifer, midConifer, canopyPatch);

    const darkGranite = vec3(0.085, 0.095, 0.108);
    const paleGranite = vec3(0.225, 0.24, 0.258);
    const rockCol = mix(darkGranite, paleGranite, strata.mul(0.55).add(facet.mul(0.32)).add(0.1));

    const rockWeight = clamp(
      smoothstep(float(0.15), float(0.38), slope).add(
        smoothstep(float(165.0), float(310.0), y).mul(0.85),
      ),
      0.0,
      1.0,
    );
    return mix(forestCol, rockCol, rockWeight);
  })();

  // Procedural chiseled rocky facet normal perturbation on distant mountain faces
  ridgeMat.normalNode = Fn(() => {
    const slope = clamp(float(1.0).sub(normalWorld.y), 0.0, 1.0);
    const rockAmt = smoothstep(float(0.12), float(0.42), slope).mul(0.38);
    const gx = cos(positionWorld.x.mul(0.031).add(positionWorld.y.mul(0.048)))
      .mul(0.6)
      .add(sin(positionWorld.z.mul(0.053).sub(positionWorld.x.mul(0.041))).mul(0.4))
      .mul(rockAmt);
    const gz = sin(positionWorld.z.mul(0.033).add(positionWorld.y.mul(0.044)))
      .mul(0.6)
      .add(cos(positionWorld.x.mul(0.049).add(positionWorld.z.mul(0.037))).mul(0.4))
      .mul(rockAmt);
    const perturbed = normalize(
      vec3(normalWorld.x.add(gx), normalWorld.y, normalWorld.z.add(gz)),
    );
    return normalize(transformNormalToView(perturbed));
  })();

  const ridgeMesh = new THREE.Mesh(ridgeGeom, ridgeMat);
  ridgeMesh.receiveShadow = false;
  ridgeMesh.castShadow = false;
  ridgeMesh.layers.enable(REFLECTION_LAYER);
  group.add(ridgeMesh);

  // 2. Three very slender distant architectural towers on the northern ridge (~1.6 km away, Z ~ -1600 m)
  const towerMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({ color: 0x454d54, roughness: 0.68, metalness: 0.18 }),
  );
  const uBeaconIntensity = uniform(0.0);
  const beaconMat = disposables.track(new THREE.MeshBasicNodeMaterial({ color: 0xffe4be }));
  beaconMat.fog = false;
  beaconMat.colorNode = vec3(1.0, 0.84, 0.62).mul(uBeaconIntensity);

  const towerSpecs: readonly { x: number; z: number; height: number; baseR: number; topR: number }[] = [
    { x: -125, z: -1590, height: 112, baseR: 3.0, topR: 1.0 },
    { x: 18, z: -1635, height: 134, baseR: 3.3, topR: 1.1 },
    { x: 155, z: -1565, height: 98, baseR: 2.7, topR: 0.95 },
  ];

  const beaconGeom = disposables.track(new THREE.SphereGeometry(1.9, 8, 6));
  const beaconsGroup = new THREE.Group();
  beaconsGroup.name = 'Lake2100 / TowerBeacons';
  beaconsGroup.visible = false;
  group.add(beaconsGroup);

  for (const spec of towerSpecs) {
    const baseY = sampleFarRidgeHeight(spec.x, spec.z, heightfield) - 12;
    const shaftGeom = disposables.track(
      new THREE.CylinderGeometry(spec.topR, spec.baseR, spec.height, 10, 1),
    );
    shaftGeom.translate(0, spec.height * 0.5, 0);
    const tower = new THREE.Mesh(shaftGeom, towerMat);
    tower.position.set(spec.x, baseY, spec.z);
    tower.layers.enable(REFLECTION_LAYER);
    group.add(tower);

    const beacon = new THREE.Mesh(beaconGeom, beaconMat);
    beacon.position.set(spec.x, baseY + spec.height + 0.2, spec.z);
    beacon.layers.enable(REFLECTION_LAYER);
    beaconsGroup.add(beacon);
  }

  return {
    group,
    updateNightBeacons(starVisibility: number) {
      beaconsGroup.visible = starVisibility > 0.04;
      uBeaconIntensity.value = starVisibility * 3.8;
    },
    dispose() {
      disposables.dispose();
    },
  };
}
