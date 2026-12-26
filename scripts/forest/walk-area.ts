/** Finds where a walker can get to, on the same triangulated ground the collision mesh uses. */

/** Must equal the walkable collider in src/world/lake-world.ts: 520 m square, 160 segments. */
const SPAN = 520;
const SEGS = 160;
const CELL = SPAN / SEGS;

export interface Obstacle {
  readonly x: number;
  readonly z: number;
  readonly r: number;
}

export function walkableSlope(heightAt: (x: number, z: number) => number, maxSlopeDeg: number): (x: number, z: number) => boolean {
  const minNormalY = Math.cos((maxSlopeDeg * Math.PI) / 180);
  const n = SEGS + 1;
  const h = new Float32Array(n * n);
  for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) h[j * n + i] = heightAt(-SPAN / 2 + i * CELL, -SPAN / 2 + j * CELL);
  return (x, z) => {
    const u = (x + SPAN / 2) / CELL;
    const v = (z + SPAN / 2) / CELL;
    const i = Math.floor(u);
    const j = Math.floor(v);
    if (i < 0 || j < 0 || i >= SEGS || j >= SEGS) return false;
    const a = h[j * n + i]!;
    const b = h[j * n + i + 1]!;
    const c = h[(j + 1) * n + i]!;
    const d = h[(j + 1) * n + i + 1]!;
    // Quads are split along b-c, as in buildTerrainChunkGeometry
    const lower = u - i + (v - j) < 1;
    const gx = (lower ? b - a : d - c) / CELL;
    const gz = (lower ? c - a : d - b) / CELL;
    return 1 / Math.hypot(1, gx, gz) >= minNormalY;
  };
}

/** Flood fill on a grid of `step` metres; returns the reached cells as a mask over [-half, half]^2. */
export function flood(
  start: readonly [number, number],
  half: number,
  step: number,
  walkable: (x: number, z: number) => boolean,
  obstacles: readonly Obstacle[],
  capsuleRadius: number,
): { mask: Uint8Array; size: number; at: (x: number, z: number) => boolean } {
  const size = Math.round((half * 2) / step) + 1;
  const blocked = new Uint8Array(size * size);
  for (const o of obstacles) {
    const r = o.r + capsuleRadius;
    const i0 = Math.max(0, Math.ceil((o.x - r + half) / step));
    const i1 = Math.min(size - 1, Math.floor((o.x + r + half) / step));
    const j0 = Math.max(0, Math.ceil((o.z - r + half) / step));
    const j1 = Math.min(size - 1, Math.floor((o.z + r + half) / step));
    for (let j = j0; j <= j1; j += 1)
      for (let i = i0; i <= i1; i += 1) if (Math.hypot(i * step - half - o.x, j * step - half - o.z) < r) blocked[j * size + i] = 1;
  }
  const mask = new Uint8Array(size * size);
  const index = (x: number, z: number): number => Math.round((z + half) / step) * size + Math.round((x + half) / step);
  const queue = [index(start[0], start[1])];
  mask[queue[0]!] = 1;
  while (queue.length) {
    const c = queue.pop()!;
    const i = c % size;
    const j = (c - i) / size;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const ni = i + di;
      const nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= size || nj >= size) continue;
      const k = nj * size + ni;
      if (mask[k] || blocked[k] || !walkable(ni * step - half, nj * step - half)) continue;
      mask[k] = 1;
      queue.push(k);
    }
  }
  return { mask, size, at: (x, z) => mask[index(x, z)] === 1 };
}
