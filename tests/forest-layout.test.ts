import { describe, expect, it } from 'vitest';
import { flood, walkableSlope } from '../scripts/forest/walk-area.ts';
import { WORLD_CONSTANTS } from '../src/config/types.ts';
import { BENCHMARK_WAYPOINTS } from '../src/debug/benchmark.ts';
import { colliderRadius, INDIVIDUALS_PER_SPECIES, TREE_SPECIES } from '../src/vegetation/generator/tree-species.ts';
import { ground, layout } from './forest-assets.ts';

const { walkRadiusM, maxSlopeDeg, capsuleRadiusM, startPosition } = WORLD_CONSTANTS;
const start: [number, number] = [startPosition[0], startPosition[2]];
const speciesOf = (variant: number): number => Math.floor(variant / INDIVIDUALS_PER_SPECIES);

function farthestReached(obstacles: { x: number; z: number; r: number }[], step: number): number {
  const { mask, size } = flood(start, 240, step, walkableSlope((x, z) => ground.sampleHeight(x, z), maxSlopeDeg), obstacles, capsuleRadiusM);
  let farthest = 0;
  mask.forEach((reached, k) => {
    if (reached) farthest = Math.max(farthest, Math.hypot((k % size) * step - 240, Math.floor(k / size) * step - 240));
  });
  return farthest;
}

describe('Forest layout', () => {
  it('closes the walking area with slope and trunks alone, without the 230 m clamp', () => {
    expect(farthestReached([], 1)).toBeGreaterThan(walkRadiusM);
    expect(farthestReached(layout.trees.map((t) => ({ x: t.x, z: t.z, r: colliderRadius(t) })), 0.25)).toBeLessThan(walkRadiusM - 1);
  }, 30_000);

  it('mixes at least five living species, conifers and broadleaves, each with four individuals', () => {
    const inside = layout.trees.filter((t) => Math.hypot(t.x, t.z) < walkRadiusM);
    const habits = new Set<string>();
    TREE_SPECIES.forEach((species, s) => {
      const own = inside.filter((t) => speciesOf(t.variant) === s);
      expect(own.length, species.id).toBeGreaterThan(40);
      expect(new Set(own.map((t) => t.variant)).size, species.id).toBe(INDIVIDUALS_PER_SPECIES);
      habits.add(species.habit);
    });
    expect(TREE_SPECIES.filter((s) => s.habit !== 'snag').length).toBeGreaterThanOrEqual(5);
    expect([...habits].sort()).toEqual(['broadleaf', 'conifer', 'snag']);
  });

  it('never places two look-alikes side by side', () => {
    // Same individual, nearly the same size and the same turn: the eye would find the copy
    const cells = new Map<string, typeof layout.trees[number][]>();
    let copies = 0;
    for (const t of layout.trees) {
      const [cx, cz] = [Math.floor(t.x / 12), Math.floor(t.z / 12)];
      for (let i = -1; i <= 1; i += 1)
        for (let j = -1; j <= 1; j += 1)
          for (const o of cells.get(`${cx + i},${cz + j}`) ?? []) {
            const turn = Math.abs(((o.yaw - t.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
            const alike = o.variant === t.variant && turn < 0.35 && Math.abs(o.scale / t.scale - 1) < 0.06;
            if (alike && Math.hypot(o.x - t.x, o.z - t.z) < 12) copies += 1;
          }
      const key = `${cx},${cz}`;
      cells.set(key, [...(cells.get(key) ?? []), t]);
    }
    expect(copies / layout.trees.length).toBeLessThan(0.01);
  });

  it('leads the benchmark route through dense forest without crossing a trunk', () => {
    let densest = 0;
    for (let k = 1; k < BENCHMARK_WAYPOINTS.length; k += 1) {
      const [a, b] = [BENCHMARK_WAYPOINTS[k - 1], BENCHMARK_WAYPOINTS[k]];
      if (!a || !b || Math.min(a.pos[1], b.pos[1]) > 20) continue;
      for (let f = 0; f <= 1; f += 0.01) {
        const [x, y, z] = [0, 1, 2].map((i) => (a.pos[i] ?? 0) + ((b.pos[i] ?? 0) - (a.pos[i] ?? 0)) * f) as [number, number, number];
        const above = y - ground.sampleHeight(x, z);
        expect(above, `leg ${k}`).toBeGreaterThan(0.8);
        if (above > 4) continue;
        const around = layout.trees.filter((t) => Math.hypot(t.x - x, t.z - z) < 25);
        densest = Math.max(densest, around.length);
        for (const t of around) expect(Math.hypot(t.x - x, t.z - z) - colliderRadius(t), `leg ${k} at ${f}`).toBeGreaterThan(0.25);
      }
    }
    expect(densest).toBeGreaterThan(60);
  });

  it('leaves the main building, the dwelling terraces, the start and the water clear', () => {
    const dwellings = [[146, -32], [158, -14], [142, 4], [164, 18], [148, 34], [136, 48]] as const;
    for (const t of [...layout.trees, ...layout.deadwood]) {
      expect(t.x > -43 && t.x < 3 && t.z > 68 && t.z < 84).toBe(false);
      for (const [x, z] of dwellings) expect(Math.hypot(t.x - x, t.z - z)).toBeGreaterThan(6);
      expect(Math.hypot(t.x - start[0], t.z - start[1])).toBeGreaterThan(3);
      expect(ground.sampleHeight(t.x, t.z)).toBeGreaterThan(0);
    }
  });

  it('has fallen wood and one reed bed in shallow water', () => {
    expect(layout.deadwood.length).toBeGreaterThan(200);
    let x = 0;
    let z = 0;
    let n = 0;
    const cells: [number, number][] = [];
    layout.reeds.forEach((v, k) => {
      if (v < 60) return;
      const p: [number, number] = [(k % layout.coverSize) - 255.5, Math.floor(k / layout.coverSize) - 255.5];
      cells.push(p);
      x += p[0];
      z += p[1];
      n += 1;
    });
    expect(n).toBeGreaterThan(150);
    const spread = Math.sqrt(cells.reduce((s, p) => s + (p[0] - x / n) ** 2 + (p[1] - z / n) ** 2, 0) / n);
    expect(spread).toBeLessThan(35);
    for (const [cx, cz] of cells) expect(Math.abs(ground.sampleHeight(cx, cz) + 0.4)).toBeLessThan(1.1);
  });
});
