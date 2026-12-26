import { createPrng } from '../../core/math.ts';
import { TREE_LAYER, VERTEX_WORDS } from '../forest-format.ts';
import { PlantMeshWriter, PlantTopology, type Vec3 } from './plant-mesh.ts';

export interface DeadwoodVariant {
  readonly kind: 'log' | 'stump';
  readonly length: number;
  readonly radius: number;
  readonly layer: number;
  readonly stubs: number;
  readonly seed: number;
}

/** Logs first; they lie along local +X with their underside sunk slightly into the ground. */
export const DEADWOOD_VARIANTS: readonly DeadwoodVariant[] = [
  { kind: 'log', length: 11.5, radius: 0.21, layer: TREE_LAYER.barkSpruce, stubs: 9, seed: 11 },
  { kind: 'log', length: 7.2, radius: 0.27, layer: TREE_LAYER.deadwood, stubs: 5, seed: 12 },
  { kind: 'log', length: 8.6, radius: 0.15, layer: TREE_LAYER.barkBirch, stubs: 6, seed: 13 },
  { kind: 'log', length: 4.4, radius: 0.31, layer: TREE_LAYER.barkPine, stubs: 2, seed: 14 },
  { kind: 'stump', length: 0.62, radius: 0.27, layer: TREE_LAYER.barkSpruce, stubs: 0, seed: 21 },
  { kind: 'stump', length: 0.42, radius: 0.34, layer: TREE_LAYER.barkPine, stubs: 0, seed: 22 },
  { kind: 'stump', length: 1.35, radius: 0.22, layer: TREE_LAYER.deadwood, stubs: 0, seed: 23 },
  { kind: 'stump', length: 0.5, radius: 0.2, layer: TREE_LAYER.barkSpruce, stubs: 0, seed: 24 },
];
export const DEADWOOD_LOGS = 4;

export const DEADWOOD_TOPOLOGY = new PlantTopology([
  { kind: 'tube', count: 1, rings: 11, sides: 10 },
  { kind: 'tube', count: 9, rings: 3, sides: 4 },
  { kind: 'cap', count: 2, sides: 10 },
]);

/** Fallen trunks and stumps, all variants back to back in one storage block. */
export function buildDeadwood(): Uint32Array {
  const size = DEADWOOD_TOPOLOGY.vertexCount * VERTEX_WORDS;
  const words = new Uint32Array(size * DEADWOOD_VARIANTS.length);
  DEADWOOD_VARIANTS.forEach((v, vi) => {
    const rng = createPrng(v.seed * 977);
    const out = new PlantMeshWriter(DEADWOOD_TOPOLOGY, words.subarray(vi * size, (vi + 1) * size));
    const p1 = rng() * 6.28;
    const lumps = (a: number): number => 1 + 0.07 * Math.sin(a * 2 + p1) + 0.05 * Math.sin(a * 5 + p1 * 2);
    if (v.kind === 'stump') {
      const top: Vec3 = [rng() * 0.05, v.length, rng() * 0.05];
      const flare = (t: number): number => v.radius * (1 + 0.75 * Math.exp((-t * v.length) / 0.16));
      const ragged = v.layer === TREE_LAYER.deadwood ? 0.35 : 0.08;
      out.tube(0, {
        path: [[0, -0.25, 0], [0, 0.08, 0], top],
        radius: flare,
        layer: v.layer,
        vPerMetre: 0.8,
        uRepeat: 2,
        visibility: (t) => 0.55 + 0.45 * t,
        phase: 0,
        flex: () => 0,
        profile: (a, t) => 1 + (0.16 * Math.sin(a * 4 + p1) + 0.1 * Math.sin(a * 7 + p1)) * Math.exp((-t * v.length) / 0.22) + (t > 0.95 ? ragged * (Math.sin(a * 3 + p1) - 1) * 0.2 : 0),
      });
      out.cap(2, [top[0], top[1] - 0.01, top[2]], [0.06, 1, 0.04], () => v.radius * 1.03, TREE_LAYER.endGrain);
      return;
    }
    const y = v.radius * 0.72;
    const bow = (t: number): number => Math.sin(t * Math.PI) * v.length * 0.006;
    const path: Vec3[] = Array.from({ length: 9 }, (_, i) => {
      const t = i / 8;
      return [(t - 0.5) * v.length, y * (1 - 0.35 * t) + bow(t), Math.sin(t * 2.6 + p1) * v.length * 0.012];
    });
    const radius = (t: number): number => v.radius * (1 - 0.42 * t);
    out.tube(0, {
      path,
      radius,
      layer: v.layer,
      vPerMetre: 0.8,
      uRepeat: 2,
      visibility: () => 0.85,
      phase: 0,
      flex: () => 0,
      profile: lumps,
    });
    for (let i = 0; i < v.stubs; i += 1) {
      const t = 0.22 + (0.72 * (i + rng() * 0.6)) / v.stubs;
      const base = path[Math.round(t * 8)] as Vec3;
      const a = -0.5 + rng() * 4.1;
      const l = 0.25 + rng() * 0.75;
      const dir: Vec3 = [0.35 + rng() * 0.3, Math.sin(a), Math.cos(a)];
      out.tube(1, {
        path: [base, [base[0] + dir[0] * l * 0.5, base[1] + dir[1] * l * 0.5, base[2] + dir[2] * l * 0.5], [base[0] + dir[0] * l * 1.1, base[1] + dir[1] * l * 0.92, base[2] + dir[2] * l]],
        radius: (s) => (0.028 + v.radius * 0.07) * (1 - 0.6 * s),
        layer: TREE_LAYER.deadwood,
        vPerMetre: 1,
        uRepeat: 1,
        visibility: () => 0.9,
        phase: 0,
        flex: () => 0,
      });
    }
    out.cap(2, path[0] as Vec3, [-1, 0.05, 0.08], (a) => radius(0) * lumps(a), TREE_LAYER.endGrain);
    out.cap(2, path[8] as Vec3, [1, 0.05, 0.05], (a) => radius(1) * lumps(a), TREE_LAYER.endGrain);
  });
  return words;
}
