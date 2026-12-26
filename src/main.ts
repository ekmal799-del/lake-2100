import './styles/app.css';
import * as THREE from 'three/webgpu';
import { PERFORMANCE_CONFIG } from './config/performance.ts';
import { APP_PHASE, APP_VERSION } from './config/version.ts';
import { QUALITY_CONFIG } from './config/quality.ts';
import { WORLD_CONSTANTS, type BenchmarkSceneKind, type GraphicsModeConfig, type GraphicsModeId, type OutputScaleOption } from './config/types.ts';
import { FixedClock } from './core/clock.ts';
import { FramePacer } from './core/frame-pacing.ts';
import { probeWebGpuSupport } from './core/gpu-check.ts';
import { DrsController } from './render/drs.ts';
import { FrameLoadEstimator } from './render/frame-load.ts';
import { RenderEngine, type ShadowTelemetrySource } from './render/pipeline.ts';
import { downloadDataUrlPng } from './render/swapchain-capture.ts';
import { PlayerInput } from './player/input.ts';
import { WalkerController } from './player/walker.ts';
import { createLakeWorld, type LakeWorldHandle } from './world/lake-world.ts';
import { createSyntheticStressScene, type SyntheticStressSceneHandle } from './debug/stress-scene.ts';
import { getFixedCameraView, parseUrlParams, type WeatherId } from './debug/camera-views.ts';
import { buildSimpleTerrainBenchmarkPlan, buildSyntheticStressBenchmarkPlan } from './debug/benchmark.ts';
import { BenchmarkRunner } from './debug/benchmark-runner.ts';
import { ErrorPanel, renderWebGpuUnavailableScreen } from './ui/error-panel.ts';
import { LakeHud } from './ui/hud.ts';
import { formatClockHours, type TimeSpeedMode } from './ui/time-controls.ts';
import { registerQaDebugApi } from './debug/qa-api.ts';

const getModeConfig = (mode: GraphicsModeId): GraphicsModeConfig => (mode === 'quality' ? QUALITY_CONFIG : PERFORMANCE_CONFIG);

async function bootstrap(): Promise<void> {
  const appEl = document.getElementById('app');
  if (!appEl) throw new Error('Missing #app container');

  const urlParams = parseUrlParams(window.location.search);
  const errorPanel = new ErrorPanel(appEl);

  const loadingEl = Object.assign(document.createElement('div'), { className: 'loading-overlay' });
  const loadTitle = Object.assign(document.createElement('h2'), { textContent: 'بحيرة 2100' });
  const loadStatus = Object.assign(document.createElement('p'), { className: 'muted-note', textContent: 'جاري فحص WebGPU وتهيئة المحرك...' });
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
  let currentTimeHours = urlParams.timeHours;
  let currentWeather: WeatherId = urlParams.weather;
  let currentTimeSpeed: TimeSpeedMode = 'paused';
  let activeViewId: number | null = urlParams.viewId;

  const renderEngine = new RenderEngine(appEl, currentConfig, probe.adapterSummary, probe.backend);
  renderEngine.onDeviceLost((msg) => errorPanel.report('WebGPU.deviceLost', msg, true));
  renderEngine.onGpuError((msg) => errorPanel.report('WebGPU.onError', msg, true));

  await renderEngine.init(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
  renderEngine.setOutputScale(urlParams.outputScale);

  const camera = new THREE.PerspectiveCamera(
    56,
    Math.max(1, window.innerWidth) / Math.max(1, window.innerHeight),
    0.15,
    5200,
  );
  camera.layers.enableAll();

  const clock = new FixedClock(WORLD_CONSTANTS.fixedStepSec);
  clock.setFrozen(urlParams.freeze);

  const pacer = new FramePacer(currentMode);
  const drs = new DrsController(currentConfig);
  const frameLoad = FrameLoadEstimator.forRenderer(renderEngine.renderer);
  if (activeViewId !== null || urlParams.freeze) drs.setLocked(true);

  loadStatus.textContent = 'جاري تحميل تضاريس البحيرة وخامات KTX2 والسماء...';
  const lakeWorld: LakeWorldHandle = await createLakeWorld(
    currentConfig,
    renderEngine.renderer,
    renderEngine.getReflectionTexture(),
    renderEngine.getReflectionDepthTexture(),
    import.meta.env.BASE_URL,
    currentTimeHours,
    currentWeather,
  );
  renderEngine.setTerrainHeightTexture(lakeWorld.gpuHeightTexture);
  let stressScene: SyntheticStressSceneHandle | null = null;
  let activeShadowTelemetry: ShadowTelemetrySource = lakeWorld.shadowNode;
  let activeClipGroup: THREE.ClippingGroup = lakeWorld.reflectionClipGroup;

  const walker = new WalkerController(lakeWorld.collider);
  const input = new PlayerInput(renderEngine.renderer.domElement);

  const applyFixedViewIfRequested = (): void => {
    if (activeViewId === null) return;
    const view = getFixedCameraView(activeViewId);
    if (!view) return;
    camera.fov = view.fov;
    camera.position.set(view.position[0], view.position[1], view.position[2]);
    camera.lookAt(view.lookAt[0], view.lookAt[1], view.lookAt[2]);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  };

  const compiledLakeModes = new Set<GraphicsModeId>();

  const applyAtmosphere = (forceBakeEnv = false): void => {
    if (currentSceneKind !== 'simple-terrain') return;
    const st = lakeWorld.setTimeAndWeather(
      currentTimeHours,
      currentWeather,
      camera,
      renderEngine.renderer,
      forceBakeEnv,
    );
    renderEngine.reflectedSunPass.applyAtmosphere(st);
    if (forceBakeEnv) {
      renderEngine.resetTaauHistory();
    }
  };

  const activateSceneAndMode = async (
    sceneKind: BenchmarkSceneKind,
    mode: GraphicsModeId,
    outputScale?: OutputScaleOption,
  ): Promise<void> => {
    currentMode = mode;
    currentSceneKind = sceneKind;
    currentConfig = getModeConfig(mode);

    if (outputScale !== undefined) renderEngine.setOutputScale(outputScale);

    pacer.setMode(mode);
    const startScale = drs.applyMode(currentConfig);

    if (sceneKind === 'synthetic-stress') {
      stressScene?.dispose();
      stressScene = createSyntheticStressScene(
        currentConfig,
        renderEngine.getReflectionTexture(),
        urlParams.seed,
      );
      activeShadowTelemetry = stressScene.shadowNode;
      activeClipGroup = stressScene.reflectionClipGroup;
      renderEngine.renderer.toneMappingExposure = 1.0;
      renderEngine.reflectedSunPass.setEnabled(false);
      renderEngine.attachScene(stressScene.scene, camera, currentConfig);
      renderEngine.setResolutionScale(startScale);
      renderEngine.resetProfilerStats();
      await renderEngine.compileActiveScene();
    } else {
      stressScene?.dispose();
      stressScene = null;
      lakeWorld.rebuildForMode(currentConfig, renderEngine.renderer);
      activeShadowTelemetry = lakeWorld.shadowNode;
      activeClipGroup = lakeWorld.reflectionClipGroup;
      renderEngine.reflectedSunPass.setEnabled(true);
      renderEngine.attachScene(lakeWorld.scene, camera, currentConfig);
      applyAtmosphere(false);
      renderEngine.setResolutionScale(startScale);
      renderEngine.resetProfilerStats();
      if (!compiledLakeModes.has(mode)) {
        await renderEngine.compileActiveScene();
        compiledLakeModes.add(mode);
      }
      lakeWorld.warmUp(camera, () => renderEngine.renderFrame(true, activeShadowTelemetry, activeClipGroup));
    }
  };

  if (activeViewId !== null) applyFixedViewIfRequested();
  else walker.applyToCamera(camera, 0);

  await activateSceneAndMode(currentSceneKind, currentMode, urlParams.outputScale);
  applyAtmosphere(true);

  let hudRef: LakeHud | null = null;

  const restoreInteractiveState = (): void => {
    drs.setLocked(activeViewId !== null || urlParams.freeze);
    input.setEnabled(activeViewId === null);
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

  const hud = new LakeHud(
    appEl,
    currentMode,
    currentSceneKind,
    currentTimeHours,
    currentTimeSpeed,
    currentWeather,
    {
      onModeChange: (mode) => {
        if (benchRunner.isRunning()) return;
        void activateSceneAndMode(currentSceneKind, mode);
      },
      onSceneChange: (sceneKind) => {
        if (benchRunner.isRunning()) return;
        void activateSceneAndMode(sceneKind, currentMode);
      },
      onTimeChange: (hours) => {
        const next = ((hours % 24) + 24) % 24;
        const jump = Math.abs(next - currentTimeHours) > 0.25;
        currentTimeHours = next;
        applyAtmosphere(jump);
      },
      onTimeSpeedChange: (speed) => {
        currentTimeSpeed = speed;
      },
      onWeatherChange: (weather) => {
        currentWeather = weather;
        applyAtmosphere(true);
      },
      onSensitivityChange: (val) => input.setSensitivity(val),
      onBobToggle: (enabled) => walker.setBobEnabled(enabled),
      onStartSimpleBenchmark: () => {
        input.setEnabled(false);
        drs.setLocked(false);
        void benchRunner.startSegmented('simple-terrain-benchmark', buildSimpleTerrainBenchmarkPlan(urlParams.benchDurationOverrideSec));
      },
      onStartStressBenchmark: () => {
        input.setEnabled(false);
        drs.setLocked(false);
        void benchRunner.startSegmented('synthetic-stress-benchmark', buildSyntheticStressBenchmarkPlan(urlParams.benchDurationOverrideSec));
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
          void renderEngine.captureFramePngAsync().then((url) => {
            hud.setHiddenForCapture(false);
            downloadDataUrlPng(url, `lake-2100-phase${APP_PHASE}-${Date.now()}.png`);
          }).catch((err: unknown) => {
            hud.setHiddenForCapture(false);
            errorPanel.report('PhotoCapture', String(err), true);
          });
        });
      },
      onToggleFullscreen: () => {
        const op = !document.fullscreenElement ? document.documentElement.requestFullscreen?.() : document.exitFullscreen?.();
        void op?.catch(() => undefined);
      },
      onResetPosition: () => {
        const [sx, sy, sz] = WORLD_CONSTANTS.startPosition;
        walker.teleport(sx, sy, sz, WORLD_CONSTANTS.startYawRad, WORLD_CONSTANTS.startPitchRad);
      },
      onTriggerErrorPanelTest: () => errorPanel.report('manual-diagnostic-test', 'On-screen error panel verification test (not a real crash).', true),
    },
  );
  hudRef = hud;

  input.onStickChange((state) => hud.updateStickVisual(state));
  input.onUserActivity(() => hud.bumpAutoFade());

  if (activeViewId !== null) {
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

  let showSunDiscInReflection = false;
  renderEngine.setReflectionHooks(
    () => {
      if (!showSunDiscInReflection) lakeWorld.atmosphere.skyMesh.showSunDisc.value = 0;
      lakeWorld.setInReflectionPass(true);
    },
    () => {
      lakeWorld.atmosphere.skyMesh.showSunDisc.value = 1;
      lakeWorld.setInReflectionPass(false);
    },
  );

  registerQaDebugApi({
    renderEngine,
    camera,
    pacer,
    lakeWorld,
    getErrors: () => errorPanel.getErrorMessages(),
    getCurrentTimeHours: () => currentTimeHours,
    getCurrentWeather: () => currentWeather,
    getActiveShadowTelemetry: () => activeShadowTelemetry,
    getActiveClipGroup: () => activeClipGroup,
    onSetMode: async (mode) => {
      await activateSceneAndMode(currentSceneKind, mode);
      hud.setActiveMode(mode);
    },
    onSetScene: async (scene) => {
      await activateSceneAndMode(scene, currentMode);
      hud.setActiveScene(scene);
    },
    onSetTime: (hours) => {
      currentTimeHours = ((hours % 24) + 24) % 24;
      hud.syncTime(currentTimeHours);
      applyAtmosphere(true);
    },
    onSetWeather: (weather) => {
      currentWeather = weather;
      hud.syncWeather(weather);
      applyAtmosphere(true);
    },
    onSetView: (viewId) => {
      activeViewId = viewId;
      input.setEnabled(false);
      hud.setHiddenForCapture(true);
      drs.setLocked(true);
      applyFixedViewIfRequested();
      lakeWorld.update(clock.getElapsedSec(), true, camera, renderEngine.renderer);
      renderEngine.resetTaauHistory();
    },
    onSetCameraPose: () => {
      activeViewId = -1;
      input.setEnabled(false);
      hud.setHiddenForCapture(true);
      drs.setLocked(true);
    },
    onSetReflectionSunDisc: (visible) => {
      showSunDiscInReflection = visible;
      renderEngine.reflectedSunPass.setEnabled(!visible && currentSceneKind === 'simple-terrain');
    },
    onPrepareCaptureFrame: () => {
      if (activeViewId !== null && activeViewId >= 1) applyFixedViewIfRequested();
      const tSec = clock.getElapsedSec();
      renderEngine.reflectedSunPass.setTimeSec(tSec);
      renderEngine.reflectedSunPass.setWindState(lakeWorld.wind.getState());
      if (stressScene) stressScene.update(tSec, true);
      else lakeWorld.update(tSec, true, camera, renderEngine.renderer);
    },
    onActivateSceneAndMode: (scene, mode) => activateSceneAndMode(scene, mode),
    onRunQuickStressBenchmark: (durationSec) => {
      input.setEnabled(false);
      drs.setLocked(false);
      return benchRunner.startSegmented(
        'synthetic-stress-benchmark',
        buildSyntheticStressBenchmarkPlan(durationSec),
      );
    },
  });

  lakeWorld.update(clock.getElapsedSec(), true, camera, renderEngine.renderer);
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

    // Optional live solar time progression when user selects Real or Fast mode
    if (!clock.isFrozen() && currentSceneKind === 'simple-terrain' && currentTimeSpeed !== 'paused') {
      const hoursPerSec = currentTimeSpeed === 'fast' ? 24 / 120 : 1 / 3600;
      currentTimeHours = (currentTimeHours + (presentDeltaMs / 1000) * hoursPerSec) % 24;
      applyAtmosphere(false);
    }

    const elapsedSec = clock.getElapsedSec();
    const dtSec = presentDeltaMs / 1000;
    const benchActive = benchRunner.isRunning();
    if (benchActive) {
      benchRunner.updateCamera(camera, nowMs);
    } else if (activeViewId !== null) {
      if (activeViewId >= 1) applyFixedViewIfRequested();
    } else {
      const inputSnap = input.sample(dtSec);
      if (inputSnap.lookDeltaYaw !== 0 || inputSnap.lookDeltaPitch !== 0) {
        walker.applyLookDelta(inputSnap.lookDeltaYaw, inputSnap.lookDeltaPitch);
      }
      for (let s = 0; s < steps; s += 1) walker.step(fixedDt, inputSnap);
      walker.applyToCamera(camera, alpha);
    }
    const sceneFrozen = benchActive ? false : clock.isFrozen();
    if (stressScene) stressScene.update(elapsedSec, sceneFrozen);
    else lakeWorld.update(elapsedSec, sceneFrozen, camera, renderEngine.renderer, dtSec);
    if (!sceneFrozen) {
      renderEngine.reflectedSunPass.setTimeSec(elapsedSec);
      renderEngine.reflectedSunPass.setWindState(lakeWorld.wind.getState());
    }

    const renderStartMs = performance.now();
    renderEngine.renderFrame(true, activeShadowTelemetry, activeClipGroup, (gpuTotalMs) => {
      const newScale = drs.recordSample(gpuTotalMs, performance.now());
      if (newScale !== null) renderEngine.setResolutionScale(newScale);
      pacer.recordFrameLoad(gpuTotalMs, performance.now());
    });

    const telemetry = renderEngine.getTelemetry();
    if (!telemetry.passTimings.timestampsAvailable) {
      void frameLoad.trackFrame(renderStartMs);
      const level = pacer.getActiveLevel();
      const newScale = drs.recordSample(frameLoad.estimateMs(presentDeltaMs, level, currentConfig.maxGpuMs), nowMs);
      if (newScale !== null) renderEngine.setResolutionScale(newScale);
      pacer.recordFrameLoad(frameLoad.estimateMs(presentDeltaMs, level, level.frameBudgetMs), nowMs);
    }

    if (benchRunner.isRunning()) {
      benchRunner.recordFrame(nowMs, presentDeltaMs, telemetry, pacer.getSnapshot());
    }

    if (nowMs - lastHudUpdateMs >= 330) {
      lastHudUpdateMs = nowMs;
      if (currentTimeSpeed !== 'paused' && hud.isModalOpen()) hud.syncTime(currentTimeHours);
      const pacing = pacer.getSnapshot();
      const atm = lakeWorld.atmosphere.getState();
      const pt = telemetry.passTimings;
      const gpuStr =
        pt.timestampsAvailable && pt.totalMs !== null
          ? `${pt.totalMs.toFixed(2)} ms (TAAU ${pt.taauMs?.toFixed(2) ?? '-'} ms)`
          : 'timestamps N/A';
      hud.updateTelemetryText(
        [
          `Time: ${formatClockHours(currentTimeHours)} | Sun: ${atm.celestial.sunAltitudeDeg.toFixed(1)}° / Az ${atm.celestial.sunAzimuthDeg.toFixed(0)}° | Weather: ${currentWeather}`,
          `Backend: ${renderEngine.getBackendName()} | HDR: ${telemetry.hdrFormatLabel} | Clip: ${telemetry.reflectionClipMode}`,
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
  if (!appEl) return;
  appEl.innerHTML = '';
  renderWebGpuUnavailableScreen(
    appEl,
    'تعذّر تشغيل بحيرة 2100',
    'حدث خطأ غير متوقع أثناء التشغيل. يرجى نسخ التفاصيل أدناه وإرسالها.',
    msg,
  );
});
