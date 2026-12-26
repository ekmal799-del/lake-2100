import type * as THREE from 'three/webgpu';
import type { PacingLevel } from '../core/frame-pacing.ts';

export interface SubmittedWorkQueue {
  onSubmittedWorkDone(): Promise<undefined>;
}

/** Inside the hysteresis dead zone of both DrsController (0.72..0.96) and FramePacer (0.75..0.92). */
const NEUTRAL_LOAD_RATIO = 0.85;

/**
 * GPU load estimate for devices whose browser exposes no `timestamp-query`.
 *
 * The interval between presented frames must not be used as GPU time: under an even vsync divisor
 * every on-time frame lasts exactly one frame budget however idle the GPU is (13.9 ms at 72 fps,
 * above the 13.0 ms GPU budget), so it always reads as sustained overload.
 *
 * Two things can be observed instead:
 * - whether a frame missed its vsync slot, which is the only evidence accepted for overload;
 * - how long the queue needed to drain, which slightly overestimates GPU time (it includes command
 *   encoding and callback latency) and is therefore safe evidence for headroom.
 */
export class FrameLoadEstimator {
  private readonly queue: SubmittedWorkQueue | null;
  private lastDoneMs = 0;
  private busyMs: number | null = null;

  constructor(queue: SubmittedWorkQueue | null) {
    this.queue = queue;
  }

  static forRenderer(renderer: THREE.WebGPURenderer): FrameLoadEstimator {
    const backend = renderer.backend as unknown as { device?: GPUDevice };
    return new FrameLoadEstimator(backend.device?.queue ?? null);
  }

  /** Call right after the frame's commands were submitted. */
  trackFrame(frameStartMs: number, now: () => number = () => performance.now()): Promise<void> {
    if (!this.queue) return Promise.resolve();
    return this.queue.onSubmittedWorkDone().then(
      () => {
        const doneMs = now();
        this.busyMs = doneMs - Math.max(frameStartMs, this.lastDoneMs);
        this.lastDoneMs = doneMs;
      },
      () => {
        // Device lost: reported by RenderEngine.onDeviceLost; only the measurement is dropped here.
        this.busyMs = null;
      },
    );
  }

  /** Load in ms, comparable against `budgetMs` by a controller with a dead zone around 0.85. */
  estimateMs(presentDeltaMs: number, level: PacingLevel, budgetMs: number): number {
    const vsyncMs = level.frameBudgetMs / level.divisor;
    const missedSlot = presentDeltaMs > level.frameBudgetMs + vsyncMs * 0.5;
    if (missedSlot) return this.busyMs ?? presentDeltaMs;
    const neutralMs = budgetMs * NEUTRAL_LOAD_RATIO;
    return this.busyMs === null ? neutralMs : Math.min(this.busyMs, neutralMs);
  }
}
