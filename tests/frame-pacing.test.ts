import { describe, expect, it } from 'vitest';
import { buildDivisorLadder, FramePacer, snapRefreshRate } from '../src/core/frame-pacing.ts';

describe('FramePacer & integer-divisor ladders', () => {
  it('snaps measured refresh rates to standard mobile panel rates', () => {
    expect(snapRefreshRate(143.2)).toBe(144);
    expect(snapRefreshRate(120.4)).toBe(120);
    expect(snapRefreshRate(89.6)).toBe(90);
    expect(snapRefreshRate(59.94)).toBe(60);
  });

  it('uses exact 144 Hz Performance ladder: 72 fps (/2) -> 48 fps (/3)', () => {
    const ladder = buildDivisorLadder(144, 'performance');
    expect(ladder.map((l) => l.divisor)).toEqual([2, 3]);
    expect(ladder.map((l) => l.targetFps)).toEqual([72, 48]);
    expect(ladder.every((l) => !l.targetFailed)).toBe(true);
  });

  it('uses exact 144 Hz Quality ladder: 36 (/4) -> 28.8 (/5) -> 24 (/6, targetFailed=true)', () => {
    const ladder = buildDivisorLadder(144, 'quality');
    expect(ladder.map((l) => l.divisor)).toEqual([4, 5, 6]);
    expect(ladder[0]?.targetFps).toBeCloseTo(36, 3);
    expect(ladder[0]?.targetFailed).toBe(false);
    expect(ladder[1]?.targetFps).toBeCloseTo(28.8, 3);
    expect(ladder[1]?.targetFailed).toBe(false);
    expect(ladder[2]?.targetFps).toBeCloseTo(24, 3);
    expect(ladder[2]?.targetFailed).toBe(true);
  });

  it('steps down Quality on 144 Hz in exact order 36 -> 28.8 -> 24 (flagged as failure) under sustained overload', () => {
    const pacer = new FramePacer('quality');
    pacer.setDetectedRefreshHz(144);
    expect(pacer.getSnapshot().targetFps).toBeCloseTo(36, 2);
    expect(pacer.getSnapshot().targetFailed).toBe(false);

    // Feed sustained 30 ms (> 92% of 27.78 ms) for 3.5 s -> steps down to 28.8 fps (div 5)
    let t = 1000;
    for (let i = 0; i < 120; i += 1) {
      t += 35;
      pacer.recordFrameLoad(30.0, t);
    }
    expect(pacer.getSnapshot().activeDivisor).toBe(5);
    expect(pacer.getSnapshot().targetFps).toBeCloseTo(28.8, 2);
    expect(pacer.getSnapshot().targetFailed).toBe(false);

    // Feed sustained 36 ms (> 92% of 34.72 ms) for 4 s -> last resort 24 fps (div 6, targetFailed=true)
    for (let i = 0; i < 140; i += 1) {
      t += 35;
      pacer.recordFrameLoad(36.0, t);
    }
    expect(pacer.getSnapshot().activeDivisor).toBe(6);
    expect(pacer.getSnapshot().targetFps).toBeCloseTo(24, 2);
    expect(pacer.getSnapshot().targetFailed).toBe(true);
  });

  it('presents strictly on every Nth vsync tick for active divisor', () => {
    const pacer = new FramePacer('performance');
    pacer.setDetectedRefreshHz(144); // divisor = 2
    let presented = 0;
    for (let i = 0; i < 10; i += 1) {
      if (pacer.onVsync(1000 + i * 6.944)) presented += 1;
    }
    expect(presented).toBe(5);
  });
});
