import * as THREE from 'three/webgpu';

export type TimedPassId = 'total' | 'reflection' | 'sceneAndShadow' | 'taau' | 'composite';

export interface PassTimingsSnapshot {
  readonly timestampsAvailable: boolean;
  readonly totalMs: number | null;
  readonly reflectionMs: number | null;
  readonly sceneAndShadowMs: number | null;
  readonly taauMs: number | null;
  readonly compositeMs: number | null;
}

class RollingPassStat {
  private readonly ring = new Float32Array(60);
  private writeIdx = 0;
  private count = 0;
  private latestMs: number | null = null;

  push(ms: number): void {
    this.latestMs = ms;
    this.ring[this.writeIdx] = ms;
    this.writeIdx = (this.writeIdx + 1) % this.ring.length;
    if (this.count < this.ring.length) this.count += 1;
  }

  getLatest(): number | null {
    return this.latestMs;
  }

  getAverage(): number | null {
    if (this.count === 0) return null;
    let sum = 0;
    for (let i = 0; i < this.count; i += 1) {
      sum += this.ring[i] ?? 0;
    }
    return sum / this.count;
  }

  reset(): void {
    this.count = 0;
    this.writeIdx = 0;
    this.latestMs = null;
  }
}

/**
 * Non-blocking GPU pass profiler built on Three.js r188 THREE.GPUTimer.
 * Note: trackTimestamp and resolveTimestampsAsync() were removed in r188;
 * GPUTimer supports concurrent/nested timers natively via TimestampQueryPool.
 */
export class PassGpuProfiler {
  private readonly timers: Record<TimedPassId, THREE.GPUTimer>;
  private readonly active: Record<TimedPassId, boolean> = {
    total: false,
    reflection: false,
    sceneAndShadow: false,
    taau: false,
    composite: false,
  };
  private readonly stats: Record<TimedPassId, RollingPassStat> = {
    total: new RollingPassStat(),
    reflection: new RollingPassStat(),
    sceneAndShadow: new RollingPassStat(),
    taau: new RollingPassStat(),
    composite: new RollingPassStat(),
  };

  private timestampsAvailable = false;
  private disposed = false;

  constructor(renderer: THREE.WebGPURenderer) {
    this.timestampsAvailable = renderer.hasFeature('timestamp-query');
    this.timers = {
      total: new THREE.GPUTimer(renderer),
      reflection: new THREE.GPUTimer(renderer),
      sceneAndShadow: new THREE.GPUTimer(renderer),
      taau: new THREE.GPUTimer(renderer),
      composite: new THREE.GPUTimer(renderer),
    };
  }

  isAvailable(): boolean {
    return this.timestampsAvailable;
  }

  begin(passId: TimedPassId): void {
    if (this.disposed || !this.timestampsAvailable || this.active[passId]) return;
    this.active[passId] = true;
    try {
      this.timers[passId].begin();
    } catch {
      this.active[passId] = false;
      this.timestampsAvailable = false;
    }
  }

  end(passId: TimedPassId, onResolved?: (deltaMs: number) => void): void {
    if (this.disposed || !this.active[passId]) return;
    this.active[passId] = false;
    const promise = this.timers[passId].end();
    void promise.then((result) => {
      if (this.disposed) return;
      if (result === null) {
        this.timestampsAvailable = false;
        return;
      }
      if (Number.isFinite(result.delta) && result.delta >= 0) {
        this.stats[passId].push(result.delta);
        if (onResolved) onResolved(result.delta);
      }
    }).catch(() => {
      this.timestampsAvailable = false;
    });
  }

  resetStats(): void {
    this.stats.total.reset();
    this.stats.reflection.reset();
    this.stats.sceneAndShadow.reset();
    this.stats.taau.reset();
    this.stats.composite.reset();
  }

  getLatestTotalMs(): number | null {
    return this.stats.total.getLatest();
  }

  getAverages(): PassTimingsSnapshot {
    const totalMs = this.stats.total.getAverage();
    const reflectionMs = this.stats.reflection.getAverage();
    const sceneAndShadowMs = this.stats.sceneAndShadow.getAverage();
    const taauMs = this.stats.taau.getAverage();
    const rawComposite = this.stats.composite.getAverage();
    const derivedComposite =
      rawComposite !== null
        ? rawComposite
        : totalMs !== null && sceneAndShadowMs !== null && taauMs !== null
          ? Math.max(0, totalMs - (reflectionMs ?? 0) - sceneAndShadowMs - taauMs)
          : null;

    return {
      timestampsAvailable: this.timestampsAvailable,
      totalMs,
      reflectionMs,
      sceneAndShadowMs,
      taauMs,
      compositeMs: derivedComposite,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.resetStats();
  }
}
