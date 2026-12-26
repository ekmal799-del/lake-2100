import { createPrng } from '../../core/math.ts';
import { PLANT_LAYER, VERTEX_WORDS } from '../forest-format.ts';
import { add, normalize, PlantMeshWriter, PlantTopology, type CardSpec, type Vec3 } from './plant-mesh.ts';

/** Everything that grows below the trees. Each kind has four individuals. */
export const UNDERSTORY_KINDS = [
  'meadow',
  'sedge',
  'fern',
  'bilberry',
  'willow',
  'nettle',
  'herb',
  'litter',
  'moss',
  'reed',
] as const;
export type UnderstoryKind = (typeof UNDERSTORY_KINDS)[number];
export const UNDERSTORY_INDIVIDUALS = 4;
export const UNDERSTORY_VARIANT_COUNT = UNDERSTORY_KINDS.length * UNDERSTORY_INDIVIDUALS;

const BLADE = 0;
const LEAF = 1;

/** 0: single curved blades and folded leaves near the eye. 1: a few bent sprays further away. */
export const UNDERSTORY_LODS: readonly PlantTopology[] = [
  new PlantTopology([
    { kind: 'card', count: 34, rows: 4, cols: 2 },
    { kind: 'card', count: 10, rows: 4, cols: 3 },
  ]),
  new PlantTopology([{ kind: 'card', count: 5, rows: 3, cols: 2 }]),
];

type Cell = CardSpec['cell'];
const PAD = 2 / 1024;
const cellOf = (column: number, columns: number, row = 0, rows = 1, span = 1): Cell => [
  column / columns + PAD,
  row / rows + PAD,
  (column + span) / columns - PAD,
  (row + 1) / rows - PAD,
];

interface Growth {
  readonly kind: UnderstoryKind;
  readonly individual: number;
  readonly rng: () => number;
  readonly near: boolean;
  put(group: number, spec: Partial<CardSpec> & Pick<CardSpec, 'length' | 'width' | 'layer' | 'cell'>, place: Placement): void;
}

interface Placement {
  readonly yaw: number;
  /** Distance of the root from the plant's centre. */
  readonly out: number;
  /** Angle above the ground in radians. */
  readonly rise: number;
  readonly height?: number;
  /** Turn of the blade around its own axis. */
  readonly twist?: number;
}

const between = (rng: () => number, a: number, b: number): number => a + (b - a) * rng();
const TAU = Math.PI * 2;

function tussock(g: Growth, o: { blades: number; length: [number, number]; width: [number, number]; droop: [number, number]; heads: number; clumps: number[]; clumpSize: number; spread: number }): void {
  const { rng, near } = g;
  if (near) {
    for (let i = 0; i < o.blades; i += 1) {
      const head = i < o.heads;
      const length = head ? o.length[1] * between(rng, 1.05, 1.35) : between(rng, ...o.length);
      const column = head ? 6 + (i % 2) : rng() < 0.16 ? 4 + Math.floor(rng() * 2) : Math.floor(rng() * 4);
      const width = head ? length * 0.1 : between(rng, ...o.width);
      g.put(
        BLADE,
        { length, width, layer: PLANT_LAYER.blade, cell: cellOf(column, 8), droop: head ? 0.12 : between(rng, ...o.droop), profile: [1, 1, 0.9, 0.8] },
        { yaw: (i / o.blades) * TAU * 3 + rng(), out: Math.sqrt(rng()) * o.spread, rise: between(rng, head ? 1.25 : 0.85, 1.5), twist: between(rng, -0.6, 0.6) },
      );
    }
  }
  const cards = near ? 6 : 5;
  for (let i = 0; i < cards; i += 1) {
    const cell = o.clumps[i % o.clumps.length] as number;
    const size = o.clumpSize * between(rng, 0.85, 1.2) * (near ? 0.86 : 1.08);
    g.put(
      near ? LEAF : 0,
      { length: size, width: size * 1.12, layer: PLANT_LAYER.clump, cell: cellOf(cell % 2, 2, Math.floor(cell / 2), 2), droop: 0.14, fold: 0.22, profile: [1] },
      { yaw: (i / cards) * TAU + rng() * 0.7, out: o.spread * 0.45, rise: between(rng, 1.0, 1.35) },
    );
  }
}

function sprigs(g: Growth, o: { cell: number; count: number; small: number; length: [number, number]; aspect: number; spread: number; rise: [number, number] }): void {
  const { rng, near } = g;
  const cell = cellOf(o.cell % 2, 2, Math.floor(o.cell / 2), 2);
  const count = near ? o.count : 5;
  for (let i = 0; i < count; i += 1) {
    const length = between(rng, ...o.length) * (near ? 1 : 1.15);
    g.put(
      near ? LEAF : 0,
      { length, width: length * o.aspect, layer: PLANT_LAYER.shrub, cell, droop: between(rng, 0.05, 0.22), fold: 0.3, profile: [0.7, 1, 1, 0.9] },
      { yaw: (i / count) * TAU + rng() * 0.8, out: o.spread * Math.sqrt(rng()), rise: between(rng, ...o.rise), twist: between(rng, -0.5, 0.5) },
    );
  }
  if (!near) return;
  for (let i = 0; i < o.small; i += 1) {
    const length = between(rng, ...o.length) * between(rng, 0.45, 0.75);
    g.put(
      BLADE,
      { length, width: length * o.aspect, layer: PLANT_LAYER.shrub, cell, droop: 0.12, profile: [0.7, 1, 1, 0.9] },
      { yaw: rng() * TAU, out: o.spread * Math.sqrt(rng()) * 1.1, rise: between(rng, 0.5, 1.45), height: rng() * o.length[0] * 0.4, twist: between(rng, -0.9, 0.9) },
    );
  }
}

function fern(g: Growth): void {
  const { rng, near, individual } = g;
  const size = [0.95, 0.75, 1.1, 0.58][individual] as number;
  const fronds = near ? 10 : 5;
  for (let i = 0; i < fronds; i += 1) {
    const length = size * between(rng, 0.8, 1.12);
    g.put(
      near ? LEAF : 0,
      { length, width: length * (near ? 0.46 : 0.62), layer: PLANT_LAYER.fern, cell: cellOf(i % 2, 2), droop: between(rng, 0.32, 0.52), fold: 0.2, profile: [1], crownWeight: 0.35 },
      { yaw: (i / fronds) * TAU + rng() * 0.35, out: 0.05, rise: between(rng, 0.75, 1.2) },
    );
  }
  if (!near) return;
  for (let i = 0; i < 5; i += 1) {
    const length = size * between(rng, 0.35, 0.6);
    g.put(BLADE, { length, width: length * 0.44, layer: PLANT_LAYER.fern, cell: cellOf(i % 2, 2), droop: 0.22, profile: [1] }, { yaw: rng() * TAU, out: 0.04, rise: between(rng, 1.15, 1.45) });
  }
}

function herb(g: Growth): void {
  const { rng, near, individual } = g;
  const cells = [[0, 1, 2, 3], [1, 3, 0, 2], [4, 5], [6, 7]][individual] as number[];
  const low = individual === 2;
  const size = [0.24, 0.17, 0.2, 0.3][individual] as number;
  const leaves = near ? 10 : 5;
  const small = near ? 9 : 0;
  for (let i = 0; i < leaves + small; i += 1) {
    const minor = i >= leaves;
    const cell = cells[i % cells.length] as number;
    const length = size * between(rng, 0.8, 1.15) * (minor ? 0.65 : near ? 1 : 1.35);
    g.put(
      minor ? BLADE : near ? LEAF : 0,
      { length, width: length * 0.5, layer: PLANT_LAYER.herb, cell: cellOf(cell % 4, 4, Math.floor(cell / 4), 2), droop: between(rng, 0.25, 0.5), fold: 0.24, profile: [1], crownWeight: 0.3 },
      { yaw: i * 2.39996 + rng() * 0.4, out: 0.02 + rng() * 0.05, rise: low ? between(rng, 0.15, 0.5) : between(rng, 0.5, 1.15), height: low ? 0 : rng() * size * 0.5 },
    );
  }
}

function reed(g: Growth): void {
  const { rng, near, individual } = g;
  const stems = near ? 10 : 5;
  for (let i = 0; i < stems; i += 1) {
    const column = [0, 3, 0, 1, 0, 3, 0, 2, 3, 0][(i + individual * 3) % 10] as number;
    const length = between(rng, 1.85, 2.6) * (column === 3 ? 0.8 : 1);
    const wide = near ? 1 : 2;
    g.put(
      near ? LEAF : 0,
      { length, width: length * 0.25 * wide, layer: PLANT_LAYER.reed, cell: cellOf(near ? column : (i % 2) * 2, 4, 0, 1, wide), droop: between(rng, 0.02, 0.1), fold: near ? 0.45 : 0.15, profile: [1], crownWeight: 0.25 },
      { yaw: rng() * TAU, out: Math.sqrt(rng()) * 0.45, rise: between(rng, 1.4, 1.55), twist: rng() * TAU },
    );
  }
  if (!near) return;
  for (let i = 0; i < 16; i += 1) {
    g.put(
      BLADE,
      { length: between(rng, 0.7, 1.5), width: between(rng, 0.022, 0.036), layer: PLANT_LAYER.blade, cell: cellOf(rng() < 0.2 ? 5 : Math.floor(rng() * 4), 8), droop: between(rng, 0.12, 0.45), profile: [1] },
      { yaw: rng() * TAU, out: Math.sqrt(rng()) * 0.45, rise: between(rng, 1.2, 1.5) },
    );
  }
}

/** Fallen needles, leaves and twigs: gently cupped sheets just above the soil. */
function litter(g: Growth): void {
  const { rng, near, individual } = g;
  const cell = [0, 1, 2, 1][individual] as number;
  const sheets = near ? 3 : 2;
  for (let i = 0; i < sheets; i += 1) {
    const size = between(rng, 0.75, 1.15);
    const yaw = (i / sheets) * TAU + rng();
    g.put(
      near ? LEAF : 0,
      { length: size, width: size, layer: PLANT_LAYER.litter, cell: cellOf(cell % 2, 2, Math.floor(cell / 2), 2), droop: 0.03, fold: 0.03, profile: [1], crownWeight: 1, visibility: [0.95, 0.95], flex: [0, 0] },
      { yaw, out: i * 0.22 - size * 0.45, rise: 0.035, height: 0.085 + i * 0.012 },
    );
  }
}

function moss(g: Growth): void {
  const { rng, near } = g;
  const cards = near ? 10 : 5;
  for (let i = 0; i < cards; i += 1) {
    const ring = i % 3;
    const size = between(rng, 0.13, 0.2);
    g.put(
      near ? LEAF : 0,
      { length: size, width: size * 2, layer: PLANT_LAYER.litter, cell: cellOf(1, 2, 1, 2), droop: 0.3, fold: 0.1, profile: [1], crownWeight: 0.8, visibility: [0.55, 1], flex: [0, 0] },
      { yaw: i * 2.39996, out: 0.03 + ring * 0.055, rise: 1.25 - ring * 0.32, height: 0.05 - ring * 0.02 },
    );
  }
}

const GROW: Record<UnderstoryKind, (g: Growth) => void> = {
  meadow: (g) =>
    tussock(g, { blades: 34, length: [0.24, 0.56], width: [0.009, 0.018], droop: [0.2, 0.55], heads: [4, 1, 6, 0][g.individual] as number, clumps: [0, 3, 0, 2], clumpSize: 0.44, spread: 0.24 }),
  sedge: (g) =>
    tussock(g, { blades: 34, length: [0.42, 0.86], width: [0.011, 0.021], droop: [0.4, 0.85], heads: [0, 3, 0, 2][g.individual] as number, clumps: [1, 1, 0], clumpSize: 0.62, spread: 0.2 }),
  fern,
  bilberry: (g) =>
    sprigs(g, { cell: g.individual === 3 ? 3 : 0, count: 10, small: 16, length: [0.28, 0.42], aspect: 0.95, spread: 0.3, rise: [0.75, 1.45] }),
  willow: (g) => sprigs(g, { cell: 1, count: 10, small: 14, length: [0.8, 1.35], aspect: 0.8, spread: 0.32, rise: [0.8, 1.45] }),
  nettle: (g) => sprigs(g, { cell: g.individual < 2 ? 2 : 3, count: 8, small: 8, length: [0.55, 0.95], aspect: 0.8, spread: 0.26, rise: [1.1, 1.52] }),
  herb,
  litter,
  moss,
  reed,
};

function buildVariant(kind: UnderstoryKind, individual: number, lod: number, words: Uint32Array): void {
  const writer = new PlantMeshWriter(UNDERSTORY_LODS[lod] as PlantTopology, words);
  const rng = createPrng(7919 * (UNDERSTORY_KINDS.indexOf(kind) + 1) + individual * 101 + lod);
  const top = kind === 'reed' ? 2.4 : kind === 'willow' ? 1.3 : 0.8;
  GROW[kind]({
    kind,
    individual,
    rng,
    near: lod === 0,
    put(group, spec, { yaw, out, rise, height = 0, twist = 0 }) {
      const outward: Vec3 = [Math.cos(yaw), 0, Math.sin(yaw)];
      const dir = normalize([outward[0] * Math.cos(rise), Math.sin(rise), outward[2] * Math.cos(rise)]);
      const across: Vec3 = [-outward[2], 0, outward[0]];
      const face = normalize([-outward[0] * Math.sin(rise), Math.cos(rise), -outward[2] * Math.sin(rise)]);
      const up = normalize(add([face[0] * Math.cos(twist), face[1] * Math.cos(twist), face[2] * Math.cos(twist)], across, Math.sin(twist)));
      // Roots reach a little below the surface so that nothing hovers on uneven ground
      const base: Vec3 = [outward[0] * out, height - 0.07, outward[2] * out];
      const tip = Math.min(1, (height + spec.length * Math.sin(rise)) / top);
      writer.card(group, {
        droop: 0.2,
        fold: 0,
        profile: [1],
        crownNormal: normalize([outward[0] * 0.35, 1, outward[2] * 0.35]),
        crownWeight: 0.55,
        visibility: [0.3, 1],
        phase: rng(),
        flex: [0, tip],
        ...spec,
        base,
        dir,
        up,
      });
    },
  });
}

export interface UnderstoryLibrary {
  readonly lods: readonly { readonly topology: PlantTopology; readonly words: Uint32Array }[];
}

export function buildUnderstoryLibrary(): UnderstoryLibrary {
  const lods = UNDERSTORY_LODS.map((topology, lod) => {
    const size = topology.vertexCount * VERTEX_WORDS;
    const words = new Uint32Array(size * UNDERSTORY_VARIANT_COUNT);
    UNDERSTORY_KINDS.forEach((kind, k) => {
      for (let i = 0; i < UNDERSTORY_INDIVIDUALS; i += 1) {
        const at = (k * UNDERSTORY_INDIVIDUALS + i) * size;
        buildVariant(kind, i, lod, words.subarray(at, at + size));
      }
    });
    return { topology, words };
  });
  return { lods };
}

export const understoryVariant = (kind: UnderstoryKind, individual: number): number =>
  UNDERSTORY_KINDS.indexOf(kind) * UNDERSTORY_INDIVIDUALS + individual;
