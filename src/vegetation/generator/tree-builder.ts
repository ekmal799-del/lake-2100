import { createPrng } from '../../core/math.ts';
import { BOUGH_CELL, VERTEX_WORDS } from '../forest-format.ts';
import {
  add,
  cross,
  mixVec,
  normalize,
  pathLength,
  PlantMeshWriter,
  PlantTopology,
  scale,
  type Vec3,
} from './plant-mesh.ts';
import {
  INDIVIDUALS_PER_SPECIES,
  TREE_SPECIES,
  TREE_VARIANT_COUNT,
  type SpeciesSpec,
  type TreeIndividual,
} from './tree-species.ts';

const TRUNK = 0;
const BRANCH = 1;
const SPRAY = 2;

/** Part budgets per level of detail: 0 within ~20 m, 1 to ~60 m, 2 up to the impostor distance. */
export const TREE_LODS: readonly PlantTopology[] = [
  new PlantTopology([
    { kind: 'tube', count: 4, rings: 13, sides: 9 },
    { kind: 'tube', count: 112, rings: 4, sides: 4 },
    { kind: 'card', count: 1360, rows: 3, cols: 3 },
  ]),
  new PlantTopology([
    { kind: 'tube', count: 4, rings: 6, sides: 6 },
    { kind: 'tube', count: 60, rings: 2, sides: 3 },
    { kind: 'card', count: 480, rows: 3, cols: 2 },
  ]),
  new PlantTopology([
    { kind: 'tube', count: 4, rings: 4, sides: 4 },
    { kind: 'tube', count: 0, rings: 2, sides: 3 },
    { kind: 'card', count: 210, rows: 2, cols: 2 },
  ]),
];

interface Branch {
  readonly path: Vec3[];
  readonly radius: number;
  readonly phase: number;
  /** Relative size, used to keep the visually important branches on coarser levels. */
  readonly weight: number;
}

interface Spray {
  readonly base: Vec3;
  readonly dir: Vec3;
  readonly up: Vec3;
  readonly size: number;
  readonly phase: number;
  readonly flex: number;
  readonly cell: number;
}

interface Skeleton {
  readonly stems: { path: Vec3[]; radius: number }[];
  readonly branches: Branch[];
  readonly sprays: Spray[];
  /** Dense boughs along the branches: they carry the whole crown on the coarsest level. */
  readonly boughs: Spray[];
}

const rad = (deg: number): number => (deg * Math.PI) / 180;
const polar = (yaw: number, pitch: number): Vec3 => [
  Math.cos(yaw) * Math.cos(pitch),
  Math.sin(pitch),
  Math.sin(yaw) * Math.cos(pitch),
];

function stemPath(ind: TreeIndividual, rng: () => number, stem: number): Vec3[] {
  const n = 12;
  const pts: Vec3[] = [];
  const yaw = (stem / ind.stems) * Math.PI * 2 + rng() * 1.4;
  const spread = ind.stems > 1 ? 0.13 + rng() * 0.12 : 0;
  const height = ind.height * (stem === 0 ? 1 : 0.74 + rng() * 0.2);
  const p1 = rng() * 6.28;
  const p2 = rng() * 6.28;
  for (let i = 0; i <= n; i += 1) {
    const t = i / n;
    const wander = ind.crook * ind.height * t;
    const out = spread * height * Math.pow(t, 0.75) * 0.7 + (ind.stems > 1 ? ind.trunkRadius * 0.8 : 0);
    pts.push([
      Math.cos(yaw) * out + Math.sin(t * 4.2 + p1) * wander - Math.sin(p1) * wander * (1 - t),
      height * t - (i === 0 ? 0.35 : 0),
      Math.sin(yaw) * out + Math.cos(t * 3.4 + p2) * wander - Math.cos(p2) * wander * (1 - t),
    ]);
  }
  return pts;
}

function at(path: readonly Vec3[], t: number): Vec3 {
  const f = Math.min(Math.max(t, 0), 1) * (path.length - 1);
  const i = Math.min(path.length - 2, Math.floor(f));
  return mixVec(path[i] as Vec3, path[i + 1] as Vec3, f - i);
}

/** Point on the stem at height fraction t of the whole tree. */
const stemAt = (path: readonly Vec3[], t: number): Vec3 => at(path, t);

function branchPath(from: Vec3, dir: Vec3, length: number, sag: number): Vec3[] {
  const pts: Vec3[] = [];
  for (let i = 0; i <= 5; i += 1) {
    const t = i / 5;
    pts.push(add(add(from, dir, length * t), [0, -1, 0], sag * length * t * t));
  }
  return pts;
}

/** Whorled growth with flat branchlet sprays along both sides of each branch: spruce and larch. */
function growConifer(spec: SpeciesSpec, ind: TreeIndividual, rng: () => number): Skeleton {
  const stem = stemPath(ind, rng, 0);
  const branches: Branch[] = [];
  const sprays: Spray[] = [];
  const boughs: Spray[] = [];
  const crownH = ind.height * (1 - ind.crownBase);
  const perWhorl = 5;
  const whorls = Math.min(22, Math.max(12, Math.round(crownH / 0.95)));
  let yaw0 = rng() * 6.28;
  for (let w = 0; w < whorls; w += 1) {
    const t = Math.pow((w + 0.25) / whorls, 0.92);
    yaw0 += 0.73;
    for (let b = 0; b < perWhorl; b += 1) {
      const missing = rng() < ind.gaps;
      const reach = ind.crownRadius * spec.outline(t) * (0.78 + rng() * 0.36) * (missing ? 0.35 : 1);
      if (missing && rng() < 0.4) continue;
      const yaw = yaw0 + (b / perWhorl) * 6.283 + (rng() - 0.5) * 0.5;
      const tt = Math.min(0.985, Math.max(0, t + (rng() - 0.5) * (0.7 / whorls)));
      const pitch = rad(spec.branchAngle[0] + (spec.branchAngle[1] - spec.branchAngle[0]) * Math.pow(tt, 1.25) + (rng() - 0.5) * 12);
      const from = stemAt(stem, ind.crownBase + (1 - ind.crownBase) * tt);
      const dir = polar(yaw, pitch);
      const length = Math.max(0.28, reach / Math.max(0.45, Math.cos(pitch)));
      const path = branchPath(from, dir, length, spec.branchSag * (1 - tt * 0.6));
      const phase = rng();
      branches.push({ path, radius: 0.008 + length * 0.0105, phase, weight: length });
      const outward = polar(yaw, 0);
      const pairs = Math.max(1, Math.round(length / (spec.sprayLength * 0.44)));
      for (let k = 0; k < pairs; k += 1) {
        const s = pairs === 1 ? 0.45 : 0.2 + (0.74 * k) / (pairs - 1);
        for (const side of [-1, 1]) {
          if (rng() < 0.05 + ind.gaps * 0.4) continue;
          const p = at(path, s + (rng() - 0.5) * 0.06);
          const along = normalize(add(at(path, s + 0.08), at(path, s - 0.08), -1));
          const lateral = normalize(cross([0, 1, 0], along));
          const spread = 0.95 - 0.35 * s + (rng() - 0.5) * 0.25;
          const d = normalize(add(add(along, lateral, side * spread), [0, 1, 0], -0.1 - rng() * 0.18));
          sprays.push({
            base: p,
            dir: d,
            up: normalize(add([0, 1, 0], lateral, side * 0.28 + (rng() - 0.5) * 0.5)),
            size: spec.sprayLength * (0.62 + 0.36 * Math.sin(Math.PI * Math.min(1, s + 0.25))) * Math.min(1, 0.5 + length * 0.4) * (0.86 + rng() * 0.3),
            phase: phase + rng() * 0.12,
            flex: 0.3 + 0.7 * s,
            cell: Math.floor(rng() * 3),
          });
        }
      }
      const tip = at(path, 0.86);
      sprays.push({
        base: tip,
        dir: normalize(add(add(at(path, 1), at(path, 0.8), -1), [0, -1, 0], 0.05)),
        up: normalize(add([0, 1, 0], outward, 0.15)),
        size: spec.sprayLength * Math.min(1, 0.55 + length * 0.35) * (0.9 + rng() * 0.25),
        phase,
        flex: 1,
        cell: Math.floor(rng() * 3),
      });
      const chord = normalize(add(at(path, 1), at(path, 0), -1));
      const lateral = polar(yaw + Math.PI / 2, 0);
      for (const side of [-1, 1]) {
        boughs.push({
          base: at(path, 0.05 + rng() * 0.06),
          dir: normalize(add(add(chord, lateral, side * (0.16 + rng() * 0.16)), [0, -1, 0], spec.comb * 0.3)),
          up: normalize(add([0, 1, 0], lateral, side * (0.5 + rng() * 0.4))),
          size: (length * 0.96 + spec.sprayLength * 0.3) * (0.92 + rng() * 0.14),
          phase,
          flex: 0.6,
          cell: BOUGH_CELL,
        });
      }
      // Branchlets hanging from the branch like a comb close the gaps between whorls
      const combs = Math.round(length * spec.comb * 1.5);
      for (let k = 0; k < combs; k += 1) {
        const s = 0.28 + (0.6 * (k + rng() * 0.6)) / combs;
        sprays.push({
          base: at(path, s),
          dir: normalize(add(add([0, -1, 0], outward, 0.45 + rng() * 0.35), lateral, (rng() - 0.5) * 0.8)),
          up: normalize(add(add(outward, [0, 1, 0], 0.4), lateral, (rng() - 0.5) * 1.6)),
          size: spec.sprayLength * (0.8 + rng() * 0.35) * Math.min(1, 0.45 + length * 0.35),
          phase: phase + rng() * 0.1,
          flex: 0.4 + 0.6 * s,
          cell: Math.floor(rng() * 3),
        });
      }
    }
  }
  // Leader: upright shoots close the top
  for (let i = 0; i < 5; i += 1) {
    const p = stemAt(stem, 0.955 + i * 0.008);
    const yaw = i * 2.4 + yaw0;
    const s: Spray = {
      base: p,
      dir: normalize(add([0, 1, 0], polar(yaw, 0), i === 0 ? 0.05 : 0.45)),
      up: polar(yaw, 0.2),
      size: spec.sprayLength * (0.85 - i * 0.07),
      phase: rng(),
      flex: 1,
      cell: i % 3,
    };
    sprays.unshift(s);
    if (i < 3) boughs.unshift({ ...s, size: s.size * 1.25, cell: BOUGH_CELL });
  }
  return { stems: [{ path: stem, radius: ind.trunkRadius }], branches, sprays, boughs };
}

/** Limbs that fork into twigs filling a rounded crown: broadleaves and Scots pine. */
function growBroadleaf(spec: SpeciesSpec, ind: TreeIndividual, rng: () => number): Skeleton {
  const stems = Array.from({ length: ind.stems }, (_, i) => ({
    path: stemPath(ind, rng, i),
    radius: ind.trunkRadius * (i === 0 ? 1 : 0.75 + rng() * 0.2),
  }));
  const branches: Branch[] = [];
  const sprays: Spray[] = [];
  const boughs: Spray[] = [];
  const crownH = ind.height * (1 - ind.crownBase);
  const centre: Vec3 = [0, ind.height * ind.crownBase + crownH * 0.45, 0];
  const limbsPerStem = Math.round(26 / Math.sqrt(ind.stems));
  const twigSprays = Math.max(4, Math.round(900 / (limbsPerStem * ind.stems * 4.2)));

  const leafOut = (path: Vec3[], count: number, size: number, phase: number, from: number): void => {
    for (let k = 0; k < count; k += 1) {
      const s = from + (1 - from) * ((k + rng() * 0.8) / count);
      const p = at(path, s);
      const along = normalize(add(at(path, s + 0.1), at(path, s - 0.1), -1));
      const roll = k * 2.4 + rng() * 1.2;
      const side = normalize(cross(along, Math.abs(along[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
      const lift = cross(side, along);
      const around = add(scale(side, Math.cos(roll)), lift, Math.sin(roll) * 0.75);
      const outward = normalize(add(p, centre, -1));
      const d = normalize(add(add(add(along, around, 0.95), outward, 0.45), [0, 1, 0], 0.12 - spec.sprayDroop * 1.6));
      sprays.push({
        base: p,
        dir: d,
        up: normalize(add(add([0, 1, 0], outward, 0.6), around, 0.5 * (rng() - 0.5))),
        size: size * (0.72 + rng() * 0.42),
        phase: phase + rng() * 0.15,
        flex: 0.35 + 0.65 * s,
        cell: Math.floor(rng() * 3),
      });
    }
  };

  stems.forEach((stem, si) => {
    const h = at(stem.path, 1)[1];
    const base = (ind.height * ind.crownBase) / h;
    let yaw = rng() * 6.28 + si * 2.1;
    for (let i = 0; i < limbsPerStem; i += 1) {
      const t = (i + 0.4) / limbsPerStem;
      yaw += 2.4 + (rng() - 0.5) * 0.6;
      if (rng() < ind.gaps) continue;
      const from = at(stem.path, base + (1 - base) * t * 0.94);
      const pitch = rad(spec.branchAngle[0] + (spec.branchAngle[1] - spec.branchAngle[0]) * t + (rng() - 0.5) * 16);
      const reach = (ind.crownRadius / Math.pow(ind.stems, 0.35)) * spec.outline(t) * (0.7 + rng() * 0.34);
      const length = Math.max(0.5, reach / Math.max(0.42, Math.cos(pitch)) * 0.92);
      const dir = polar(yaw, pitch);
      const path = branchPath(from, dir, length, spec.branchSag * 0.6);
      const phase = rng();
      branches.push({ path, radius: Math.min(stem.radius * 0.42, 0.012 + length * 0.0135), phase, weight: length * 2 });
      const forks = length > 1.1 ? 3 : 2;
      for (let f = 0; f < forks; f += 1) {
        const s = 0.42 + (0.46 * f) / Math.max(1, forks - 1);
        const p = at(path, s);
        const turn = (f % 2 ? 1 : -1) * (0.6 + rng() * 0.5);
        const fd = polar(yaw + turn, pitch * 0.7 + (rng() - 0.4) * 0.7);
        const fl = length * (0.52 - 0.12 * f) * (0.8 + rng() * 0.4);
        const fp = branchPath(p, fd, fl, spec.branchSag);
        branches.push({ path: fp, radius: 0.006 + fl * 0.0085, phase: phase + 0.1 * f, weight: fl });
        leafOut(fp, twigSprays, spec.sprayLength, phase + 0.1 * f, 0.18);
        boughs.push({
          base: at(fp, 0.35),
          dir: normalize(add(add(add(at(fp, 1), at(fp, 0), -1), polar(yaw - turn * 1.6, 0.2), 0.7 * fl), [0, -1, 0], spec.sprayDroop * fl)),
          up: normalize(add(add(normalize(add(p, centre, -1)), polar(yaw + 1.6, 0), 1.7 * (rng() - 0.5)), [0, 1, 0], 0.35)),
          size: spec.sprayLength * (1.15 + rng() * 0.4),
          phase,
          flex: 0.7,
          cell: BOUGH_CELL,
        });
        boughs.push({
          base: at(fp, 0.1),
          dir: normalize(add(add(at(fp, 1), at(fp, 0), -1), [0, -1, 0], spec.sprayDroop * 0.8)),
          up: normalize(add(add(p, centre, -1), [0, 1, 0], 0.8)),
          size: Math.min(1.75, Math.max(1.1, fl * 0.8 + spec.sprayLength * 0.7)),
          phase,
          flex: 0.7,
          cell: BOUGH_CELL,
        });
      }
      leafOut(path, twigSprays + 1, spec.sprayLength, phase, 0.4);
      boughs.push({
        base: at(path, 0.42),
        dir: normalize(add(add(at(path, 1), at(path, 0.3), -1), [0, -1, 0], spec.sprayDroop * 0.6)),
        up: normalize(add(add(at(path, 0.8), centre, -1), [0, 1, 0], 0.8)),
        size: Math.min(1.8, Math.max(1.15, length * 0.5 + spec.sprayLength * 0.8)),
        phase,
        flex: 0.7,
        cell: BOUGH_CELL,
      });
    }
  });
  return { stems, branches, sprays, boughs };
}

/** Dead spruce: broken top, bare drooping branch stubs, no needles. */
function growSnag(spec: SpeciesSpec, ind: TreeIndividual, rng: () => number): Skeleton {
  const living = growConifer(spec, ind, rng);
  const branches = living.branches
    .filter((b) => rng() > ind.gaps * 0.7 && (b.path[0] as Vec3)[1] < ind.height * 0.96)
    .map((b) => {
      const keep = 0.35 + rng() * 0.65;
      return { ...b, path: b.path.map((_, i) => at(b.path, (i / (b.path.length - 1)) * keep)), radius: 0.014 + b.radius * 1.35, weight: b.weight * keep };
    });
  return { stems: living.stems, branches, sprays: [], boughs: [] };
}

function grow(spec: SpeciesSpec, ind: TreeIndividual): Skeleton {
  const rng = createPrng(ind.seed);
  if (spec.habit === 'conifer') return growConifer(spec, ind, rng);
  if (spec.habit === 'broadleaf') return growBroadleaf(spec, ind, rng);
  return growSnag(spec, ind, rng);
}

const CELL_UV = (cell: number): [number, number, number, number] => {
  const u = (cell % 2) * 0.5;
  const v = Math.floor(cell / 2) * 0.5;
  const pad = 2 / 1024;
  return [u + pad, v + pad, u + 0.5 - pad, v + 0.5 * 0.985];
};

function crownVisibility(p: Vec3, ind: TreeIndividual, spec: SpeciesSpec): number {
  const t = (p[1] / ind.height - ind.crownBase) / (1 - ind.crownBase);
  const edge = ind.crownRadius * spec.outline(Math.min(1, Math.max(0, t)));
  const r = Math.min(1.1, Math.hypot(p[0], p[2]) / Math.max(0.3, edge));
  const radial = 0.22 + 0.78 * Math.pow(r, 1.35);
  return Math.min(1, radial * (0.66 + 0.34 * Math.min(1, Math.max(0, t))) + 0.25 * Math.max(0, t - 0.7));
}

/** Evenly thins a list to `max` entries while keeping its order. */
function thin<T>(items: readonly T[], max: number): T[] {
  if (items.length <= max) return [...items];
  return Array.from({ length: max }, (_, i) => items[Math.floor(((i + 0.5) * items.length) / max)] as T);
}

/** Without needles the branches are the whole crown: two crossed strips each where tubes cost too much. */
function writeBareBranches(out: PlantMeshWriter, spec: SpeciesSpec, branches: readonly Branch[]): void {
  for (const b of branches) {
    const base = at(b.path, 0);
    const chord = add(at(b.path, 1), base, -1);
    const dir = normalize(chord);
    const lateral = normalize(cross([0, 1, 0], dir));
    for (const up of [lateral, normalize(cross(dir, lateral))]) {
      out.card(SPRAY, {
        base,
        dir,
        up,
        length: Math.hypot(...chord),
        width: b.radius * 2,
        droop: 0,
        fold: 0,
        layer: spec.barkLayer,
        cell: [0, 0, 0.2, 1],
        profile: [1, 0.3],
        crownNormal: [0, 1, 0],
        crownWeight: 0.4,
        visibility: [0.6, 0.85],
        phase: b.phase,
        flex: [0, 0.6],
      });
    }
  }
}

function writeLod(lod: number, out: PlantMeshWriter, spec: SpeciesSpec, ind: TreeIndividual, sk: Skeleton): void {
  const topology = TREE_LODS[lod] as PlantTopology;
  for (const stem of sk.stems) {
    const flare = ind.trunkRadius * 0.6;
    const len = pathLength(stem.path);
    const broken = spec.habit === 'snag' ? 0.24 : 0.02;
    out.tube(TRUNK, {
      path: stem.path,
      radius: (t) => stem.radius * (Math.pow(1 - t, 0.82) * (1 - broken) + broken) + flare * Math.exp((-t * len) / 0.42),
      layer: spec.barkLayer,
      vPerMetre: 1 / 1.35,
      uRepeat: Math.max(1, Math.round((stem.radius * Math.PI * 2) / 0.95)),
      visibility: (t) => (spec.habit === 'snag' ? 0.95 : 0.9 - 0.5 * Math.min(1, Math.max(0, (t - ind.crownBase * 0.8) * 4))),
      phase: 0,
      flex: () => 0,
      ringPower: lod === 0 ? 1.75 : 1,
      profile: (a, t) => 1 + (0.1 * Math.sin(a * 3 + ind.seed) + 0.07 * Math.sin(a * 5 + ind.seed * 1.7)) * (0.35 + Math.exp((-t * len) / 0.6) * 1.6),
    });
  }
  const branchMax = topology.groups[BRANCH]?.count ?? 0;
  const byWeight = [...sk.branches].sort((a, b) => b.weight - a.weight).slice(0, branchMax);
  for (const b of byWeight) {
    out.tube(BRANCH, {
      path: b.path,
      radius: (t) => b.radius * (1 - 0.82 * t),
      layer: spec.barkLayer,
      vPerMetre: 1 / 0.9,
      uRepeat: 1,
      visibility: (t) => 0.34 + 0.5 * t,
      phase: b.phase,
      flex: (t) => t * t * 0.8,
    });
  }
  if (branchMax === 0 && spec.habit === 'snag') writeBareBranches(out, spec, sk.branches);
  const sprayMax = topology.groups[SPRAY]?.count ?? 0;
  // Boughs fill the crown at every level; the finer twigs that break up its surface are thinned first
  const boughs = thin(sk.boughs, sprayMax);
  const twigs = thin(sk.sprays, sprayMax - boughs.length);
  // Fewer twigs are drawn larger so that the crown keeps its leaf area
  const twigScale = Math.min(1.7, Math.pow(sk.sprays.length / Math.max(1, twigs.length), 0.45));
  for (const s of [...boughs, ...twigs]) {
    const dense = s.cell === BOUGH_CELL;
    const farScale = spec.habit === 'broadleaf' ? 1.34 : 1.08;
    const length = dense ? s.size * (lod === 2 ? farScale : 1) : s.size * twigScale;
    const tip = add(s.base, s.dir, length * 0.7);
    const axisY = Math.min(Math.max(tip[1] - ind.crownRadius * 0.55, ind.height * ind.crownBase), ind.height * 0.86);
    const crownNormal = normalize(add(tip, [0, axisY, 0], -1));
    const visBase = crownVisibility(s.base, ind, spec);
    out.card(SPRAY, {
      base: add(s.base, s.dir, -0.04 * length),
      dir: s.dir,
      up: s.up,
      length,
      width: length * (dense ? 0.92 : spec.sprayAspect),
      droop: spec.sprayDroop * (lod === 2 ? 0.4 : 1),
      fold: lod === 0 ? 0.26 : 0,
      layer: spec.foliageLayer,
      cell: CELL_UV(s.cell),
      profile: dense ? [1, 1] : spec.sprayProfile,
      crownNormal,
      crownWeight: lod === 0 ? 0.5 : 0.62,
      visibility: [visBase * (dense ? 0.7 : 0.85), crownVisibility(tip, ind, spec) * (dense ? 0.85 : 1)],
      phase: s.phase,
      flex: [s.flex * 0.55, s.flex],
    });
  }
}

export interface TreeLibrary {
  /** Per level of detail: all variants back to back, `vertexCount * VERTEX_WORDS` words each. */
  readonly lods: readonly { readonly topology: PlantTopology; readonly words: Uint32Array }[];
}

export function buildTreeLibrary(): TreeLibrary {
  const lods = TREE_LODS.map((topology) => ({
    topology,
    words: new Uint32Array(topology.vertexCount * VERTEX_WORDS * TREE_VARIANT_COUNT),
  }));
  TREE_SPECIES.forEach((spec, si) => {
    spec.individuals.forEach((ind, ii) => {
      const skeleton = grow(spec, ind);
      const variant = si * INDIVIDUALS_PER_SPECIES + ii;
      lods.forEach(({ topology, words }, lod) => {
        const size = topology.vertexCount * VERTEX_WORDS;
        writeLod(lod, new PlantMeshWriter(topology, words.subarray(variant * size, (variant + 1) * size)), spec, ind, skeleton);
      });
    });
  });
  return { lods };
}
