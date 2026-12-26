import { describe, expect, it } from 'vitest';
import { WindField } from '../src/core/wind.ts';

describe('Unified alpine WindField (Section 5 shared wind)', () => {
  it('starts calm by default on mist and clear presets with unit direction vector', () => {
    const wind = new WindField('mist');
    const st = wind.getState();
    const len = Math.hypot(st.dirX, st.dirZ);
    expect(len).toBeCloseTo(1.0, 4);
    expect(st.speedMps).toBeGreaterThan(0.6);
    expect(st.speedMps).toBeLessThan(1.6);
    expect(st.rainIntensity).toBe(0);
  });

  it('integrates wind patch advection smoothly without jumps during weather transitions', () => {
    const wind = new WindField('clear');
    for (let i = 0; i < 60; i += 1) wind.step(1 / 60);
    const before = { ...wind.getState() };

    wind.setWeather('light-rain', false);
    wind.step(1 / 60);
    const next = wind.getState();

    // Advection moves smoothly rather than jumping discontinuously
    const jump = Math.hypot(next.advectX - before.advectX, next.advectZ - before.advectZ);
    expect(jump).toBeGreaterThan(0.001);
    expect(jump).toBeLessThan(0.1);

    // After settling under light rain, speed and rain intensity ramp up cleanly
    for (let i = 0; i < 600; i += 1) wind.step(1 / 60);
    const rainState = wind.getState();
    expect(rainState.rainIntensity).toBeGreaterThan(0.75);
    expect(rainState.speedMps).toBeGreaterThan(before.speedMps);
  });
});
