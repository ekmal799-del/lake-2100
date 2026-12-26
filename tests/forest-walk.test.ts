import { afterAll, describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { WORLD_CONSTANTS } from '../src/config/types.ts';
import { buildStaticColliderBvh, CapsuleCollider } from '../src/player/collision.ts';
import { WalkerController } from '../src/player/walker.ts';
import { buildForestColliders } from '../src/vegetation/forest.ts';
import { colliderRadius } from '../src/vegetation/generator/tree-species.ts';
import { layout, surface } from './forest-assets.ts';

const { capsuleRadiusM } = WORLD_CONSTANTS;
const DT = 1 / 60;

/** The collision mesh of the running game, without boardwalk and shore rocks. */
const terrain = surface.buildWalkable(260);
const forest = buildForestColliders(layout, surface, 250);
const { geometry, bvh } = buildStaticColliderBvh([terrain, ...forest]);
const collider = new CapsuleCollider(bvh, geometry);
const feet = new THREE.Vector3();

/** Jogs from `from` towards `to` for `seconds`; reports the closest approach and the highest step. */
function jog(from: [number, number], to: { x: number; z: number }, seconds: number): { closest: number; aboveGround: number } {
  const walker = new WalkerController(collider);
  walker.teleport(from[0], surface.sampleHeight(...from) + 0.05, from[1], Math.atan2(from[0] - to.x, from[1] - to.z), 0);
  let closest = Infinity;
  let aboveGround = 0;
  for (let i = 0; i < seconds / DT; i += 1) {
    walker.step(DT, { moveX: 0, moveZ: 1, jog: true, lookDeltaYaw: 0, lookDeltaPitch: 0 });
    walker.getFeetPosition(feet);
    closest = Math.min(closest, Math.hypot(feet.x - to.x, feet.z - to.z));
    aboveGround = Math.max(aboveGround, feet.y - surface.sampleHeight(feet.x, feet.z));
  }
  return { closest, aboveGround };
}

afterAll(() => {
  collider.dispose();
  terrain.dispose();
  for (const g of forest) g.dispose();
});

describe('Walking in the forest', () => {
  it('keeps the feet on the drawn ground while strolling between the trees', () => {
    const walker = new WalkerController(collider);
    const gaps: number[] = [];
    for (let run = 0; run < 40; run += 1) {
      const angle = run * 2.4;
      const x = Math.cos(angle) * (110 + run * 2);
      const z = Math.sin(angle) * (110 + run * 2);
      walker.teleport(x, surface.sampleHeight(x, z) + 0.05, z, run, 0);
      for (let i = 0; i < 240; i += 1) {
        walker.step(DT, { moveX: 0, moveZ: 1, jog: false, lookDeltaYaw: 0, lookDeltaPitch: 0 });
        walker.getFeetPosition(feet);
        gaps.push(Math.abs(feet.y - surface.sampleHeight(feet.x, feet.z)));
      }
    }
    gaps.sort((a, b) => a - b);
    // Steps onto logs and stumps are the exception
    expect(gaps[Math.floor(gaps.length * 0.9)]).toBeLessThan(0.12);
  });

  it('stops at every trunk, from four sides, without passing through or climbing it', () => {
    const near = layout.trees.filter((t) => Math.hypot(t.x, t.z) < 180);
    const picked = near.filter((_, i) => i % Math.floor(near.length / 60) === 0);
    expect(picked.length).toBeGreaterThanOrEqual(60);
    let reached = 0;
    for (const tree of picked) {
      for (let side = 0; side < 4; side += 1) {
        const angle = tree.yaw + (side * Math.PI) / 2;
        const { closest, aboveGround } = jog([tree.x + Math.cos(angle) * 2.2, tree.z + Math.sin(angle) * 2.2], tree, 1.5);
        // The collision prism has six flat sides, so its face lies a little inside the trunk's radius
        const contact = colliderRadius(tree) * Math.cos(Math.PI / 6) + capsuleRadiusM;
        const where = `tree at ${tree.x.toFixed(1)}, ${tree.z.toFixed(1)}, side ${side}`;
        expect(closest, where).toBeGreaterThan(contact - 0.06);
        expect(aboveGround, where).toBeLessThan(1);
        if (closest < contact + 0.4) reached += 1;
      }
    }
    // Most runs must really touch the trunk, otherwise the check above proves nothing
    expect(reached / (picked.length * 4)).toBeGreaterThan(0.6);
  });
});
