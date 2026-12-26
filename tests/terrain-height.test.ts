import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TERRAIN_HALF_SPAN, TerrainHeightfield } from '../src/world/terrain-height.ts';

const file = readFileSync(new URL('../src/assets/terrain/heightfield.bin', import.meta.url));
const field = TerrainHeightfield.decode(
  file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer,
);

function ringHeights(radius: number): number[] {
  const out: number[] = [];
  for (let deg = 0; deg < 360; deg += 1) {
    const a = (deg * Math.PI) / 180;
    out.push(field.sampleHeight(Math.cos(a) * radius, Math.sin(a) * radius));
  }
  return out.sort((a, b) => a - b);
}

describe('Baked terrain follows the Section 3 layout', () => {
  it('has hills of about 60 m within 400 m, and none towering above that', () => {
    const peak = field.heights.reduce((m, h) => Math.max(m, h), -Infinity);
    expect(peak).toBeGreaterThan(57);
    expect(peak).toBeLessThan(66);
    expect(ringHeights(400).at(-1)).toBeGreaterThan(55);
  });

  it('opens as a valley rather than a crater', () => {
    expect(ringHeights(200)[180]).toBeLessThan(35);
    // Clear height variety between ridges and passes at the skyline
    const skyline = ringHeights(350);
    expect((skyline[324] ?? 0) - (skyline[36] ?? 0)).toBeGreaterThan(18);
  });

  it('keeps the lake, start landing and building bench where the layout puts them', () => {
    expect(field.sampleHeight(0, 0)).toBeCloseTo(-9.1, 0);
    expect(field.sampleHeight(-118, 30)).toBeCloseTo(1.45, 1);
    expect(field.sampleHeight(-20, 76)).toBeCloseTo(2.25, 1);
  });

  it('has no erosion pits along the border the far ridges stitch onto', () => {
    for (let c = -TERRAIN_HALF_SPAN; c <= TERRAIN_HALF_SPAN; c += 4) {
      for (const [x, z] of [[c, -418], [c, 418], [-418, c], [418, c]] as const) {
        expect(field.sampleHeight(x, z)).toBeGreaterThan(15);
      }
    }
  });
});
