import { describe, expect, it } from 'vitest';
import { PERFORMANCE_CONFIG } from '../src/config/performance.ts';
import { QUALITY_CONFIG } from '../src/config/quality.ts';
import type { GraphicsModeConfig } from '../src/config/types.ts';
import { FramePacer } from '../src/core/frame-pacing.ts';
import { DrsController } from '../src/render/drs.ts';
import { FrameLoadEstimator } from '../src/render/frame-load.ts';

interface SimResult {
  readonly scale: number;
  readonly fps: number;
}

/**
 * Replays main.ts's no-timestamp path for a GPU that needs `gpuMs` per frame at the starting
 * resolution (cost scales with pixel count) on a `hz` panel. `queueVisible` = completion time known.
 */
async function simulate(
  config: GraphicsModeConfig,
  hz: number,
  gpuMsAt: (tMs: number) => number,
  seconds: number,
  queueVisible: boolean,
): Promise<SimResult> {
  const pacer = new FramePacer(config.id);
  pacer.setDetectedRefreshHz(hz);
  const drs = new DrsController(config);
  const queue = queueVisible ? { onSubmittedWorkDone: () => Promise.resolve(undefined) } : null;
  const load = new FrameLoadEstimator(queue);
  const vsync = 1000 / hz;
  let t = 0;
  while (t < seconds * 1000) {
    const level = pacer.getActiveLevel();
    const pixelRatio = (drs.getScale() / config.startingResolutionScale) ** 2;
    const gpuMs = gpuMsAt(t) * pixelRatio;
    const slots = Math.max(level.divisor, Math.ceil(gpuMs / vsync - 1e-6));
    const delta = slots * vsync;
    const start = t;
    await load.trackFrame(start, () => start + gpuMs + 1.5);
    t += delta;
    drs.recordSample(load.estimateMs(delta, level, config.maxGpuMs), t);
    pacer.recordFrameLoad(load.estimateMs(delta, level, level.frameBudgetMs), t);
  }
  return { scale: drs.getScale(), fps: pacer.getSnapshot().targetFps };
}

describe('FrameLoadEstimator (devices without GPU timestamps)', () => {
  const modes = [PERFORMANCE_CONFIG, QUALITY_CONFIG] as const;

  it.each([144, 120, 90, 60])('never degrades an on-time device on a %i Hz panel', async (hz) => {
    for (const config of modes) {
      const fullRate = new FramePacer(config.id);
      fullRate.setDetectedRefreshHz(hz);
      for (const queueVisible of [false, true]) {
        const res = await simulate(config, hz, () => 5, 60, queueVisible);
        expect(res.scale).toBeGreaterThanOrEqual(config.startingResolutionScale);
        expect(res.fps).toBeCloseTo(fullRate.getSnapshot().targetFps, 3);
      }
    }
  });

  it('raises resolution when the queue proves headroom', async () => {
    const res = await simulate(PERFORMANCE_CONFIG, 144, () => 3, 60, true);
    expect(res.scale).toBe(PERFORMANCE_CONFIG.maxResolutionScale);
  });

  it('still lowers resolution when frames really miss their slot', async () => {
    for (const queueVisible of [false, true]) {
      const res = await simulate(PERFORMANCE_CONFIG, 144, () => 24, 30, queueVisible);
      expect(res.scale).toBe(PERFORMANCE_CONFIG.minResolutionScale);
    }
  });

  it('recovers after a temporary overload instead of staying blurry', async () => {
    const res = await simulate(PERFORMANCE_CONFIG, 144, (t) => (t < 10_000 ? 24 : 5), 90, true);
    expect(res.scale).toBeGreaterThanOrEqual(PERFORMANCE_CONFIG.startingResolutionScale);
    expect(res.fps).toBeCloseTo(72, 3);
  });
});
