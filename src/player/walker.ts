import * as THREE from 'three/webgpu';
import { WORLD_CONSTANTS } from '../config/types.ts';
import { clamp, damp, lerp } from '../core/math.ts';
import type { CapsuleCollider } from './collision.ts';

export interface MovementInputSnapshot {
  /** Normalized strafe input [-1, 1], +1 is right */
  readonly moveX: number;
  /** Normalized forward input [-1, 1], +1 is forward */
  readonly moveZ: number;
  readonly jog: boolean;
  /** Accumulated look deltas in radians since last consume */
  readonly lookDeltaYaw: number;
  readonly lookDeltaPitch: number;
}

const MAX_PITCH_RAD = (82 * Math.PI) / 180;

/**
 * First-person walking controller (Section 8):
 * Eye 1.70 m, walk 2.2 m/s, jog 4.5 m/s, smooth acceleration, optional subtle camera bob,
 * fixed-step simulation with interpolated camera rendering, zero per-frame allocations.
 */
export class WalkerController {
  private readonly collider: CapsuleCollider;
  private readonly prevFeet = new THREE.Vector3();
  private readonly currFeet = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private readonly wishDir = new THREE.Vector3();
  private readonly interpPos = new THREE.Vector3();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');

  private yawRad: number = WORLD_CONSTANTS.startYawRad;
  private pitchRad: number = WORLD_CONSTANTS.startPitchRad;
  private bobPhase = 0;
  private bobEnabled = true;
  private grounded = false;

  constructor(collider: CapsuleCollider) {
    this.collider = collider;
    const [sx, sy, sz] = WORLD_CONSTANTS.startPosition;
    this.prevFeet.set(sx, sy, sz);
    this.currFeet.set(sx, sy, sz);
  }

  setBobEnabled(enabled: boolean): void {
    this.bobEnabled = enabled;
  }

  isBobEnabled(): boolean {
    return this.bobEnabled;
  }

  teleport(x: number, feetY: number, z: number, yawRad: number, pitchRad: number): void {
    this.prevFeet.set(x, feetY, z);
    this.currFeet.set(x, feetY, z);
    this.velocity.set(0, 0, 0);
    this.yawRad = yawRad;
    this.pitchRad = clamp(pitchRad, -MAX_PITCH_RAD, MAX_PITCH_RAD);
    this.bobPhase = 0;
  }

  applyLookDelta(deltaYawRad: number, deltaPitchRad: number): void {
    this.yawRad -= deltaYawRad;
    this.pitchRad = clamp(this.pitchRad - deltaPitchRad, -MAX_PITCH_RAD, MAX_PITCH_RAD);
  }

  step(fixedDt: number, input: MovementInputSnapshot): void {
    this.prevFeet.copy(this.currFeet);

    const forwardX = -Math.sin(this.yawRad);
    const forwardZ = -Math.cos(this.yawRad);
    const rightX = Math.cos(this.yawRad);
    const rightZ = -Math.sin(this.yawRad);

    let wx = rightX * input.moveX + forwardX * input.moveZ;
    let wz = rightZ * input.moveX + forwardZ * input.moveZ;
    const mag = Math.hypot(wx, wz);
    if (mag > 1) {
      wx /= mag;
      wz /= mag;
    }

    const speed = input.jog ? WORLD_CONSTANTS.jogSpeedMps : WORLD_CONSTANTS.walkSpeedMps;
    this.wishDir.set(wx * speed, 0, wz * speed);

    const accel = mag > 0.01 ? 11.0 : 14.0;
    this.velocity.x = damp(this.velocity.x, this.wishDir.x, accel, fixedDt);
    this.velocity.z = damp(this.velocity.z, this.wishDir.z, accel, fixedDt);

    if (this.grounded) {
      // Gentle downward stick bias keeps feet planted going down slopes & stairs
      this.velocity.y = -2.0;
    } else {
      this.velocity.y = Math.max(-24, this.velocity.y - WORLD_CONSTANTS.gravityMps2 * fixedDt);
    }

    const res = this.collider.moveAndSlide(this.currFeet, this.velocity, fixedDt);
    this.grounded = res.grounded;

    // Natural perimeter guard (keeps player inside walkable basin without invisible walls in open ground)
    const radialDist = Math.hypot(this.currFeet.x, this.currFeet.z);
    if (radialDist > WORLD_CONSTANTS.walkRadiusM) {
      const pull = WORLD_CONSTANTS.walkRadiusM / radialDist;
      this.currFeet.x *= pull;
      this.currFeet.z *= pull;
    }

    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    if (this.grounded && horizSpeed > 0.15) {
      this.bobPhase += fixedDt * (horizSpeed * 3.1);
    }
  }

  applyToCamera(camera: THREE.PerspectiveCamera, alpha: number): void {
    this.interpPos.lerpVectors(this.prevFeet, this.currFeet, clamp(alpha, 0, 1));
    const horizSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    const bobStrength = this.bobEnabled && this.grounded ? clamp(horizSpeed / 3.0, 0, 1) : 0;
    const bobY = Math.sin(this.bobPhase) * 0.022 * bobStrength;
    const bobSway = Math.cos(this.bobPhase * 0.5) * 0.01 * bobStrength;

    camera.position.set(
      this.interpPos.x + Math.cos(this.yawRad) * bobSway,
      this.interpPos.y + WORLD_CONSTANTS.eyeHeightM + bobY,
      this.interpPos.z - Math.sin(this.yawRad) * bobSway,
    );

    this.euler.set(this.pitchRad, this.yawRad, 0, 'YXZ');
    camera.quaternion.setFromEuler(this.euler);
    camera.updateMatrixWorld();
  }

  getFeetPosition(out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.currFeet);
  }

  getOrientation(): { yawRad: number; pitchRad: number } {
    return { yawRad: this.yawRad, pitchRad: this.pitchRad };
  }

  isGrounded(): boolean {
    return this.grounded;
  }

  getSpeedMps(): number {
    return lerp(0, Math.hypot(this.velocity.x, this.velocity.z), 1);
  }
}
