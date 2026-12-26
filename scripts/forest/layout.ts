/**
 * Plants the forest: tree positions and species by terrain, moisture and site plan, fallen wood, and
 * the cover map that drives the undergrowth.
 *
 * Usage: node scripts/forest/layout.ts   (after generate-terrain.mjs)
 * Output: src/assets/forest/forest-layout.dat. Fails if the walking area is not closed naturally.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { WORLD_CONSTANTS } from '../../src/config/types.ts';
import { createPrng } from '../../src/core/math.ts';
import { FIXED_CAMERA_VIEWS } from '../../src/debug/camera-views.ts';
import {
  COVER_HALF_SPAN,
  encodeRecord,
  FLAG_THICKET,
  LAYOUT_HEADER_WORDS,
  LAYOUT_MAGIC,
  LAYOUT_RECORD_BYTES,
  type PlantRecord,
} from '../../src/vegetation/forest-format.ts';
import { colliderRadius } from '../../src/vegetation/generator/tree-species.ts';
import { INDIVIDUALS_PER_SPECIES, TREE_SPECIES, type SpeciesId } from '../../src/vegetation/generator/tree-species.ts';
import { DEADWOOD_LOGS, DEADWOOD_VARIANTS } from '../../src/vegetation/generator/deadwood.ts';
import { DWELLING_SITES, fbm, lakeOutlineMetric, pathCentreOffset, smoothstep, streamDistanceAndT } from '../site-shape.mjs';
import { flood, walkableSlope, type Obstacle } from './walk-area.ts';

const HALF = 420;
const GRID = 1024;
const MIN_H = -12;
const MAX_H = 72;
const file = readFileSync('src/assets/terrain/heightfield.bin');
const raw = new Uint16Array(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));

function heightAt(x: number, z: number): number {
  const u = (Math.min(1, Math.max(0, (x + HALF) / (2 * HALF)))) * (GRID - 1);
  const v = (Math.min(1, Math.max(0, (z + HALF) / (2 * HALF)))) * (GRID - 1);
  const i = Math.min(GRID - 2, Math.floor(u));
  const j = Math.min(GRID - 2, Math.floor(v));
  const fx = u - i;
  const fz = v - j;
  const at = (a: number, b: number): number => MIN_H + (raw[b * GRID + a]! / 65535) * (MAX_H - MIN_H);
  return (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fz) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fz;
}

function slopeDeg(x: number, z: number, e = 1.6): number {
  return (Math.atan(Math.hypot(heightAt(x + e, z) - heightAt(x - e, z), heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e)) * 180) / Math.PI;
}

const rng = createPrng(21004);

/** 0 where a view or a building needs open ground, 1 where the site plan leaves the forest alone. */
function siteOpenness(x: number, z: number, shore: number): number {
  const bx = Math.max(0, -52 - x, x - 12);
  const bz = Math.max(0, 60 - z, z - 92);
  let keep = smoothstep(0, 7, Math.hypot(bx, bz));
  for (const [dx, dz] of DWELLING_SITES as [number, number][]) keep = Math.min(keep, smoothstep(9.5, 13, Math.hypot(x - dx, z - dz)));
  keep = Math.min(keep, smoothstep(8, 12, Math.hypot(Math.max(0, -121 - x, x + 104), z - 30)));
  for (const view of FIXED_CAMERA_VIEWS.slice(0, 8)) {
    const [vx, , vz] = view.position;
    const [lx, , lz] = view.lookAt;
    const d = Math.hypot(x - vx, z - vz);
    keep = Math.min(keep, smoothstep(3.2, 5.5, d));
    if (d > 70 || shore < 0) continue;
    const off = Math.abs(Math.atan2((x - vx) * (lz - vz) - (z - vz) * (lx - vx), (x - vx) * (lx - vx) + (z - vz) * (lz - vz)));
    keep = Math.min(keep, Math.max(smoothstep(0.36, 0.62, off), smoothstep(52, 70, d)));
  }
  return keep;
}

interface Site {
  readonly shore: number;
  readonly pathDist: number;
  readonly stream: number;
  readonly slope: number;
  readonly h: number;
}

function siteAt(x: number, z: number): Site {
  const shore = lakeOutlineMetric(x, z);
  return { shore, pathDist: Math.abs(shore - pathCentreOffset(x, z)), stream: streamDistanceAndT(x, z).dist, slope: slopeDeg(x, z), h: heightAt(x, z) };
}

function treeDensity(x: number, z: number, s: Site): number {
  if (s.shore < 1.4 || s.pathDist < 3.6 || s.stream < 3.4 || s.h < 0.35) return 0;
  let d = smoothstep(47, 35, s.slope) * siteOpenness(x, z, s.shore);
  const inside = s.shore < pathCentreOffset(x, z);
  if (inside) {
    // Lakeside strip: clusters with wide gaps, so the path keeps its views across the water
    d *= 0.85 * smoothstep(0.0, 0.2, fbm(x * 0.031 + 7.1, z * 0.031 - 2.3, 3));
  } else {
    const glade = smoothstep(0.2, 0.36, fbm(x * 0.0125 - 3.7, z * 0.0125 + 5.9, 3));
    d *= 1 - 0.93 * glade * smoothstep(16, 30, s.shore);
    d *= 0.45 + 0.55 * smoothstep(12, 26, s.shore);
  }
  return d * smoothstep(66, 54, s.h);
}

const SPECIES_INDEX = Object.fromEntries(TREE_SPECIES.map((s, i) => [s.id, i])) as Record<SpeciesId, number>;

function pickVariant(x: number, z: number, s: Site): number {
  const wet = Math.max(smoothstep(30, 9, s.shore), smoothstep(18, 6, s.stream));
  const high = smoothstep(14, 44, s.h);
  const dry = Math.max(smoothstep(24, 38, s.slope), smoothstep(30, 12, Math.hypot(x + 92, z + 14)));
  const patch = (k: number): number => Math.exp(2.6 * fbm(x * 0.017 + k * 13.7, z * 0.017 - k * 9.1, 3));
  const weights: [SpeciesId, number][] = [
    ['spruce', (2.6 + 1.6 * high) * (1 - 0.82 * wet) * patch(1)],
    ['larch', (0.55 + 1.5 * high) * (1 - 0.9 * wet) * patch(2)],
    ['pine', (0.4 + 2.2 * dry) * (1 - 0.7 * wet) * patch(3)],
    ['birch', (0.55 + 1.9 * wet) * (1 - 0.72 * high) * patch(4)],
    ['alder', (0.02 + 3.0 * wet) * (1 - high) * patch(5)],
    ['maple', (0.85 + 0.1 * wet) * (1 - 0.86 * high) * (1 - 0.8 * dry) * patch(6)],
  ];
  let pick = rng() * weights.reduce((a, [, w]) => a + w, 0);
  let id: SpeciesId = 'spruce';
  for (const [name, w] of weights) {
    id = name;
    pick -= w;
    if (pick <= 0) break;
  }
  // Dead trees stay among the living ones near the walker; alone on a far ridge they read as masts
  if ((id === 'spruce' || id === 'larch') && rng() < 0.045 && Math.hypot(x, z) < 205) id = 'snag';
  const young = 0.17 + 0.3 * smoothstep(0.02, 0.3, fbm(x * 0.03 + 1.9, z * 0.03 + 8.8, 2));
  const r = rng();
  const age = r < young ? 0 : r < young + 0.36 ? 1 : r < young + 0.36 + 0.31 ? 2 : 3;
  return SPECIES_INDEX[id] * INDIVIDUALS_PER_SPECIES + age;
}

const speciesOf = (v: number) => TREE_SPECIES[Math.floor(v / INDIVIDUALS_PER_SPECIES)]!;
const individualOf = (v: number) => speciesOf(v).individuals[v % INDIVIDUALS_PER_SPECIES]!;

/** Uniform bucket grid for spacing queries. */
class Buckets {
  private readonly cells = new Map<number, { x: number; z: number; r: number }[]>();
  private readonly size = 6;
  private key(i: number, j: number): number {
    return (i + 100) * 1000 + (j + 100);
  }
  add(x: number, z: number, r: number): void {
    const k = this.key(Math.floor(x / this.size), Math.floor(z / this.size));
    const list = this.cells.get(k);
    if (list) list.push({ x, z, r });
    else this.cells.set(k, [{ x, z, r }]);
  }
  free(x: number, z: number, r: number): boolean {
    const i = Math.floor(x / this.size);
    const j = Math.floor(z / this.size);
    for (let a = i - 1; a <= i + 1; a += 1)
      for (let b = j - 1; b <= j + 1; b += 1)
        for (const o of this.cells.get(this.key(a, b)) ?? []) if (Math.hypot(o.x - x, o.z - z) < o.r + r) return false;
    return true;
  }
}

const trees: PlantRecord[] = [];
const taken = new Buckets();

/** Neighbours grown from the same individual, by cell of SIBLING_RANGE metres. */
const siblings = new Map<string, PlantRecord[]>();
const SIBLING_RANGE = 14;

/** A turn that no nearby copy of the same individual and size already shows. */
function distinctYaw(x: number, z: number, variant: number, scale: number): number {
  const near: PlantRecord[] = [];
  const i = Math.floor(x / SIBLING_RANGE);
  const j = Math.floor(z / SIBLING_RANGE);
  for (let a = i - 1; a <= i + 1; a += 1)
    for (let b = j - 1; b <= j + 1; b += 1)
      for (const o of siblings.get(`${variant},${a},${b}`) ?? [])
        if (Math.hypot(o.x - x, o.z - z) < SIBLING_RANGE && Math.abs(o.scale / scale - 1) < 0.1) near.push(o);
  let best = 0;
  let bestTurn = -1;
  for (let k = 0; k < 10; k += 1) {
    const yaw = rng() * Math.PI * 2;
    const turn = near.reduce((m, o) => Math.min(m, Math.abs(((o.yaw - yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI)), Math.PI);
    if (turn > bestTurn) [best, bestTurn] = [yaw, turn];
    if (turn > 0.8) break;
  }
  return best;
}

function plant(x: number, z: number, variant: number, scale: number, flags = 0): void {
  const slope = slopeDeg(x, z, 3);
  const downhill = Math.atan2(-(heightAt(x, z + 3) - heightAt(x, z - 3)), -(heightAt(x + 3, z) - heightAt(x - 3, z)));
  const steep = slope > 18;
  const record: PlantRecord = {
    x,
    z,
    variant,
    scale,
    yaw: distinctYaw(x, z, variant, scale),
    leanYaw: steep ? downhill + (rng() - 0.5) * 1.4 : rng() * Math.PI * 2,
    lean: Math.min(0.15, Math.pow(rng(), 2.2) * 0.075 + (steep ? 0.02 : 0)),
    hue: rng(),
    health: Math.min(1, 0.45 + 0.55 * Math.pow(rng(), 0.5)),
    flags,
  };
  trees.push(record);
  const key = `${variant},${Math.floor(x / SIBLING_RANGE)},${Math.floor(z / SIBLING_RANGE)}`;
  const list = siblings.get(key);
  if (list) list.push(record);
  else siblings.set(key, [record]);
}

// 1. Thickets first: they close every way out of the 230 m walking area that slope leaves open
const { walkRadiusM, maxSlopeDeg, capsuleRadiusM, startPosition } = WORLD_CONSTANTS;
const START: [number, number] = [startPosition[0], startPosition[2]];
const walkable = walkableSlope(heightAt, maxSlopeDeg);
const openArea = flood(START, 240, 1, walkable, [], capsuleRadiusM);
const THICKET_MIX: readonly SpeciesId[] = ['spruce', 'spruce', 'spruce', 'larch', 'pine', 'maple', 'alder'];
/** Thickets follow an irregular line inside the hard radius so that they never read as a hedge. */
const thicketLine = (a: number): number => Math.min(walkRadiusM - 7, walkRadiusM - 19 + 26 * fbm(Math.cos(a) * 2.6 + 4, Math.sin(a) * 2.6 - 7, 3));
const N1 = openArea.size;
const leaks = new Uint8Array(N1 * N1);
{
  // Ground between the line and the hard radius from which a walker could step past the radius
  const inBand = (k: number): boolean => {
    const x = (k % N1) - 240;
    const z = Math.floor(k / N1) - 240;
    const r = Math.hypot(x, z);
    return openArea.mask[k] === 1 && r > thicketLine(Math.atan2(z, x)) - 2 && r <= walkRadiusM;
  };
  const queue: number[] = [];
  for (let k = 0; k < N1 * N1; k += 1) {
    if (inBand(k) && Math.hypot((k % N1) - 240, Math.floor(k / N1) - 240) > walkRadiusM - 1.5) {
      leaks[k] = 1;
      queue.push(k);
    }
  }
  while (queue.length) {
    const c = queue.pop()!;
    for (const n of [c - 1, c + 1, c - N1, c + N1]) if (!leaks[n] && inBand(n)) queue.push(((leaks[n] = 1), n));
  }
}
const leaking = (x: number, z: number): boolean => {
  for (let dz = -2; dz <= 2; dz += 1) for (let dx = -2; dx <= 2; dx += 1) if (leaks[(Math.round(z) + 240 + dz) * N1 + Math.round(x) + 240 + dx]) return true;
  return false;
};
for (let row = 0; row < 3; row += 1) {
  const step = 1.75 / walkRadiusM;
  for (let a = row * step * 0.5; a < Math.PI * 2; a += step) {
    const r = thicketLine(a) + row * 1.7 + (rng() - 0.5) * 0.5;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (!leaking(x, z)) continue;
    const young = THICKET_MIX[Math.floor(rng() * THICKET_MIX.length)]!;
    plant(x, z, SPECIES_INDEX[young] * INDIVIDUALS_PER_SPECIES, 0.62 + rng() * 0.62, FLAG_THICKET);
    taken.add(x, z, 0.9);
  }
}
const thicketCount = trees.length;

// 2. The forest itself, by dart throwing over a jittered grid in random order
const CELL = 2.1;
const side = Math.floor((HALF * 2 - 8) / CELL);
const order = Array.from({ length: side * side }, (_, i) => i);
for (let i = order.length - 1; i > 0; i -= 1) {
  const j = Math.floor(rng() * (i + 1));
  [order[i], order[j]] = [order[j]!, order[i]!];
}
for (const c of order) {
  const x = -HALF + 4 + ((c % side) + rng()) * CELL;
  const z = -HALF + 4 + (Math.floor(c / side) + rng()) * CELL;
  const s = siteAt(x, z);
  if (rng() > treeDensity(x, z, s)) continue;
  const variant = pickVariant(x, z, s);
  const scale = 0.8 + rng() * 0.44;
  const ind = individualOf(variant);
  const space = Math.max(0.9, ind.crownRadius * scale * (Math.hypot(x, z) > 270 ? 1.2 : 1) * (speciesOf(variant).habit === 'conifer' ? 0.76 : 0.8));
  // Crowns may lean over the path, trunks may not crowd it
  if (s.pathDist < 2.6 + ind.crownRadius * scale * 0.55 && s.shore > pathCentreOffset(x, z) && ind.crownBase < 0.12) continue;
  if (!taken.free(x, z, space)) continue;
  taken.add(x, z, space);
  plant(x, z, variant, scale);
}

// 3. Fallen trunks and stumps, more of them where the path passes
const deadwood: PlantRecord[] = [];
const wood = new Buckets();
for (let tries = 0; tries < 60000 && deadwood.length < 380; tries += 1) {
  const a = rng() * Math.PI * 2;
  const r = Math.sqrt(rng()) * 245;
  const x = Math.cos(a) * r;
  const z = Math.sin(a) * r;
  const s = siteAt(x, z);
  if (s.shore < 3 || s.pathDist < 4.4 || s.stream < 5 || s.slope > 27 || s.h < 0.6) continue;
  if (siteOpenness(x, z, s.shore) < 0.9 || rng() > (s.pathDist < 22 ? 1 : 0.3)) continue;
  const variant = Math.floor(rng() * DEADWOOD_VARIANTS.length);
  const log = variant < DEADWOOD_LOGS;
  const scale = 0.75 + rng() * 0.5;
  // Logs settle roughly across the slope
  const uphill = Math.atan2(heightAt(x, z + 2) - heightAt(x, z - 2), heightAt(x + 2, z) - heightAt(x - 2, z));
  const yaw = s.slope > 9 ? uphill + Math.PI / 2 + (rng() - 0.5) * 0.7 : rng() * Math.PI * 2;
  const half = log ? (DEADWOOD_VARIANTS[variant]!.length * scale) / 2 : 0.3;
  let clear = wood.free(x, z, 3);
  for (let k = -1; k <= 1 && clear; k += 0.25) {
    const px = x + Math.cos(yaw) * half * k;
    const pz = z + Math.sin(yaw) * half * k;
    const ps = siteAt(px, pz);
    clear = ps.shore > 1.5 && ps.pathDist > 3 && trees.every((t) => Math.abs(t.x - px) > 1.1 || Math.abs(t.z - pz) > 1.1);
  }
  if (!clear) continue;
  wood.add(x, z, 3);
  deadwood.push({ x, z, variant, scale, yaw, leanYaw: 0, lean: 0, hue: rng(), health: rng(), flags: 0 });
}

// 4. The walking area must now be closed: nobody gets within a step of the hard radius
const obstacles: Obstacle[] = trees.map((t) => ({ x: t.x, z: t.z, r: colliderRadius(t) }));
const closed = flood(START, 240, 0.25, walkable, obstacles, capsuleRadiusM);
let farthest = 0;
for (let k = 0; k < closed.mask.length; k += 1) {
  if (!closed.mask[k]) continue;
  const x = (k % closed.size) * 0.25 - 240;
  const z = Math.floor(k / closed.size) * 0.25 - 240;
  farthest = Math.max(farthest, Math.hypot(x, z));
}
if (farthest > walkRadiusM - 1) throw new Error(`Walking area leaks: a walker can reach r = ${farthest.toFixed(1)} m`);

// 5. Cover map for the undergrowth
const N = COVER_HALF_SPAN * 2;
const density = new Uint8Array(N * N);
const moisture = new Uint8Array(N * N);
const reeds = new Uint8Array(N * N);
for (let j = 0; j < N; j += 1) {
  for (let i = 0; i < N; i += 1) {
    const x = i + 0.5 - COVER_HALF_SPAN;
    const z = j + 0.5 - COVER_HALF_SPAN;
    const s = siteAt(x, z);
    const wet = Math.max(smoothstep(15, 1, s.shore), smoothstep(13, 3, s.stream), 0.5 + 0.9 * fbm(x * 0.02 + 4.2, z * 0.02 - 6.6, 3) - s.h * 0.008);
    const landing = smoothstep(4.5, 8, Math.hypot(Math.max(0, -121 - x, x + 104), z - 30));
    const d =
      smoothstep(0.7, 2.2, s.shore + 1.1 * fbm(x * 0.12, z * 0.12, 2)) *
      smoothstep(1.35, 3.1, s.pathDist) *
      smoothstep(1.6, 3.6, s.stream) *
      smoothstep(44, 31, s.slope) *
      smoothstep(0.18, 0.5, s.h) *
      landing;
    const bed = Math.exp(-(((x + 60) / 33) ** 2) - ((z + 60) / 21) ** 2) * 1.7;
    const reed = smoothstep(-6.5, -4.5, s.shore) * smoothstep(1.3, 0.2, s.shore) * smoothstep(-1.15, -0.8, s.h) * smoothstep(0.35, 0.1, s.h);
    density[j * N + i] = Math.round(255 * d);
    moisture[j * N + i] = Math.round(255 * Math.min(1, Math.max(0, wet)));
    reeds[j * N + i] = Math.round(255 * reed * Math.min(1, bed * smoothstep(-0.35, 0.05, fbm(x * 0.09, z * 0.09, 2) + bed - 0.45)));
  }
}

const records = [...trees, ...deadwood];
const bytes = new Uint8Array(LAYOUT_HEADER_WORDS * 4 + records.length * LAYOUT_RECORD_BYTES + N * N * 3);
new Uint32Array(bytes.buffer, 0, LAYOUT_HEADER_WORDS).set([LAYOUT_MAGIC, trees.length, deadwood.length, N]);
const view = new DataView(bytes.buffer);
records.forEach((r, i) => encodeRecord(view, LAYOUT_HEADER_WORDS * 4 + i * LAYOUT_RECORD_BYTES, r));
const cover = LAYOUT_HEADER_WORDS * 4 + records.length * LAYOUT_RECORD_BYTES;
bytes.set(density, cover);
bytes.set(moisture, cover + N * N);
bytes.set(reeds, cover + N * N * 2);
const packed = gzipSync(bytes, { level: 9 });
writeFileSync(`${process.env.FOREST_OUT_DIR ?? 'src/assets/forest'}/forest-layout.dat`, packed);

const per = TREE_SPECIES.map((s, i) => `${s.id} ${trees.filter((t) => Math.floor(t.variant / INDIVIDUALS_PER_SPECIES) === i).length}`);
console.log(`trees ${trees.length} (${thicketCount} in thickets): ${per.join(', ')}`);
const band = [0, 0];
for (let a = 0; a < 720; a += 1) {
  const t = (a / 720) * Math.PI * 2;
  band[0] += openArea.at(Math.cos(t) * 229, Math.sin(t) * 229) ? 1 : 0;
}
console.log(`bearings open at 229 m before planting: ${((band[0]! / 720) * 100).toFixed(0)} %`);
console.log(`within 230 m: ${trees.filter((t) => Math.hypot(t.x, t.z) < 230).length}; deadwood ${deadwood.length}`);
console.log(`walker reaches r = ${farthest.toFixed(1)} m; ${(packed.length / 1e3).toFixed(0)} KB`);
