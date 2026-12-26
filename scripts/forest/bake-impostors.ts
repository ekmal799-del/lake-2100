/**
 * Bakes the far-tree atlas from the same generated geometry the runtime draws up close.
 *
 * Usage: node scripts/forest/bake-impostors.ts [workers]
 *   Needs FOREST_WORK_DIR with tree-<layer>.rgba from pack-foliage.py. Writes raw RGBA8 mip levels
 *   there; scripts/forest/pack-impostors.py turns them into KTX2.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { buildTreeLibrary } from '../../src/vegetation/generator/tree-builder.ts';
import { TREE_VARIANT_COUNT } from '../../src/vegetation/generator/tree-species.ts';
import { FIRST_BARK_LAYER, FOLIAGE_ALPHA_REF, IMPOSTOR, impostorBounds, VERTEX_WORDS } from '../../src/vegetation/forest-format.ts';
import { createFrame, loadTexture, makeView, rasterize, unpackMesh, type FrameBuffers } from './rasterizer.ts';

const LAYERS = ['spruce', 'larch', 'pine', 'birch', 'alder', 'maple', 'bark-spruce', 'bark-pine', 'bark-birch', 'bark-grey', 'deadwood', 'end-grain'];
const WORK = process.env.FOREST_WORK_DIR ?? '/tmp/lake-2100-forest-bake';
const OUT = `${WORK}/impostor`;
const SS = 4;
const { azimuths, elevations, frameW, frameH } = IMPOSTOR;
const LEVELS = 4;

const toSrgb = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
const byte = (v: number): number => Math.max(0, Math.min(255, Math.round(v * 255)));

interface Level {
  readonly w: number;
  readonly h: number;
  /** Premultiplied linear RGB + coverage. */
  readonly color: Float32Array;
  /** Coverage-weighted normal (view frame) and visibility. */
  readonly surface: Float32Array;
}

function resolve(fb: FrameBuffers): Level {
  const level: Level = { w: frameW, h: frameH, color: new Float32Array(frameW * frameH * 4), surface: new Float32Array(frameW * frameH * 4) };
  const k = 1 / (SS * SS);
  for (let y = 0; y < fb.h; y += 1) {
    for (let x = 0; x < fb.w; x += 1) {
      const o = y * fb.w + x;
      if (fb.depth[o] === -Infinity) continue;
      const d = (Math.floor(y / SS) * frameW + Math.floor(x / SS)) * 4;
      for (let c = 0; c < 3; c += 1) level.color[d + c]! += fb.color[o * 4 + c]! * k;
      level.color[d + 3]! += k;
      for (let c = 0; c < 4; c += 1) level.surface[d + c]! += fb.surface[o * 4 + c]! * k;
    }
  }
  return level;
}

function halve(l: Level): Level {
  const w = l.w / 2;
  const h = l.h / 2;
  const down = (src: Float32Array): Float32Array => {
    const out = new Float32Array(w * h * 4);
    for (let y = 0; y < h; y += 1)
      for (let x = 0; x < w; x += 1)
        for (let c = 0; c < 4; c += 1) {
          const o = (y * 2 * l.w + x * 2) * 4 + c;
          out[(y * w + x) * 4 + c] = (src[o]! + src[o + 4]! + src[o + l.w * 4]! + src[o + l.w * 4 + 4]!) / 4;
        }
    return out;
  };
  return { w, h, color: down(l.color), surface: down(l.surface) };
}

/** Fills empty texels from their neighbours so that filtering never mixes in black. */
function bleed(data: Float32Array, weight: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(data.length);
  let known = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i += 1) {
    const a = weight[i * 4 + 3]!;
    if (a <= 0.02) continue;
    known[i] = 1;
    for (let c = 0; c < 4; c += 1) out[i * 4 + c] = data[i * 4 + c]! / a;
  }
  for (let pass = 0; pass < 24; pass += 1) {
    const next = known.slice();
    for (let y = 0; y < h; y += 1)
      for (let x = 0; x < w; x += 1) {
        const i = y * w + x;
        if (known[i]) continue;
        let n = 0;
        const sum = [0, 0, 0, 0];
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const qx = x + dx;
          const qy = y + dy;
          if (qx < 0 || qy < 0 || qx >= w || qy >= h || !known[qy * w + qx]) continue;
          n += 1;
          for (let c = 0; c < 4; c += 1) sum[c]! += out[(qy * w + qx) * 4 + c]!;
        }
        if (!n) continue;
        for (let c = 0; c < 4; c += 1) out[i * 4 + c] = sum[c]! / n;
        next[i] = 1;
      }
    known = next;
  }
  return out;
}

/** Gain that keeps the share of texels passing the alpha test equal to the true coverage. */
function coverageGain(color: Float32Array, coverage: number): number {
  let lo = 0.5;
  let hi = 5;
  const n = color.length / 4;
  for (let k = 0; k < 16; k += 1) {
    const mid = (lo + hi) / 2;
    let pass = 0;
    for (let i = 0; i < n; i += 1) if (color[i * 4 + 3]! * mid > FOLIAGE_ALPHA_REF) pass += 1;
    if (pass / n < coverage) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function bakeVariants(variants: readonly number[]): void {
  const library = buildTreeLibrary();
  const textures = LAYERS.map((n) => loadTexture(`${WORK}/tree-${n}.rgba`, 1024, 256));
  const { topology, words } = library.lods[0]!;
  const index = topology.buildIndex();
  const size = topology.vertexCount * VERTEX_WORDS;
  const fb = createFrame(frameW * SS, frameH * SS);
  const atlasW = azimuths * frameW;
  const atlasH = elevations.length * frameH;
  for (const v of variants) {
    const slice = words.subarray(v * size, (v + 1) * size);
    const bounds = impostorBounds(slice, topology.vertexCount);
    const mesh = unpackMesh(topology, index, slice);
    const albedo = Array.from({ length: LEVELS }, (_, l) => new Uint8Array((atlasW >> l) * (atlasH >> l) * 4));
    const normal = Array.from({ length: LEVELS }, (_, l) => new Uint8Array((atlasW >> l) * (atlasH >> l) * 4));
    elevations.forEach((deg, row) => {
      for (let a = 0; a < azimuths; a += 1) {
        const view = makeView((a / azimuths) * Math.PI * 2, (deg * Math.PI) / 180);
        rasterize(fb, mesh, textures, FIRST_BARK_LAYER, view, bounds.centreY, bounds.halfWidth, bounds.halfHeight);
        let level = resolve(fb);
        let coverage = 0;
        for (let i = 3; i < level.color.length; i += 4) coverage += level.color[i]!;
        coverage /= frameW * frameH;
        for (let l = 0; l < LEVELS; l += 1) {
          if (l > 0) level = halve(level);
          const { w, h } = level;
          const gain = coverageGain(level.color, coverage);
          const rgb = bleed(level.color, level.color, w, h);
          const srf = bleed(level.surface, level.color, w, h);
          const aw = atlasW >> l;
          for (let y = 0; y < h; y += 1)
            for (let x = 0; x < w; x += 1) {
              const s = (y * w + x) * 4;
              const d = ((row * h + y) * aw + a * w + x) * 4;
              const A = albedo[l]!;
              for (let c = 0; c < 3; c += 1) A[d + c] = byte(toSrgb(rgb[s + c]!));
              A[d + 3] = byte(level.color[s + 3]! * gain);
              const n = Math.hypot(srf[s]!, srf[s + 1]!, srf[s + 2]!) || 1;
              const N = normal[l]!;
              N[d] = byte((srf[s]! / n) * 0.5 + 0.5);
              N[d + 1] = byte((srf[s + 1]! / n) * 0.5 + 0.5);
              N[d + 2] = byte(srf[s + 3]!);
              N[d + 3] = 255;
            }
        }
      }
    });
    const id = String(v).padStart(2, '0');
    for (let l = 0; l < LEVELS; l += 1) {
      writeFileSync(`${OUT}/albedo-${id}-${l}.raw`, albedo[l]!);
      writeFileSync(`${OUT}/normal-${id}-${l}.raw`, normal[l]!);
    }
  }
}

if (isMainThread) {
  mkdirSync(OUT, { recursive: true });
  const count = Number(process.argv[2] ?? 4);
  const jobs = Array.from({ length: count }, (_, w) => Array.from({ length: TREE_VARIANT_COUNT }, (_, v) => v).filter((v) => v % count === w));
  await Promise.all(
    jobs.map(
      (variants) =>
        new Promise<void>((done, fail) => {
          const worker = new Worker(new URL(import.meta.url), { workerData: variants });
          worker.on('error', fail);
          worker.on('exit', (code) => (code === 0 ? done() : fail(new Error(`worker exited with ${code}`))));
        }),
    ),
  );
  console.log(`baked ${TREE_VARIANT_COUNT} variants to ${OUT}`);
} else {
  bakeVariants(workerData as number[]);
  parentPort?.close();
}
