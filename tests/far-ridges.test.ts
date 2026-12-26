import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FIXED_CAMERA_VIEWS } from '../src/debug/camera-views.ts';
import { temporalLodBias } from '../src/render/texture-lod.ts';
import { buildRidgeSectors } from '../src/world/far-ridges.ts';
import { TerrainHeightfield } from '../src/world/terrain-height.ts';

const file = readFileSync(new URL('../src/assets/terrain/heightfield.bin', import.meta.url));
const field = TerrainHeightfield.decode(
  file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer,
);

describe('Far ridge ring', () => {
  const sectors = buildRidgeSectors(field);

  it('closes the full circle with identical border vertices and normals (no cracks or seams)', () => {
    sectors.forEach((sector, s) => {
      const next = sectors[(s + 1) % sectors.length];
      if (!next) throw new Error('missing sector');
      for (const name of ['position', 'normal'] as const) {
        const a = sector.getAttribute(name);
        const b = next.getAttribute(name);
        const stride = 97;
        for (let row = 0; row < a.count / stride; row += 1) {
          const last = row * stride + stride - 1;
          const first = row * stride;
          expect([a.getX(last), a.getY(last), a.getZ(last)]).toEqual([
            b.getX(first),
            b.getY(first),
            b.getZ(first),
          ]);
        }
      }
    });
  });

  it('has finite positions and upward normals everywhere', () => {
    for (const sector of sectors) {
      const n = sector.getAttribute('normal');
      const p = sector.getAttribute('position');
      for (let i = 0; i < n.count; i += 1) {
        if (!(n.getY(i) > 0) || !Number.isFinite(p.getY(i))) throw new Error(`bad vertex ${i}`);
      }
    }
  });

  it('stays below the hero terrain where the two overlap, so it never pokes through', () => {
    for (const sector of sectors) {
      const p = sector.getAttribute('position');
      for (let i = 0; i < 97; i += 1) {
        expect(p.getY(i)).toBeLessThan(field.sampleHeight(p.getX(i), p.getZ(i)));
      }
    }
  });
});

describe('Fixed camera views', () => {
  it('all stand clear above the ground', () => {
    for (const { position, name } of FIXED_CAMERA_VIEWS) {
      const [x, y, z] = position;
      expect(y - field.sampleHeight(x, z), name).toBeGreaterThan(1.5);
    }
  });
});

describe('temporalLodBias', () => {
  it('compensates internal resolution, never blurs, and is capped at one mip', () => {
    expect(temporalLodBias(1)).toBeCloseTo(0);
    expect(temporalLodBias(0.5)).toBeCloseTo(-1);
    expect(temporalLodBias(0.65)).toBeCloseTo(-0.62, 2);
    expect(temporalLodBias(1.4)).toBeCloseTo(0);
    expect(temporalLodBias(0)).toBe(-1);
  });
});
