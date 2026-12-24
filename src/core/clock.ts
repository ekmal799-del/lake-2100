import { WORLD_CONSTANTS } from '../config/types.ts';

export class FixedClock {
  private readonly fixedDt: number;
  private readonly maxFrameDeltaSec: number;
  private accumulator = 0;
  private elapsedSec = 0;
  private lastNowMs = 0;
  private initialized = false;
  private frozen = false;

  constructor(fixedDt = WORLD_CONSTANTS.fixedStepSec, maxFrameDeltaSec = 0.1) {
    this.fixedDt = fixedDt;
    this.maxFrameDeltaSec = maxFrameDeltaSec;
  }

  setFrozen(frozen: boolean): void {
    this.frozen = frozen;
  }

  isFrozen(): boolean {
    return this.frozen;
  }

  getFixedDt(): number {
    return this.fixedDt;
  }

  getElapsedSec(): number {
    return this.elapsedSec;
  }

  reset(nowMs = performance.now()): void {
    this.lastNowMs = nowMs;
    this.accumulator = 0;
    this.initialized = true;
  }

  /**
   * Advances the accumulator and returns the number of fixed steps to run plus interpolation alpha.
   * Zero allocations: mutates and returns a reusable internal cursor object.
   */
  private readonly stepResult = { steps: 0, alpha: 0, frameDeltaMs: 0 };

  advance(nowMs: number): { readonly steps: number; readonly alpha: number; readonly frameDeltaMs: number } {
    if (!this.initialized) {
      this.lastNowMs = nowMs;
      this.initialized = true;
      this.stepResult.steps = 0;
      this.stepResult.alpha = 0;
      this.stepResult.frameDeltaMs = 0;
      return this.stepResult;
    }

    const rawDeltaMs = Math.max(0, nowMs - this.lastNowMs);
    this.lastNowMs = nowMs;
    this.stepResult.frameDeltaMs = rawDeltaMs;

    if (this.frozen) {
      this.stepResult.steps = 0;
      this.stepResult.alpha = 0;
      return this.stepResult;
    }

    const clampedSec = Math.min(rawDeltaMs / 1000, this.maxFrameDeltaSec);
    this.accumulator += clampedSec;

    let steps = 0;
    while (this.accumulator >= this.fixedDt && steps < 6) {
      this.accumulator -= this.fixedDt;
      this.elapsedSec += this.fixedDt;
      steps += 1;
    }

    this.stepResult.steps = steps;
    this.stepResult.alpha = this.accumulator / this.fixedDt;
    return this.stepResult;
  }
}
