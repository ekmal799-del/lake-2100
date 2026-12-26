import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  clamp,
  dot,
  exp,
  float,
  globalId,
  int,
  ivec2,
  textureLoad,
  textureStore,
  uniform,
  uvec2,
  vec2,
  vec4,
} from 'three/tsl';
import type ComputeNode from 'three/src/nodes/gpgpu/ComputeNode.js';
import type { GraphicsModeConfig } from '../config/types.ts';
import { createPrng } from '../core/math.ts';

const MAX_IMPULSES = 8;
const WORKGROUP_SIZE = 8;

interface PendingWake {
  x: number;
  z: number;
  radiusM: number;
  strength: number;
}

/**
 * WebGPU Compute 2D wave-equation ripple heightfield simulation (Section 5 & Pass 1):
 * - Ping-pong StorageTexture pair (RGBA16Float: R=h_curr, G=h_prev, B=dh/dx, A=dh/dz)
 * - Runs 2 CFL-stable half-steps (A -> B -> A) per frame so texA is always the live
 *   sampled output texture with precomputed slopes (1 bilinear tap in the water shader!)
 * - World-space texel-snapped sliding window centered near camera within lake bounds
 * - Driven by live raindrop splashes (light-rain weather), water-keeper robot wakes
 *   (emitWake API), and shallow wading; skips GPU work when camera > 120 m away & dry
 */
export class LakeRippleSimulation {
  private simSize: number;
  private worldSpanM: number;
  private texA: THREE.StorageTexture;
  private texB: THREE.StorageTexture;
  private stepAtoB: ComputeNode;
  private stepBtoA: ComputeNode;
  private clearPassA: ComputeNode;
  private clearPassB: ComputeNode;

  // Shared uniform state updated per frame with zero allocations
  private readonly uWindowRect = uniform(new THREE.Vector4(-24, -24, 48, 0));
  private readonly uShiftTexels = uniform(new THREE.Vector2(0, 0));
  private readonly uDamping = uniform(0.986);
  private readonly uWaveSpeedSq = uniform(0.24);
  private readonly uImpulses = Array.from({ length: MAX_IMPULSES }, () =>
    uniform(new THREE.Vector4(-10, -10, 0.02, 0)),
  );

  // Pre-allocated wake ring buffer (zero per-frame heap allocations)
  private readonly wakeQueue: PendingWake[] = Array.from({ length: MAX_IMPULSES }, () => ({
    x: 0,
    z: 0,
    radiusM: 0.4,
    strength: 0,
  }));
  private wakeCount = 0;

  private rng = createPrng(2100);
  private originTexelX = 0;
  private originTexelZ = 0;
  private initializedWindow = false;
  private clearedGpu = false;
  private activeEnergy = 0;
  private calmDripTimerSec = 0;
  private rainAccum = 0;

  constructor(initialConfig: GraphicsModeConfig) {
    this.simSize = initialConfig.rippleSimSize;
    this.worldSpanM = initialConfig.rippleWorldSpanM;
    const built = this.buildGpuResources(this.simSize);
    this.texA = built.texA;
    this.texB = built.texB;
    this.stepAtoB = built.stepAtoB;
    this.stepBtoA = built.stepBtoA;
    this.clearPassA = built.clearPassA;
    this.clearPassB = built.clearPassB;
    this.syncWindowUniform(0, 0);
  }

  private createStateTexture(size: number, label: string): THREE.StorageTexture {
    const tex = new THREE.StorageTexture(size, size);
    tex.name = label;
    tex.format = THREE.RGBAFormat;
    tex.type = THREE.HalfFloatType;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.NoColorSpace;
    return tex;
  }

  private buildWavePass(
    readTex: THREE.StorageTexture,
    writeTex: THREE.StorageTexture,
    size: number,
  ): ComputeNode {
    const maxIdx = size - 1;
    const invSize = 1 / size;

    const kernelFn = Fn(() => {
      const gid = globalId.xy;
      const ix = int(gid.x);
      const iy = int(gid.y);

      If(ix.lessThan(size).and(iy.lessThan(size)), () => {
        // Shift coordinates when sliding world window moves by integer texel steps
        const sx = ix.add(int(this.uShiftTexels.x));
        const sy = iy.add(int(this.uShiftTexels.y));
        const inPrev = sx
          .greaterThanEqual(1)
          .and(sx.lessThan(maxIdx))
          .and(sy.greaterThanEqual(1))
          .and(sy.lessThan(maxIdx));

        const hNext = float(0.0).toVar();
        const hCurr = float(0.0).toVar();
        const slopeX = float(0.0).toVar();
        const slopeZ = float(0.0).toVar();

        If(inPrev, () => {
          const c = textureLoad(readTex, ivec2(sx, sy));
          const hC = c.r;
          const hPrev = c.g;
          const hL = textureLoad(readTex, ivec2(sx.sub(1), sy)).r;
          const hR = textureLoad(readTex, ivec2(sx.add(1), sy)).r;
          const hD = textureLoad(readTex, ivec2(sx, sy.sub(1))).r;
          const hU = textureLoad(readTex, ivec2(sx, sy.add(1))).r;

          // Damped 2D wave PDE (Verlet integration, unconditionally stable for waveSpeedSq <= 0.45)
          const laplacian = hL.add(hR).add(hD).add(hU).sub(hC.mul(4.0));
          const rawNext = hC
            .mul(2.0)
            .sub(hPrev)
            .add(laplacian.mul(this.uWaveSpeedSq))
            .mul(this.uDamping);

          // Soft absorbing sponge border (outer 8 texels) eliminates box reflection artifacts
          const distEdge = float(ix)
            .min(float(maxIdx - 1).sub(float(ix)))
            .min(float(iy))
            .min(float(maxIdx - 1).sub(float(iy)));
          const sponge = clamp(distEdge.div(8.0), float(0.0), float(1.0));
          const dampedNext = rawNext.mul(float(0.88).add(sponge.mul(0.12)));

          hCurr.assign(hC);
          hNext.assign(dampedNext);
          slopeX.assign(hR.sub(hL).mul(0.5));
          slopeZ.assign(hU.sub(hD).mul(0.5));
        });

        // Inject active Gaussian splash / wake impulses (raindrops, water robots, wading)
        const cellUv = vec2(float(ix).add(0.5).mul(invSize), float(iy).add(0.5).mul(invSize));
        for (const imp of this.uImpulses) {
          If(imp.w.abs().greaterThan(0.0001), () => {
            const delta = cellUv.sub(imp.xy);
            const r2 = imp.z.mul(imp.z);
            const g = exp(dot(delta, delta).negate().div(r2.max(0.00001)));
            hNext.addAssign(g.mul(imp.w));
          });
        }

        const clampedNext = clamp(hNext, float(-0.35), float(0.35));
        textureStore(
          writeTex,
          uvec2(gid.x, gid.y),
          vec4(clampedNext, clamp(hCurr, float(-0.35), float(0.35)), slopeX, slopeZ),
        ).toWriteOnly();
      });
    });

    return kernelFn().computeKernel([WORKGROUP_SIZE, WORKGROUP_SIZE, 1]);
  }

  private buildClearPass(writeTex: THREE.StorageTexture, size: number): ComputeNode {
    const kernelFn = Fn(() => {
      const gid = globalId.xy;
      If(int(gid.x).lessThan(size).and(int(gid.y).lessThan(size)), () => {
        textureStore(writeTex, uvec2(gid.x, gid.y), vec4(0.0, 0.0, 0.0, 0.0)).toWriteOnly();
      });
    });
    return kernelFn().computeKernel([WORKGROUP_SIZE, WORKGROUP_SIZE, 1]);
  }

  private buildGpuResources(size: number) {
    const texA = this.createStateTexture(size, `Lake2100 / RippleStateA_${size}`);
    const texB = this.createStateTexture(size, `Lake2100 / RippleStateB_${size}`);
    return {
      texA,
      texB,
      stepAtoB: this.buildWavePass(texA, texB, size),
      stepBtoA: this.buildWavePass(texB, texA, size),
      clearPassA: this.buildClearPass(texA, size),
      clearPassB: this.buildClearPass(texB, size),
    };
  }

  getOutputTexture(): THREE.StorageTexture {
    return this.texA;
  }

  /**
   * vec4(originX, originZ, invSpanM, activeWeight) for sampling the sliding ripple window.
   */
  getWindowRectUniform() {
    return this.uWindowRect;
  }

  /**
   * Queues a circular ripple or wake impulse at world (x, z) — used by Phase 8 water-keeper
   * robots, shallow player wading, and QA tests. Zero heap allocations.
   */
  emitWake(worldX: number, worldZ: number, radiusM = 0.55, strength = 0.14): void {
    const slot = this.wakeQueue[this.wakeCount];
    if (!slot) return;
    this.wakeCount += 1;
    slot.x = worldX;
    slot.z = worldZ;
    slot.radiusM = Math.max(0.2, Math.min(3.5, radiusM));
    slot.strength = Math.max(-0.3, Math.min(0.3, strength));
  }

  rebuildForMode(config: GraphicsModeConfig): boolean {
    if (
      config.rippleSimSize === this.simSize &&
      config.rippleWorldSpanM === this.worldSpanM
    ) {
      return false;
    }
    this.texA.dispose();
    this.texB.dispose();
    this.simSize = config.rippleSimSize;
    this.worldSpanM = config.rippleWorldSpanM;
    const built = this.buildGpuResources(this.simSize);
    this.texA = built.texA;
    this.texB = built.texB;
    this.stepAtoB = built.stepAtoB;
    this.stepBtoA = built.stepBtoA;
    this.clearPassA = built.clearPassA;
    this.clearPassB = built.clearPassB;
    this.initializedWindow = false;
    this.clearedGpu = false;
    this.activeEnergy = 0;
    return true;
  }

  private syncWindowUniform(originX: number, originZ: number): void {
    this.uWindowRect.value.set(
      originX,
      originZ,
      1 / this.worldSpanM,
      this.activeEnergy > 0.002 ? 1.0 : 0.0,
    );
  }

  private clearImpulseUniforms(): void {
    for (const imp of this.uImpulses) {
      imp.value.set(-10, -10, 0.02, 0);
    }
  }

  private isWebGpuBackend(renderer: THREE.WebGPURenderer): boolean {
    const backend = renderer.backend as { isWebGPUBackend?: boolean };
    return backend.isWebGPUBackend === true;
  }

  private dispatchSize(): [number, number, number] {
    const groups = Math.ceil(this.simSize / WORKGROUP_SIZE);
    return [groups, groups, 1];
  }

  private ensureCleared(renderer: THREE.WebGPURenderer): void {
    if (this.clearedGpu) return;
    const dg = this.dispatchSize();
    renderer.compute(this.clearPassA, dg);
    renderer.compute(this.clearPassB, dg);
    this.clearedGpu = true;
  }

  /**
   * Deterministically pre-warms concentric rain ripples for frozen QA views (?freeze=1&weather=light-rain).
   */
  prewarm(
    renderer: THREE.WebGPURenderer,
    cameraPos: THREE.Vector3,
    rainIntensity: number,
    steps = 30,
  ): void {
    if (!this.isWebGpuBackend(renderer)) return;
    this.rng = createPrng(2100);
    this.clearedGpu = false;
    this.initializedWindow = false;
    this.activeEnergy = 0;
    this.ensureCleared(renderer);

    if (rainIntensity < 0.02 && this.wakeCount === 0) {
      this.syncWindowUniform(cameraPos.x - this.worldSpanM * 0.5, cameraPos.z - this.worldSpanM * 0.5);
      return;
    }
    for (let i = 0; i < steps; i += 1) {
      this.step(renderer, cameraPos, rainIntensity, 1 / 60, false);
    }
  }

  /**
   * Advances the GPU compute ripple simulation by one frame (2 CFL-stable half-steps).
   * Skips GPU dispatch cleanly when camera is > 120 m from the lake and weather is dry.
   */
  step(
    renderer: THREE.WebGPURenderer,
    cameraPos: THREE.Vector3,
    rainIntensity: number,
    dtSec: number,
    frozen: boolean,
  ): void {
    if (!this.isWebGpuBackend(renderer)) return;
    this.ensureCleared(renderer);
    if (frozen) return;

    // Skip compute dispatch when camera > 120 m from lake bounds and weather is dry (RENDER-BUDGET Pass 1)
    const distLakeX = Math.max(0, Math.abs(cameraPos.x) - 130);
    const distLakeZ = Math.max(0, Math.abs(cameraPos.z) - 90);
    const distToLake = Math.hypot(distLakeX, distLakeZ);
    if (distToLake > 120 && rainIntensity < 0.02 && this.wakeCount === 0 && this.activeEnergy < 0.004) {
      this.uWindowRect.value.w = 0.0;
      return;
    }

    // Center sliding window in front of / around the camera, clamped to the lake basin
    const texelM = this.worldSpanM / this.simSize;
    const targetCenterX = THREE.MathUtils.clamp(cameraPos.x, -125, 125);
    const targetCenterZ = THREE.MathUtils.clamp(cameraPos.z, -85, 85);
    const desiredTexX = Math.round((targetCenterX - this.worldSpanM * 0.5) / texelM);
    const desiredTexZ = Math.round((targetCenterZ - this.worldSpanM * 0.5) / texelM);

    let shiftX = 0;
    let shiftZ = 0;
    if (!this.initializedWindow) {
      this.originTexelX = desiredTexX;
      this.originTexelZ = desiredTexZ;
      this.initializedWindow = true;
    } else {
      shiftX = desiredTexX - this.originTexelX;
      shiftZ = desiredTexZ - this.originTexelZ;
      this.originTexelX = desiredTexX;
      this.originTexelZ = desiredTexZ;
    }

    const originX = this.originTexelX * texelM;
    const originZ = this.originTexelZ * texelM;

    // Fill active impulses: queued robot/wading wakes + raindrop splashes + subtle calm drips
    this.clearImpulseUniforms();
    let slotIdx = 0;
    const setImpulse = (u: number, v: number, rUv: number, amp: number): boolean => {
      const target = this.uImpulses[slotIdx];
      if (!target) return false;
      target.value.set(u, v, rUv, amp);
      slotIdx += 1;
      return true;
    };

    for (let i = 0; i < this.wakeCount && slotIdx < MAX_IMPULSES; i += 1) {
      const w = this.wakeQueue[i];
      if (!w) continue;
      const u = (w.x - originX) / this.worldSpanM;
      const v = (w.z - originZ) / this.worldSpanM;
      if (u > 0.04 && u < 0.96 && v > 0.04 && v < 0.96) {
        setImpulse(u, v, w.radiusM / this.worldSpanM, w.strength);
        this.activeEnergy = 1.0;
      }
    }
    this.wakeCount = 0;

    if (rainIntensity > 0.02) {
      // Scale rain drop rate smoothly with rain intensity (up to ~6 drops/frame at 60 Hz)
      this.rainAccum += rainIntensity * Math.max(0.5, dtSec * 60) * 5.2;
      const drops = Math.min(MAX_IMPULSES - slotIdx, Math.floor(this.rainAccum));
      this.rainAccum -= drops;
      for (let d = 0; d < drops; d += 1) {
        const u = 0.08 + this.rng() * 0.84;
        const v = 0.08 + this.rng() * 0.84;
        const radiusUv = (0.28 + this.rng() * 0.24) / this.worldSpanM;
        const amp = (0.095 + this.rng() * 0.075) * rainIntensity;
        setImpulse(u, v, radiusUv, amp);
        this.activeEnergy = 1.0;
      }
    } else {
      // Subtle isolated calm alpine water ring every ~1.2 s so still water never looks frozen
      this.calmDripTimerSec += dtSec;
      if (this.calmDripTimerSec >= 1.2 && slotIdx < MAX_IMPULSES) {
        this.calmDripTimerSec = 0;
        const u = 0.16 + this.rng() * 0.68;
        const v = 0.16 + this.rng() * 0.68;
        setImpulse(u, v, 0.34 / this.worldSpanM, 0.038);
        this.activeEnergy = Math.max(this.activeEnergy, 0.45);
      }
    }

    if (this.activeEnergy < 0.002 && slotIdx === 0) {
      this.uWindowRect.value.w = 0.0;
      return;
    }

    this.uDamping.value = rainIntensity > 0.02 ? 0.979 : 0.985;
    this.uWaveSpeedSq.value = 0.23;

    const dg = this.dispatchSize();
    // Half-step 1 (A -> B): applies window shift + new impulses
    this.uShiftTexels.value.set(shiftX, shiftZ);
    renderer.compute(this.stepAtoB, dg);

    // Half-step 2 (B -> A): propagates wave cleanly back into texA (zero shift / zero double-impulse)
    this.uShiftTexels.value.set(0, 0);
    this.clearImpulseUniforms();
    renderer.compute(this.stepBtoA, dg);

    this.activeEnergy *= 0.985;
    this.syncWindowUniform(originX, originZ);
  }

  dispose(): void {
    this.texA.dispose();
    this.texB.dispose();
  }
}
