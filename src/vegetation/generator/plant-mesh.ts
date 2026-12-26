import { encodeVertex, VERTEX_WORDS, type PlantVertex } from '../forest-format.ts';

export type Vec3 = readonly [number, number, number];

export const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const normalize = (a: Vec3): Vec3 => scale(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));
export const mixVec = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

export interface TubeGroup {
  readonly kind: 'tube';
  readonly count: number;
  readonly rings: number;
  readonly sides: number;
}
export interface CardGroup {
  readonly kind: 'card';
  readonly count: number;
  readonly rows: number;
  readonly cols: number;
}
/** Closed disc: `sides` rim vertices plus a centre. */
export interface CapGroup {
  readonly kind: 'cap';
  readonly count: number;
  readonly sides: number;
}
export type PlantGroup = TubeGroup | CardGroup | CapGroup;

const groupVertices = (g: PlantGroup): number =>
  g.kind === 'tube' ? g.rings * (g.sides + 1) : g.kind === 'card' ? g.rows * g.cols : g.sides + 1;

/**
 * Fixed part list of one level of detail. Every variant of a plant library has the same parts, so all
 * variants share one index buffer and are drawn by a single instanced call that pulls its vertices
 * from storage. Unused parts stay zero and collapse to degenerate triangles.
 */
export class PlantTopology {
  readonly groups: readonly PlantGroup[];
  readonly offsets: readonly number[];
  readonly vertexCount: number;
  readonly triangleCount: number;

  constructor(groups: readonly PlantGroup[]) {
    this.groups = groups;
    const offsets: number[] = [];
    let v = 0;
    let t = 0;
    for (const g of groups) {
      offsets.push(v);
      v += g.count * groupVertices(g);
      if (g.kind === 'tube') t += g.count * (g.rings - 1) * g.sides * 2;
      else if (g.kind === 'card') t += g.count * (g.rows - 1) * (g.cols - 1) * 2;
      else t += g.count * g.sides;
    }
    this.offsets = offsets;
    this.vertexCount = v;
    this.triangleCount = t;
  }

  buildIndex(): Uint16Array | Uint32Array {
    const out = this.vertexCount > 65535 ? new Uint32Array(this.triangleCount * 3) : new Uint16Array(this.triangleCount * 3);
    let p = 0;
    const quad = (a: number, b: number, c: number, d: number): void => {
      out[p++] = a;
      out[p++] = b;
      out[p++] = d;
      out[p++] = b;
      out[p++] = c;
      out[p++] = d;
    };
    this.groups.forEach((g, gi) => {
      const size = groupVertices(g);
      for (let i = 0; i < g.count; i += 1) {
        const base = (this.offsets[gi] ?? 0) + i * size;
        if (g.kind === 'cap') {
          for (let s = 0; s < g.sides; s += 1) {
            out[p++] = base + g.sides;
            out[p++] = base + ((s + 1) % g.sides);
            out[p++] = base + s;
          }
          continue;
        }
        const rows = g.kind === 'tube' ? g.rings : g.rows;
        const cols = g.kind === 'tube' ? g.sides + 1 : g.cols;
        for (let r = 0; r < rows - 1; r += 1) {
          for (let c = 0; c < cols - 1; c += 1) {
            const a = base + r * cols + c;
            quad(a, a + 1, a + cols + 1, a + cols);
          }
        }
      }
    });
    return out;
  }
}

export interface TubeSpec {
  /** Centre line, resampled to the ring count of the group. */
  readonly path: readonly Vec3[];
  readonly radius: (t: number) => number;
  readonly layer: number;
  /** Bark texture repeats per metre along the stem, and whole repeats around it. */
  readonly vPerMetre: number;
  readonly uRepeat: number;
  readonly visibility: (t: number) => number;
  readonly phase: number;
  readonly flex: (t: number) => number;
  /** Root flare and other irregular cross-sections: multiplier by angle and t. */
  readonly profile?: (angle: number, t: number) => number;
  /** Exponent above 1 gathers rings at the start of the path, where a trunk flares. */
  readonly ringPower?: number;
}

export interface CardSpec {
  readonly base: Vec3;
  readonly dir: Vec3;
  /** Points out of the upper leaf face. */
  readonly up: Vec3;
  readonly length: number;
  readonly width: number;
  /** Downward bend of the tip as a fraction of the length. */
  readonly droop: number;
  /** V-fold along the midrib: drop of the side edges as a fraction of the half width. */
  readonly fold: number;
  readonly layer: number;
  readonly cell: readonly [u0: number, v0: number, u1: number, v1: number];
  /** Half-width kept at each row, 0..1; trims transparent corners. */
  readonly profile: readonly number[];
  /** Shading normal is pulled towards this direction so that crowns shade as volumes. */
  readonly crownNormal: Vec3;
  readonly crownWeight: number;
  readonly visibility: readonly [base: number, tip: number];
  readonly phase: number;
  readonly flex: readonly [base: number, tip: number];
}

function samplePath(path: readonly Vec3[], t: number): Vec3 {
  const f = Math.min(Math.max(t, 0), 1) * (path.length - 1);
  const i = Math.min(path.length - 2, Math.floor(f));
  return mixVec(path[i] as Vec3, path[i + 1] as Vec3, f - i);
}

export function pathLength(path: readonly Vec3[]): number {
  let l = 0;
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1] as Vec3;
    const b = path[i] as Vec3;
    l += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  return l;
}

/** Writes the parts of one plant variant into its slice of the shared vertex storage. */
export class PlantMeshWriter {
  readonly words: Uint32Array;
  private readonly topology: PlantTopology;
  private readonly used: number[];
  private readonly scratch: PlantVertex = {
    x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0, u: 0, v: 0, layer: 0, visibility: 1, phase: 0, flex: 0,
  };

  constructor(topology: PlantTopology, words?: Uint32Array) {
    this.topology = topology;
    this.words = words ?? new Uint32Array(topology.vertexCount * VERTEX_WORDS);
    this.used = topology.groups.map(() => 0);
  }

  usedParts(group: number): number {
    return this.used[group] ?? 0;
  }

  remaining(group: number): number {
    return (this.topology.groups[group]?.count ?? 0) - this.usedParts(group);
  }

  private claim<K extends PlantGroup['kind']>(group: number, kind: K): { g: Extract<PlantGroup, { kind: K }>; base: number } | null {
    const g = this.topology.groups[group];
    if (!g || g.kind !== kind) throw new Error(`Part group ${group} is not a ${kind}`);
    const n = this.usedParts(group);
    if (n >= g.count) return null;
    this.used[group] = n + 1;
    return {
      g: g as Extract<PlantGroup, { kind: K }>,
      base: (this.topology.offsets[group] ?? 0) + n * groupVertices(g),
    };
  }

  /** Returns false when the group is full, so callers can order parts by importance. */
  tube(group: number, spec: TubeSpec): boolean {
    const slot = this.claim(group, 'tube');
    if (!slot) return false;
    const { rings, sides } = slot.g;
    const length = pathLength(spec.path);
    const p = this.scratch;
    let side: Vec3 | null = null;
    for (let r = 0; r < rings; r += 1) {
      const t = Math.pow(r / (rings - 1), spec.ringPower ?? 1);
      const c = samplePath(spec.path, t);
      const tangent = normalize(add(samplePath(spec.path, t + 0.02), samplePath(spec.path, t - 0.02), -1));
      const ref: Vec3 = side ?? (Math.abs(tangent[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]);
      const bitangent = normalize(cross(tangent, ref));
      side = normalize(cross(bitangent, tangent));
      const radius = spec.radius(t);
      for (let s = 0; s <= sides; s += 1) {
        const a = ((s % sides) / sides) * Math.PI * 2;
        const n = add(scale(side, Math.cos(a)), bitangent, Math.sin(a));
        const q = add(c, n, radius * (spec.profile ? spec.profile(a, t) : 1));
        [p.x, p.y, p.z] = q;
        [p.nx, p.ny, p.nz] = n;
        p.u = (s / sides) * spec.uRepeat;
        p.v = t * length * spec.vPerMetre;
        p.layer = spec.layer;
        p.visibility = spec.visibility(t);
        p.phase = spec.phase;
        p.flex = spec.flex(t);
        encodeVertex(this.words, slot.base + r * (sides + 1) + s, p);
      }
    }
    return true;
  }

  card(group: number, spec: CardSpec): boolean {
    const slot = this.claim(group, 'card');
    if (!slot) return false;
    const { rows, cols } = slot.g;
    const dir = normalize(spec.dir);
    const side = normalize(cross(dir, spec.up));
    const up = cross(side, dir);
    const [u0, v0, u1, v1] = spec.cell;
    const p = this.scratch;
    for (let r = 0; r < rows; r += 1) {
      const t = r / (rows - 1);
      const keep = spec.profile[Math.round(t * (spec.profile.length - 1))] ?? 1;
      const bend = spec.droop * t * t;
      const mid = add(add(spec.base, dir, spec.length * t * (1 - 0.35 * bend)), [0, -1, 0], spec.length * bend);
      const face = normalize(add(up, dir, 1.6 * spec.droop * t));
      for (let c = 0; c < cols; c += 1) {
        const s = ((c / (cols - 1)) * 2 - 1) * keep;
        const q = add(add(mid, side, s * spec.width * 0.5), up, -Math.abs(s) * spec.fold * spec.width * 0.5);
        const leaf = normalize(add(face, side, s * spec.fold * 0.8));
        const n = normalize(mixVec(leaf, spec.crownNormal, spec.crownWeight));
        [p.x, p.y, p.z] = q;
        [p.nx, p.ny, p.nz] = n;
        p.u = u0 + (u1 - u0) * (s * 0.5 + 0.5);
        p.v = v1 + (v0 - v1) * t;
        p.layer = spec.layer;
        p.visibility = spec.visibility[0] + (spec.visibility[1] - spec.visibility[0]) * t;
        p.phase = spec.phase;
        p.flex = spec.flex[0] + (spec.flex[1] - spec.flex[0]) * t;
        encodeVertex(this.words, slot.base + r * cols + c, p);
      }
    }
    return true;
  }

  /** Flat cut face, e.g. a stump top. */
  cap(group: number, centre: Vec3, normal: Vec3, radius: (angle: number) => number, layer: number): boolean {
    const slot = this.claim(group, 'cap');
    if (!slot) return false;
    const { sides } = slot.g;
    const n = normalize(normal);
    const ref: Vec3 = Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const b = normalize(cross(n, ref));
    const s0 = normalize(cross(b, n));
    const p = this.scratch;
    for (let s = 0; s <= sides; s += 1) {
      const a = (s / sides) * Math.PI * 2;
      const r = s === sides ? 0 : radius(a);
      const q = add(add(centre, s0, Math.cos(a) * r), b, Math.sin(a) * r);
      [p.x, p.y, p.z] = q;
      [p.nx, p.ny, p.nz] = n;
      p.u = 0.5 + (r > 0 ? Math.cos(a) * 0.47 : 0);
      p.v = 0.5 + (r > 0 ? Math.sin(a) * 0.47 : 0);
      p.layer = layer;
      p.visibility = 1;
      p.phase = 0;
      p.flex = 0;
      encodeVertex(this.words, slot.base + s, p);
    }
    return true;
  }
}
