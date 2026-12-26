/**
 * Data layout shared by the plant generator, the runtime renderer and the offline bake scripts
 * (scripts/forest). Free of Three.js so that it also runs in Node.
 */

/** Cut-out threshold; must equal ALPHA_REF in scripts/forest/pack-foliage.py. */
export const FOLIAGE_ALPHA_REF = 0.45;

/** Layers of tree-albedo.ktx2 / tree-detail.ktx2, in the order pack-foliage.py writes them. */
export const TREE_LAYER = {
  spruce: 0,
  larch: 1,
  pine: 2,
  birch: 3,
  alder: 4,
  maple: 5,
  barkSpruce: 6,
  barkPine: 7,
  barkBirch: 8,
  barkGrey: 9,
  deadwood: 10,
  endGrain: 11,
} as const;

/** Layers of plant-albedo.ktx2. */
export const PLANT_LAYER = {
  fern: 0,
  blade: 1,
  clump: 2,
  shrub: 3,
  herb: 4,
  reed: 5,
  litter: 6,
} as const;

export const FIRST_BARK_LAYER = TREE_LAYER.barkSpruce;

/** Sprays 0-2 are ~0.7 m twigs; cell 3 is a dense ~1.6 m bough for distant levels of detail. */
export const BOUGH_CELL = 3;

/**
 * Packed vertex, four u32 words (16 bytes):
 *   0: x, y as unorm16 over [-POS_XZ, POS_XZ] and [POS_Y_MIN, POS_Y_MIN + POS_Y_SPAN]
 *   1: z unorm16 | layer (8 bits) | ambient visibility unorm8
 *   2: u, v as unorm16 over [0, UV_SPAN]
 *   3: normal octahedral 2 x snorm8 | wind phase unorm8 | wind flexibility unorm8
 */
export const VERTEX_WORDS = 4;
export const POS_XZ = 9;
export const POS_Y_MIN = -1;
export const POS_Y_SPAN = 34;
export const UV_SPAN = 32;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const unorm16 = (v: number): number => Math.round(clamp01(v) * 65535);
const unorm8 = (v: number): number => Math.round(clamp01(v) * 255);
const snorm8 = (v: number): number => Math.round(Math.max(-1, Math.min(1, v)) * 127) & 255;

export interface PlantVertex {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  u: number;
  v: number;
  layer: number;
  /** Share of the sky this point sees inside its own crown, 0..1. */
  visibility: number;
  phase: number;
  flex: number;
}

export function encodeVertex(out: Uint32Array, vertex: number, p: PlantVertex): void {
  const o = vertex * VERTEX_WORDS;
  const inv = 1 / Math.max(1e-6, Math.abs(p.nx) + Math.abs(p.ny) + Math.abs(p.nz));
  let ox = p.nx * inv;
  let oz = p.nz * inv;
  if (p.ny < 0) {
    const tx = (1 - Math.abs(oz)) * (ox >= 0 ? 1 : -1);
    oz = (1 - Math.abs(ox)) * (oz >= 0 ? 1 : -1);
    ox = tx;
  }
  out[o] =
    (unorm16((p.x + POS_XZ) / (2 * POS_XZ)) | (unorm16((p.y - POS_Y_MIN) / POS_Y_SPAN) << 16)) >>> 0;
  out[o + 1] =
    (unorm16((p.z + POS_XZ) / (2 * POS_XZ)) | (p.layer << 16) | (unorm8(p.visibility) << 24)) >>> 0;
  out[o + 2] = (unorm16(p.u / UV_SPAN) | (unorm16(p.v / UV_SPAN) << 16)) >>> 0;
  out[o + 3] =
    (snorm8(ox) | (snorm8(oz) << 8) | (unorm8(p.phase - Math.floor(p.phase)) << 16) | (unorm8(p.flex) << 24)) >>> 0;
}

/** Inverse of encodeVertex; used by the impostor baker and the tests. The shader decodes identically. */
export function decodeVertex(words: Uint32Array, vertex: number): PlantVertex {
  const o = vertex * VERTEX_WORDS;
  const w0 = words[o] ?? 0;
  const w1 = words[o + 1] ?? 0;
  const w2 = words[o + 2] ?? 0;
  const w3 = words[o + 3] ?? 0;
  const s8 = (b: number): number => Math.max(-1, ((b << 24) >> 24) / 127);
  let nx = s8(w3 & 255);
  let nz = s8((w3 >>> 8) & 255);
  const ny = 1 - Math.abs(nx) - Math.abs(nz);
  if (ny < 0) {
    const tx = (1 - Math.abs(nz)) * (nx >= 0 ? 1 : -1);
    nz = (1 - Math.abs(nx)) * (nz >= 0 ? 1 : -1);
    nx = tx;
  }
  const len = Math.hypot(nx, ny, nz) || 1;
  return {
    x: ((w0 & 65535) / 65535) * 2 * POS_XZ - POS_XZ,
    y: ((w0 >>> 16) / 65535) * POS_Y_SPAN + POS_Y_MIN,
    z: ((w1 & 65535) / 65535) * 2 * POS_XZ - POS_XZ,
    layer: (w1 >>> 16) & 255,
    visibility: (w1 >>> 24) / 255,
    u: ((w2 & 65535) / 65535) * UV_SPAN,
    v: ((w2 >>> 16) / 65535) * UV_SPAN,
    nx: nx / len,
    ny: ny / len,
    nz: nz / len,
    phase: ((w3 >>> 16) & 255) / 255,
    flex: (w3 >>> 24) / 255,
  };
}

/** Far-tree atlas: one layer per variant, a grid of orthographic views. */
export const IMPOSTOR = {
  azimuths: 8,
  /** Camera elevations of the rows in degrees. The steep rows serve the drone and the sun's view. */
  elevations: [4, 34, 66],
  frameW: 128,
  frameH: 256,
} as const;

/** World extent covered by every frame of one variant. */
export interface ImpostorBounds {
  readonly halfWidth: number;
  readonly halfHeight: number;
  /** Height of the frame centre above the root. */
  readonly centreY: number;
}

/** Tight frame around all vertices of a variant that also fits every tilted view. */
export function impostorBounds(words: Uint32Array, vertexCount: number): ImpostorBounds {
  let r = 0;
  let top = 0;
  for (let i = 0; i < vertexCount; i += 1) {
    if (((words[i * VERTEX_WORDS] ?? 0) | (words[i * VERTEX_WORDS + 1] ?? 0)) === 0) continue;
    const p = decodeVertex(words, i);
    r = Math.max(r, Math.hypot(p.x, p.z));
    top = Math.max(top, p.y);
  }
  const centreY = (top - 0.3) / 2;
  let halfHeight = 0;
  for (const deg of IMPOSTOR.elevations) {
    const e = (deg * Math.PI) / 180;
    halfHeight = Math.max(halfHeight, (centreY + 0.3) * Math.cos(e) + r * Math.sin(e) * 0.8);
  }
  return { halfWidth: r * 1.02, halfHeight: halfHeight * 1.02, centreY };
}

/**
 * forest-layout.dat (scripts/forest/layout.ts): header of LAYOUT_HEADER_WORDS u32
 * [magic, trees, deadwood, coverSize], then 12-byte records for trees and deadwood, then the
 * undergrowth cover map as three planes of coverSize^2 bytes: density, moisture, reeds.
 */
export const LAYOUT_MAGIC = 0x4c463032;
export const LAYOUT_HEADER_WORDS = 4;
export const LAYOUT_RECORD_BYTES = 12;
export const COVER_HALF_SPAN = 256;
export const SCALE_MIN = 0.6;
export const SCALE_SPAN = 0.8;
/** Record flag: stands in a closing thicket and carries a wide collider. */
export const FLAG_THICKET = 1;

export interface PlantRecord {
  readonly x: number;
  readonly z: number;
  readonly variant: number;
  readonly scale: number;
  readonly yaw: number;
  /** Lean direction and amount, radians. */
  readonly leanYaw: number;
  readonly lean: number;
  /** 0..1 per-individual colour and vigour. */
  readonly hue: number;
  readonly health: number;
  readonly flags: number;
}

const MAX_LEAN = 0.16;
const WORLD_HALF = 420;

export function encodeRecord(view: DataView, offset: number, r: PlantRecord): void {
  const turn = (a: number): number => Math.round(((a / (Math.PI * 2)) % 1 + 1) * 256) & 255;
  view.setUint16(offset, unorm16((r.x + WORLD_HALF) / (2 * WORLD_HALF)), true);
  view.setUint16(offset + 2, unorm16((r.z + WORLD_HALF) / (2 * WORLD_HALF)), true);
  view.setUint8(offset + 4, r.variant);
  view.setUint8(offset + 5, unorm8((r.scale - SCALE_MIN) / SCALE_SPAN));
  view.setUint8(offset + 6, turn(r.yaw));
  view.setUint8(offset + 7, turn(r.leanYaw));
  view.setUint8(offset + 8, unorm8(r.lean / MAX_LEAN));
  view.setUint8(offset + 9, unorm8(r.hue));
  view.setUint8(offset + 10, unorm8(r.health));
  view.setUint8(offset + 11, r.flags);
}

export function decodeRecord(view: DataView, offset: number): PlantRecord {
  const turn = (b: number): number => (b / 256) * Math.PI * 2;
  return {
    x: (view.getUint16(offset, true) / 65535) * 2 * WORLD_HALF - WORLD_HALF,
    z: (view.getUint16(offset + 2, true) / 65535) * 2 * WORLD_HALF - WORLD_HALF,
    variant: view.getUint8(offset + 4),
    scale: SCALE_MIN + (view.getUint8(offset + 5) / 255) * SCALE_SPAN,
    yaw: turn(view.getUint8(offset + 6)),
    leanYaw: turn(view.getUint8(offset + 7)),
    lean: (view.getUint8(offset + 8) / 255) * MAX_LEAN,
    hue: view.getUint8(offset + 9) / 255,
    health: view.getUint8(offset + 10) / 255,
    flags: view.getUint8(offset + 11),
  };
}

export interface ForestLayout {
  readonly trees: readonly PlantRecord[];
  readonly deadwood: readonly PlantRecord[];
  readonly coverSize: number;
  readonly density: Uint8Array;
  readonly moisture: Uint8Array;
  readonly reeds: Uint8Array;
}

export function decodeLayout(buffer: ArrayBuffer): ForestLayout {
  const head = new Uint32Array(buffer, 0, LAYOUT_HEADER_WORDS);
  const [magic = 0, treeCount = 0, deadCount = 0, coverSize = 0] = head;
  const records = LAYOUT_HEADER_WORDS * 4;
  const cover = records + (treeCount + deadCount) * LAYOUT_RECORD_BYTES;
  const plane = coverSize * coverSize;
  if (magic !== LAYOUT_MAGIC || buffer.byteLength !== cover + plane * 3) {
    throw new Error(`Unexpected forest layout: magic ${magic.toString(16)}, ${buffer.byteLength} bytes`);
  }
  const view = new DataView(buffer);
  const read = (first: number, count: number): PlantRecord[] =>
    Array.from({ length: count }, (_, i) => decodeRecord(view, records + (first + i) * LAYOUT_RECORD_BYTES));
  return {
    trees: read(0, treeCount),
    deadwood: read(treeCount, deadCount),
    coverSize,
    density: new Uint8Array(buffer, cover, plane),
    moisture: new Uint8Array(buffer, cover + plane, plane),
    reeds: new Uint8Array(buffer, cover + plane * 2, plane),
  };
}
