import './styles/app.css';
import * as THREE from 'three/webgpu';
import { PERFORMANCE_CONFIG } from './config/performance.ts';
import { QUALITY_CONFIG } from './config/quality.ts';
import type {
  BenchmarkSceneKind,
  GraphicsModeConfig,
  GraphicsModeId,
  OutputScaleOption,
} from './config/types.ts';
import { WORLD_CONSTANTS } from './config/types.ts';
import { FixedClock } from './core/clock.ts';
import { FramePacer } from './core/frame-pacing.ts';
import { probeWebGpuSupport } from './core/gpu-check.ts';
import { DrsController } from './render/drs.ts';
import { RenderEngine, type ShadowTelemetrySource } from './render/pipeline.ts';
import { PlayerInput } from './player/input.ts';
import { WalkerController } from './player/walker.ts';
import { createPhase1TestWorld, type Phase1WorldHandle } from './world/test-terrain.ts';
import { createSyntheticStressScene, type SyntheticStressSceneHandle } from './debug/stress-scene.ts';
import { getFixedCameraView, parseUrlParams } from './debug/camera-views.ts';
import {
  buildSimpleTerrainBenchmarkPlan,
  buildSyntheticStressBenchmarkPlan,
} from './debug/benchmark.ts';
import { BenchmarkRunner } from './debug/benchmark-runner.ts';
import { ErrorPanel, renderWebGpuUnavailableScreen } from './ui/error-panel.ts';
import { LakeHud } from './ui/hud.ts';

const APP_VERSION = '0.1.0-phase1';

function getModeConfig(mode: GraphicsModeId): GraphicsModeConfig {
  return mode === 'quality' ? QUALITY_CONFIG : PERFORMANCE_CONFIG;
}

interface QaDebugApi {
  readonly ready: boolean;
  readonly backend: string;
  readonly getTelemetry: () => ReturnType<RenderEngine['getTelemetry']>;
  readonly getPacing: () => ReturnType<FramePacer['getSnapshot']>;
  readonly getErrors: () => readonly string[];
  readonly setMode: (mode: GraphicsModeId) => Promise<void>;
  readonly setScene: (scene: BenchmarkSceneKind) => Promise<void>;
  readonly setOutputScale: (scale: OutputScaleOption) => void;
  readonly runModeSwitchLeakTest: (iterations: number) => Promise<{
    beforeTextures: number;
    afterTextures: number;
    beforeGeometries: number;
    afterGeometries: number;
    leaked: boolean;
  }>;
  readonly runQuickStressBenchmark: (durationSec: number) => Promise<string>;
  readonly capturePngAsync: () => Promise<string>;
}

declare global {
  interface Window {
    __LAKE2100__?: QaDebugApi;
  }
}

async function bootstrap(): Promise<void> {
  const appEl = document.getElementById('app');
  if (!appEl) throw new Error('Missing #app container');

  const urlParams = parseUrlParams(window.location.search);
  const errorPanel = new ErrorPanel(appEl);

  const loadingEl = document.createElement('div');
  loadingEl.className = 'loading-overlay';
  const loadTitle = document.createElement('h2');
  loadTitle.textContent = 'بحيرة 2100';
  const loadStatus = document.createElement('p');
  loadStatus.className = 'muted-note';
  loadStatus.textContent = 'جاري فحص WebGPU وتهيئة الموارد...';
  loadingEl.append(loadTitle, loadStatus);
  appEl.append(loadingEl);

  const probe = await probeWebGpuSupport(urlParams.forceWebGlQa);
  if (!probe.ok) {
    loadingEl.remove();
    renderWebGpuUnavailableScreen(appEl, probe.titleAr, probe.reasonAr, probe.technicalDetail);
    return;
  }

  let currentMode: GraphicsModeId = urlParams.mode;
  let currentSceneKind: BenchmarkSceneKind = urlParams.scene;
  let currentConfig = getModeConfig(currentMode);

  const renderEngine = new RenderEngine(appEl, currentConfig, probe.adapterSummary, probe.backend);
  renderEngine.onDeviceLost((msg) => {
    errorPanel.report('WebGPU.deviceLost', msg, true);
  });
  renderEngine.onGpuError((msg) => {
    errorPanel.report('WebGPU.onError', msg, true);
  });

  await renderEngine.init(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
  renderEngine.setOutputScale(urlParams.outputScale);

  const camera = new THREE.PerspectiveCamera(
    56,
    Math.max(1, window.innerWidth) / Math.max(1, window.innerHeight),
    0.15,
    4500,
  );
  camera.layers.enableAll();

  const clock = new FixedClock(WORLD_CONSTANTS.fixedStepSec);
  clock.setFrozen(urlParams.freeze);

  const pacer = new FramePacer(currentMode);
  const drs = new DrsController(currentConfig);
  if (urlParams.viewId !== null || urlParams.freeze) {
    drs.setLocked(true);
  }

  loadStatus.textContent = 'جاري بناء تضاريس الاختبار وتجميع الشيدرز...';
  const testWorld: Phase1WorldHandle = createPhase1TestWorld(
    currentConfig,
    renderEngine.getReflectionTexture(),
  );
  let stressScene: SyntheticStressSceneHandle | null = null;
  let activeShadowTelemetry: ShadowTelemetrySource = testWorld.shadowNode;
  let activeClipGroup: THREE.ClippingGroup = testWorld.reflectionClipGroup;

  const walker = new WalkerController(testWorld.collider);
  const input = new PlayerInput(renderEngine.renderer.domElement);

  const applyFixedViewIfRequested = (): void => {
    if (urlParams.viewId === null) return;
    const view = getFixedCameraView(urlParams.viewId);
    if (!view) return;
    camera.fov = view.fov;
    camera.position.set(view.position[0], view.position[1], view.position[2]);
    camera.lookAt(view.lookAt[0], view.lookAt[1], view.lookAt[2]);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  };

  const activateSceneAndMode = async (
    sceneKind: BenchmarkSceneKind,
    mode: GraphicsModeId,
    outputScale?: OutputScaleOption,
  ): Promise<void> => {
    currentMode = mode;
    currentSceneKind = sceneKind;
    currentConfig = getModeConfig(mode);

    if (outputScale !== undefined) {
      renderEngine.setOutputScale(outputScale);
    }

    pacer.setMode(mode);
    const startScale = drs.applyMode(currentConfig);

    if (sceneKind === 'synthetic-stress') {
      if (stressScene) {
        stressScene.dispose();
        stressScene = null;
      }
      stressScene = createSyntheticStressScene(
        currentConfig,
        renderEngine.getReflectionTexture(),
        urlParams.seed,
      );
      activeShadowTelemetry = stressScene.shadowNode;
      activeClipGroup = stressScene.reflectionClipGroup;
      renderEngine.attachScene(stressScene.scene, camera, currentConfig);
    } else {
      if (stressScene) {
        stressScene.dispose();
        stressScene = null;
      }
      testWorld.rebuildShadows(currentConfig);
      activeShadowTelemetry = testWorld.shadowNode;
      activeClipGroup = testWorld.reflectionClipGroup;
      renderEngine.attachScene(testWorld.scene, camera, currentConfig);
    }

    renderEngine.setResolutionScale(startScale);
    renderEngine.resetProfilerStats();
    await renderEngine.compileActiveScene();
  };

  await activateSceneAndMode(currentSceneKind, currentMode, urlParams.outputScale);

  if (urlParams.viewId !== null) {
    applyFixedViewIfRequested();
  } else {
    walker.applyToCamera(camera, 0);
  }

  let hudRef: LakeHud | null = null;

  const restoreInteractiveState = (): void => {
    drs.setLocked(urlParams.viewId !== null || urlParams.freeze);
    input.setEnabled(urlParams.viewId === null);
    void activateSceneAndMode('simple-terrain', currentMode, 1.0).then(() => {
      hudRef?.setActiveScene('simple-terrain');
      hudRef?.setActiveMode(currentMode);
    });
  };

  const benchRunner = new BenchmarkRunner({
    appVersion: APP_VERSION,
    adapterSummary: probe.adapterSummary,
    getBackendName: () => renderEngine.getBackendName(),
    getOutputScale: () => renderEngine.getOutputScale(),
    getErrors: () => errorPanel.getErrorMessages(),
    activate: async (sceneKind, mode, outputScale) => {
      await activateSceneAndMode(sceneKind, mode, outputScale);
      hudRef?.setActiveScene(sceneKind);
      hudRef?.setActiveMode(mode);
    },
    onProgress: (label, statsLine, ratio) => hudRef?.showBenchmarkProgress(label, statsLine, ratio),
    onComplete: (title, reportText) => {
      hudRef?.hideBenchmarkProgress();
      hudRef?.showReportModal(title, reportText);
      restoreInteractiveState();
    },
    onCancelled: () => {
      hudRef?.hideBenchmarkProgress();
      restoreInteractiveState();
    },
  });

  const hud = new LakeHud(appEl, currentMode, currentSceneKind, {
    onModeChange: (mode) => {
      if (benchRunner.isRunning()) return;
      void activateSceneAndMode(currentSceneKind, mode);
    },
    onSceneChange: (sceneKind) => {
      if (benchRunner.isRunning()) return;
      void activateSceneAndMode(sceneKind, currentMode);
    },
    onSensitivityChange: (val) => input.setSensitivity(val),
    onBobToggle: (enabled) => walker.setBobEnabled(enabled),
    onStartSimpleBenchmark: () => {
      input.setEnabled(false);
      drs.setLocked(false);
      void benchRunner.startSegmented(
        'simple-terrain-benchmark',
        buildSimpleTerrainBenchmarkPlan(urlParams.benchDurationOverrideSec),
      );
    },
    onStartStressBenchmark: () => {
      input.setEnabled(false);
      drs.setLocked(false);
      void benchRunner.startSegmented(
        'synthetic-stress-benchmark',
        buildSyntheticStressBenchmarkPlan(urlParams.benchDurationOverrideSec),
      );
    },
    onStartEndurance: (mode, sceneKind) => {
      input.setEnabled(false);
      drs.setLocked(false);
      benchRunner.startEndurance(mode, sceneKind, urlParams.benchDurationOverrideSec ?? 600);
    },
    onCancelBenchmark: () => benchRunner.cancel(),
    onCapturePhoto: () => {
      hud.setHiddenForCapture(true);
      requestAnimationFrame(() => {
        renderEngine.renderFrame(true, activeShadowTelemetry, activeClipGroup);
        void renderEngine
          .captureFramePngAsync()
          .then((dataUrl) => {
            hud.setHiddenForCapture(false);
            const link = document.createElement('a');
            link.href = dataUrl;
            link.download = `lake-2100-phase1-${Date.now()}.png`;
            link.click();
          })
          .catch((err: unknown) => {
            hud.setHiddenForCapture(false);
            errorPanel.report('PhotoCapture', String(err), true);
          });
      });
    },
    onToggleFullscreen: () => {
      if (!document.fullscreenElement) {
        void document.documentElement.requestFullscreen?.().catch(() => undefined);
      } else {
        void document.exitFullscreen?.().catch(() => undefined);
      }
    },
    onResetPosition: () => {
      const [sx, sy, sz] = WORLD_CONSTANTS.startPosition;
      walker.teleport(sx, sy, sz, WORLD_CONSTANTS.startYawRad, WORLD_CONSTANTS.startPitchRad);
    },
    onTriggerErrorPanelTest: () => {
      errorPanel.report(
        'manual-diagnostic-test',
        'Phase 1 on-screen error panel verification test (not a real crash).',
        true,
      );
    },
  });
  hudRef = hud;

  input.onStickChange((state) => hud.updateStickVisual(state));
  input.onUserActivity(() => hud.bumpAutoFade());

  if (urlParams.viewId !== null) {
    input.setEnabled(false);
    hud.setHiddenForCapture(true);
  }

  const onResize = (): void => {
    renderEngine.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
    pacer.resetRefreshDetection();
  };
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);

  let pausedByVisibility = false;
  document.addEventListener('visibilitychange', () => {
    pausedByVisibility = document.hidden;
    if (!pausedByVisibility) {
      clock.reset(performance.now());
      pacer.resetRefreshDetection();
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyM') hud.openSettings();
  });

  window.__LAKE2100__ = {
    ready: true,
    backend: renderEngine.getBackendName(),
    getTelemetry: () => renderEngine.getTelemetry(),
    getPacing: () => pacer.getSnapshot(),
    getErrors: () => errorPanel.getErrorMessages(),
    setMode: async (mode: GraphicsModeId) => {
      await activateSceneAndMode(currentSceneKind, mode);
      hud.setActiveMode(mode);
    },
    setScene: async (scene: BenchmarkSceneKind) => {
      await activateSceneAndMode(scene, currentMode);
      hud.setActiveScene(scene);
    },
    setOutputScale: (scale: OutputScaleOption) => {
      renderEngine.setOutputScale(scale);
    },
    runModeSwitchLeakTest: async (iterations: number) => {
      await activateSceneAndMode('simple-terrain', 'performance');
      renderEngine.renderFrame(true, activeShadowTelemetry, activeClipGroup);
      await activateSceneAndMode('simple-terrain', 'quality');
      renderEngine.renderFrame(true, activeShadowTelemetry, activeClipGroup);
      await activateSceneAndMode('simple-terrain', 'performance');
      renderEngine.renderFrame(true, activeShadowTelemetry, activeClipGroup);

      const before = renderEngine.getTelemetry();
      for (let i = 0; i < iterations; i += 1) {
        const nextMode: GraphicsModeId = i % 2 === 0 ? 'quality' : 'performance';
        await activateSceneAndMode('simple-terrain', nextMode);
        renderEngine.renderFrame(true, activeShadowTelemetry, activeClipGroup);
      }
      await activateSceneAndMode('simple-terrain', 'performance');
      renderEngine.renderFrame(true, activeShadowTelemetry, activeClipGroup);
      const after = renderEngine.getTelemetry();

      const leaked =
        after.textureCount > before.textureCount + 2 ||
        after.geometryCount > before.geometryCount + 2;
      return {
        beforeTextures: before.textureCount,
        afterTextures: after.textureCount,
        beforeGeometries: before.geometryCount,
        afterGeometries: after.geometryCount,
        leaked,
      };
    },
    runQuickStressBenchmark: (durationSec: number) => {
      input.setEnabled(false);
      drs.setLocked(false);
      return benchRunner.startSegmented(
        'synthetic-stress-benchmark',
        buildSyntheticStressBenchmarkPlan(durationSec),
      );
    },
    capturePngAsync: () => {
      renderEngine.renderFrame(true, activeShadowTelemetry, activeClipGroup);
      return renderEngine.captureFramePngAsync();
    },
  };

  renderEngine.renderFrame(true, activeShadowTelemetry, activeClipGroup);
  loadingEl.classList.add('done');
  window.setTimeout(() => loadingEl.remove(), 400);

  let lastPresentNowMs = performance.now();
  let lastHudUpdateMs = 0;

  const tick = (nowMs: number): void => {
    requestAnimationFrame(tick);
    if (pausedByVisibility) return;

    if (!pacer.onVsync(nowMs)) return;

    const presentDeltaMs = Math.max(0.1, nowMs - lastPresentNowMs);
    lastPresentNowMs = nowMs;

    const { steps, alpha } = clock.advance(nowMs);
    const fixedDt = clock.getFixedDt();

    if (benchRunner.isRunning()) {
      benchRunner.updateCamera(camera, nowMs);
      if (stressScene) stressScene.update(clock.getElapsedSec(), false);
    } else if (urlParams.viewId !== null) {
      applyFixedViewIfRequested();
      if (stressScene) stressScene.update(clock.getElapsedSec(), clock.isFrozen());
    } else {
      const inputSnap = input.sample(presentDeltaMs / 1000);
      if (inputSnap.lookDeltaYaw !== 0 || inputSnap.lookDeltaPitch !== 0) {
        walker.applyLookDelta(inputSnap.lookDeltaYaw, inputSnap.lookDeltaPitch);
      }
      for (let s = 0; s < steps; s += 1) {
        walker.step(fixedDt, inputSnap);
      }
      walker.applyToCamera(camera, alpha);
      if (stressScene) stressScene.update(clock.getElapsedSec(), clock.isFrozen());
    }

    renderEngine.renderFrame(true, activeShadowTelemetry, activeClipGroup, (gpuTotalMs) => {
      const newScale = drs.recordSample(gpuTotalMs, performance.now());
      if (newScale !== null) renderEngine.setResolutionScale(newScale);
      pacer.recordFrameLoad(gpuTotalMs, performance.now());
    });

    const telemetry = renderEngine.getTelemetry();
    if (!telemetry.passTimings.timestampsAvailable) {
      const newScale = drs.recordSample(presentDeltaMs, nowMs);
      if (newScale !== null) renderEngine.setResolutionScale(newScale);
      pacer.recordFrameLoad(presentDeltaMs, nowMs);
    }

    if (benchRunner.isRunning()) {
      benchRunner.recordFrame(nowMs, presentDeltaMs, telemetry, pacer.getSnapshot());
    }

    if (nowMs - lastHudUpdateMs >= 330) {
      lastHudUpdateMs = nowMs;
      const pacing = pacer.getSnapshot();
      const gpuStr =
        telemetry.passTimings.timestampsAvailable && telemetry.passTimings.totalMs !== null
          ? `${telemetry.passTimings.totalMs.toFixed(2)} ms (TAAU ${telemetry.passTimings.taauMs?.toFixed(2) ?? '-'} ms)`
          : 'timestamps N/A';
      hud.updateTelemetryText(
        [
          `Backend: ${renderEngine.getBackendName()} | HDR: ${telemetry.hdrFormatLabel}`,
          `ReflClip: ${telemetry.reflectionClipMode}`,
          `Panel: ${pacing.rawRefreshHz.toFixed(1)} Hz -> /${pacing.activeDivisor} (${pacing.targetFps.toFixed(1)} fps${pacing.targetFailed ? ' [TARGET FAIL]' : ''})`,
          `Res: ${telemetry.internalWidth}x${telemetry.internalHeight} (DRS ${telemetry.resolutionScale.toFixed(2)}) -> ${telemetry.outputWidth}x${telemetry.outputHeight} (${telemetry.outputScale}x)`,
          `GPU: ${gpuStr}`,
          `Tris: main ${telemetry.mainTriangles.toLocaleString()} | shadow ${telemetry.shadowTriangles.toLocaleString()} | refl ${telemetry.reflectionTriangles.toLocaleString()}`,
          `Draws: ${telemetry.totalDrawCalls} (main ${telemetry.mainDrawCalls} + shd ${telemetry.shadowDrawCalls} + refl ${telemetry.reflectionDrawCalls})`,
        ].join('\n'),
      );
    }
  };

  requestAnimationFrame(tick);
}

void bootstrap().catch((err: unknown) => {
  const msg = err instanceof Error ? `${err.name}: ${err.message}\n${err.stack ?? ''}` : String(err);
  const appEl = document.getElementById('app');
  if (appEl) {
    appEl.innerHTML = '';
    renderWebGpuUnavailableScreen(
      appEl,
      'تعذّر تشغيل بحيرة 2100',
      'حدث خطأ غير متوقع أثناء التشغيل. يرجى نسخ التفاصيل أدناه وإرسالها.',
      msg,
    );
  }
});
