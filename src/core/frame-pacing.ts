import type { GraphicsModeId } from '../config/types.ts';

export interface PacingLevel {
  readonly divisor: number;
  readonly targetFps: number;
  readonly frameBudgetMs: number;
  /** True only for last-resort fallbacks that fail the contract's mode target (e.g. 24 fps in Quality on 144 Hz). */
  readonly targetFailed: boolean;
}

export interface PacingSnapshot {
  readonly rawRefreshHz: number;
  readonly snappedRefreshHz: number;
  readonly mode: GraphicsModeId;
  readonly activeDivisor: number;
  readonly targetFps: number;
  readonly frameBudgetMs: number;
  readonly targetFailed: boolean;
  readonly ladder: readonly PacingLevel[];
}

const STANDARD_REFRESH_RATES = [60, 90, 120, 144] as const;

export function snapRefreshRate(rawHz: number): number {
  if (!Number.isFinite(rawHz) || rawHz <= 20) return 60;
  for (const std of STANDARD_REFRESH_RATES) {
    if (Math.abs(rawHz - std) / std <= 0.04) {
      return std;
    }
  }
  return Math.max(30, Math.round(rawHz));
}

/**
 * Returns the ordered integer-divisor ladder for a given panel refresh rate and graphics mode.
 *
 * 144 Hz rules (Section 9 + Phase 0 Correction #2):
 * - Performance: 72 fps (div 2) -> 48 fps (div 3)
 * - Quality: 36 fps (div 4) -> 28.8 fps (div 5) -> 24 fps (div 6, last resort, targetFailed = true)
 */
export function buildDivisorLadder(snappedHz: number, mode: GraphicsModeId): readonly PacingLevel[] {
  const make = (divisor: number, targetFailed = false): PacingLevel => {
    const targetFps = snappedHz / divisor;
    return {
      divisor,
      targetFps,
      frameBudgetMs: 1000 / targetFps,
      targetFailed,
    };
  };

  if (snappedHz === 144) {
    if (mode === 'performance') {
      return [make(2, false), make(3, false)];
    }
    return [make(4, false), make(5, false), make(6, true)];
  }

  if (snappedHz === 120) {
    if (mode === 'performance') {
      return [make(2, false), make(3, false)];
    }
    return [make(4, false), make(5, true)];
  }

  if (snappedHz === 90) {
    if (mode === 'performance') {
      return [make(2, false), make(3, true)];
    }
    return [make(3, false), make(4, true)];
  }

  if (snappedHz === 60) {
    if (mode === 'performance') {
      return [make(1, false), make(2, true)];
    }
    return [make(2, false), make(3, true)];
  }

  // Generic panel refresh rate: pick integer divisors closest to mode target
  const desiredFps = mode === 'performance' ? 60 : 30;
  const baseDiv = Math.max(1, Math.round(snappedHz / desiredFps));
  const nextDiv = baseDiv + 1;
  const minAcceptable = mode === 'performance' ? 45 : 27;
  return [
    make(baseDiv, snappedHz / baseDiv < minAcceptable),
    make(nextDiv, snappedHz / nextDiv < minAcceptable),
  ];
}

export class FramePacer {
  private readonly rafSamples = new Float64Array(48);
  private rafSampleCount = 0;
  private lastRafMs = 0;
  private rawRefreshHz = 60;
  private snappedRefreshHz = 60;
  private mode: GraphicsModeId = 'performance';
  private ladder: readonly PacingLevel[] = buildDivisorLadder(60, 'performance');
  private levelIndex = 0;
  private vsyncTick = 0;

  // Rolling sustained load window (frame execution ms, up to 180 rendered frames)
  private readonly loadSamples = new Float32Array(180);
  private loadWriteIdx = 0;
  private loadCount = 0;
  private overBudgetSinceMs = -1;
  private underBudgetSinceMs = -1;
  private lastSwitchMs = 0;

  constructor(initialMode: GraphicsModeId = 'performance') {
    this.setMode(initialMode);
  }

  setMode(mode: GraphicsModeId): void {
    this.mode = mode;
    this.ladder = buildDivisorLadder(this.snappedRefreshHz, mode);
    this.levelIndex = 0;
    this.resetGovernor();
  }

  resetRefreshDetection(): void {
    this.rafSampleCount = 0;
    this.lastRafMs = 0;
    this.vsyncTick = 0;
  }

  private resetGovernor(): void {
    this.loadCount = 0;
    this.loadWriteIdx = 0;
    this.overBudgetSinceMs = -1;
    this.underBudgetSinceMs = -1;
  }

  /**
   * Called on every requestAnimationFrame callback.
   * Returns true if this vsync tick should render and present a frame under the active integer divisor.
   */
  onVsync(nowMs: number): boolean {
    if (this.lastRafMs > 0) {
      const deltaMs = nowMs - this.lastRafMs;
      if (deltaMs >= 4 && deltaMs <= 45 && this.rafSampleCount < this.rafSamples.length) {
        this.rafSamples[this.rafSampleCount] = deltaMs;
        this.rafSampleCount += 1;
        if (this.rafSampleCount === this.rafSamples.length) {
          this.finalizeRefreshRate();
        }
      }
    }
    this.lastRafMs = nowMs;

    const active = this.getActiveLevel();
    this.vsyncTick = (this.vsyncTick + 1) % active.divisor;
    return this.vsyncTick === 0;
  }

  private finalizeRefreshRate(): void {
    const sorted = Array.from(this.rafSamples).sort((a, b) => a - b);
    const medianMs = sorted[Math.floor(sorted.length / 2)] ?? 16.6667;
    this.rawRefreshHz = 1000 / medianMs;
    this.snappedRefreshHz = snapRefreshRate(this.rawRefreshHz);
    this.ladder = buildDivisorLadder(this.snappedRefreshHz, this.mode);
    this.levelIndex = Math.min(this.levelIndex, this.ladder.length - 1);
  }

  /** Allows unit tests or external overrides to set detected refresh rate directly. */
  setDetectedRefreshHz(rawHz: number): void {
    this.rawRefreshHz = rawHz;
    this.snappedRefreshHz = snapRefreshRate(rawHz);
    this.ladder = buildDivisorLadder(this.snappedRefreshHz, this.mode);
    this.levelIndex = 0;
    this.resetGovernor();
  }

  /**
   * Feeds a load sample in ms (GPU timestamps, else FrameLoadEstimator; never the raw frame interval)
   * into the sustained-load hysteresis governor.
   */
  recordFrameLoad(frameMs: number, nowMs: number): void {
    if (!Number.isFinite(frameMs) || frameMs <= 0) return;

    this.loadSamples[this.loadWriteIdx] = frameMs;
    this.loadWriteIdx = (this.loadWriteIdx + 1) % this.loadSamples.length;
    if (this.loadCount < this.loadSamples.length) this.loadCount += 1;
    if (this.loadCount < 20) return;

    const p90 = this.computeP90();
    const active = this.getActiveLevel();

    // Step down (higher divisor) if p90 exceeds 92% of active frame interval for >= 3.0 s
    if (p90 > active.frameBudgetMs * 0.92 && this.levelIndex < this.ladder.length - 1) {
      this.underBudgetSinceMs = -1;
      if (this.overBudgetSinceMs < 0) {
        this.overBudgetSinceMs = nowMs;
      } else if (nowMs - this.overBudgetSinceMs >= 3000 && nowMs - this.lastSwitchMs >= 3000) {
        this.levelIndex += 1;
        this.lastSwitchMs = nowMs;
        this.resetGovernor();
      }
      return;
    }

    // Step up (lower divisor) if p90 stays below 75% of the faster level's budget for >= 10.0 s
    if (this.levelIndex > 0) {
      const faster = this.ladder[this.levelIndex - 1];
      if (faster && p90 < faster.frameBudgetMs * 0.75) {
        this.overBudgetSinceMs = -1;
        if (this.underBudgetSinceMs < 0) {
          this.underBudgetSinceMs = nowMs;
        } else if (nowMs - this.underBudgetSinceMs >= 10_000 && nowMs - this.lastSwitchMs >= 5000) {
          this.levelIndex -= 1;
          this.lastSwitchMs = nowMs;
          this.resetGovernor();
        }
        return;
      }
    }

    this.overBudgetSinceMs = -1;
    this.underBudgetSinceMs = -1;
  }

  private readonly sortScratch = new Float32Array(180);

  private computeP90(): number {
    const n = this.loadCount;
    for (let i = 0; i < n; i += 1) {
      this.sortScratch[i] = this.loadSamples[i] ?? 0;
    }
    const view = this.sortScratch.subarray(0, n);
    view.sort();
    const idx = Math.min(n - 1, Math.floor(n * 0.9));
    return view[idx] ?? 0;
  }

  getActiveLevel(): PacingLevel {
    return this.ladder[this.levelIndex] ?? this.ladder[0] ?? {
      divisor: 1,
      targetFps: 60,
      frameBudgetMs: 16.67,
      targetFailed: false,
    };
  }

  getSnapshot(): PacingSnapshot {
    const active = this.getActiveLevel();
    return {
      rawRefreshHz: this.rawRefreshHz,
      snappedRefreshHz: this.snappedRefreshHz,
      mode: this.mode,
      activeDivisor: active.divisor,
      targetFps: active.targetFps,
      frameBudgetMs: active.frameBudgetMs,
      targetFailed: active.targetFailed,
      ladder: this.ladder,
    };
  }
}
