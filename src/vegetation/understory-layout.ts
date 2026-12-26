import { createPrng } from '../core/math.ts';
import { COVER_HALF_SPAN, type ForestLayout } from './forest-format.ts';
import { UNDERSTORY_INDIVIDUALS, understoryVariant, type UnderstoryKind } from './generator/understory-builder.ts';
import { colliderRadius } from './generator/tree-species.ts';
import { PlantInstanceTable } from './instance-table.ts';

export interface CanopyMap {
  readonly data: Uint8Array;
  readonly size: number;
  readonly halfSpan: number;
  /** Bytes per cell; crown cover is the first of them. */
  readonly stride: number;
}

export interface UnderstoryGround {
  sampleHeight(x: number, z: number): number;
  sampleNormal(x: number, z: number): { readonly x: number; readonly y: number; readonly z: number };
}

/** Plants are stored densest-first: a graphics mode draws the first `sparse` or all of them. */
export interface UnderstoryField {
  readonly table: PlantInstanceTable;
  readonly sparse: number;
}

export interface UnderstoryDensity {
  /** Plants per square metre of rich ground in the lighter and the fuller graphics mode. */
  readonly sparse: number;
  readonly full: number;
}

interface KindTraits {
  readonly scale: readonly [number, number];
  /** Above 1 the plant fades out earlier than the configured distance. */
  readonly range: number;
  /** How far the plant follows the slope instead of growing upright. */
  readonly settle: number;
  readonly height: number;
  readonly reach: number;
}

const TRAITS: Record<UnderstoryKind, KindTraits> = {
  meadow: { scale: [0.75, 1.3], range: 1.15, settle: 0.4, height: 0.75, reach: 0.5 },
  sedge: { scale: [0.75, 1.25], range: 1.05, settle: 0.3, height: 0.9, reach: 0.8 },
  fern: { scale: [0.7, 1.25], range: 1, settle: 0.35, height: 0.9, reach: 1.1 },
  bilberry: { scale: [0.75, 1.35], range: 1.05, settle: 0.5, height: 0.6, reach: 0.6 },
  willow: { scale: [0.7, 1.2], range: 0.8, settle: 0.1, height: 1.6, reach: 1.1 },
  nettle: { scale: [0.7, 1.15], range: 1, settle: 0.15, height: 1.1, reach: 0.6 },
  herb: { scale: [0.75, 1.35], range: 1.9, settle: 0.7, height: 0.4, reach: 0.4 },
  litter: { scale: [0.8, 1.35], range: 2, settle: 1, height: 0.12, reach: 0.9 },
  moss: { scale: [0.8, 1.9], range: 1.8, settle: 0.9, height: 0.25, reach: 0.4 },
  reed: { scale: [0.8, 1.12], range: 1, settle: 0, height: 2.7, reach: 1 },
};
const KINDS = Object.keys(TRAITS) as UnderstoryKind[];
const FOOT_PLANTS = 4;

const hash = (ix: number, iz: number): number => {
  const h = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  const m = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((m ^ (m >>> 16)) >>> 0) / 4294967296;
};

/** Smooth noise 0..1; plants of one kind gather in patches a few metres wide. */
function patches(x: number, z: number, metres: number, seed: number): number {
  const fx = x / metres + seed * 17.3;
  const fz = z / metres - seed * 9.1;
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const tx = fx - ix;
  const tz = fz - iz;
  const sx = tx * tx * (3 - 2 * tx);
  const sz = tz * tz * (3 - 2 * tz);
  const near = hash(ix, iz) * (1 - sx) + hash(ix + 1, iz) * sx;
  const far = hash(ix, iz + 1) * (1 - sx) + hash(ix + 1, iz + 1) * sx;
  return near * (1 - sz) + far * sz;
}

/** Growing places of every kind for the light, moisture and patch noise at one spot. */
function weigh(out: Float64Array, x: number, z: number, shade: number, wet: number): number {
  const light = 1 - shade;
  const patch = (metres: number, seed: number): number => Math.max(0, patches(x, z, metres, seed) * 2.4 - 0.7);
  const w: Partial<Record<UnderstoryKind, number>> = {
    meadow: light * light * (1.5 - wet) * (0.35 + patch(9, 1)),
    sedge: wet * wet * (0.35 + light) * (0.25 + patch(7, 2)) * 1.5,
    fern: (0.25 + shade) * wet * patch(8, 3) * 2.2,
    bilberry: (0.2 + shade) * (1.25 - wet) * patch(10, 4) * 1.7,
    willow: wet * wet * light * patch(13, 5) * 0.3,
    nettle: wet * (0.4 + light) * patch(11, 6) * 0.32,
    herb: 0.24 + 0.2 * patch(5, 7),
    litter: shade * shade * 1.5,
    moss: (0.1 + shade * wet) * 0.75,
  };
  let sum = 0;
  KINDS.forEach((k, i) => {
    sum += w[k] ?? 0;
    out[i] = sum;
  });
  return sum;
}

/** Collects the plants of one field; the fuller mode's extra plants go behind the sparse ones. */
class Collector {
  private readonly sparse: number[] = [];
  private readonly extra: number[] = [];
  private static readonly STRIDE = 14;

  add(kind: UnderstoryKind, x: number, z: number, ground: UnderstoryGround, rng: () => number, extra: boolean, health: number): void {
    const t = TRAITS[kind];
    const n = ground.sampleNormal(x, z);
    const scale = t.scale[0] + (t.scale[1] - t.scale[0]) * rng();
    const sway = kind === 'litter' ? 0 : 0.12;
    (extra ? this.extra : this.sparse).push(
      x, ground.sampleHeight(x, z), z, scale,
      rng() * Math.PI * 2, (n.x / n.y) * t.settle + (rng() - 0.5) * sway, (n.z / n.y) * t.settle + (rng() - 0.5) * sway,
      understoryVariant(kind, Math.floor(rng() * UNDERSTORY_INDIVIDUALS)),
      rng(), health * (0.6 + 0.4 * rng()), 0.92 + 0.16 * rng(), t.range * (0.8 + 0.75 * rng()),
      t.height * scale, t.reach * scale,
    );
  }

  finish(): UnderstoryField {
    const { STRIDE } = Collector;
    const sparse = this.sparse.length / STRIDE;
    const table = new PlantInstanceTable(sparse + this.extra.length / STRIDE);
    [this.sparse, this.extra].forEach((list, part) => {
      for (let i = 0; i < list.length; i += STRIDE) {
        table.set(part * sparse + i / STRIDE, list.slice(i, i + 12), list[i + 12] as number, list[i + 13] as number);
      }
    });
    return { table, sparse };
  }
}

/** Plants the ground cover: density from the site plan, kinds from light under the crowns and moisture. */
export function plantUnderstory(
  layout: ForestLayout,
  canopy: CanopyMap,
  ground: UnderstoryGround,
  density: UnderstoryDensity,
  radius: number,
): { cover: UnderstoryField; reeds: UnderstoryField } {
  const rng = createPrng(20260521);
  const cover = new Collector();
  const reeds = new Collector();
  const n = layout.coverSize;
  const sums = new Float64Array(KINDS.length);
  const at = (map: Uint8Array, x: number, z: number): number =>
    (map[Math.floor(z + COVER_HALF_SPAN) * n + Math.floor(x + COVER_HALF_SPAN)] ?? 0) / 255;
  const shadeAt = (x: number, z: number): number => {
    const cx = Math.floor(((x + canopy.halfSpan) / (canopy.halfSpan * 2)) * canopy.size);
    const cz = Math.floor(((z + canopy.halfSpan) / (canopy.halfSpan * 2)) * canopy.size);
    return (canopy.data[(cz * canopy.size + cx) * canopy.stride] ?? 0) / 255;
  };
  const cell = 1 / Math.sqrt(density.full);
  const share = density.sparse / density.full;
  for (let gz = -radius; gz < radius; gz += cell) {
    for (let gx = -radius; gx < radius; gx += cell) {
      const x = gx + rng() * cell;
      const z = gz + rng() * cell;
      if (x * x + z * z > radius * radius) continue;
      const reed = at(layout.reeds, x, z);
      if (reed > 0.04 && rng() < reed * 0.95) {
        reeds.add('reed', x, z, ground, rng, rng() > share, 0.75);
        continue;
      }
      if (rng() > at(layout.density, x, z)) continue;
      const shade = Math.min(1, shadeAt(x, z) * 1.25);
      const wet = at(layout.moisture, x, z);
      const pick = rng() * weigh(sums, x, z, shade, wet);
      const kind = KINDS[sums.findIndex((s) => pick < s)] ?? 'meadow';
      cover.add(kind, x, z, ground, rng, rng() > share, 0.55 + 0.45 * wet);
    }
  }
  // Moss, herbs and ferns gather at the foot of every trunk, where bark would otherwise meet bare soil
  for (const tree of layout.trees) {
    if (tree.x * tree.x + tree.z * tree.z > radius * radius) continue;
    if (rng() > at(layout.density, tree.x, tree.z) + 0.15) continue;
    const wet = at(layout.moisture, tree.x, tree.z);
    const start = rng() * Math.PI * 2;
    for (let i = 0; i < FOOT_PLANTS; i += 1) {
      const angle = start + ((i + rng() * 0.6) / FOOT_PLANTS) * Math.PI * 2;
      const out = colliderRadius(tree) + 0.02 + rng() * 0.12;
      const pick = rng();
      const kind = pick < 0.62 ? 'moss' : pick < 0.86 ? 'herb' : 'fern';
      cover.add(kind, tree.x + Math.cos(angle) * out, tree.z + Math.sin(angle) * out, ground, rng, i > 1, 0.6 + 0.4 * wet);
    }
  }
  return { cover: cover.finish(), reeds: reeds.finish() };
}
