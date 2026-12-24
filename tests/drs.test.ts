import { describe, expect, it } from 'vitest';
import { PERFORMANCE_CONFIG } from '../src/config/performance.ts';
import { QUALITY_CONFIG } from '../src/config/quality.ts';
import { DrsController } from '../src/render/drs.ts';

describe('DrsController quantized hysteresis', () => {
  it('starts at exact mode starting scale and does not oscillate on brief spikes', () => {
    const drs = new DrsController(PERFORMANCE_CONFIG);
    expect(drs.getScale()).toBe(0.5);

    // Brief 1 s spike should NOT trigger a resolution drop (threshold is 2.5 s)
    let changed: number | null = null;
    for (let i = 0; i < 40; i += 1) {
      changed = drs.recordSample(14.0, 1000 + i * 20) ?? changed;
    }
    expect(changed).toBeNull();
    expect(drs.getScale()).toBe(0.5);
  });

  it('steps down cleanly after >= 2.5 s sustained overload and respects cooldown', () => {
    const drs = new DrsController(PERFORMANCE_CONFIG);
    let t = 5000;
    let firstDrop: number | null = null;
    for (let i = 0; i < 160; i += 1) {
      t += 20;
      const res = drs.recordSample(13.8, t);
      if (res !== null && firstDrop === null) firstDrop = res;
    }
    expect(firstDrop).toBe(0.46);
    expect(drs.getScale()).toBe(0.46);
  });

  it('steps up after >= 6 s sustained headroom in Quality mode and honors lock', () => {
    const drs = new DrsController(QUALITY_CONFIG);
    expect(drs.getScale()).toBe(0.65);

    drs.setLocked(true);
    for (let i = 0; i < 300; i += 1) {
      expect(drs.recordSample(10.0, 5000 + i * 30)).toBeNull();
    }
    expect(drs.getScale()).toBe(0.65);

    drs.setLocked(false);
    let steppedUp: number | null = null;
    for (let i = 0; i < 280; i += 1) {
      steppedUp = drs.recordSample(14.0, 15_000 + i * 30) ?? steppedUp;
    }
    expect(steppedUp).toBe(0.72);
  });
});
