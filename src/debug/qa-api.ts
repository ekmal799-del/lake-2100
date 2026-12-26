import type * as THREE from 'three/webgpu';
import type {
  BenchmarkSceneKind,
  GraphicsModeId,
  OutputScaleOption,
} from '../config/types.ts';
import type { FramePacer } from '../core/frame-pacing.ts';
import type { RenderEngine, ShadowTelemetrySource } from '../render/pipeline.ts';
import type { LakeWorldHandle } from '../world/lake-world.ts';
import type { WeatherId } from './camera-views.ts';

export interface QaDebugApi {
  readonly ready: boolean;
  readonly backend: string;
  readonly getTelemetry: () => ReturnType<RenderEngine['getTelemetry']>;
  readonly getPacing: () => ReturnType<FramePacer['getSnapshot']>;
  readonly getAtmosphere: () => {
    timeHours: number;
    weather: WeatherId;
    sunAltitudeDeg: number;
    sunAzimuthDeg: number;
    moonAltitudeDeg: number;
    isNightKeyLight: boolean;
    exposure: number;
  };
  readonly getErrors: () => readonly string[];
  readonly setMode: (mode: GraphicsModeId) => Promise<void>;
  readonly setScene: (scene: BenchmarkSceneKind) => Promise<void>;
  readonly setOutputScale: (scale: OutputScaleOption) => void;
  readonly setTime: (hours: number) => void;
  readonly setWeather: (weather: WeatherId) => void;
  readonly setView: (viewId: number) => void;
  readonly setCameraPose: (
    pos: readonly [number, number, number],
    lookAt: readonly [number, number, number],
    fov?: number,
  ) => void;
  readonly setTaauBypass: (bypass: boolean) => void;
  readonly setReflectionSunDisc: (visible: boolean) => void;
  readonly emitWaterWake: (worldX: number, worldZ: number, radiusM?: number, strength?: number) => void;
  readonly prewarmRipples: (steps?: number) => void;
  readonly renderFramesAsync: (count: number) => Promise<void>;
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

export interface QaApiDeps {
  readonly renderEngine: RenderEngine;
  readonly camera: THREE.PerspectiveCamera;
  readonly pacer: FramePacer;
  readonly lakeWorld: LakeWorldHandle;
  readonly getErrors: () => readonly string[];
  readonly getCurrentTimeHours: () => number;
  readonly getCurrentWeather: () => WeatherId;
  readonly getActiveShadowTelemetry: () => ShadowTelemetrySource;
  readonly getActiveClipGroup: () => THREE.ClippingGroup;
  readonly onSetMode: (mode: GraphicsModeId) => Promise<void>;
  readonly onSetScene: (scene: BenchmarkSceneKind) => Promise<void>;
  readonly onSetTime: (hours: number) => void;
  readonly onSetWeather: (weather: WeatherId) => void;
  readonly onSetView: (viewId: number) => void;
  readonly onSetCameraPose: () => void;
  readonly onSetReflectionSunDisc: (visible: boolean) => void;
  readonly onPrepareCaptureFrame: () => void;
  readonly onActivateSceneAndMode: (
    scene: BenchmarkSceneKind,
    mode: GraphicsModeId,
  ) => Promise<void>;
  readonly onRunQuickStressBenchmark: (durationSec: number) => Promise<string>;
}

function nextAnimationFrame(): Promise<void> {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * Registers deterministic QA / visual-review hooks on window.__LAKE2100__.
 * Uses genuine requestAnimationFrame boundaries so Three.js NodeFrame.frameId,
 * TAAUNode temporal history, and WebGPU swapchain readback stay strictly synchronized.
 */
export function registerQaDebugApi(deps: QaApiDeps): void {
  const { renderEngine, pacer, lakeWorld } = deps;

  window.__LAKE2100__ = {
    ready: true,
    backend: renderEngine.getBackendName(),
    getTelemetry: () => renderEngine.getTelemetry(),
    getPacing: () => pacer.getSnapshot(),
    getAtmosphere: () => {
      const st = lakeWorld.atmosphere.getState();
      return {
        timeHours: deps.getCurrentTimeHours(),
        weather: deps.getCurrentWeather(),
        sunAltitudeDeg: st.celestial.sunAltitudeDeg,
        sunAzimuthDeg: st.celestial.sunAzimuthDeg,
        moonAltitudeDeg: st.celestial.moonAltitudeDeg,
        isNightKeyLight: st.celestial.isNightKeyLight,
        exposure: st.exposure,
      };
    },
    getErrors: () => deps.getErrors(),
    setMode: (mode) => deps.onSetMode(mode),
    setScene: (scene) => deps.onSetScene(scene),
    setOutputScale: (scale) => renderEngine.setOutputScale(scale),
    setTime: (hours) => deps.onSetTime(hours),
    setWeather: (weather) => deps.onSetWeather(weather),
    setView: (viewId) => deps.onSetView(viewId),
    setCameraPose: (pos, lookAt, fov) => {
      deps.onSetCameraPose();
      if (fov !== undefined) {
        deps.camera.fov = fov;
        deps.camera.updateProjectionMatrix();
      }
      deps.camera.position.set(pos[0], pos[1], pos[2]);
      deps.camera.lookAt(lookAt[0], lookAt[1], lookAt[2]);
      deps.camera.updateMatrixWorld();
    },
    setTaauBypass: (bypass) => renderEngine.setTaauBypass(bypass),
    setReflectionSunDisc: (visible) => deps.onSetReflectionSunDisc(visible),
    emitWaterWake: (x, z, r = 0.65, s = 0.16) => deps.lakeWorld.rippleSim.emitWake(x, z, r, s),
    prewarmRipples: (steps = 30) => {
      deps.lakeWorld.rippleSim.prewarm(
        renderEngine.renderer,
        deps.camera.position,
        deps.lakeWorld.wind.getState().rainIntensity,
        steps,
      );
    },
    renderFramesAsync: async (count: number) => {
      const n = Math.max(1, Math.min(24, Math.round(count)));
      for (let i = 0; i < n; i += 1) {
        await nextAnimationFrame();
        deps.onPrepareCaptureFrame();
        renderEngine.renderFrame(
          true,
          deps.getActiveShadowTelemetry(),
          deps.getActiveClipGroup(),
        );
      }
    },
    runModeSwitchLeakTest: async (iterations: number) => {
      const stepSwitch = async (mode: GraphicsModeId): Promise<void> => {
        await deps.onActivateSceneAndMode('simple-terrain', mode);
        await nextAnimationFrame();
        renderEngine.renderFrame(
          true,
          deps.getActiveShadowTelemetry(),
          deps.getActiveClipGroup(),
        );
      };

      await stepSwitch('performance');
      await stepSwitch('quality');
      await stepSwitch('performance');

      const before = renderEngine.getTelemetry();
      for (let i = 0; i < iterations; i += 1) {
        await stepSwitch(i % 2 === 0 ? 'quality' : 'performance');
      }
      await stepSwitch('performance');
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
    runQuickStressBenchmark: (durationSec) => deps.onRunQuickStressBenchmark(durationSec),
    capturePngAsync: async () => {
      await nextAnimationFrame();
      deps.onPrepareCaptureFrame();
      renderEngine.renderFrame(
        true,
        deps.getActiveShadowTelemetry(),
        deps.getActiveClipGroup(),
      );
      return renderEngine.captureFramePngAsync();
    },
  };
}
