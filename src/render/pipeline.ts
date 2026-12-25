import * as THREE from 'three/webgpu';
import { mrt, output, pass, velocity } from 'three/tsl';
import { taau } from 'three/addons/tsl/display/TAAUNode.js';
import type TAAUNode from 'three/addons/tsl/display/TAAUNode.js';
import type { GraphicsModeConfig, OutputScaleOption } from '../config/types.ts';
import type { GpuAdapterSummary } from '../core/gpu-check.ts';
import { PassGpuProfiler, type PassTimingsSnapshot } from './gpu-timer.ts';
import { PlanarReflectionPass, type ReflectionPassMetrics } from '../water/planar-reflection.ts';

interface TaauInternals {
  _historyRenderTarget?: THREE.RenderTarget;
  _resolveRenderTarget?: THREE.RenderTarget;
  _reprojection?: { needsHistoryReset?: () => boolean };
  updateBefore?: (frame: unknown) => void;
}

interface PassNodeInternals {
  updateBefore?: (frame: unknown) => void;
}

interface WebGpuBackendInternals {
  isWebGPUBackend?: boolean;
  device?: GPUDevice;
  context?: GPUCanvasContext;
}

export interface FrameRenderTelemetry {
  readonly mainTriangles: number;
  readonly shadowTriangles: number;
  readonly reflectionTriangles: number;
  readonly mainDrawCalls: number;
  readonly shadowDrawCalls: number;
  readonly reflectionDrawCalls: number;
  readonly totalDrawCalls: number;
  readonly internalWidth: number;
  readonly internalHeight: number;
  readonly outputWidth: number;
  readonly outputHeight: number;
  readonly resolutionScale: number;
  readonly outputScale: OutputScaleOption;
  readonly hdrFormatLabel: string;
  readonly reflectionClipMode: ReflectionPassMetrics['clipMode'];
  readonly gpuMemoryEstimatedBytes: number;
  readonly textureCount: number;
  readonly geometryCount: number;
  readonly passTimings: PassTimingsSnapshot;
}

export interface ShadowTelemetrySource {
  resetFrameMetrics(): void;
  getFrameMetrics(): Readonly<{ triangles: number; drawCalls: number }>;
}

/**
 * Core WebGPU rendering stack (Three.js 0.188.0):
 * - WebGPURenderer (samples: 0, reversedDepthBuffer: true, AgX tonemapping + dithering)
 * - THREE.RenderPipeline (replaces deprecated PostProcessing)
 * - PassNode MRT: color (rg11b10ufloat when supported, else rgba16float) + velocity (RG16F) + D32F
 * - TAAUNode (9-tap Lanczos2 temporal upscaling to output buffer, rg11b10ufloat when supported)
 * - Dedicated simplified PlanarReflectionPass (REFLECTION_LAYER, hardware clip-distances)
 * - GPUTimer per-pass timestamps + separate main / shadow / reflection triangle counters
 */
export class RenderEngine {
  readonly renderer: THREE.WebGPURenderer;
  readonly adapterSummary: GpuAdapterSummary;
  private readonly backendKind: 'webgpu' | 'webgl2-qa';

  private renderPipeline: THREE.RenderPipeline | null = null;
  private scenePass: ReturnType<typeof pass> | null = null;
  private taauNode: TAAUNode | null = null;
  private reflectionPass: PlanarReflectionPass | null = null;
  private profiler: PassGpuProfiler | null = null;

  private activeScene: THREE.Scene | null = null;
  private activeCamera: THREE.PerspectiveCamera | null = null;
  private activeConfig: GraphicsModeConfig;

  private resolutionScale: number;
  private outputScale: OutputScaleOption = 1.0;
  private hdrFormatLabel = 'rgba16float';
  private useRg11b10 = false;
  private baseDpr = 1;
  private cssWidth = 1280;
  private cssHeight = 720;

  private lastMainTriangles = 0;
  private lastShadowTriangles = 0;
  private lastReflectionTriangles = 0;
  private lastMainDrawCalls = 0;
  private lastShadowDrawCalls = 0;
  private lastReflectionDrawCalls = 0;
  private taauNeedsHistoryReset = false;

  private readonly drawingSize = new THREE.Vector2();
  private deviceLostCallback: ((reason: string) => void) | null = null;
  private gpuErrorCallback: ((message: string) => void) | null = null;

  constructor(
    container: HTMLElement,
    initialConfig: GraphicsModeConfig,
    adapterSummary: GpuAdapterSummary,
    backendKind: 'webgpu' | 'webgl2-qa',
  ) {
    this.activeConfig = initialConfig;
    this.resolutionScale = initialConfig.startingResolutionScale;
    this.adapterSummary = adapterSummary;
    this.backendKind = backendKind;

    this.renderer = new THREE.WebGPURenderer({
      antialias: false,
      samples: 0,
      reversedDepthBuffer: true,
      powerPreference: 'high-performance',
      forceWebGL: backendKind === 'webgl2-qa',
    });

    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.dithering = true;
    this.renderer.info.autoReset = false;

    this.renderer.domElement.className = 'viewport-canvas';
    container.appendChild(this.renderer.domElement);

    this.renderer.onDeviceLost = (info: { api?: string; message?: string; reason?: string | null }) => {
      const msg = `WebGPU device lost (${info.api ?? 'WebGPU'}): ${info.reason ?? 'unknown'} — ${info.message ?? ''}`;
      if (this.deviceLostCallback) this.deviceLostCallback(msg);
    };

    // Runtime Three.js r188 passes { api, type, message } from device.onuncapturederror
    // while @types/three declares string; handle both safely without any.
    (this.renderer as unknown as { onError: (info: unknown) => void }).onError = (info: unknown) => {
      let msg: string;
      if (typeof info === 'string') {
        msg = info;
      } else if (info && typeof info === 'object') {
        const rec = info as { api?: string; type?: string; message?: string };
        msg = `${rec.api ?? 'WebGPU'} ${rec.type ?? 'GPUError'}: ${rec.message ?? 'Unknown error'}`;
      } else {
        msg = String(info);
      }
      if (this.gpuErrorCallback) this.gpuErrorCallback(msg);
    };
  }

  onDeviceLost(handler: (message: string) => void): void {
    this.deviceLostCallback = handler;
  }

  onGpuError(handler: (message: string) => void): void {
    this.gpuErrorCallback = handler;
  }

  async init(cssWidth: number, cssHeight: number, devicePixelRatio: number): Promise<void> {
    this.cssWidth = Math.max(1, cssWidth);
    this.cssHeight = Math.max(1, cssHeight);
    this.baseDpr = Math.max(1, devicePixelRatio);

    await this.renderer.init();

    // Only upgrade HDR targets to rg11b10ufloat on WebGPU when feature is present
    this.useRg11b10 =
      this.backendKind === 'webgpu' && this.renderer.hasFeature('rg11b10ufloat-renderable');
    this.hdrFormatLabel = this.useRg11b10 ? 'rg11b10ufloat' : 'rgba16float';

    this.applyOutputSizing();
    this.profiler = new PassGpuProfiler(this.renderer);
    this.reflectionPass = new PlanarReflectionPass(this.renderer, this.activeConfig.reflectionScale);
  }

  getBackendName(): string {
    if (this.backendKind === 'webgl2-qa') return 'WebGL 2 (QA fallback)';
    const backend = this.renderer.backend as { isWebGPUBackend?: boolean };
    return backend.isWebGPUBackend === true ? 'WebGPU' : 'WebGL 2 (fallback)';
  }
  getReflectionTexture(): THREE.Texture | null { return this.reflectionPass?.getTexture() ?? null; }
  getHdrFormatLabel(): string { return this.hdrFormatLabel; }
  getOutputScale(): OutputScaleOption { return this.outputScale; }
  getResolutionScale(): number { return this.resolutionScale; }
  resetProfilerStats(): void { this.profiler?.resetStats(); }
  resetTaauHistory(): void { this.taauNeedsHistoryReset = true; }
  getLatestGpuMs(): number | null { return this.profiler?.getLatestTotalMs() ?? null; }

  setOutputScale(scale: OutputScaleOption): void {
    if (this.outputScale === scale) return;
    this.outputScale = scale;
    this.applyOutputSizing();
  }

  resize(cssWidth: number, cssHeight: number, devicePixelRatio: number): void {
    this.cssWidth = Math.max(1, cssWidth);
    this.cssHeight = Math.max(1, cssHeight);
    this.baseDpr = Math.max(1, devicePixelRatio);
    this.applyOutputSizing();
    if (this.activeCamera) {
      this.activeCamera.aspect = this.cssWidth / this.cssHeight;
      this.activeCamera.updateProjectionMatrix();
    }
  }

  private applyOutputSizing(): void {
    this.renderer.setPixelRatio(this.baseDpr * this.outputScale);
    this.renderer.setSize(this.cssWidth, this.cssHeight, true);
    this.syncInternalPassScale();
  }

  /**
   * Keeps internal resolution calibrated to native display pixels * resolutionScale
   * even when outputScale switches between 1.0 and 0.75 (comparing identical shading work).
   */
  private syncInternalPassScale(): void {
    if (!this.scenePass) return;
    this.scenePass.setResolutionScale(Math.min(1.0, this.resolutionScale / this.outputScale));
  }

  setResolutionScale(scale: number): void {
    this.resolutionScale = scale;
    this.syncInternalPassScale();
  }

  attachScene(scene: THREE.Scene, camera: THREE.PerspectiveCamera, config: GraphicsModeConfig): void {
    this.activeScene = scene;
    this.activeCamera = camera;
    this.rebuildForMode(config);
  }

  rebuildForMode(config: GraphicsModeConfig): void {
    this.activeConfig = config;
    this.resolutionScale = config.startingResolutionScale;
    this.reflectionPass?.setResolutionScale(config.reflectionScale);
    this.rebuildPipeline();
  }

  private disposePipelineOnly(): void {
    this.taauNode?.dispose();
    this.taauNode = null;
    this.scenePass?.dispose();
    this.scenePass = null;
    this.renderPipeline?.dispose();
    this.renderPipeline = null;
  }

  private rebuildPipeline(): void {
    this.disposePipelineOnly();
    if (!this.activeScene || !this.activeCamera) return;

    const passOptions = this.useRg11b10
      ? { format: THREE.RGBFormat, type: THREE.UnsignedInt101111Type, samples: 0 }
      : { type: THREE.HalfFloatType, samples: 0 };

    const scenePass = pass(this.activeScene, this.activeCamera, passOptions);
    scenePass.setMRT(mrt({ output, velocity }));

    // Halves velocity MRT bandwidth on Adreno TBDR (RG16F instead of RGBA16F).
    // PassNode._setupRenderTarget() only overwrites attachment 0 (output), leaving velocity as RG16F.
    const velocityTex = scenePass.getTexture('velocity');
    velocityTex.format = THREE.RGFormat;
    velocityTex.type = THREE.HalfFloatType;
    velocityTex.needsUpdate = true;

    const scenePassColor = scenePass.getTextureNode('output');
    const scenePassDepth = scenePass.getTextureNode('depth');
    const scenePassVelocity = scenePass.getTextureNode('velocity');

    const taauNode = taau(scenePassColor, scenePassDepth, scenePassVelocity, this.activeCamera);

    // Upgrade TAAU history & resolve buffers to rg11b10ufloat (4 Bpp vs 8 Bpp) when supported
    const taauInternals = taauNode as unknown as TaauInternals;
    if (this.useRg11b10) {
      const targets = [taauInternals._historyRenderTarget, taauInternals._resolveRenderTarget];
      for (const rt of targets) {
        if (!rt) continue;
        rt.texture.format = THREE.RGBFormat;
        rt.texture.type = THREE.UnsignedInt101111Type;
        rt.texture.needsUpdate = true;
      }
    }

    // Zero-allocation one-shot history re-seed on time-of-day jumps or camera teleports
    const reproj = taauInternals._reprojection;
    if (reproj && typeof reproj.needsHistoryReset === 'function') {
      const origNeedsReset = reproj.needsHistoryReset.bind(reproj);
      reproj.needsHistoryReset = () => {
        if (this.taauNeedsHistoryReset) {
          this.taauNeedsHistoryReset = false;
          return true;
        }
        return origNeedsReset();
      };
    }

    // Wrap updateBefore hooks to measure exact per-pass GPU timestamps (Scene+Shadow vs TAAU)
    const profiler = this.profiler;
    if (profiler) {
      const passInternals = scenePass as unknown as PassNodeInternals;
      if (typeof passInternals.updateBefore === 'function') {
        const origSceneBefore = passInternals.updateBefore.bind(scenePass);
        passInternals.updateBefore = (frame: unknown) => {
          profiler.begin('sceneAndShadow');
          origSceneBefore(frame);
          profiler.end('sceneAndShadow');
        };
      }

      const taauInternals = taauNode as unknown as TaauInternals;
      if (typeof taauInternals.updateBefore === 'function') {
        const origTaauBefore = taauInternals.updateBefore.bind(taauNode);
        taauInternals.updateBefore = (frame: unknown) => {
          profiler.begin('taau');
          origTaauBefore(frame);
          profiler.end('taau');
        };
      }
    }

    const pipeline = new THREE.RenderPipeline(this.renderer);
    pipeline.outputNode = taauNode;
    pipeline.needsUpdate = true;

    this.scenePass = scenePass;
    this.taauNode = taauNode;
    this.renderPipeline = pipeline;
    this.syncInternalPassScale();
  }

  async compileActiveScene(): Promise<void> {
    if (!this.activeScene || !this.activeCamera) return;
    await this.renderer.compileAsync(this.activeScene, this.activeCamera);
  }

  renderFrame(
    enableReflection: boolean,
    shadowTelemetry?: ShadowTelemetrySource | null,
    reflectionClipGroup?: THREE.ClippingGroup | null,
    onGpuTotalResolved?: (totalMs: number) => void,
  ): void {
    if (!this.renderPipeline || !this.activeScene || !this.activeCamera) return;

    this.renderer.info.reset();
    shadowTelemetry?.resetFrameMetrics();

    this.renderer.getDrawingBufferSize(this.drawingSize);
    const nativeW = Math.round(this.cssWidth * this.baseDpr);
    const nativeH = Math.round(this.cssHeight * this.baseDpr);
    const internalW = Math.max(64, Math.round(nativeW * this.resolutionScale));
    const internalH = Math.max(64, Math.round(nativeH * this.resolutionScale));

    this.profiler?.begin('total');

    if (enableReflection && this.reflectionPass) {
      this.profiler?.begin('reflection');
      this.reflectionPass.render(
        this.renderer,
        this.activeScene,
        this.activeCamera,
        internalW,
        internalH,
        reflectionClipGroup ?? null,
      );
      this.profiler?.end('reflection');
      const rMetrics = this.reflectionPass.getMetrics();
      this.lastReflectionTriangles = rMetrics.triangles;
      this.lastReflectionDrawCalls = rMetrics.drawCalls;
    } else {
      this.lastReflectionTriangles = 0;
      this.lastReflectionDrawCalls = 0;
    }

    const beforePipelineTris = this.renderer.info.render.triangles;
    const beforePipelineCalls = this.renderer.info.render.drawCalls;

    this.renderPipeline.render();

    this.profiler?.end('total', onGpuTotalResolved);

    const pipelineTris = Math.max(0, this.renderer.info.render.triangles - beforePipelineTris);
    const pipelineCalls = Math.max(0, this.renderer.info.render.drawCalls - beforePipelineCalls);

    const shadowMetrics = shadowTelemetry?.getFrameMetrics() ?? { triangles: 0, drawCalls: 0 };
    this.lastShadowTriangles = shadowMetrics.triangles;
    this.lastShadowDrawCalls = shadowMetrics.drawCalls;

    // Subtract shadow pass & fullscreen quad passes (TAAU + composite = ~4 tris) cleanly
    this.lastMainTriangles = Math.max(0, pipelineTris - this.lastShadowTriangles);
    this.lastMainDrawCalls = Math.max(0, pipelineCalls - this.lastShadowDrawCalls);
  }

  getTelemetry(): FrameRenderTelemetry {
    this.renderer.getDrawingBufferSize(this.drawingSize);
    const nativeW = Math.round(this.cssWidth * this.baseDpr);
    const nativeH = Math.round(this.cssHeight * this.baseDpr);
    const internalW = Math.max(64, Math.round(nativeW * this.resolutionScale));
    const internalH = Math.max(64, Math.round(nativeH * this.resolutionScale));

    const mem = this.renderer.info.memory as {
      geometries: number;
      textures: number;
      total?: number;
    };

    return {
      mainTriangles: this.lastMainTriangles,
      shadowTriangles: this.lastShadowTriangles,
      reflectionTriangles: this.lastReflectionTriangles,
      mainDrawCalls: this.lastMainDrawCalls,
      shadowDrawCalls: this.lastShadowDrawCalls,
      reflectionDrawCalls: this.lastReflectionDrawCalls,
      totalDrawCalls:
        this.lastMainDrawCalls + this.lastShadowDrawCalls + this.lastReflectionDrawCalls,
      internalWidth: internalW,
      internalHeight: internalH,
      outputWidth: this.drawingSize.x,
      outputHeight: this.drawingSize.y,
      resolutionScale: this.resolutionScale,
      outputScale: this.outputScale,
      hdrFormatLabel: this.hdrFormatLabel,
      reflectionClipMode: this.reflectionPass?.getClipMode() ?? 'hardware-clip-distances',
      gpuMemoryEstimatedBytes: mem.total ?? 0,
      textureCount: mem.textures,
      geometryCount: mem.geometries,
      passTimings: this.profiler?.getAverages() ?? {
        timestampsAvailable: false,
        totalMs: null,
        reflectionMs: null,
        sceneAndShadowMs: null,
        taauMs: null,
        compositeMs: null,
      },
    };
  }

  /**
   * Captures the currently rendered frame as a PNG data URL.
   * Must be invoked synchronously right after renderFrame() before yielding to presentation
   * so WebGPU copyTextureToBuffer reads the exact post-TAAU/AgX swapchain pixels.
   */
  async captureFramePngAsync(): Promise<string> {
    const backend = this.renderer.backend as unknown as WebGpuBackendInternals;
    if (backend.isWebGPUBackend && backend.device && backend.context) {
      const tex = backend.context.getCurrentTexture();
      const { width, height } = tex;
      const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
      const readBuffer = backend.device.createBuffer({
        size: bytesPerRow * height,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const encoder = backend.device.createCommandEncoder();
      encoder.copyTextureToBuffer(
        { texture: tex },
        { buffer: readBuffer, bytesPerRow },
        { width, height },
      );
      backend.device.queue.submit([encoder.finish()]);
      await readBuffer.mapAsync(GPUMapMode.READ);
      const src = new Uint8Array(readBuffer.getMappedRange());
      const rgba = new Uint8ClampedArray(width * height * 4);
      const isBgra = tex.format === 'bgra8unorm' || tex.format === 'bgra8unorm-srgb';
      for (let y = 0; y < height; y += 1) {
        const sOff = y * bytesPerRow;
        const dOff = y * width * 4;
        for (let x = 0; x < width; x += 1) {
          const si = sOff + x * 4;
          const di = dOff + x * 4;
          rgba[di] = src[si + (isBgra ? 2 : 0)] ?? 0;
          rgba[di + 1] = src[si + 1] ?? 0;
          rgba[di + 2] = src[si + (isBgra ? 0 : 2)] ?? 0;
          rgba[di + 3] = 255;
        }
      }
      readBuffer.unmap();
      readBuffer.destroy();
      const offscreen = document.createElement('canvas');
      offscreen.width = width;
      offscreen.height = height;
      const ctx2d = offscreen.getContext('2d');
      if (ctx2d) {
        ctx2d.putImageData(new ImageData(rgba, width, height), 0, 0);
        return offscreen.toDataURL('image/png');
      }
    }
    return this.renderer.domElement.toDataURL('image/png');
  }

  dispose(): void {
    this.disposePipelineOnly();
    this.reflectionPass?.dispose();
    this.reflectionPass = null;
    this.profiler?.dispose();
    this.profiler = null;
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
