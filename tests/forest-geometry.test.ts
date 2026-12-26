import { describe, expect, it } from 'vitest';
import { createPrng } from '../src/core/math.ts';
import { decodeRecord, decodeVertex, encodeRecord, encodeVertex, impostorBounds, LAYOUT_RECORD_BYTES, POS_XZ, POS_Y_MIN, POS_Y_SPAN, VERTEX_WORDS } from '../src/vegetation/forest-format.ts';
import { buildDeadwood, DEADWOOD_TOPOLOGY, DEADWOOD_VARIANTS } from '../src/vegetation/generator/deadwood.ts';
import type { PlantTopology } from '../src/vegetation/generator/plant-mesh.ts';
import { buildTreeLibrary } from '../src/vegetation/generator/tree-builder.ts';
import { TREE_VARIANT_COUNT } from '../src/vegetation/generator/tree-species.ts';
import { buildUnderstoryLibrary, UNDERSTORY_VARIANT_COUNT } from '../src/vegetation/generator/understory-builder.ts';
import { PlantInstanceTable } from '../src/vegetation/instance-table.ts';
import { PlantGrid } from '../src/vegetation/plant-grid.ts';

const slice = (words: Uint32Array, topology: PlantTopology, variant: number): Uint32Array => {
  const size = topology.vertexCount * VERTEX_WORDS;
  return words.subarray(variant * size, (variant + 1) * size);
};

describe('Packed plant data', () => {
  it('survives encoding within a millimetre and about a degree', () => {
    const rng = createPrng(5);
    const words = new Uint32Array(VERTEX_WORDS);
    for (let i = 0; i < 500; i += 1) {
      const n = [rng() - 0.5, rng() - 0.5, rng() - 0.5] as const;
      const l = Math.hypot(...n);
      const v = { x: (rng() - 0.5) * 17, y: rng() * 32, z: (rng() - 0.5) * 17, nx: n[0] / l, ny: n[1] / l, nz: n[2] / l, u: rng() * 30, v: rng() * 30, layer: Math.floor(rng() * 12), visibility: rng(), phase: rng(), flex: rng() };
      encodeVertex(words, 0, v);
      const d = decodeVertex(words, 0);
      expect(Math.hypot(d.x - v.x, d.y - v.y, d.z - v.z)).toBeLessThan(0.001);
      expect(d.nx * v.nx + d.ny * v.ny + d.nz * v.nz).toBeGreaterThan(0.9995);
      expect(Math.hypot(d.u - v.u, d.v - v.v)).toBeLessThan(0.001);
      expect(d.layer).toBe(v.layer);
    }
  });

  it('keeps placement records within centimetres', () => {
    const view = new DataView(new ArrayBuffer(LAYOUT_RECORD_BYTES));
    const r = { x: -213.47, z: 101.02, variant: 17, scale: 1.13, yaw: 4.2, leanYaw: 1.1, lean: 0.05, hue: 0.3, health: 0.8, flags: 1 };
    encodeRecord(view, 0, r);
    const d = decodeRecord(view, 0);
    expect(Math.hypot(d.x - r.x, d.z - r.z)).toBeLessThan(0.02);
    expect(Math.abs(d.scale - r.scale)).toBeLessThan(0.005);
    expect(Math.abs(d.yaw - r.yaw)).toBeLessThan(0.025);
    expect([d.variant, d.flags]).toEqual([17, 1]);
  });
});

describe('Plant generators', () => {
  const trees = buildTreeLibrary();
  const understory = buildUnderstoryLibrary();

  it('share one valid index per detail level', () => {
    for (const { topology, words } of [...trees.lods, ...understory.lods, { topology: DEADWOOD_TOPOLOGY, words: buildDeadwood() }]) {
      const index = topology.buildIndex();
      expect(index.length).toBe(topology.triangleCount * 3);
      expect(Array.from(index).reduce((m, i) => Math.max(m, i), 0)).toBeLessThan(topology.vertexCount);
      expect(words.length % (topology.vertexCount * VERTEX_WORDS)).toBe(0);
    }
  });

  it('stay inside the range that the packed format can hold', () => {
    const clipped = (p: { x: number; y: number; z: number }): boolean =>
      Math.abs(p.x) > POS_XZ - 0.01 || Math.abs(p.z) > POS_XZ - 0.01 || p.y > POS_Y_MIN + POS_Y_SPAN - 0.01;
    const sets = [
      ...trees.lods.map((l) => ({ ...l, count: TREE_VARIANT_COUNT })),
      ...understory.lods.map((l) => ({ ...l, count: UNDERSTORY_VARIANT_COUNT })),
      { topology: DEADWOOD_TOPOLOGY, words: buildDeadwood(), count: DEADWOOD_VARIANTS.length },
    ];
    for (const { topology, words, count } of sets) {
      expect(words.length).toBe(topology.vertexCount * VERTEX_WORDS * count);
      let outside = 0;
      for (let i = 0; i < topology.vertexCount * count; i += 1) {
        const o = i * VERTEX_WORDS;
        if (((words[o] ?? 0) | (words[o + 1] ?? 0)) !== 0 && clipped(decodeVertex(words, i))) outside += 1;
      }
      expect(outside).toBe(0);
    }
  });

  it('keep the same silhouette size across detail levels', () => {
    for (let v = 0; v < TREE_VARIANT_COUNT; v += 1) {
      const [fine, ...coarser] = trees.lods.map((l) => impostorBounds(slice(l.words, l.topology, v), l.topology.vertexCount));
      for (const b of coarser) {
        // Card corners, which are transparent: the drawn crowns differ far less than this
        expect(b.centreY / (fine?.centreY ?? 1), `variant ${v}`).toBeGreaterThan(0.94);
        expect(b.centreY / (fine?.centreY ?? 1), `variant ${v}`).toBeLessThan(1.1);
        expect(b.halfWidth / (fine?.halfWidth ?? 1), `variant ${v}`).toBeGreaterThan(0.75);
        expect(b.halfWidth / (fine?.halfWidth ?? 1), `variant ${v}`).toBeLessThan(1.4);
      }
    }
  });

  it('grow different individuals', () => {
    for (const { topology, words } of [trees.lods[0], understory.lods[0]].flatMap((l) => (l ? [l] : []))) {
      const count = words.length / (topology.vertexCount * VERTEX_WORDS);
      const prints = new Set(Array.from({ length: count }, (_, v) => slice(words, topology, v).reduce((h, w) => (Math.imul(h, 31) + w) | 0, 7)));
      expect(prints.size).toBe(count);
    }
  });
});

describe('Culling grid', () => {
  it('visits every plant once, nearest cells first', () => {
    const rng = createPrng(9);
    const table = new PlantInstanceTable(4000);
    for (let i = 0; i < table.count; i += 1) table.set(i, [(rng() - 0.5) * 800, 0, (rng() - 0.5) * 800, 1, 0, 0, 0, 0, 0, 0, 1, 1], 5, 2);
    const grid = new PlantGrid(table);
    grid.sortCells(100, -50);
    const seen = new Set<number>();
    const ring: number[] = [];
    for (const cell of grid.nearest) {
      for (let j = grid.start[cell] as number; j < (grid.start[cell + 1] as number); j += 1) {
        const i = grid.order[j] as number;
        seen.add(i);
        ring.push(Math.max(Math.abs(table.x(i) - 100), Math.abs(table.z(i) + 50)));
      }
    }
    expect(seen.size).toBe(table.count);
    let highest = 0;
    for (const r of ring) {
      expect(r).toBeGreaterThan(highest - 43);
      highest = Math.max(highest, r);
    }
    const within = new Set(Array.from(grid.nearest.subarray(0, grid.countWithin(60))));
    for (let c = 0; c < grid.cellCount; c += 1)
      for (let j = grid.start[c] as number; j < (grid.start[c + 1] as number); j += 1) {
        const i = grid.order[j] as number;
        if (Math.hypot(table.x(i) - 100, table.z(i) + 50) < 60) expect(within.has(c)).toBe(true);
      }
  });
});
