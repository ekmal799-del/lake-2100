import * as THREE from 'three/webgpu';
import { attribute, cos, sin, storage, vec2, vec3 } from 'three/tsl';
import { IMPOSTOR, type ImpostorBounds, type PlantRecord } from './forest-format.ts';
import { disposeStorage } from './plant-storage.ts';
import type { FloatNode, Vec2Node, Vec3Node } from './plant-uniforms.ts';

const STRIDE = 12;
/** Tree height that the configured detail distances refer to; smaller trees step down earlier. */
const REFERENCE_HEIGHT = 22;

export const lodBias = (height: number): number =>
  Math.min(2.6, Math.max(0.88, Math.pow(REFERENCE_HEIGHT / Math.max(1, height), 0.75)));

export interface PlantInstanceNodes {
  readonly base: Vec3Node;
  readonly scale: FloatNode;
  readonly variant: THREE.Node<'uint'>;
  readonly hue: FloatNode;
  readonly health: FloatNode;
  readonly lodBias: FloatNode;
  readonly rangeBias: FloatNode;
  readonly phase: FloatNode;
  readonly yaw: FloatNode;
  readonly lean: Vec2Node;
  /** Local plant space (metres, unscaled) to world space. */
  toWorld(local: Vec3Node): Vec3Node;
  rotate(direction: Vec3Node): Vec3Node;
}

/**
 * Placement of every tree or log, on the CPU for culling and in GPU storage for the vertex stage.
 * Three vec4 per plant: position + scale, yaw + lean + variant, hue + health + distance biases.
 */
export class PlantInstanceTable {
  readonly count: number;
  readonly data: Float32Array;
  /** Height and horizontal reach in metres after scaling. */
  readonly height: Float32Array;
  readonly reach: Float32Array;
  private readonly attribute: THREE.StorageBufferAttribute;

  constructor(count: number) {
    this.count = count;
    this.data = new Float32Array(count * STRIDE);
    this.height = new Float32Array(count);
    this.reach = new Float32Array(count);
    this.attribute = new THREE.StorageBufferAttribute(this.data, 4);
  }

  static fromRecords(
    records: readonly PlantRecord[],
    groundAt: (x: number, z: number) => number,
    sizeOf: (variant: number) => { readonly height: number; readonly reach: number },
    leanOf: (r: PlantRecord) => readonly [number, number] = (r) => [
      Math.cos(r.leanYaw) * Math.sin(r.lean),
      Math.sin(r.leanYaw) * Math.sin(r.lean),
    ],
  ): PlantInstanceTable {
    const table = new PlantInstanceTable(records.length);
    records.forEach((r, i) => {
      const size = sizeOf(r.variant);
      const height = size.height * r.scale;
      const lean = leanOf(r);
      table.set(i, [r.x, groundAt(r.x, r.z), r.z, r.scale, r.yaw, lean[0], lean[1], r.variant, r.hue, r.health, lodBias(height), 1], height, size.reach * r.scale);
    });
    return table;
  }

  /** `values`: x, y, z, scale, yaw, leanX, leanZ, variant, hue, health, detail bias, range bias. */
  set(i: number, values: readonly number[], height: number, reach: number): void {
    this.data.set(values, i * STRIDE);
    this.height[i] = height;
    this.reach[i] = reach;
  }

  x(i: number): number {
    return this.data[i * STRIDE] as number;
  }
  y(i: number): number {
    return this.data[i * STRIDE + 1] as number;
  }
  z(i: number): number {
    return this.data[i * STRIDE + 2] as number;
  }
  bias(i: number): number {
    return this.data[i * STRIDE + 10] as number;
  }

  /** Multiplies the distance at which the plant fades out altogether. */
  rangeBias(i: number): number {
    return this.data[i * STRIDE + 11] as number;
  }

  /** Vertex-stage access to the plant named by the draw list's `plantId`. */
  read(): PlantInstanceNodes {
    const id = attribute<'uint'>('plantId', 'uint').mul(3).toVar();
    const table = storage(this.attribute, 'vec4').toReadOnly();
    const a = table.element(id).toVar();
    const b = table.element(id.add(1)).toVar();
    const c = table.element(id.add(2)).toVar();
    const lean = b.yz;
    const cy = cos(b.x).toVar();
    const sy = sin(b.x).toVar();
    const rotate = (d: Vec3Node): Vec3Node => {
      const x = d.x.mul(cy).sub(d.z.mul(sy));
      const z = d.x.mul(sy).add(d.z.mul(cy));
      return vec3(x.add(lean.x.mul(d.y)), d.y.sub(x.mul(lean.x)).sub(z.mul(lean.y)), z.add(lean.y.mul(d.y)));
    };
    return {
      base: a.xyz,
      scale: a.w,
      variant: b.w.toUint(),
      hue: c.x,
      health: c.y,
      lodBias: c.z,
      rangeBias: c.w,
      phase: c.x.mul(7.13).add(c.y.mul(3.71)).fract(),
      yaw: b.x,
      lean: vec2(lean.x, lean.y),
      rotate,
      toWorld: (local) => rotate(local.mul(a.w)).add(a.xyz),
    };
  }

  dispose(): void {
    disposeStorage(this.attribute);
  }
}

/** Frame size of each variant's far image, for the vertex stage. */
export class ImpostorBoundsTable {
  private readonly attribute: THREE.StorageBufferAttribute;

  constructor(bounds: readonly ImpostorBounds[]) {
    this.attribute = new THREE.StorageBufferAttribute(
      new Float32Array(bounds.flatMap((b) => [b.halfWidth, b.halfHeight, b.centreY, IMPOSTOR.azimuths])),
      4,
    );
  }

  read(variant: THREE.Node<'uint'>): THREE.Node<'vec4'> {
    return storage(this.attribute, 'vec4').toReadOnly().element(variant);
  }

  dispose(): void {
    disposeStorage(this.attribute);
  }
}
