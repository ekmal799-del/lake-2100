import * as THREE from 'three/webgpu';
import type { BenchmarkSceneKind, GraphicsModeId, OutputScaleOption } from '../config/types.ts';
import type { PacingSnapshot } from '../core/frame-pacing.ts';
import type { FrameRenderTelemetry } from '../render/pipeline.ts';
import type { BenchmarkPassSummary } from './report-format.ts';

export interface RouteWaypoint {
  readonly pos: readonly [number, number, number];
  readonly lookAt: readonly [number, number, number];
}

/**
 * Deterministic 90-second benchmark route covering:
 * 1. Lake overview (west boardwalk -> north shore)
 * 2. Walk through the dense forest above the north shore, between the trunks at eye height
 * 3. Shoreline foliage and the south-shore building approach
 * 4. High drone orbit (75 m altitude)
 */
export const BENCHMARK_WAYPOINTS: readonly RouteWaypoint[] = [
  { pos: [-118, 3.6, 30], lookAt: [-20, 4.0, 74] },
  { pos: [-86, 9.0, -28], lookAt: [-10, 4.0, 58] },
  { pos: [10, 5.0, -75.4], lookAt: [-20, 4.5, 72] },
  { pos: [42.8, 5.62, -94.4], lookAt: [60, 6.6, -93.4] },
  { pos: [68.6, 8.11, -92.8], lookAt: [84, 5.0, -52] },
  { pos: [98, 4.8, -18], lookAt: [-15, 4.0, 62] },
  { pos: [65, 4.2, 68], lookAt: [-20, 4.2, 74] },
  { pos: [-20, 4.0, 75], lookAt: [5, 3.5, -30] },
  { pos: [-70, 28.0, 95], lookAt: [-10, 3.0, 20] },
  { pos: [-140, 72.0, -40], lookAt: [-10, 3.0, 40] },
  { pos: [95, 75.0, -105], lookAt: [-15, 3.0, 50] },
  { pos: [-118, 3.6, 30], lookAt: [-20, 4.0, 74] },
];

const _p0 = new THREE.Vector3();
const _p1 = new THREE.Vector3();
const _l0 = new THREE.Vector3();
const _l1 = new THREE.Vector3();
const _outPos = new THREE.Vector3();
const _outLook = new THREE.Vector3();

export function applyBenchmarkCameraPose(
  camera: THREE.PerspectiveCamera,
  normalizedProgress: number,
): void {
  const segCount = BENCHMARK_WAYPOINTS.length - 1;
  const wrapped = ((normalizedProgress % 1) + 1) % 1;
  const scaled = wrapped * segCount;
  const idx = Math.min(segCount - 1, Math.floor(scaled));
  const localT = scaled - idx;
  const smoothT = localT * localT * (3 - 2 * localT);

  const a = BENCHMARK_WAYPOINTS[idx];
  const b = BENCHMARK_WAYPOINTS[idx + 1];
  if (!a || !b) return;
  _p0.set(a.pos[0], a.pos[1], a.pos[2]);
  _p1.set(b.pos[0], b.pos[1], b.pos[2]);
  _l0.set(a.lookAt[0], a.lookAt[1], a.lookAt[2]);
  _l1.set(b.lookAt[0], b.lookAt[1], b.lookAt[2]);

  _outPos.lerpVectors(_p0, _p1, smoothT);
  _outLook.lerpVectors(_l0, _l1, smoothT);

  camera.position.copy(_outPos);
  camera.lookAt(_outLook);
  camera.updateMatrixWorld();
}

export class PassMetricsCollector {
  private readonly label: string;
  private readonly sceneKind: BenchmarkSceneKind;
  private readonly mode: GraphicsModeId;
  private readonly outputScale: OutputScaleOption;

  private readonly frameDeltas: number[] = [];
  private sampleCount = 0;
  private startMs = 0;
  private endMs = 0;
  private sumMainTris = 0;
  private sumShadowTris = 0;
  private sumReflTris = 0;
  private sumMainCalls = 0;
  private sumShadowCalls = 0;
  private sumReflCalls = 0;
  private sumTotalCalls = 0;
  private drsMin = Infinity;
  private drsMax = 0;
  private lastTelemetry: FrameRenderTelemetry | null = null;
  private lastPacing: PacingSnapshot | null = null;

  constructor(
    label: string,
    sceneKind: BenchmarkSceneKind,
    mode: GraphicsModeId,
    outputScale: OutputScaleOption,
  ) {
    this.label = label;
    this.sceneKind = sceneKind;
    this.mode = mode;
    this.outputScale = outputScale;
  }

  start(nowMs: number): void {
    this.startMs = nowMs;
    this.endMs = nowMs;
  }

  sample(
    nowMs: number,
    frameDeltaMs: number,
    telemetry: FrameRenderTelemetry,
    pacing: PacingSnapshot,
  ): void {
    this.endMs = nowMs;
    this.sampleCount += 1;
    if (frameDeltaMs > 0.1 && frameDeltaMs < 15000) {
      this.frameDeltas.push(frameDeltaMs);
    }
    this.sumMainTris += telemetry.mainTriangles;
    this.sumShadowTris += telemetry.shadowTriangles;
    this.sumReflTris += telemetry.reflectionTriangles;
    this.sumMainCalls += telemetry.mainDrawCalls;
    this.sumShadowCalls += telemetry.shadowDrawCalls;
    this.sumReflCalls += telemetry.reflectionDrawCalls;
    this.sumTotalCalls += telemetry.totalDrawCalls;
    this.drsMin = Math.min(this.drsMin, telemetry.resolutionScale);
    this.drsMax = Math.max(this.drsMax, telemetry.resolutionScale);
    this.lastTelemetry = telemetry;
    this.lastPacing = pacing;
  }

  finalize(): BenchmarkPassSummary {
    const frames = this.frameDeltas.length;
    const durationSec = Math.max(0.001, (this.endMs - this.startMs) / 1000);
    const sorted = [...this.frameDeltas].sort((a, b) => a - b);
    let sumMs = 0;
    for (const d of sorted) sumMs += d;
    const avgFrameMs = frames > 0 ? sumMs / frames : 0;
    const p99FrameMs =
      frames > 0 ? (sorted[Math.min(frames - 1, Math.floor(frames * 0.99))] ?? avgFrameMs) : 0;
    const avgFps = avgFrameMs > 0 ? 1000 / avgFrameMs : 0;
    const onePercentLowFps = p99FrameMs > 0 ? 1000 / p99FrameMs : 0;

    const tel = this.lastTelemetry;
    const denom = Math.max(1, this.sampleCount);

    const perfMem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    const jsHeapMB = perfMem ? perfMem.usedJSHeapSize / 1_000_000 : null;

    return {
      label: this.label,
      sceneKind: this.sceneKind,
      mode: this.mode,
      outputScale: this.outputScale,
      durationSec,
      framesRendered: frames,
      avgFps,
      onePercentLowFps,
      avgFrameMs,
      p99FrameMs,
      passTimings: tel?.passTimings ?? {
        timestampsAvailable: false,
        totalMs: null,
        reflectionMs: null,
        sceneAndShadowMs: null,
        taauMs: null,
        compositeMs: null,
      },
      internalResolution: tel ? `${tel.internalWidth}x${tel.internalHeight}` : '0x0',
      outputResolution: tel ? `${tel.outputWidth}x${tel.outputHeight}` : '0x0',
      drsScaleMin: Number.isFinite(this.drsMin) ? this.drsMin : 0,
      drsScaleMax: this.drsMax,
      hdrFormat: tel?.hdrFormatLabel ?? 'unknown',
      reflectionClipMode: tel?.reflectionClipMode ?? 'hardware-clip-distances',
      pacing: this.lastPacing ?? {
        rawRefreshHz: 60,
        snappedRefreshHz: 60,
        mode: this.mode,
        activeDivisor: 1,
        targetFps: 60,
        frameBudgetMs: 16.67,
        targetFailed: false,
        ladder: [],
      },
      avgMainTriangles: this.sumMainTris / denom,
      avgShadowTriangles: this.sumShadowTris / denom,
      avgReflectionTriangles: this.sumReflTris / denom,
      avgMainDrawCalls: this.sumMainCalls / denom,
      avgShadowDrawCalls: this.sumShadowCalls / denom,
      avgReflectionDrawCalls: this.sumReflCalls / denom,
      avgTotalDrawCalls: this.sumTotalCalls / denom,
      gpuMemoryMB: (tel?.gpuMemoryEstimatedBytes ?? 0) / 1_000_000,
      jsHeapMB,
    };
  }
}

export interface BenchmarkSegmentSpec {
  readonly label: string;
  readonly sceneKind: BenchmarkSceneKind;
  readonly mode: GraphicsModeId;
  readonly outputScale: OutputScaleOption;
  readonly durationSec: number;
}

export function buildSimpleTerrainBenchmarkPlan(overrideSec: number | null): readonly BenchmarkSegmentSpec[] {
  const dur = overrideSec ?? 90;
  return [
    {
      label: 'Simple Terrain — Performance (1.00x Native)',
      sceneKind: 'simple-terrain',
      mode: 'performance',
      outputScale: 1.0,
      durationSec: dur,
    },
    {
      label: 'Simple Terrain — Quality (1.00x Native)',
      sceneKind: 'simple-terrain',
      mode: 'quality',
      outputScale: 1.0,
      durationSec: dur,
    },
  ];
}

/**
 * Phase 1 Correction #4: Synthetic Stress Benchmark tests BOTH Performance & Quality
 * at native 1.00x output (full 90 s route) AND measures TAAU at 0.75x output for direct comparison.
 */
export function buildSyntheticStressBenchmarkPlan(
  overrideSec: number | null,
): readonly BenchmarkSegmentSpec[] {
  const mainDur = overrideSec ?? 90;
  const compareDur = overrideSec !== null ? Math.max(2, Math.round(overrideSec * 0.5)) : 20;
  return [
    {
      label: 'Synthetic Stress — Performance @ 1.00x Native Output',
      sceneKind: 'synthetic-stress',
      mode: 'performance',
      outputScale: 1.0,
      durationSec: mainDur,
    },
    {
      label: 'Synthetic Stress — Performance @ 0.75x Output (TAAU Comparison)',
      sceneKind: 'synthetic-stress',
      mode: 'performance',
      outputScale: 0.75,
      durationSec: compareDur,
    },
    {
      label: 'Synthetic Stress — Quality @ 1.00x Native Output',
      sceneKind: 'synthetic-stress',
      mode: 'quality',
      outputScale: 1.0,
      durationSec: mainDur,
    },
    {
      label: 'Synthetic Stress — Quality @ 0.75x Output (TAAU Comparison)',
      sceneKind: 'synthetic-stress',
      mode: 'quality',
      outputScale: 0.75,
      durationSec: compareDur,
    },
  ];
}
