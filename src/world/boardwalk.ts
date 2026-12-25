import * as THREE from 'three/webgpu';
import { Fn, cos, float, mix, positionWorld, sin, smoothstep, vec3 } from 'three/tsl';
import { REFLECTION_LAYER } from '../config/types.ts';
import type { DisposableRegistry } from '../core/lifecycle.ts';
import type { TerrainHeightfield } from './terrain-height.ts';

/**
 * Builds the understated weathered alpine larch timber west-shore landing at (-118, 30)
 * using instanced individual planks + structural stringers + pilings + gentle end steps.
 * Zero grey placeholder boxes; includes exact BVH collider boxes for smooth walking.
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
  const deckEndX = -111.0;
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
    // Physically realistic weathered alpine larch timber (muted warm cedar -> silvered oat)
    const paleSilver = vec3(0.28, 0.235, 0.185);
    const warmLarch = vec3(0.19, 0.145, 0.105);
    const baseWood = mix(warmLarch, paleSilver, plankId.mul(0.65).add(grain.mul(0.25)));
    const detailWood = baseWood.mul(float(0.84).add(fineGrain.mul(0.2)));
    const damp = smoothstep(float(1.65), float(0.6), p.y);
    return detailWood.mul(mix(float(1.0), float(0.62), damp));
  })();

  const beamMat = disposables.track(
    new THREE.MeshStandardNodeMaterial({ color: 0x26211c, roughness: 0.9, metalness: 0.0 }),
  );

  // 40 individual weathered planks instanced in 1 draw call
  const plankCount = 40;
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
    const stringer = new THREE.Mesh(stringerGeom, beamMat);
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

  // Timber pilings anchored cleanly into the bank beneath the stringers (1 instanced draw call)
  const postXs = [-120.5, -118.2, -115.9, -113.6, -111.4];
  const postGeom = disposables.track(new THREE.CylinderGeometry(0.085, 0.095, 1.0, 10));
  const posts = new THREE.InstancedMesh(postGeom, beamMat, postXs.length * 2);
  posts.castShadow = true;
  posts.receiveShadow = true;
  posts.layers.enable(REFLECTION_LAYER);
  let pIdx = 0;
  for (const px of postXs) {
    for (const zOff of [-1.25, 1.25]) {
      const pz = deckCenterZ + zOff;
      const groundY = heightfield.sampleHeight(px, pz);
      const topY = deckTopY - plankThick;
      const botY = Math.min(groundY - 0.6, topY - 0.5);
      const h = Math.max(0.4, topY - botY);
      pos.set(px, botY + h * 0.5, pz);
      scl.set(1, h, 1);
      m4.compose(pos, q, scl);
      posts.setMatrixAt(pIdx++, m4);
    }
  }
  posts.instanceMatrix.needsUpdate = true;
  group.add(posts);

  // Gentle timber egress steps onto the lakeside gravel loop at east & west ends
  const stepSpecs: readonly { x: number; y: number; w: number; h: number }[] = [
    { x: deckEndX + 0.34, y: deckTopY - 0.24, w: 0.62, h: 0.18 },
    { x: deckEndX + 0.94, y: deckTopY - 0.44, w: 0.62, h: 0.18 },
    { x: deckStartX - 0.34, y: deckTopY + 0.18, w: 0.62, h: 0.18 },
  ];
  for (const s of stepSpecs) {
    const sg = disposables.track(new THREE.BoxGeometry(s.w, s.h, deckWidthZ - 0.12));
    const sm = new THREE.Mesh(sg, timberMat);
    sm.position.set(s.x, s.y, deckCenterZ);
    sm.castShadow = true;
    sm.receiveShadow = true;
    sm.layers.enable(REFLECTION_LAYER);
    group.add(sm);

    const cg = disposables.track(new THREE.BoxGeometry(s.w, s.h, deckWidthZ - 0.12));
    cg.translate(s.x, s.y, deckCenterZ);
    colliderGeoms.push(cg);
  }

  const deckCol = disposables.track(new THREE.BoxGeometry(spanX, 0.22, deckWidthZ));
  deckCol.translate((deckStartX + deckEndX) * 0.5, deckTopY - 0.11, deckCenterZ);
  colliderGeoms.push(deckCol);

  return group;
}
