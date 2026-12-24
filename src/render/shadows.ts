import * as THREE from 'three/webgpu';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import type { GraphicsModeConfig } from '../config/types.ts';

interface ShadowPassMetrics {
  triangles: number;
  drawCalls: number;
}

interface ShadowNodeWithUpdate {
  updateShadow?: (frame: { renderer: THREE.WebGPURenderer }) => void;
  dispose?: () => void;
}

interface CsmInternalAccess {
  _shadowNodes?: ShadowNodeWithUpdate[];
}

/**
 * Cascaded Shadow Map node extending Three.js r188 CSMShadowNode with:
 * - Per-cascade map sizes from typed mode configs (e.g. 2048/1536/1024/1024 in Quality)
 * - Staggered caching of distant cascades (cascade >= csmCachedFromCascade)
 * - Exact separate shadow-pass triangle & draw call telemetry
 */
export class CachedCSMShadowNode extends CSMShadowNode {
  private readonly cachedFromCascade: number;
  private readonly updateIntervalFrames: number;
  private readonly lastCamPos = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly lastLightDir = new THREE.Vector3();
  private readonly tmpLightDir = new THREE.Vector3();
  private frameCounter = 0;
  private forceRefreshAll = true;
  private instrumented = false;
  private readonly frameShadowMetrics: ShadowPassMetrics = { triangles: 0, drawCalls: 0 };

  constructor(light: THREE.DirectionalLight, config: GraphicsModeConfig) {
    super(light, {
      cascades: config.csmCascades,
      maxFar: config.csmMaxFar,
      mode: 'practical',
      lightMargin: 120,
    });
    this.fade = true;
    this.cachedFromCascade = config.csmCachedFromCascade;
    this.updateIntervalFrames = config.shadowUpdateIntervalFrames;

    // Configure per-cascade map sizes & caching policy
    for (let i = 0; i < this.lights.length; i += 1) {
      const lwLight = this.lights[i];
      const shadow = lwLight?.shadow;
      if (!shadow) continue;
      const mapSize = config.csmMapSizes[i] ?? 1024;
      shadow.mapSize.set(mapSize, mapSize);
      shadow.bias = -0.0004;
      shadow.normalBias = 0.03;
      shadow.camera.near = 1;
      shadow.camera.far = 420;
      shadow.autoUpdate = i < this.cachedFromCascade;
      shadow.needsUpdate = true;
    }
  }

  markDirty(): void {
    this.forceRefreshAll = true;
  }

  resetFrameMetrics(): void {
    this.frameShadowMetrics.triangles = 0;
    this.frameShadowMetrics.drawCalls = 0;
  }

  getFrameMetrics(): Readonly<ShadowPassMetrics> {
    return this.frameShadowMetrics;
  }

  override setup(builder: THREE.NodeBuilder): THREE.Node | null | undefined {
    const result = super.setup(builder);
    this.instrumentShadowNodes();
    return result;
  }

  private instrumentShadowNodes(): void {
    if (this.instrumented) return;
    const internal = this as unknown as CsmInternalAccess;
    const nodes = internal._shadowNodes;
    if (!nodes || nodes.length === 0) return;

    this.instrumented = true;
    for (const shadowNode of nodes) {
      if (!shadowNode || typeof shadowNode.updateShadow !== 'function') continue;
      const originalUpdateShadow = shadowNode.updateShadow.bind(shadowNode);
      shadowNode.updateShadow = (frame: { renderer: THREE.WebGPURenderer }) => {
        const info = frame.renderer.info.render;
        const beforeTris = info.triangles;
        const beforeCalls = info.drawCalls;
        originalUpdateShadow(frame);
        this.frameShadowMetrics.triangles += Math.max(0, info.triangles - beforeTris);
        this.frameShadowMetrics.drawCalls += Math.max(0, info.drawCalls - beforeCalls);
      };
    }
  }

  override updateBefore(frame: THREE.NodeFrame): boolean | undefined {
    const cam = this.camera;
    const light = this.light as THREE.DirectionalLight;

    this.tmpLightDir.subVectors(light.target.position, light.position).normalize();
    const sunChanged = this.tmpLightDir.distanceToSquared(this.lastLightDir) > 0.00002;
    const camMovedFar = cam ? cam.position.distanceToSquared(this.lastCamPos) > 16.0 : true;
    this.frameCounter += 1;

    const refreshCached =
      this.forceRefreshAll ||
      sunChanged ||
      camMovedFar ||
      this.frameCounter % this.updateIntervalFrames === 0;

    if (refreshCached) {
      if (cam) this.lastCamPos.copy(cam.position);
      this.lastLightDir.copy(this.tmpLightDir);
      this.forceRefreshAll = false;
    }

    // Preserve previous transforms of cached distant cascades when they are NOT scheduled to refresh
    const savedPos: THREE.Vector3[] = [];
    const savedTarget: THREE.Vector3[] = [];
    if (!refreshCached) {
      for (let i = this.cachedFromCascade; i < this.lights.length; i += 1) {
        const lw = this.lights[i];
        if (!lw) continue;
        savedPos.push(lw.position.clone());
        savedTarget.push(lw.target.position.clone());
      }
    }

    const res = super.updateBefore(frame);

    let savedIdx = 0;
    for (let i = this.cachedFromCascade; i < this.lights.length; i += 1) {
      const lw = this.lights[i];
      const shadow = lw?.shadow;
      if (!lw || !shadow) continue;
      if (refreshCached) {
        shadow.needsUpdate = true;
      } else {
        const p = savedPos[savedIdx];
        const t = savedTarget[savedIdx];
        savedIdx += 1;
        if (p && t) {
          lw.position.copy(p);
          lw.target.position.copy(t);
          lw.updateMatrixWorld();
          lw.target.updateMatrixWorld();
        }
        shadow.needsUpdate = false;
      }
    }
    return res;
  }

  /**
   * Upstream Three.js 0.188.0 CSMShadowNode.dispose() removes cascade lights from the scene
   * without disposing child _shadowNodes or cascade LightShadow render targets.
   * Explicitly dispose both here to prevent cascade depth-texture VRAM leaks.
   */
  override dispose(): void {
    const internal = this as unknown as CsmInternalAccess;
    if (internal._shadowNodes) {
      for (const node of internal._shadowNodes) {
        node.dispose?.();
      }
      internal._shadowNodes.length = 0;
    }
    for (const lwLight of this.lights) {
      lwLight?.shadow?.dispose();
    }
    super.dispose();
  }
}
