import * as THREE from 'three/webgpu';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { createPrng } from '../core/math.ts';
import { COVER_HALF_SPAN, type ForestLayout } from './forest-format.ts';
import type { UnderstoryGround } from './understory-layout.ts';

const VISIBLE_RADIUS = 34;
const FULL_SIZE_RADIUS = 25;
const MAX_VISIBLE = 260;
/** The set is only rebuilt after the walker has moved this far. */
const REBUILD_STEP = 1.5;
const FIELDS = 8;

/** Weathered stones a hand or two wide, half sunk between the plants. */
export class ForestStones {
  readonly mesh: THREE.InstancedMesh;
  /** x, y, z, size, yaw, tilt x, tilt z, squash per stone. */
  private readonly stones: Float32Array;
  private readonly count: number;
  private readonly at = new THREE.Vector2(1e9, 1e9);
  private readonly matrix = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  private readonly rotation = new THREE.Quaternion();
  private readonly euler = new THREE.Euler();
  private readonly size = new THREE.Vector3();

  constructor(layout: ForestLayout, ground: UnderstoryGround, material: THREE.Material, perSquareMetre: number, radius: number) {
    const rng = createPrng(40961);
    const values: number[] = [];
    const attempts = Math.round(Math.PI * radius * radius * perSquareMetre);
    let cluster: readonly [number, number] = [0, 0];
    for (let i = 0; i < attempts; i += 1) {
      // Stones lie in loose groups: frost lifts them where the soil is thin
      if (i % 5 === 0) {
        const r = Math.sqrt(rng()) * radius;
        const a = rng() * Math.PI * 2;
        cluster = [Math.cos(a) * r, Math.sin(a) * r];
      }
      const x = cluster[0] + (rng() + rng() - 1) * 3.2;
      const z = cluster[1] + (rng() + rng() - 1) * 3.2;
      const cell = Math.floor(z + COVER_HALF_SPAN) * layout.coverSize + Math.floor(x + COVER_HALF_SPAN);
      if ((layout.density[cell] ?? 0) < 70) continue;
      const n = ground.sampleNormal(x, z);
      const size = 0.07 + 0.24 * Math.pow(rng(), 2.6);
      values.push(x, ground.sampleHeight(x, z) + size * 0.12, z, size, rng() * Math.PI * 2, n.z * 0.8 + (rng() - 0.5) * 0.4, -n.x * 0.8 + (rng() - 0.5) * 0.4, 0.55 + rng() * 0.3);
    }
    this.stones = new Float32Array(values);
    this.count = values.length / FIELDS;
    this.mesh = new THREE.InstancedMesh(ForestStones.createGeometry(), material, MAX_VISIBLE);
    this.mesh.name = 'Forest / Stones';
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }

  private static createGeometry(): THREE.BufferGeometry {
    const raw = new THREE.IcosahedronGeometry(1, 1);
    const geometry = mergeVertices(raw, 1e-4);
    raw.dispose();
    const rng = createPrng(77);
    const p = geometry.getAttribute('position');
    for (let i = 0; i < p.count; i += 1) {
      const r = 0.82 + rng() * 0.3;
      p.setXYZ(i, p.getX(i) * r * 1.12, p.getY(i) * r, p.getZ(i) * r * 0.9);
    }
    geometry.computeVertexNormals();
    return geometry;
  }

  update(eye: THREE.Vector3): void {
    if (Math.hypot(eye.x - this.at.x, eye.z - this.at.y) < REBUILD_STEP) return;
    this.at.set(eye.x, eye.z);
    const { stones, mesh } = this;
    let shown = 0;
    for (let i = 0; i < this.count * FIELDS && shown < MAX_VISIBLE; i += FIELDS) {
      const x = stones[i] as number;
      const z = stones[i + 2] as number;
      const d = Math.hypot(x - eye.x, z - eye.z);
      if (d > VISIBLE_RADIUS) continue;
      const grown = Math.min(1, (VISIBLE_RADIUS - d) / (VISIBLE_RADIUS - FULL_SIZE_RADIUS));
      const size = (stones[i + 3] as number) * grown;
      this.position.set(x, stones[i + 1] as number, z);
      this.euler.set(stones[i + 5] as number, stones[i + 4] as number, stones[i + 6] as number);
      this.size.set(size, size * (stones[i + 7] as number), size);
      this.matrix.compose(this.position, this.rotation.setFromEuler(this.euler), this.size);
      mesh.setMatrixAt(shown, this.matrix);
      shown += 1;
    }
    mesh.count = shown;
    mesh.visible = shown > 0;
    mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
  }
}
