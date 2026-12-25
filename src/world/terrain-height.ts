import * as THREE from 'three/webgpu';
import { clamp } from '../core/math.ts';

export const TERRAIN_GRID_SIZE = 512;
export const TERRAIN_WORLD_SPAN = 840; // [-420, +420] m
export const TERRAIN_HALF_SPAN = TERRAIN_WORLD_SPAN * 0.5;
export const TERRAIN_MIN_H = -12.0;
export const TERRAIN_MAX_H = 120.0;

/**
 * High-precision CPU terrain heightfield loaded from baked 512x512 Uint16 heightfield.bin.
 * Shared across terrain chunk generation, BVH collision mesh, walker placement,
 * and downstream asset placement so rendered geometry and collision match to the millimetre.
 */
export class TerrainHeightfield {
  readonly size: number;
  readonly worldSpan: number;
  readonly halfSpan: number;
  readonly heights: Float32Array;

  constructor(heights: Float32Array, size = TERRAIN_GRID_SIZE, worldSpan = TERRAIN_WORLD_SPAN) {
    this.size = size;
    this.worldSpan = worldSpan;
    this.halfSpan = worldSpan * 0.5;
    this.heights = heights;
  }

  static async load(url: string): Promise<TerrainHeightfield> {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to fetch terrain heightfield (${res.status}): ${url}`);
    }
    const buf = await res.arrayBuffer();
    const u16 = new Uint16Array(buf);
    if (u16.length !== TERRAIN_GRID_SIZE * TERRAIN_GRID_SIZE) {
      throw new Error(
        `Unexpected heightfield size: got ${u16.length}, expected ${TERRAIN_GRID_SIZE * TERRAIN_GRID_SIZE}`,
      );
    }
    const heights = new Float32Array(u16.length);
    const scale = (TERRAIN_MAX_H - TERRAIN_MIN_H) / 65535;
    for (let i = 0; i < u16.length; i += 1) {
      heights[i] = TERRAIN_MIN_H + (u16[i] ?? 0) * scale;
    }
    return new TerrainHeightfield(heights);
  }

  /**
   * Exact bilinear height sample in metres at world coordinates (wx, wz).
   */
  sampleHeight(wx: number, wz: number): number {
    const u = clamp((wx + this.halfSpan) / this.worldSpan, 0, 1) * (this.size - 1);
    const v = clamp((wz + this.halfSpan) / this.worldSpan, 0, 1) * (this.size - 1);
    const ix = Math.min(this.size - 2, Math.floor(u));
    const iz = Math.min(this.size - 2, Math.floor(v));
    const fx = u - ix;
    const fz = v - iz;

    const idx = iz * this.size + ix;
    const h00 = this.heights[idx] ?? 0;
    const h10 = this.heights[idx + 1] ?? 0;
    const h01 = this.heights[idx + this.size] ?? 0;
    const h11 = this.heights[idx + this.size + 1] ?? 0;

    return (
      h00 * (1 - fx) * (1 - fz) +
      h10 * fx * (1 - fz) +
      h01 * (1 - fx) * fz +
      h11 * fx * fz
    );
  }

  sampleNormal(wx: number, wz: number, target = new THREE.Vector3()): THREE.Vector3 {
    const eps = 1.65;
    const hL = this.sampleHeight(wx - eps, wz);
    const hR = this.sampleHeight(wx + eps, wz);
    const hD = this.sampleHeight(wx, wz - eps);
    const hU = this.sampleHeight(wx, wz + eps);
    return target.set(hL - hR, 2 * eps, hD - hU).normalize();
  }

  /**
   * Computes exact elevation along the outer border at polar direction (dirX, dirZ)
   * so far-ridge skirts stitch seamlessly onto the eroded 840 m heightfield with zero gap.
   */
  sampleEdgeHeightAt(wx: number, wz: number): number {
    const cx = clamp(wx, -this.halfSpan + 2, this.halfSpan - 2);
    const cz = clamp(wz, -this.halfSpan + 2, this.halfSpan - 2);
    return this.sampleHeight(cx, cz);
  }
}
