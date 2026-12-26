import type { BenchmarkSceneKind, GraphicsModeId, OutputScaleOption } from '../config/types.ts';
import { APP_PHASE } from '../config/version.ts';
import type { GpuAdapterSummary } from '../core/gpu-check.ts';
import type { PacingSnapshot } from '../core/frame-pacing.ts';
import type { PassTimingsSnapshot } from '../render/gpu-timer.ts';
import type { ReflectionPassMetrics } from '../water/planar-reflection.ts';

export interface BenchmarkPassSummary {
  readonly label: string;
  readonly sceneKind: BenchmarkSceneKind;
  readonly mode: GraphicsModeId;
  readonly outputScale: OutputScaleOption;
  readonly durationSec: number;
  readonly framesRendered: number;
  readonly avgFps: number;
  readonly onePercentLowFps: number;
  readonly avgFrameMs: number;
  readonly p99FrameMs: number;
  readonly passTimings: PassTimingsSnapshot;
  readonly internalResolution: string;
  readonly outputResolution: string;
  readonly drsScaleMin: number;
  readonly drsScaleMax: number;
  readonly hdrFormat: string;
  readonly reflectionClipMode: ReflectionPassMetrics['clipMode'];
  readonly pacing: PacingSnapshot;
  readonly avgMainTriangles: number;
  readonly avgShadowTriangles: number;
  readonly avgReflectionTriangles: number;
  readonly avgMainDrawCalls: number;
  readonly avgShadowDrawCalls: number;
  readonly avgReflectionDrawCalls: number;
  readonly avgTotalDrawCalls: number;
  readonly gpuMemoryMB: number;
  readonly jsHeapMB: number | null;
}

export interface EnduranceComparisonSummary {
  readonly sceneKind: BenchmarkSceneKind;
  readonly mode: GraphicsModeId;
  readonly outputScale: OutputScaleOption;
  readonly totalDurationSec: number;
  readonly minute1: BenchmarkPassSummary;
  readonly minute10: BenchmarkPassSummary;
}

export interface BenchmarkReportPayload {
  readonly reportKind: 'simple-terrain-benchmark' | 'synthetic-stress-benchmark' | 'endurance-10min';
  readonly timestampIso: string;
  readonly appVersion: string;
  readonly backendName: string;
  readonly viewportCss: string;
  readonly devicePixelRatio: number;
  readonly userAgent: string;
  readonly adapter: GpuAdapterSummary;
  readonly passes: readonly BenchmarkPassSummary[];
  readonly endurance?: EnduranceComparisonSummary;
  readonly errors: readonly string[];
}

function fmt(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'N/A';
  return val.toFixed(digits);
}

function fmtInt(val: number): string {
  return Math.round(val).toLocaleString('en-US');
}

function formatSinglePass(p: BenchmarkPassSummary): string[] {
  const lines: string[] = [];
  lines.push(`--- ${p.label} ---`);
  lines.push(
    `Scene: ${p.sceneKind === 'synthetic-stress' ? 'SYNTHETIC STRESS SCENE (Budget Proxy)' : 'SIMPLE TEST TERRAIN'} | Mode: ${p.mode.toUpperCase()} | Output Scale: ${p.outputScale.toFixed(2)}x`,
  );
  lines.push(
    `Duration: ${fmt(p.durationSec, 1)} s | Frames: ${p.framesRendered} | Avg FPS: ${fmt(p.avgFps, 1)} | 1% Low FPS: ${fmt(p.onePercentLowFps, 1)}`,
  );
  lines.push(
    `Frame Time: avg ${fmt(p.avgFrameMs, 2)} ms | p99 ${fmt(p.p99FrameMs, 2)} ms`,
  );

  const pt = p.passTimings;
  if (pt.timestampsAvailable && pt.totalMs !== null) {
    lines.push(
      `GPU Time (GPUTimer): total ${fmt(pt.totalMs)} ms | reflection ${fmt(pt.reflectionMs)} ms | scene+shadow ${fmt(pt.sceneAndShadowMs)} ms | TAAU ${fmt(pt.taauMs)} ms | composite ${fmt(pt.compositeMs)} ms`,
    );
  } else {
    lines.push('GPU Time (GPUTimer): timestamps unavailable on this device/driver');
  }

  const pacingWarn = p.pacing.targetFailed
    ? ' [FAILURE: fell below 30 fps Quality target -> 24 fps last resort]'
    : '';
  lines.push(
    `Pacing: panel ${fmt(p.pacing.rawRefreshHz, 1)} Hz (snapped ${p.pacing.snappedRefreshHz} Hz) | divisor /${p.pacing.activeDivisor} -> target ${fmt(p.pacing.targetFps, 1)} fps${pacingWarn}`,
  );
  lines.push(
    `Resolution: internal ${p.internalResolution} (DRS ${fmt(p.drsScaleMin, 2)}-${fmt(p.drsScaleMax, 2)}) -> output ${p.outputResolution} | HDR: ${p.hdrFormat} | ReflClip: ${p.reflectionClipMode}`,
  );
  lines.push(
    `Triangles (separate): main ${fmtInt(p.avgMainTriangles)} | shadow ${fmtInt(p.avgShadowTriangles)} | reflection ${fmtInt(p.avgReflectionTriangles)}`,
  );
  lines.push(
    `Draw Calls: total ${fmtInt(p.avgTotalDrawCalls)} (main ${fmtInt(p.avgMainDrawCalls)} + shadow ${fmtInt(p.avgShadowDrawCalls)} + reflection ${fmtInt(p.avgReflectionDrawCalls)})`,
  );
  lines.push(
    `Memory: renderer-tracked GPU ${fmt(p.gpuMemoryMB, 1)} MB | JS Heap ${p.jsHeapMB !== null ? `${fmt(p.jsHeapMB, 1)} MB` : 'N/A'}`,
  );
  return lines;
}

export function formatBenchmarkReport(payload: BenchmarkReportPayload): string {
  const lines: string[] = [];
  const headerTitle =
    payload.reportKind === 'synthetic-stress-benchmark'
      ? `LAKE 2100 — PHASE ${APP_PHASE} SYNTHETIC STRESS BENCHMARK (BUDGET PROXY)`
      : payload.reportKind === 'endurance-10min'
        ? `LAKE 2100 — PHASE ${APP_PHASE} 10-MINUTE ENDURANCE REPORT`
        : `LAKE 2100 — PHASE ${APP_PHASE} SIMPLE TERRAIN BENCHMARK`;

  lines.push(`=== ${headerTitle} ===`);
  lines.push(`Timestamp: ${payload.timestampIso} | Build: ${payload.appVersion}`);
  lines.push(
    `Backend: ${payload.backendName} | Viewport: ${payload.viewportCss} @ DPR ${fmt(payload.devicePixelRatio, 2)}`,
  );
  lines.push(
    `Adapter: vendor=${payload.adapter.vendor} arch=${payload.adapter.architecture} device=${payload.adapter.device || 'n/a'} fallback=${payload.adapter.isFallbackAdapter}`,
  );
  lines.push(
    `WebGPU Features: timestamp-query=${payload.adapter.hasTimestampQuery} | rg11b10ufloat-renderable=${payload.adapter.hasRg11b10ufloatRenderable} | clip-distances=${payload.adapter.hasClipDistances} | astc=${payload.adapter.hasAstc}`,
  );
  lines.push('');

  for (const pass of payload.passes) {
    lines.push(...formatSinglePass(pass));
    lines.push('');
  }

  if (payload.endurance) {
    const e = payload.endurance;
    const fpsDeltaPct =
      e.minute1.avgFps > 0
        ? ((e.minute10.avgFps - e.minute1.avgFps) / e.minute1.avgFps) * 100
        : 0;
    lines.push('=== MINUTE 1 vs MINUTE 10 THERMAL COMPARISON ===');
    lines.push(
      `Selected Mode: ${e.mode.toUpperCase()} | Scene: ${e.sceneKind} | Output: ${e.outputScale.toFixed(2)}x | Total: ${fmt(e.totalDurationSec, 0)} s`,
    );
    lines.push(
      `Minute 1 : Avg ${fmt(e.minute1.avgFps, 1)} fps | 1% Low ${fmt(e.minute1.onePercentLowFps, 1)} fps | GPU ${fmt(e.minute1.passTimings.totalMs)} ms | DRS ${fmt(e.minute1.drsScaleMin, 2)}-${fmt(e.minute1.drsScaleMax, 2)}`,
    );
    lines.push(
      `Minute 10: Avg ${fmt(e.minute10.avgFps, 1)} fps | 1% Low ${fmt(e.minute10.onePercentLowFps, 1)} fps | GPU ${fmt(e.minute10.passTimings.totalMs)} ms | DRS ${fmt(e.minute10.drsScaleMin, 2)}-${fmt(e.minute10.drsScaleMax, 2)}`,
    );
    lines.push(`Thermal Drift (M1 -> M10 Avg FPS): ${fpsDeltaPct >= 0 ? '+' : ''}${fmt(fpsDeltaPct, 1)}%`);
    lines.push('');
  }

  lines.push(`Errors (${payload.errors.length}):`);
  if (payload.errors.length === 0) {
    lines.push('  none');
  } else {
    for (const err of payload.errors) {
      lines.push(`  - ${err}`);
    }
  }
  lines.push(`UA: ${payload.userAgent}`);
  return lines.join('\n');
}
