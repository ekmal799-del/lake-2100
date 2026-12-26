import * as THREE from 'three/webgpu';
import { uniform, vec3 } from 'three/tsl';
import { REFLECTION_LAYER } from '../config/types.ts';
import { DisposableRegistry } from '../core/lifecycle.ts';
import { createFarRidgeMaterial } from './far-ridge-material.ts';
import { TERRAIN_HALF_SPAN, type TerrainHeightfield } from './terrain-height.ts';
import type { TerrainGroundTextureArrays, TerrainReliefTextures } from './terrain-material.ts';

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

const RIDGE_SECTORS = 8;
const ANGULAR_SEGS_PER_SECTOR = 96;
const RADIAL_SEGS = 88;
const RIDGE_OUTER_RADIUS_M = 4150;

/** Builds the ridge ring as sectors whose shared border vertices and normals match exactly. */
export function buildRidgeSectors(heightfield: TerrainHeightfield): THREE.BufferGeometry[] {
  const columns = RIDGE_SECTORS * ANGULAR_SEGS_PER_SECTOR;
  const rows = RADIAL_SEGS + 1;
  const grid = new Float32Array(columns * rows * 3);

  for (let ia = 0; ia < columns; ia += 1) {
    const theta = (ia / columns) * Math.PI * 2;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const innerR = (TERRAIN_HALF_SPAN - 14) / Math.max(Math.abs(cosT), Math.abs(sinT));
    for (let ir = 0; ir < rows; ir += 1) {
      const r = innerR + (RIDGE_OUTER_RADIUS_M - innerR) * Math.pow(ir / RADIAL_SEGS, 1.88);
      const wx = cosT * r;
      const wz = sinT * r;
      const wy = sampleFarRidgeHeight(wx, wz, heightfield) - (ir === 0 ? 0.45 : 0);
      grid.set([wx, wy, wz], (ir * columns + ia) * 3);
    }
  }

  const at = (ia: number, ir: number, axis: number): number =>
    grid[(ir * columns + ((ia + columns) % columns)) * 3 + axis] ?? 0;

  const sectors: THREE.BufferGeometry[] = [];
  const stride = ANGULAR_SEGS_PER_SECTOR + 1;
  for (let s = 0; s < RIDGE_SECTORS; s += 1) {
    const positions = new Float32Array(stride * rows * 3);
    const normals = new Float32Array(stride * rows * 3);
    let v = 0;
    for (let ir = 0; ir < rows; ir += 1) {
      const r0 = Math.max(0, ir - 1);
      const r1 = Math.min(RADIAL_SEGS, ir + 1);
      for (let k = 0; k < stride; k += 1) {
        const ia = s * ANGULAR_SEGS_PER_SECTOR + k;
        // Normal = angular tangent x radial tangent (points up), from the whole ring's grid
        const ax = at(ia + 1, ir, 0) - at(ia - 1, ir, 0);
        const ay = at(ia + 1, ir, 1) - at(ia - 1, ir, 1);
        const az = at(ia + 1, ir, 2) - at(ia - 1, ir, 2);
        const bx = at(ia, r1, 0) - at(ia, r0, 0);
        const by = at(ia, r1, 1) - at(ia, r0, 1);
        const bz = at(ia, r1, 2) - at(ia, r0, 2);
        const nx = ay * bz - az * by;
        const ny = az * bx - ax * bz;
        const nz = ax * by - ay * bx;
        const len = Math.hypot(nx, ny, nz) || 1;
        positions.set([at(ia, ir, 0), at(ia, ir, 1), at(ia, ir, 2)], v);
        normals.set([nx / len, ny / len, nz / len], v);
        v += 3;
      }
    }

    const indices: number[] = [];
    for (let ir = 0; ir < RADIAL_SEGS; ir += 1) {
      for (let k = 0; k < ANGULAR_SEGS_PER_SECTOR; k += 1) {
        const a = ir * stride + k;
        const c = a + stride;
        // Counter-clockwise when viewed from +Y
        indices.push(a, a + 1, c, a + 1, c + 1, c);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setIndex(indices);
    geometry.computeBoundingSphere();
    sectors.push(geometry);
  }
  return sectors;
}

/**
 * Builds the 400 m -> 4,000 m layered alpine mountain amphitheater + the three very slender
 * distant towers on the northern ridge at ~1.6 km (Section 3: "quiet silhouettes, not a skyline").
 */
export function createFarRidgesAndTowers(
  heightfield: TerrainHeightfield,
  ground: TerrainGroundTextureArrays,
  relief: TerrainReliefTextures,
): FarRidgesHandle {
  const disposables = new DisposableRegistry();
  const group = new THREE.Group();
  group.name = 'Lake2100 / FarRidgesAndTowers';

  // 1. Annular mountain mesh overlapping the 840 m square terrain border, split into frustum-culled
  // sectors: only the ones in view cost triangles, which pays for a silhouette fine enough to read
  // as rock instead of straight polygon edges.
  const ridgeMat = disposables.track(createFarRidgeMaterial(ground, relief));
  for (const geometry of buildRidgeSectors(heightfield)) {
    disposables.track(geometry);
    const sector = new THREE.Mesh(geometry, ridgeMat);
    sector.name = 'FarRidgeSector';
    sector.receiveShadow = false;
    sector.castShadow = false;
    sector.layers.enable(REFLECTION_LAYER);
    group.add(sector);
  }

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
