import type * as THREE from 'three/webgpu';
import type { BenchmarkSceneKind, GraphicsModeId, OutputScaleOption } from '../config/types.ts';
import type { GpuAdapterSummary } from '../core/gpu-check.ts';
import type { PacingSnapshot } from '../core/frame-pacing.ts';
import type { FrameRenderTelemetry } from '../render/pipeline.ts';
import {
  applyBenchmarkCameraPose,
  PassMetricsCollector,
  type BenchmarkSegmentSpec,
} from './benchmark.ts';
import {
  formatBenchmarkReport,
  type BenchmarkPassSummary,
  type BenchmarkReportPayload,
} from './report-format.ts';

export interface BenchmarkHost {
  readonly appVersion: string;
  readonly adapterSummary: GpuAdapterSummary;
  getBackendName(): string;
  getOutputScale(): OutputScaleOption;
  getErrors(): readonly string[];
  activate(scene: BenchmarkSceneKind, mode: GraphicsModeId, outputScale: OutputScaleOption): Promise<void>;
  onProgress(label: string, statsLine: string, ratio01: number): void;
  onComplete(title: string, reportText: string): void;
  onCancelled(): void;
}

interface ActiveRun {
  readonly kind: BenchmarkReportPayload['reportKind'];
  readonly segments: readonly BenchmarkSegmentSpec[];
  segmentIndex: number;
  segmentStartMs: number;
  collector: PassMetricsCollector;
  completedPasses: BenchmarkPassSummary[];
  enduranceMode?: GraphicsModeId;
  enduranceScene?: BenchmarkSceneKind;
  enduranceTotalSec?: number;
  minute1Collector?: PassMetricsCollector;
  minute1Done?: BenchmarkPassSummary;
  minute10Collector?: PassMetricsCollector;
  minute10Started?: boolean;
  resolvePromise?: (text: string) => void;
}

/**
 * Coordinates multi-segment 90 s benchmarks (Simple Terrain and Synthetic Stress 1.0x / 0.75x)
 * and single-mode user-selected 10-minute Endurance tests cleanly outside src/main.ts.
 */
export class BenchmarkRunner {
  private readonly host: BenchmarkHost;
  private activeRun: ActiveRun | null = null;
  private transitioning = false;

  constructor(host: BenchmarkHost) {
    this.host = host;
  }

  isRunning(): boolean {
    return this.activeRun !== null;
  }

  startSegmented(
    kind: 'simple-terrain-benchmark' | 'synthetic-stress-benchmark',
    segments: readonly BenchmarkSegmentSpec[],
  ): Promise<string> {
    return new Promise<string>((resolve) => {
      const first = segments[0];
      if (!first) {
        resolve('');
        return;
      }
      this.transitioning = true;
      void this.host.activate(first.sceneKind, first.mode, first.outputScale).then(() => {
        const now = performance.now();
        const collector = new PassMetricsCollector(
          first.label,
          first.sceneKind,
          first.mode,
          first.outputScale,
        );
        collector.start(now);
        this.activeRun = {
          kind,
          segments,
          segmentIndex: 0,
          segmentStartMs: now,
          collector,
          completedPasses: [],
          resolvePromise: resolve,
        };
        this.transitioning = false;
      });
    });
  }

  startEndurance(
    mode: GraphicsModeId,
    sceneKind: BenchmarkSceneKind,
    totalDurationSec: number,
  ): void {
    this.transitioning = true;
    void this.host.activate(sceneKind, mode, 1.0).then(() => {
      const now = performance.now();
      const label = `Endurance 10-Min (${mode.toUpperCase()} — ${sceneKind})`;
      const fullCollector = new PassMetricsCollector(label, sceneKind, mode, 1.0);
      const m1Collector = new PassMetricsCollector('Minute 1 (0-60 s)', sceneKind, mode, 1.0);
      const m10Collector = new PassMetricsCollector('Minute 10 (540-600 s)', sceneKind, mode, 1.0);
      fullCollector.start(now);
      m1Collector.start(now);
      this.activeRun = {
        kind: 'endurance-10min',
        segments: [{ label, sceneKind, mode, outputScale: 1.0, durationSec: totalDurationSec }],
        segmentIndex: 0,
        segmentStartMs: now,
        collector: fullCollector,
        completedPasses: [],
        enduranceMode: mode,
        enduranceScene: sceneKind,
        enduranceTotalSec: totalDurationSec,
        minute1Collector: m1Collector,
        minute10Collector: m10Collector,
        minute10Started: false,
      };
      this.transitioning = false;
    });
  }

  cancel(): void {
    if (!this.activeRun) return;
    const run = this.activeRun;
    this.activeRun = null;
    this.transitioning = false;
    this.host.onCancelled();
    run.resolvePromise?.('Cancelled');
  }

  updateCamera(camera: THREE.PerspectiveCamera, nowMs: number): void {
    if (!this.activeRun || this.transitioning) return;
    const elapsedSec = (nowMs - this.activeRun.segmentStartMs) / 1000;
    applyBenchmarkCameraPose(camera, (elapsedSec % 90) / 90);
  }

  recordFrame(
    nowMs: number,
    frameDeltaMs: number,
    telemetry: FrameRenderTelemetry,
    pacing: PacingSnapshot,
  ): void {
    const run = this.activeRun;
    if (!run || this.transitioning) return;

    const seg = run.segments[run.segmentIndex];
    if (!seg) return;

    run.collector.sample(nowMs, frameDeltaMs, telemetry, pacing);
    const segElapsedSec = (nowMs - run.segmentStartMs) / 1000;

    if (run.kind === 'endurance-10min' && run.enduranceTotalSec) {
      const totalSec = run.enduranceTotalSec;
      const m1Window = Math.min(60, totalSec * 0.25);
      const m10Start = Math.max(m1Window, totalSec - Math.min(60, totalSec * 0.25));

      if (segElapsedSec <= m1Window && run.minute1Collector) {
        run.minute1Collector.sample(nowMs, frameDeltaMs, telemetry, pacing);
      } else if (!run.minute1Done && run.minute1Collector) {
        run.minute1Done = run.minute1Collector.finalize();
      }

      if (segElapsedSec >= m10Start && run.minute10Collector) {
        if (!run.minute10Started) {
          run.minute10Collector.start(nowMs);
          run.minute10Started = true;
        }
        run.minute10Collector.sample(nowMs, frameDeltaMs, telemetry, pacing);
      }

      this.host.onProgress(
        `اختبار التحمل (${run.enduranceMode === 'quality' ? 'الجودة' : 'الأداء'}) — ${Math.floor(segElapsedSec)} / ${totalSec} ث`,
        `FPS ${(1000 / frameDeltaMs).toFixed(1)} | DRS ${telemetry.resolutionScale.toFixed(2)} | /${pacing.activeDivisor} (${pacing.targetFps.toFixed(1)} fps)`,
        Math.min(1, segElapsedSec / totalSec),
      );

      if (segElapsedSec >= totalSec) {
        this.completeRun();
      }
      return;
    }

    const totalSegs = run.segments.length;
    const overallPct =
      (run.segmentIndex + Math.min(1, segElapsedSec / seg.durationSec)) / totalSegs;
    this.host.onProgress(
      `${seg.label} (${run.segmentIndex + 1}/${totalSegs})`,
      `FPS ${(1000 / frameDeltaMs).toFixed(1)} | Main ${Math.round(telemetry.mainTriangles / 1000)}k | Shadow ${Math.round(telemetry.shadowTriangles / 1000)}k | Refl ${Math.round(telemetry.reflectionTriangles / 1000)}k`,
      overallPct,
    );

    if (segElapsedSec >= seg.durationSec) {
      run.completedPasses.push(run.collector.finalize());
      run.segmentIndex += 1;
      const nextSeg = run.segments[run.segmentIndex];
      if (!nextSeg) {
        this.completeRun();
        return;
      }

      this.transitioning = true;
      void this.host.activate(nextSeg.sceneKind, nextSeg.mode, nextSeg.outputScale).then(() => {
        if (!this.activeRun) {
          this.transitioning = false;
          return;
        }
        const startT = performance.now();
        this.activeRun.segmentStartMs = startT;
        this.activeRun.collector = new PassMetricsCollector(
          nextSeg.label,
          nextSeg.sceneKind,
          nextSeg.mode,
          nextSeg.outputScale,
        );
        this.activeRun.collector.start(startT);
        this.transitioning = false;
      });
    }
  }

  private completeRun(): void {
    const run = this.activeRun;
    if (!run) return;
    this.activeRun = null;

    if (run.kind === 'endurance-10min' && run.minute10Collector) {
      const m10 = run.minute10Collector.finalize();
      const m1 = run.minute1Done ?? run.collector.finalize();
      run.completedPasses.push(run.collector.finalize());
      const payload: BenchmarkReportPayload = {
        reportKind: 'endurance-10min',
        timestampIso: new Date().toISOString(),
        appVersion: this.host.appVersion,
        backendName: this.host.getBackendName(),
        viewportCss: `${window.innerWidth}x${window.innerHeight}`,
        devicePixelRatio: window.devicePixelRatio || 1,
        userAgent: navigator.userAgent,
        adapter: this.host.adapterSummary,
        passes: run.completedPasses,
        endurance: {
          sceneKind: run.enduranceScene ?? 'synthetic-stress',
          mode: run.enduranceMode ?? 'performance',
          outputScale: this.host.getOutputScale(),
          totalDurationSec: run.enduranceTotalSec ?? 600,
          minute1: m1,
          minute10: m10,
        },
        errors: this.host.getErrors(),
      };
      const text = formatBenchmarkReport(payload);
      this.host.onComplete('تقرير اختبار التحمل (10 دقائق)', text);
      run.resolvePromise?.(text);
      return;
    }

    const payload: BenchmarkReportPayload = {
      reportKind: run.kind,
      timestampIso: new Date().toISOString(),
      appVersion: this.host.appVersion,
      backendName: this.host.getBackendName(),
      viewportCss: `${window.innerWidth}x${window.innerHeight}`,
      devicePixelRatio: window.devicePixelRatio || 1,
      userAgent: navigator.userAgent,
      adapter: this.host.adapterSummary,
      passes: run.completedPasses,
      errors: this.host.getErrors(),
    };
    const text = formatBenchmarkReport(payload);
    const title =
      run.kind === 'synthetic-stress-benchmark'
        ? 'تقرير اختبار الضغط الاصطناعي (1.0× و 0.75× TAAU)'
        : 'تقرير اختبار أرض الاختبار';
    this.host.onComplete(title, text);
    run.resolvePromise?.(text);
  }
}
