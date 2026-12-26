import * as THREE from 'three/webgpu';
import { Fn, normalize, storage, uint, unpackSnorm4x8, unpackUnorm2x16, unpackUnorm4x8, uvec4, vec2, vec3 } from 'three/tsl';
import { POS_XZ, POS_Y_MIN, POS_Y_SPAN, UV_SPAN, VERTEX_WORDS } from './forest-format.ts';
import type { PlantTopology } from './generator/plant-mesh.ts';
import type { FloatNode, Vec2Node, Vec3Node } from './plant-uniforms.ts';

export interface PlantVertexNodes {
  readonly position: Vec3Node;
  readonly normal: Vec3Node;
  readonly uv: Vec2Node;
  readonly layer: FloatNode;
  readonly visibility: FloatNode;
  readonly phase: FloatNode;
  readonly flex: FloatNode;
}

// The published types leave the component count of the unpack functions open
const pair = (n: THREE.Node): Vec2Node => n as unknown as Vec2Node;
const quad = (n: THREE.Node): THREE.Node<'vec4'> => n as unknown as THREE.Node<'vec4'>;

/** GPU copy of all variants of one level of detail, read by index in the vertex stage. */
export class PlantVertexStorage {
  readonly topology: PlantTopology;
  readonly index: THREE.BufferAttribute;
  private readonly attribute: THREE.StorageBufferAttribute;

  constructor(topology: PlantTopology, words: Uint32Array) {
    this.topology = topology;
    this.attribute = new THREE.StorageBufferAttribute(words, VERTEX_WORDS);
    this.index = new THREE.BufferAttribute(topology.buildIndex(), 1);
  }

  /** Decodes one vertex; the bit layout is defined by encodeVertex in forest-format.ts. */
  read(variant: THREE.Node<'uint'>, vertex: THREE.Node<'uint'>): PlantVertexNodes {
    const w = uvec4(storage(this.attribute, 'uvec4').toReadOnly().element(variant.mul(this.topology.vertexCount).add(vertex))).toVar();
    const xy = pair(unpackUnorm2x16(w.x)).toVar();
    const z = pair(unpackUnorm2x16(w.y)).x;
    const attrs = quad(unpackUnorm4x8(w.y));
    const uv = pair(unpackUnorm2x16(w.z));
    const oct = quad(unpackSnorm4x8(w.w)).xy;
    const motion = quad(unpackUnorm4x8(w.w));
    return {
      position: vec3(xy.x.mul(2 * POS_XZ).sub(POS_XZ), xy.y.mul(POS_Y_SPAN).add(POS_Y_MIN), z.mul(2 * POS_XZ).sub(POS_XZ)),
      normal: octahedral(oct),
      uv: uv.mul(UV_SPAN),
      layer: w.y.shiftRight(uint(16)).bitAnd(uint(255)).toFloat(),
      visibility: attrs.w,
      phase: motion.z,
      flex: motion.w,
    };
  }

  dispose(): void {
    disposeStorage(this.attribute);
  }
}

const octahedral = Fn(([e]: [Vec2Node]) => {
  const y = e.x.abs().add(e.y.abs()).oneMinus();
  const folded = vec2(
    e.y.abs().oneMinus().mul(e.x.greaterThanEqual(0).select(1, -1)),
    e.x.abs().oneMinus().mul(e.y.greaterThanEqual(0).select(1, -1)),
  );
  const xz = y.greaterThanEqual(0).select(e, folded);
  return normalize(vec3(xz.x, y, xz.y));
}) as unknown as (e: Vec2Node) => Vec3Node;

/** Storage buffers are not owned by a geometry, so nothing but this event releases their memory. */
export function disposeStorage(attribute: THREE.BufferAttribute): void {
  (attribute as unknown as { dispose?: () => void }).dispose?.();
}

/**
 * One instanced draw whose instances are indices into a plant table. The list is rewritten on the CPU
 * each frame without allocating.
 */
export class DrawList {
  readonly mesh: THREE.Mesh;
  readonly ids: Uint32Array;
  count = 0;
  /** While set, an empty list still draws one plant, so its pipelines are built during loading. */
  warmUp = false;
  private readonly geometry: THREE.InstancedBufferGeometry;
  private readonly attribute: THREE.InstancedBufferAttribute;

  constructor(name: string, index: THREE.BufferAttribute, material: THREE.Material, capacity: number) {
    this.ids = new Uint32Array(capacity);
    this.attribute = new THREE.InstancedBufferAttribute(this.ids, 1);
    this.attribute.setUsage(THREE.DynamicDrawUsage);
    this.geometry = new THREE.InstancedBufferGeometry();
    this.geometry.setIndex(index);
    this.geometry.setAttribute('plantId', this.attribute);
    // Vertices come from storage; the renderer still expects the name, so it aliases the instance ids
    this.geometry.setAttribute('position', this.attribute);
    this.geometry.instanceCount = 0;
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.name = name;
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
  }

  reset(): void {
    this.count = 0;
  }

  push(id: number): void {
    if (this.count < this.ids.length) this.ids[this.count++] = id;
  }

  commit(): void {
    if (this.warmUp && this.count === 0) this.push(0);
    this.geometry.instanceCount = this.count;
    this.mesh.visible = this.count > 0;
    if (this.count === 0) return;
    this.attribute.clearUpdateRanges();
    this.attribute.addUpdateRange(0, this.count);
    this.attribute.needsUpdate = true;
  }

  get triangles(): number {
    return ((this.geometry.index?.count ?? 0) / 3) * this.count;
  }

  dispose(): void {
    this.geometry.dispose();
  }
}
