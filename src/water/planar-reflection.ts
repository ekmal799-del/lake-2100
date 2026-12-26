import * as THREE from 'three/webgpu';
import { REFLECTION_LAYER, WORLD_CONSTANTS } from '../config/types.ts';

export type ReflectionClipMode = 'hardware-clip-distances' | 'reflection-only-materials';

export interface ReflectionPassMetrics {
  readonly triangles: number;
  readonly drawCalls: number;
  readonly width: number;
  readonly height: number;
  readonly clipMode: ReflectionClipMode;
  readonly formatLabel: string;
}

/**
 * Dedicated simplified-scene planar reflection pass for the lake surface (Y = 0).
 *
 * Verified against Three.js 0.188.0 (ClippingGroup.js, NodeMaterial.js:662-682, Renderer.js:854):
 * - WebGPURenderer encodes clipping state via THREE.ClippingGroup (not renderer.clippingPlanes).
 * - NEVER puts a Discard() branch in main-pass materials (preserves Adreno Early-Z / LRZ):
 *   during the main pass `clipGroup.enabled = false`, so main-pass shaders compile with zero clipping.
 * - During the reflection pass:
 *   * `renderer.shadowMap.enabled = false` (no shadow map updates or shadow sampling in reflections).
 *   * `clipGroup.enabled = true` with `clipGroup.clippingPlanes = [waterClipPlane]`.
 *   * On devices supporting WebGPU `clip-distances`, Three.js NodeMaterial compiles vertex-stage
 *     `@builtin(clip_distances)` with zero fragment discard.
 *   * On devices lacking `clip-distances`, `scene.overrideMaterial` swaps to a dedicated
 *     reflection-only material so fragment clipping stays strictly isolated from main-pass shaders.
 */
export class PlanarReflectionPass {
  private readonly renderTarget: THREE.RenderTarget;
  private readonly virtualCamera = new THREE.PerspectiveCamera();
  readonly waterClipPlane = new THREE.Plane(
    new THREE.Vector3(0, 1, 0),
    -WORLD_CONSTANTS.waterLevelY + 0.03,
  );
  private readonly fallbackReflectionMaterial: THREE.MeshLambertNodeMaterial;

  private readonly hasClipDistances: boolean;
  private readonly formatLabel: string;
  private resolutionScale: number;

  // Scratch vectors (zero per-frame allocations)
  private readonly camPos = new THREE.Vector3();
  private readonly camTarget = new THREE.Vector3();
  private readonly camForward = new THREE.Vector3();
  private readonly camUp = new THREE.Vector3();

  private lastTriangles = 0;
  private lastDrawCalls = 0;
  private currentWidth = 256;
  private currentHeight = 180;

  constructor(renderer: THREE.WebGPURenderer, resolutionScale: number) {
    this.resolutionScale = resolutionScale;
    this.hasClipDistances = renderer.hasFeature('clip-distances');
    const useRg11b10 = renderer.hasFeature('rg11b10ufloat-renderable');

    this.formatLabel = useRg11b10 ? 'rg11b10ufloat' : 'rgba16float';
    const depthTexture = new THREE.DepthTexture(this.currentWidth, this.currentHeight);
    depthTexture.type = THREE.FloatType;
    depthTexture.minFilter = THREE.NearestFilter;
    depthTexture.magFilter = THREE.NearestFilter;
    depthTexture.name = 'Lake / PlanarReflectionDepth';

    this.renderTarget = new THREE.RenderTarget(this.currentWidth, this.currentHeight, {
      format: useRg11b10 ? THREE.RGBFormat : THREE.RGBAFormat,
      type: useRg11b10 ? THREE.UnsignedInt101111Type : THREE.HalfFloatType,
      depthBuffer: true,
      depthTexture,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    this.renderTarget.texture.name = 'Lake / PlanarReflection';

    this.fallbackReflectionMaterial = new THREE.MeshLambertNodeMaterial({
      color: 0x62736d,
    });
    this.fallbackReflectionMaterial.name = 'Lake / ReflectionOnlyFallback';

    this.virtualCamera.layers.disableAll();
    this.virtualCamera.layers.enable(REFLECTION_LAYER);
  }

  setResolutionScale(scale: number): void {
    this.resolutionScale = scale;
  }

  getTexture(): THREE.Texture {
    return this.renderTarget.texture;
  }

  getDepthTexture(): THREE.DepthTexture {
    return this.renderTarget.depthTexture as THREE.DepthTexture;
  }

  getClipMode(): ReflectionClipMode {
    return this.hasClipDistances ? 'hardware-clip-distances' : 'reflection-only-materials';
  }

  getMetrics(): ReflectionPassMetrics {
    return {
      triangles: this.lastTriangles,
      drawCalls: this.lastDrawCalls,
      width: this.currentWidth,
      height: this.currentHeight,
      clipMode: this.getClipMode(),
      formatLabel: this.formatLabel,
    };
  }

  render(
    renderer: THREE.WebGPURenderer,
    scene: THREE.Scene,
    mainCamera: THREE.PerspectiveCamera,
    internalWidth: number,
    internalHeight: number,
    clipGroup: THREE.ClippingGroup | null,
  ): void {
    const targetW = Math.max(64, Math.round(internalWidth * this.resolutionScale));
    const targetH = Math.max(64, Math.round(internalHeight * this.resolutionScale));
    if (targetW !== this.currentWidth || targetH !== this.currentHeight) {
      this.currentWidth = targetW;
      this.currentHeight = targetH;
      this.renderTarget.setSize(targetW, targetH);
    }

    // Build unjittered reflected camera across Y = waterLevelY
    const waterY = WORLD_CONSTANTS.waterLevelY;
    this.camPos.copy(mainCamera.position);
    this.camPos.y = 2 * waterY - this.camPos.y;

    this.camForward.set(0, 0, -1).applyQuaternion(mainCamera.quaternion);
    this.camForward.y = -this.camForward.y;
    this.camTarget.copy(this.camPos).add(this.camForward);

    // Right-handed mirrored basis: keep camRight aligned with mainCamera right (+X stays +X)
    // and invert screen-up (-M(up) = (-up.x, +up.y, -up.z)) so screenUV.flipY() maps exact pixels.
    this.camUp.set(0, 1, 0).applyQuaternion(mainCamera.quaternion);
    this.camUp.x = -this.camUp.x;
    this.camUp.z = -this.camUp.z;

    this.virtualCamera.fov = mainCamera.fov;
    this.virtualCamera.aspect = mainCamera.aspect;
    this.virtualCamera.near = mainCamera.near;
    this.virtualCamera.far = mainCamera.far;
    this.virtualCamera.position.copy(this.camPos);
    this.virtualCamera.up.copy(this.camUp);
    this.virtualCamera.lookAt(this.camTarget);
    this.virtualCamera.updateMatrixWorld();
    this.virtualCamera.updateProjectionMatrix();

    const prevTarget = renderer.getRenderTarget();
    const prevShadowsEnabled = renderer.shadowMap.enabled;
    const prevOverride = scene.overrideMaterial;
    const prevClipEnabled = clipGroup ? clipGroup.enabled : false;

    renderer.shadowMap.enabled = false;
    renderer.setRenderTarget(this.renderTarget);

    if (clipGroup) {
      clipGroup.clippingPlanes = [this.waterClipPlane];
      clipGroup.enabled = true;
    }
    if (!this.hasClipDistances) {
      // Device lacks clip-distances: isolate fragment clipping strictly to reflection-only material
      scene.overrideMaterial = this.fallbackReflectionMaterial;
    }

    const beforeTris = renderer.info.render.triangles;
    const beforeCalls = renderer.info.render.drawCalls;

    renderer.clear(true, true, false);
    renderer.render(scene, this.virtualCamera);

    this.lastTriangles = Math.max(0, renderer.info.render.triangles - beforeTris);
    this.lastDrawCalls = Math.max(0, renderer.info.render.drawCalls - beforeCalls);

    if (clipGroup) {
      clipGroup.enabled = prevClipEnabled;
    }
    scene.overrideMaterial = prevOverride;
    renderer.shadowMap.enabled = prevShadowsEnabled;
    renderer.setRenderTarget(prevTarget);
  }

  dispose(): void {
    this.renderTarget.depthTexture?.dispose();
    this.renderTarget.dispose();
    this.fallbackReflectionMaterial.dispose();
  }
}
