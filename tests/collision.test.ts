import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import { buildStaticColliderBvh, CapsuleCollider } from '../src/player/collision.ts';

function boxAt(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return g;
}

describe('CapsuleCollider (three-mesh-bvh)', () => {
  it('lands smoothly on flat ground and does not fall through', () => {
    const floor = boxAt(20, 1, 20, 0, -0.5, 0);
    const { geometry, bvh } = buildStaticColliderBvh([floor]);
    const collider = new CapsuleCollider(bvh, geometry);

    const feet = new THREE.Vector3(0, 1.5, 0);
    const vel = new THREE.Vector3(0, 0, 0);
    let grounded = false;

    for (let i = 0; i < 90; i += 1) {
      vel.y -= 18 * (1 / 60);
      const res = collider.moveAndSlide(feet, vel, 1 / 60);
      grounded = res.grounded;
    }

    expect(grounded).toBe(true);
    expect(feet.y).toBeGreaterThan(-0.05);
    expect(feet.y).toBeLessThan(0.08);
    collider.dispose();
    floor.dispose();
  });

  it('blocks walking through a solid vertical wall while allowing wall slide', () => {
    const floor = boxAt(20, 1, 20, 0, -0.5, 0);
    const wall = boxAt(0.5, 3, 10, 2.0, 1.5, 0); // West face at X = 1.75
    const { geometry, bvh } = buildStaticColliderBvh([floor, wall]);
    const collider = new CapsuleCollider(bvh, geometry);

    const feet = new THREE.Vector3(0, 0, 0);
    const vel = new THREE.Vector3(3.0, -2.0, 1.5);

    for (let i = 0; i < 90; i += 1) {
      collider.moveAndSlide(feet, vel, 1 / 60);
    }

    // Capsule radius is 0.30 m -> must stop before X = 1.75 - 0.30 = 1.45 m
    expect(feet.x).toBeLessThan(1.5);
    // Should slide along +Z smoothly
    expect(feet.z).toBeGreaterThan(1.0);
    collider.dispose();
    floor.dispose();
    wall.dispose();
  });

  it('steps up a 0.28 m riser cleanly (within 0.35 m step limit)', () => {
    const floor = boxAt(20, 1, 20, 0, -0.5, 0);
    const step = boxAt(4, 0.28, 4, 3.0, 0.14, 0); // West edge at X = 1.0, top at Y = 0.28
    const { geometry, bvh } = buildStaticColliderBvh([floor, step]);
    const collider = new CapsuleCollider(bvh, geometry);

    const feet = new THREE.Vector3(0, 0, 0);
    const vel = new THREE.Vector3(2.2, -2.0, 0);

    for (let i = 0; i < 90; i += 1) {
      collider.moveAndSlide(feet, vel, 1 / 60);
    }

    expect(feet.x).toBeGreaterThan(1.5);
    expect(feet.y).toBeGreaterThan(0.24);
    expect(feet.y).toBeLessThan(0.35);
    collider.dispose();
    floor.dispose();
    step.dispose();
  });

  it('blocks a 0.55 m riser (above 0.35 m max step height)', () => {
    const floor = boxAt(20, 1, 20, 0, -0.5, 0);
    const tallLedge = boxAt(4, 0.55, 4, 3.0, 0.275, 0); // West edge at X = 1.0
    const { geometry, bvh } = buildStaticColliderBvh([floor, tallLedge]);
    const collider = new CapsuleCollider(bvh, geometry);

    const feet = new THREE.Vector3(0, 0, 0);
    const vel = new THREE.Vector3(2.2, -2.0, 0);

    for (let i = 0; i < 90; i += 1) {
      collider.moveAndSlide(feet, vel, 1 / 60);
    }

    expect(feet.x).toBeLessThan(0.8);
    expect(feet.y).toBeLessThan(0.15);
    collider.dispose();
    floor.dispose();
    tallLedge.dispose();
  });
});
