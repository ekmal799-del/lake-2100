import * as THREE from 'three/webgpu';
import heightfieldUrl from '../assets/terrain/heightfield.bin?url';
import { clamp } from '../core/math.ts';

export const TERRAIN_GRID_SIZE = 1024;
export const TERRAIN_WORLD_SPAN = 840; // [-420, +420] m
export const TERRAIN_HALF_SPAN = TERRAIN_WORLD_SPAN * 0.5;
/** Uint16 encoding range of heightfield.bin; must equal MIN_H / MAX_H in scripts/generate-terrain.mjs. */
export const TERRAIN_MIN_H = -12.0;
export const TERRAIN_MAX_H = 72.0;

/**
 * High-precision CPU terrain heightfield loaded from baked Uint16 heightfield.bin (512^2 or 1024^2).
 * Shared across terrain chunk generation, BVH collision mesh, walker placement,
 * GPU heightfield raymarched self-shadowing, and downstream asset placement.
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

  static async load(): Promise<TerrainHeightfield> {
    const res = await fetch(heightfieldUrl);
    if (!res.ok) {
      throw new Error(`Failed to fetch terrain heightfield (${res.status}): ${heightfieldUrl}`);
    }
    return TerrainHeightfield.decode(await res.arrayBuffer());
  }

  static decode(buf: ArrayBuffer): TerrainHeightfield {
    const u16 = new Uint16Array(buf);
    const detectedSize = Math.round(Math.sqrt(u16.length));
    if (detectedSize * detectedSize !== u16.length || detectedSize < 64) {
      throw new Error(`Unexpected heightfield length: ${u16.length}`);
    }
    const heights = new Float32Array(u16.length);
    const scale = (TERRAIN_MAX_H - TERRAIN_MIN_H) / 65535;
    for (let i = 0; i < u16.length; i += 1) {
      heights[i] = TERRAIN_MIN_H + (u16[i] ?? 0) * scale;
    }
    return new TerrainHeightfield(heights, detectedSize, TERRAIN_WORLD_SPAN);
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
    const eps = Math.max(0.82, this.worldSpan / (this.size - 1));
    const hL = this.sampleHeight(wx - eps, wz);
    const hR = this.sampleHeight(wx + eps, wz);
    const hD = this.sampleHeight(wx, wz - eps);
    const hU = this.sampleHeight(wx, wz + eps);
    return target.set(hL - hR, 2 * eps, hD - hU).normalize();
  }

  /**
   * Builds a compact 512x512 R16Float GPU height texture (512 KB VRAM, universally
   * linear-filterable in WebGPU) storing exact metres for 24-hour heightfield self-shadowing.
   */
  createGpuHeightTexture(texSize = 512): THREE.DataTexture {
    const halfData = new Uint16Array(texSize * texSize);
    for (let iz = 0; iz < texSize; iz += 1) {
      const wz = -this.halfSpan + (iz / (texSize - 1)) * this.worldSpan;
      for (let ix = 0; ix < texSize; ix += 1) {
        const wx = -this.halfSpan + (ix / (texSize - 1)) * this.worldSpan;
        halfData[iz * texSize + ix] = THREE.DataUtils.toHalfFloat(this.sampleHeight(wx, wz));
      }
    }
    const tex = new THREE.DataTexture(halfData, texSize, texSize, THREE.RedFormat, THREE.HalfFloatType);
    tex.name = 'Lake2100 / TerrainHeightR16F';
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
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
