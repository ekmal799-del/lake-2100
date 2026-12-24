import { clamp } from '../core/math.ts';
import type { MovementInputSnapshot } from './walker.ts';

export interface StickVisualState {
  readonly active: boolean;
  readonly originX: number;
  readonly originY: number;
  readonly knobX: number;
  readonly knobY: number;
  readonly jogging: boolean;
}

/**
 * Multi-touch safe input controller (Section 8):
 * - Left half of screen: floating virtual stick (pointer-ID tracked, outer ring jogs)
 * - Right half of screen: smooth look drag (pointer-ID tracked, adjustable sensitivity)
 * - Keyboard + Mouse (WASD/arrows, Shift jog, pointer-lock or drag look)
 * - Gamepad API (left stick move, right stick look, trigger/L3 jog)
 */
export class PlayerInput {
  private readonly targetElement: HTMLElement;
  private readonly stickMaxRadiusPx = 64;
  private readonly keys = new Set<string>();

  private sensitivity = 1.0;
  private enabled = true;

  // Touch / pointer state
  private movePointerId: number | null = null;
  private moveOriginX = 0;
  private moveOriginY = 0;
  private moveCurrentX = 0;
  private moveCurrentY = 0;

  private lookPointerId: number | null = null;
  private lookLastX = 0;
  private lookLastY = 0;

  // Accumulated look deltas (consumed per frame)
  private pendingYaw = 0;
  private pendingPitch = 0;

  private stickListener: ((state: StickVisualState) => void) | null = null;
  private activityListener: (() => void) | null = null;

  private readonly snapshotBuffer = {
    moveX: 0,
    moveZ: 0,
    jog: false,
    lookDeltaYaw: 0,
    lookDeltaPitch: 0,
  };

  constructor(targetElement: HTMLElement) {
    this.targetElement = targetElement;
    this.bindEvents();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.resetPointers();
      this.keys.clear();
    }
  }

  setSensitivity(value: number): void {
    this.sensitivity = clamp(value, 0.3, 2.5);
  }

  getSensitivity(): number {
    return this.sensitivity;
  }

  onStickChange(listener: (state: StickVisualState) => void): void {
    this.stickListener = listener;
  }

  onUserActivity(listener: () => void): void {
    this.activityListener = listener;
  }

  private emitStick(): void {
    if (!this.stickListener) return;
    if (this.movePointerId === null) {
      this.stickListener({
        active: false,
        originX: 0,
        originY: 0,
        knobX: 0,
        knobY: 0,
        jogging: false,
      });
      return;
    }
    const dx = this.moveCurrentX - this.moveOriginX;
    const dy = this.moveCurrentY - this.moveOriginY;
    const dist = Math.hypot(dx, dy);
    const clampedDist = Math.min(dist, this.stickMaxRadiusPx);
    const scale = dist > 1e-4 ? clampedDist / dist : 0;
    this.stickListener({
      active: true,
      originX: this.moveOriginX,
      originY: this.moveOriginY,
      knobX: this.moveOriginX + dx * scale,
      knobY: this.moveOriginY + dy * scale,
      jogging: clampedDist / this.stickMaxRadiusPx >= 0.84,
    });
  }

  private resetPointers(): void {
    this.movePointerId = null;
    this.lookPointerId = null;
    this.pendingYaw = 0;
    this.pendingPitch = 0;
    this.emitStick();
  }

  private isInteractiveTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    return target.closest('button, input, select, textarea, a, dialog, .hud-interactive') !== null;
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (!this.enabled) return;
    if (this.isInteractiveTarget(e.target)) return;

    this.activityListener?.();

    if (e.pointerType === 'mouse') {
      if (e.button === 0 && this.lookPointerId === null) {
        this.lookPointerId = e.pointerId;
        this.lookLastX = e.clientX;
        this.lookLastY = e.clientY;
        this.targetElement.setPointerCapture(e.pointerId);
      }
      return;
    }

    // Touch / pen: left half spawns floating stick, right half drags look
    const halfWidth = window.innerWidth * 0.5;
    if (e.clientX < halfWidth && this.movePointerId === null) {
      this.movePointerId = e.pointerId;
      this.moveOriginX = e.clientX;
      this.moveOriginY = e.clientY;
      this.moveCurrentX = e.clientX;
      this.moveCurrentY = e.clientY;
      this.targetElement.setPointerCapture(e.pointerId);
      this.emitStick();
    } else if (e.clientX >= halfWidth && this.lookPointerId === null) {
      this.lookPointerId = e.pointerId;
      this.lookLastX = e.clientX;
      this.lookLastY = e.clientY;
      this.targetElement.setPointerCapture(e.pointerId);
    }
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.enabled) return;

    if (document.pointerLockElement === this.targetElement && e.pointerType === 'mouse') {
      const factor = 0.0022 * this.sensitivity;
      this.pendingYaw += e.movementX * factor;
      this.pendingPitch += e.movementY * factor;
      return;
    }

    if (e.pointerId === this.movePointerId) {
      this.moveCurrentX = e.clientX;
      this.moveCurrentY = e.clientY;
      this.emitStick();
      return;
    }

    if (e.pointerId === this.lookPointerId) {
      const dx = e.clientX - this.lookLastX;
      const dy = e.clientY - this.lookLastY;
      this.lookLastX = e.clientX;
      this.lookLastY = e.clientY;
      const base = e.pointerType === 'touch' ? 0.0042 : 0.003;
      this.pendingYaw += dx * base * this.sensitivity;
      this.pendingPitch += dy * base * this.sensitivity;
    }
  };

  private readonly onPointerUpOrCancel = (e: PointerEvent): void => {
    if (e.pointerId === this.movePointerId) {
      this.movePointerId = null;
      this.emitStick();
    }
    if (e.pointerId === this.lookPointerId) {
      this.lookPointerId = null;
    }
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!this.enabled) return;
    this.keys.add(e.code);
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private readonly onBlur = (): void => {
    this.keys.clear();
    this.resetPointers();
  };

  private bindEvents(): void {
    this.targetElement.addEventListener('pointerdown', this.onPointerDown);
    this.targetElement.addEventListener('pointermove', this.onPointerMove);
    this.targetElement.addEventListener('pointerup', this.onPointerUpOrCancel);
    this.targetElement.addEventListener('pointercancel', this.onPointerUpOrCancel);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  sample(dtSec: number): MovementInputSnapshot {
    let moveX = 0;
    let moveZ = 0;
    let jog = false;

    if (this.enabled) {
      // Keyboard
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) moveX += 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) moveX -= 1;
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveZ += 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveZ -= 1;
      if (this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')) jog = true;

      // Floating touch stick
      if (this.movePointerId !== null) {
        const dx = this.moveCurrentX - this.moveOriginX;
        const dy = this.moveCurrentY - this.moveOriginY;
        const normDist = Math.min(1, Math.hypot(dx, dy) / this.stickMaxRadiusPx);
        if (normDist > 0.12) {
          const scaled = (normDist - 0.12) / 0.88;
          const invLen = 1 / Math.max(1e-4, Math.hypot(dx, dy));
          moveX += dx * invLen * scaled;
          moveZ += -dy * invLen * scaled;
          if (normDist >= 0.84) jog = true;
        }
      }

      // Gamepad API
      const pads = typeof navigator.getGamepads === 'function' ? navigator.getGamepads() : [];
      for (const pad of pads) {
        if (!pad || !pad.connected) continue;
        const lx = pad.axes[0] ?? 0;
        const ly = pad.axes[1] ?? 0;
        const rx = pad.axes[2] ?? 0;
        const ry = pad.axes[3] ?? 0;
        if (Math.abs(lx) > 0.15) moveX += lx;
        if (Math.abs(ly) > 0.15) moveZ -= ly;
        if (Math.abs(rx) > 0.15) this.pendingYaw += rx * 2.1 * this.sensitivity * dtSec;
        if (Math.abs(ry) > 0.15) this.pendingPitch += ry * 1.6 * this.sensitivity * dtSec;
        if ((pad.buttons[6]?.pressed ?? false) || (pad.buttons[10]?.pressed ?? false)) {
          jog = true;
        }
      }
    }

    this.snapshotBuffer.moveX = clamp(moveX, -1, 1);
    this.snapshotBuffer.moveZ = clamp(moveZ, -1, 1);
    this.snapshotBuffer.jog = jog;
    this.snapshotBuffer.lookDeltaYaw = this.pendingYaw;
    this.snapshotBuffer.lookDeltaPitch = this.pendingPitch;

    this.pendingYaw = 0;
    this.pendingPitch = 0;
    return this.snapshotBuffer;
  }

  dispose(): void {
    this.targetElement.removeEventListener('pointerdown', this.onPointerDown);
    this.targetElement.removeEventListener('pointermove', this.onPointerMove);
    this.targetElement.removeEventListener('pointerup', this.onPointerUpOrCancel);
    this.targetElement.removeEventListener('pointercancel', this.onPointerUpOrCancel);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.resetPointers();
  }
}
