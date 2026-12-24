import { describe, expect, it } from 'vitest';
import { FIXED_CAMERA_VIEWS, getFixedCameraView, parseUrlParams } from '../src/debug/camera-views.ts';

describe('Fixed camera views & URL parameter parsing', () => {
  it('defines exactly 10 fixed camera views', () => {
    expect(FIXED_CAMERA_VIEWS).toHaveLength(10);
    for (let i = 1; i <= 10; i += 1) {
      expect(getFixedCameraView(i)?.id).toBe(i);
    }
  });

  it('parses deterministic URL parameters cleanly', () => {
    const p = parseUrlParams(
      '?view=5&time=18.25&weather=light-rain&mode=quality&scene=stress&outputScale=0.75&seed=99&freeze=1',
    );
    expect(p.viewId).toBe(5);
    expect(p.timeHours).toBeCloseTo(18.25, 3);
    expect(p.weather).toBe('light-rain');
    expect(p.mode).toBe('quality');
    expect(p.scene).toBe('synthetic-stress');
    expect(p.outputScale).toBe(0.75);
    expect(p.seed).toBe(99);
    expect(p.freeze).toBe(true);
  });

  it('defaults safely on empty or invalid query strings', () => {
    const p = parseUrlParams('?view=999&mode=invalid&weather=snow&outputScale=0.5');
    expect(p.viewId).toBeNull();
    expect(p.mode).toBe('performance');
    expect(p.weather).toBe('mist');
    expect(p.outputScale).toBe(1.0);
    expect(p.freeze).toBe(false);
  });
});
