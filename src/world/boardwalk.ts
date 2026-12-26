import * as THREE from 'three/webgpu';
import { Fn, abs, cos, float, mix, positionWorld, sin, smoothstep, vec3 } from 'three/tsl';
import { REFLECTION_LAYER } from '../config/types.ts';
import type { DisposableRegistry } from '../core/lifecycle.ts';
import type { TerrainHeightfield } from './terrain-height.ts';

/**
 * Builds the understated weathered alpine larch timber west-shore landing at (-118, 30)
 * extending cleanly out to the crystal-clear shallows (x = -121 -> -105) with instanced
 * planks, longitudinal stringers, wet-waterline timber pilings standing in the shallows,
 * three weathered mooring posts in 0.3–0.6 m clear water, and dry-bank egress steps.
 */
export function buildWestShoreBoardwalk(
  heightfield: TerrainHeightfield,
  disposables: DisposableRegistry,
  colliderGeoms: THREE.BufferGeometry[],
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'Lake2100 / WestShoreBoardwalk';

  const deckTopY = 1.72;
  const plankThick = 0.055;
  const deckWidthZ = 3.2;
  const deckStartX = -121.0;
  const deckEndX = -105.0;
  const deckCenterZ = 30.0;

  // Procedural weathered alpine larch timber TSL shader (natural dark-silvered wood grain)
  const timberMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({ roughness: 0.86, metalness: 0.0 }),
  );
  timberMat.name = 'Lake2100 / WeatheredLarchTimber';
  timberMat.colorNode = Fn(() => {
    const p = positionWorld;
    const plankId = sin(p.x.mul(13.2).add(0.4)).mul(0.5).add(0.5);
    const grain = sin(p.z.mul(18.0).add(sin(p.x.mul(42.0)).mul(1.8)))
      .mul(0.5)
      .add(0.5);
    const fineGrain = cos(p.z.mul(65.0).add(p.x.mul(22.0))).mul(0.5).add(0.5);
    const paleSilver = vec3(0.28, 0.235, 0.185);
    const warmLarch = vec3(0.19, 0.145, 0.105);
    const baseWood = mix(warmLarch, paleSilver, plankId.mul(0.65).add(grain.mul(0.25)));
    const detailWood = baseWood.mul(float(0.84).add(fineGrain.mul(0.2)));
    const damp = smoothstep(float(1.65), float(0.6), p.y);
    return detailWood.mul(mix(float(1.0), float(0.62), damp));
  })();

  // Wet-waterline structural timber material for pilings & mooring posts standing in lake shallows
  const pilingMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({ roughness: 0.88, metalness: 0.0 }),
  );
  pilingMat.name = 'Lake2100 / WetTimberPilings';
  pilingMat.colorNode = Fn(() => {
    const p = positionWorld;
    // Authentic vertical wood grain fibers (high horizontal frequency, gentle vertical stretch)
    const grain = sin(p.x.mul(58.0).add(p.z.mul(64.0)).add(sin(p.y.mul(3.4)).mul(1.6)))
      .mul(0.5)
      .add(0.5);
    const fineFiber = cos(p.x.mul(125.0).sub(p.z.mul(112.0)).add(p.y.mul(2.1)))
      .mul(0.5)
      .add(0.5);
    const dryTimber = mix(vec3(0.15, 0.125, 0.098), vec3(0.24, 0.2, 0.16), grain.mul(0.7).add(fineFiber.mul(0.3)));
    // Dark damp capillary zone above waterline (0..+0.44 m), natural wet wood below, faint olive collar
    const emergent = smoothstep(float(-0.06), float(0.05), p.y);
    const wetCollar = smoothstep(float(0.46), float(0.02), p.y).mul(emergent);
    const submerged = float(1.0).sub(emergent);
    const algaeCollar = smoothstep(float(0.2), float(0.02), abs(p.y.sub(0.02))).mul(0.3);
    const stained = mix(dryTimber, vec3(0.075, 0.098, 0.065), algaeCollar);
    return stained
      .mul(mix(float(1.0), float(0.44), wetCollar))
      .mul(mix(float(1.0), float(0.68), submerged));
  })();
  pilingMat.roughnessNode = Fn(() => {
    const p = positionWorld;
    const emergent = smoothstep(float(-0.06), float(0.05), p.y);
    const wetCollar = smoothstep(float(0.44), float(0.02), p.y).mul(emergent);
    const emergentRough = mix(float(0.88), float(0.32), wetCollar);
    return mix(float(0.82), emergentRough, emergent);
  })();

  // 64 individual weathered planks instanced in 1 draw call
  const plankCount = 64;
  const plankStep = (deckEndX - deckStartX) / plankCount;
  const plankGeom = disposables.track(
    new THREE.BoxGeometry(plankStep - 0.022, plankThick, deckWidthZ),
  );
  const planks = new THREE.InstancedMesh(plankGeom, timberMat, plankCount);
  planks.castShadow = true;
  planks.receiveShadow = true;
  planks.layers.enable(REFLECTION_LAYER);

  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3(1, 1, 1);

  for (let i = 0; i < plankCount; i += 1) {
    const px = deckStartX + (i + 0.5) * plankStep;
    const jitterY = Math.sin(i * 4.7) * 0.003;
    pos.set(px, deckTopY - plankThick * 0.5 + jitterY, deckCenterZ);
    m4.compose(pos, q, scl);
    planks.setMatrixAt(i, m4);
  }
  planks.instanceMatrix.needsUpdate = true;
  group.add(planks);

  // Two longitudinal edge stringers
  const spanX = deckEndX - deckStartX;
  const stringerGeom = disposables.track(new THREE.BoxGeometry(spanX, 0.14, 0.12));
  for (const zOff of [-1.25, 1.25]) {
    const stringer = new THREE.Mesh(stringerGeom, pilingMat);
    stringer.position.set(
      (deckStartX + deckEndX) * 0.5,
      deckTopY - plankThick - 0.07,
      deckCenterZ + zOff,
    );
    stringer.castShadow = true;
    stringer.receiveShadow = true;
    stringer.layers.enable(REFLECTION_LAYER);
    group.add(stringer);
  }

  // Timber pilings anchored into bank and extending cleanly into the shallow lake bed
  const postXs = [-120.5, -118.2, -115.9, -113.6, -111.3, -109.0, -106.8, -105.3];
  const mooringPosts: readonly [number, number, number][] = [
    [-102.6, 27.9, 1.05],
    [-100.8, 31.8, 0.92],
    [-98.9, 29.2, 0.78],
  ];
  const postGeom = disposables.track(new THREE.CylinderGeometry(0.09, 0.105, 1.0, 12));
  const posts = new THREE.InstancedMesh(
    postGeom,
    pilingMat,
    postXs.length * 2 + mooringPosts.length,
  );
  posts.castShadow = true;
  posts.receiveShadow = true;
  posts.layers.enable(REFLECTION_LAYER);
  let pIdx = 0;
  for (const px of postXs) {
    for (const zOff of [-1.25, 1.25]) {
      const pz = deckCenterZ + zOff;
      const groundY = heightfield.sampleHeight(px, pz);
      const topY = deckTopY - plankThick;
      const botY = Math.min(groundY - 0.65, topY - 0.5);
      const h = Math.max(0.4, topY - botY);
      pos.set(px, botY + h * 0.5, pz);
      scl.set(1, h, 1);
      m4.compose(pos, q, scl);
      posts.setMatrixAt(pIdx++, m4);
    }
  }
  for (const [mx, mz, topY] of mooringPosts) {
    const groundY = heightfield.sampleHeight(mx, mz);
    const botY = Math.min(groundY - 0.5, -0.8);
    const h = Math.max(0.6, topY - botY);
    pos.set(mx, botY + h * 0.5, mz);
    scl.set(1.18, h, 1.18);
    m4.compose(pos, q, scl);
    posts.setMatrixAt(pIdx++, m4);
  }
  posts.instanceMatrix.needsUpdate = true;
  group.add(posts);

  // Clean west landward egress step joining the lakeside gravel loop
  const stepSpecs: readonly { x: number; y: number; z: number; w: number; h: number; d: number }[] = [
    { x: deckStartX - 0.34, y: deckTopY + 0.14, z: deckCenterZ, w: 0.62, h: 0.18, d: deckWidthZ - 0.12 },
  ];
  for (const s of stepSpecs) {
    const sg = disposables.track(new THREE.BoxGeometry(s.w, s.h, s.d));
    const sm = new THREE.Mesh(sg, timberMat);
    sm.position.set(s.x, s.y, s.z);
    sm.castShadow = true;
    sm.receiveShadow = true;
    sm.layers.enable(REFLECTION_LAYER);
    group.add(sm);

    const cg = disposables.track(new THREE.BoxGeometry(s.w, s.h, s.d));
    cg.translate(s.x, s.y, s.z);
    colliderGeoms.push(cg);
  }

  const deckCol = disposables.track(new THREE.BoxGeometry(spanX, 0.22, deckWidthZ));
  deckCol.translate((deckStartX + deckEndX) * 0.5, deckTopY - 0.11, deckCenterZ);
  colliderGeoms.push(deckCol);

  return group;
}
