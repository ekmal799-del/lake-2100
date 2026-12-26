/**
 * Minimal orthographic software rasterizer for the impostor atlas. It draws the same packed vertices
 * as the runtime, so near and far trees cannot drift apart. Coverage is resolved stochastically per
 * supersample, which keeps thin needles at their true density.
 */
import { readFileSync } from 'node:fs';
import { decodeVertex, VERTEX_WORDS, type PlantVertex } from '../../src/vegetation/forest-format.ts';
import type { PlantTopology } from '../../src/vegetation/generator/plant-mesh.ts';

/** Linear RGBA float mip chain, square power-of-two. */
export interface MipTexture {
  readonly sizes: readonly number[];
  readonly data: readonly Float32Array[];
}

export function loadTexture(path: string, size: number, topSize: number): MipTexture {
  const file = readFileSync(path);
  let cur = new Float32Array(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
  let n = size;
  for (let i = 0; i < n * n; i += 1) {
    const a = cur[i * 4 + 3] as number;
    for (let c = 0; c < 3; c += 1) cur[i * 4 + c] = (cur[i * 4 + c] as number) * a;
  }
  const sizes: number[] = [];
  const data: Float32Array[] = [];
  for (;;) {
    if (n <= topSize) {
      sizes.push(n);
      data.push(cur);
    }
    if (n === 4) return { sizes, data };
    const m = n / 2;
    const next = new Float32Array(m * m * 4);
    for (let y = 0; y < m; y += 1) {
      for (let x = 0; x < m; x += 1) {
        for (let c = 0; c < 4; c += 1) {
          const o = (y * 2 * n + x * 2) * 4 + c;
          next[(y * m + x) * 4 + c] =
            ((cur[o] as number) + (cur[o + 4] as number) + (cur[o + n * 4] as number) + (cur[o + n * 4 + 4] as number)) / 4;
        }
      }
    }
    cur = next;
    n = m;
  }
}

export interface View {
  readonly right: readonly [number, number, number];
  readonly up: readonly [number, number, number];
  /** Unit vector from the tree towards the viewer. */
  readonly toward: readonly [number, number, number];
}

/** Azimuth 0 looks along -Z from +Z, increasing towards +X. */
export function makeView(azimuthRad: number, elevationRad: number): View {
  const ce = Math.cos(elevationRad);
  const se = Math.sin(elevationRad);
  const sa = Math.sin(azimuthRad);
  const ca = Math.cos(azimuthRad);
  return { right: [ca, 0, -sa], up: [-sa * se, ce, -ca * se], toward: [sa * ce, se, ca * ce] };
}

export interface FrameBuffers {
  readonly w: number;
  readonly h: number;
  readonly depth: Float32Array;
  /** Linear RGB, foliage flag. */
  readonly color: Float32Array;
  /** Normal in the view frame (right, up, toward), visibility. */
  readonly surface: Float32Array;
}

export function createFrame(w: number, h: number): FrameBuffers {
  return { w, h, depth: new Float32Array(w * h), color: new Float32Array(w * h * 4), surface: new Float32Array(w * h * 4) };
}

export interface RasterMesh {
  readonly vertices: readonly PlantVertex[];
  readonly index: Uint16Array | Uint32Array;
}

export function unpackMesh(topology: PlantTopology, index: Uint16Array | Uint32Array, words: Uint32Array): RasterMesh {
  const vertices = Array.from({ length: topology.vertexCount }, (_, i) => decodeVertex(words, i));
  const live = (i: number): boolean => ((words[i * VERTEX_WORDS] as number) | (words[i * VERTEX_WORDS + 1] as number)) !== 0;
  const kept: number[] = [];
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t] as number, index[t + 1] as number, index[t + 2] as number];
    if (live(a) && live(b) && live(c)) kept.push(a, b, c);
  }
  return { vertices, index: Uint32Array.from(kept) };
}

const hash = (x: number, y: number, z: number): number => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

export function rasterize(
  fb: FrameBuffers,
  mesh: RasterMesh,
  textures: readonly MipTexture[],
  firstBark: number,
  view: View,
  centreY: number,
  halfWidth: number,
  halfHeight: number,
): void {
  const { w, h } = fb;
  fb.depth.fill(-Infinity);
  fb.color.fill(0);
  fb.surface.fill(0);
  const { right, up, toward } = view;
  const n = mesh.vertices.length;
  const sx = new Float32Array(n);
  const sy = new Float32Array(n);
  const sz = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const p = mesh.vertices[i] as PlantVertex;
    const y = p.y - centreY;
    sx[i] = ((p.x * right[0] + y * right[1] + p.z * right[2]) / halfWidth * 0.5 + 0.5) * w;
    sy[i] = (0.5 - (p.x * up[0] + y * up[1] + p.z * up[2]) / halfHeight * 0.5) * h;
    sz[i] = p.x * toward[0] + y * toward[1] + p.z * toward[2];
  }
  for (let t = 0; t < mesh.index.length; t += 3) {
    const ia = mesh.index[t] as number;
    const ib = mesh.index[t + 1] as number;
    const ic = mesh.index[t + 2] as number;
    const [ax, ay, bx, by, cx, cy] = [sx[ia]!, sy[ia]!, sx[ib]!, sy[ib]!, sx[ic]!, sy[ic]!];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) continue;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by, cy)));
    const a = mesh.vertices[ia] as PlantVertex;
    const b = mesh.vertices[ib] as PlantVertex;
    const c = mesh.vertices[ic] as PlantVertex;
    const tex = textures[a.layer] as MipTexture;
    const top = tex.sizes[0] as number;
    const uvArea = Math.abs((b.u - a.u) * (c.v - a.v) - (b.v - a.v) * (c.u - a.u)) * top * top;
    const lod = Math.min(tex.sizes.length - 1, Math.max(0, Math.round(0.5 * Math.log2(Math.max(1e-6, uvArea / Math.abs(area))))));
    const size = tex.sizes[lod] as number;
    const px = tex.data[lod] as Float32Array;
    const foliage = a.layer < firstBark;
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const qx = x + 0.5;
        const qy = y + 0.5;
        const wb = ((qx - ax) * (cy - ay) - (qy - ay) * (cx - ax)) / area;
        const wc = ((bx - ax) * (qy - ay) - (by - ay) * (qx - ax)) / area;
        const wa = 1 - wb - wc;
        if (wa < 0 || wb < 0 || wc < 0) continue;
        const z = wa * sz[ia]! + wb * sz[ib]! + wc * sz[ic]!;
        const o = y * w + x;
        if (z <= fb.depth[o]!) continue;
        const u = wa * a.u + wb * b.u + wc * c.u;
        const v = wa * a.v + wb * b.v + wc * c.v;
        const tx = Math.floor((u - Math.floor(u)) * size) & (size - 1);
        const ty = Math.floor((v - Math.floor(v)) * size) & (size - 1);
        const q = (ty * size + tx) * 4;
        const alpha = px[q + 3]!;
        if (alpha <= 0.02 || alpha < hash(x, y, t)) continue;
        fb.depth[o] = z;
        const o4 = o * 4;
        fb.color[o4] = px[q]! / alpha;
        fb.color[o4 + 1] = px[q + 1]! / alpha;
        fb.color[o4 + 2] = px[q + 2]! / alpha;
        fb.color[o4 + 3] = foliage ? 1 : 0;
        const nx = wa * a.nx + wb * b.nx + wc * c.nx;
        const ny = wa * a.ny + wb * b.ny + wc * c.ny;
        const nz = wa * a.nz + wb * b.nz + wc * c.nz;
        fb.surface[o4] = nx * right[0] + ny * right[1] + nz * right[2];
        fb.surface[o4 + 1] = nx * up[0] + ny * up[1] + nz * up[2];
        fb.surface[o4 + 2] = nx * toward[0] + ny * toward[1] + nz * toward[2];
        fb.surface[o4 + 3] = wa * a.visibility + wb * b.visibility + wc * c.visibility;
      }
    }
  }
}
