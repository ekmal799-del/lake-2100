import type { GraphicsModeConfig } from '../config/types.ts';

export interface DrsSnapshot {
  readonly scale: number;
  readonly stepIndex: number;
  readonly stepCount: number;
  readonly locked: boolean;
  readonly rollingP90Ms: number;
}

/**
 * Quantized Dynamic Resolution Scaling (DRS) controller with sustained-load hysteresis.
 *
 * Verified against Three.js r188 Reprojection.js: changing scenePass resolution resets
 * TAAU history for one frame (reseeded with bilinear upscale). Therefore DRS uses
 * discrete quantized steps and sustained rolling windows (2.5 s down / 6.0 s up,
 * 3.0 s minimum cooldown) rather than continuous per-frame oscillation.
 */
export class DrsController {
  private steps: readonly number[];
  private targetBudgetMs: number;
  private stepIndex: number;
  private locked = false;

  private readonly samples = new Float32Array(180);
  private writeIdx = 0;
  private sampleCount = 0;
  private readonly sortScratch = new Float32Array(180);

  private overBudgetSinceMs = -1;
  private underBudgetSinceMs = -1;
  private lastChangeMs = -10_000;
  private lastP90Ms = 0;

  constructor(config: GraphicsModeConfig) {
    this.steps = config.drsSteps;
    this.targetBudgetMs = config.maxGpuMs;
    this.stepIndex = this.findClosestIndex(config.startingResolutionScale);
  }

  applyMode(config: GraphicsModeConfig): number {
    this.steps = config.drsSteps;
    this.targetBudgetMs = config.maxGpuMs;
    this.stepIndex = this.findClosestIndex(config.startingResolutionScale);
    this.resetWindow();
    return this.getScale();
  }

  setLocked(locked: boolean): void {
    this.locked = locked;
  }

  setManualScale(scale: number): number {
    this.stepIndex = this.findClosestIndex(scale);
    this.resetWindow();
    return this.getScale();
  }

  getScale(): number {
    return this.steps[this.stepIndex] ?? 0.5;
  }

  resetWindow(): void {
    this.sampleCount = 0;
    this.writeIdx = 0;
    this.overBudgetSinceMs = -1;
    this.underBudgetSinceMs = -1;
  }

  /**
   * Feeds a load sample in ms (GPU timestamps, else FrameLoadEstimator; never the raw frame interval).
   * Returns the new resolution scale if a quantized step change occurred, otherwise null.
   */
  recordSample(frameMs: number, nowMs: number): number | null {
    if (!Number.isFinite(frameMs) || frameMs <= 0) return null;

    this.samples[this.writeIdx] = frameMs;
    this.writeIdx = (this.writeIdx + 1) % this.samples.length;
    if (this.sampleCount < this.samples.length) this.sampleCount += 1;

    if (this.locked || this.sampleCount < 20) return null;

    const p90 = this.computeP90();
    this.lastP90Ms = p90;

    const cooldownElapsed = nowMs - this.lastChangeMs >= 3000;

    // Sustained overload -> step down resolution
    if (p90 > this.targetBudgetMs * 0.96 && this.stepIndex > 0) {
      this.underBudgetSinceMs = -1;
      if (this.overBudgetSinceMs < 0) {
        this.overBudgetSinceMs = nowMs;
      } else if (cooldownElapsed && nowMs - this.overBudgetSinceMs >= 2500) {
        this.stepIndex -= 1;
        this.lastChangeMs = nowMs;
        this.resetWindow();
        return this.getScale();
      }
      return null;
    }

    // Sustained headroom -> step up resolution
    if (p90 < this.targetBudgetMs * 0.72 && this.stepIndex < this.steps.length - 1) {
      this.overBudgetSinceMs = -1;
      if (this.underBudgetSinceMs < 0) {
        this.underBudgetSinceMs = nowMs;
      } else if (cooldownElapsed && nowMs - this.underBudgetSinceMs >= 6000) {
        this.stepIndex += 1;
        this.lastChangeMs = nowMs;
        this.resetWindow();
        return this.getScale();
      }
      return null;
    }

    this.overBudgetSinceMs = -1;
    this.underBudgetSinceMs = -1;
    return null;
  }

  private findClosestIndex(target: number): number {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < this.steps.length; i += 1) {
      const val = this.steps[i] ?? 0.5;
      const dist = Math.abs(val - target);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private computeP90(): number {
    const n = this.sampleCount;
    for (let i = 0; i < n; i += 1) {
      this.sortScratch[i] = this.samples[i] ?? 0;
    }
    const view = this.sortScratch.subarray(0, n);
    view.sort();
    return view[Math.min(n - 1, Math.floor(n * 0.9))] ?? 0;
  }

  getSnapshot(): DrsSnapshot {
    return {
      scale: this.getScale(),
      stepIndex: this.stepIndex,
      stepCount: this.steps.length,
      locked: this.locked,
      rollingP90Ms: this.lastP90Ms,
    };
  }
}
