import * as THREE from 'three/webgpu';
import { clamp } from '../core/math.ts';
import { TERRAIN_HALF_SPAN, TERRAIN_WORLD_SPAN, type TerrainHeightfield } from './terrain-height.ts';

export const CHUNKS_PER_SIDE = 6;
export const CHUNK_CELLS = 64;
export const CHUNK_SPAN = TERRAIN_WORLD_SPAN / CHUNKS_PER_SIDE;
const CELLS = CHUNKS_PER_SIDE * CHUNK_CELLS;
const CELL = TERRAIN_WORLD_SPAN / CELLS;

/**
 * Builds a single crack-free terrain chunk displaced from the exact CPU heightfield.
 * Shared edge coordinates match neighboring chunks bit-for-bit with continuous analytical normals.
 */
export function buildTerrainChunkGeometry(
  heightfield: TerrainHeightfield,
  x0: number,
  z0: number,
  span: number,
  segs: number,
): THREE.BufferGeometry {
  const vertsPerRow = segs + 1;
  const vertCount = vertsPerRow * vertsPerRow;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const nTmp = new THREE.Vector3();

  for (let iz = 0; iz <= segs; iz += 1) {
    const wz = z0 + (iz / segs) * span;
    for (let ix = 0; ix <= segs; ix += 1) {
      const wx = x0 + (ix / segs) * span;
      const wy = heightfield.sampleHeight(wx, wz);
      heightfield.sampleNormal(wx, wz, nTmp);

      const vIdx = (iz * vertsPerRow + ix) * 3;
      positions[vIdx] = wx;
      positions[vIdx + 1] = wy;
      positions[vIdx + 2] = wz;
      normals[vIdx] = nTmp.x;
      normals[vIdx + 1] = nTmp.y;
      normals[vIdx + 2] = nTmp.z;
    }
  }

  const indices = new Uint32Array(segs * segs * 6);
  let ptr = 0;
  for (let iz = 0; iz < segs; iz += 1) {
    for (let ix = 0; ix < segs; ix += 1) {
      const a = iz * vertsPerRow + ix;
      const b = a + 1;
      const c = a + vertsPerRow;
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * The ground as it is drawn. The mesh is coarser than the heightfield and cuts through its bumps,
 * by half a metre in rugged places, so whatever stands or walks on the ground has to use this surface;
 * measured against the heightfield it would float or sink.
 */
export class TerrainSurface {
  private readonly heights = new Float32Array((CELLS + 1) ** 2);
  private readonly heightfield: TerrainHeightfield;

  constructor(heightfield: TerrainHeightfield) {
    this.heightfield = heightfield;
    for (let iz = 0; iz <= CELLS; iz += 1)
      for (let ix = 0; ix <= CELLS; ix += 1)
        this.heights[iz * (CELLS + 1) + ix] = heightfield.sampleHeight(ix * CELL - TERRAIN_HALF_SPAN, iz * CELL - TERRAIN_HALF_SPAN);
  }

  sampleHeight(wx: number, wz: number): number {
    const u = clamp((wx + TERRAIN_HALF_SPAN) / CELL, 0, CELLS);
    const v = clamp((wz + TERRAIN_HALF_SPAN) / CELL, 0, CELLS);
    const ix = Math.min(CELLS - 1, Math.floor(u));
    const iz = Math.min(CELLS - 1, Math.floor(v));
    const fx = u - ix;
    const fz = v - iz;
    const at = (dx: number, dz: number): number => this.heights[(iz + dz) * (CELLS + 1) + ix + dx] ?? 0;
    // Same diagonal as the triangles of buildTerrainChunkGeometry
    return fx + fz <= 1
      ? at(0, 0) + (at(1, 0) - at(0, 0)) * fx + (at(0, 1) - at(0, 0)) * fz
      : at(1, 1) + (at(0, 1) - at(1, 1)) * (1 - fx) + (at(1, 0) - at(1, 1)) * (1 - fz);
  }

  /** Tilt of the drawn ground over about one metre, for logs and leaves that lie on it. */
  sampleNormal(wx: number, wz: number, target = new THREE.Vector3()): THREE.Vector3 {
    const e = 0.5;
    const dx = this.sampleHeight(wx - e, wz) - this.sampleHeight(wx + e, wz);
    const dz = this.sampleHeight(wx, wz - e) - this.sampleHeight(wx, wz + e);
    return target.set(dx, 2 * e, dz).normalize();
  }

  /** The drawn triangles within `reach` metres of the centre along each axis, for collision. */
  buildWalkable(reach: number): THREE.BufferGeometry {
    const first = Math.max(0, Math.floor((TERRAIN_HALF_SPAN - reach) / CELL));
    const cells = CELLS - first * 2;
    const start = first * CELL - TERRAIN_HALF_SPAN;
    return buildTerrainChunkGeometry(this.heightfield, start, start, cells * CELL, cells);
  }
}
