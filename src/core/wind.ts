import type { WeatherId } from '../debug/camera-views.ts';

export interface ReadonlyWindState {
  /** Normalized horizontal wind direction (X = East, Z = South). */
  readonly dirX: number;
  readonly dirZ: number;
  /** Instantaneous wind speed in m/s (calm alpine default ~1.35 m/s). */
  readonly speedMps: number;
  /** Normalized strength scalar for shaders (~0.35 calm .. 1.0 light rain). */
  readonly strength: number;
  /** Smooth macro gust factor in [0, 1]. */
  readonly gust: number;
  /** Continuously integrated advection offset in metres (never jumps on speed changes). */
  readonly advectX: number;
  readonly advectZ: number;
  /** Rain precipitation intensity in [0, 1] for ripple simulation & wetness hooks. */
  readonly rainIntensity: number;
}

interface WeatherWindTarget {
  readonly baseSpeedMps: number;
  readonly gustAmpMps: number;
  readonly rainIntensity: number;
}

const WEATHER_WIND_TARGETS: Record<WeatherId, WeatherWindTarget> = {
  clear: { baseSpeedMps: 1.25, gustAmpMps: 0.35, rainIntensity: 0.0 },
  mist: { baseSpeedMps: 1.05, gustAmpMps: 0.22, rainIntensity: 0.0 },
  'broken-cloud': { baseSpeedMps: 1.95, gustAmpMps: 0.55, rainIntensity: 0.0 },
  overcast: { baseSpeedMps: 2.35, gustAmpMps: 0.65, rainIntensity: 0.0 },
  'light-rain': { baseSpeedMps: 2.85, gustAmpMps: 0.85, rainIntensity: 0.82 },
};

/**
 * Unified world wind field (Section 5 contract):
 * Drives traveling lake wind patches, ripples, mist drift, rain streaks, and (Phase 4+)
 * tree/branch/leaf/reed motion from one deterministic, zero-allocation state object.
 * Calm by default on the mountain lake.
 */
const BASE_WIND_ANGLE_RAD = Math.atan2(0.574, -0.819);

export class WindField {
  // Gentle ENE -> WSW alpine valley breeze
  private dirX = Math.cos(BASE_WIND_ANGLE_RAD);
  private dirZ = Math.sin(BASE_WIND_ANGLE_RAD);
  private currentBaseSpeed = WEATHER_WIND_TARGETS.mist.baseSpeedMps;
  private targetBaseSpeed = WEATHER_WIND_TARGETS.mist.baseSpeedMps;
  private currentGustAmp = WEATHER_WIND_TARGETS.mist.gustAmpMps;
  private targetGustAmp = WEATHER_WIND_TARGETS.mist.gustAmpMps;
  private currentRain = 0.0;
  private targetRain = 0.0;

  private elapsedSec = 0;
  private advectX = 0;
  private advectZ = 0;
  private speedMps = WEATHER_WIND_TARGETS.mist.baseSpeedMps;
  private strength = 0.32;
  private gust = 0.35;

  private readonly stateView: {
    dirX: number;
    dirZ: number;
    speedMps: number;
    strength: number;
    gust: number;
    advectX: number;
    advectZ: number;
    rainIntensity: number;
  };

  constructor(initialWeather: WeatherId = 'mist') {
    const tgt = WEATHER_WIND_TARGETS[initialWeather];
    this.currentBaseSpeed = tgt.baseSpeedMps;
    this.targetBaseSpeed = tgt.baseSpeedMps;
    this.currentGustAmp = tgt.gustAmpMps;
    this.targetGustAmp = tgt.gustAmpMps;
    this.currentRain = tgt.rainIntensity;
    this.targetRain = tgt.rainIntensity;

    this.stateView = {
      dirX: this.dirX,
      dirZ: this.dirZ,
      speedMps: this.speedMps,
      strength: this.strength,
      gust: this.gust,
      advectX: 0,
      advectZ: 0,
      rainIntensity: this.currentRain,
    };
    this.syncStateView();
  }

  setWeather(weather: WeatherId, immediate = false): void {
    const tgt = WEATHER_WIND_TARGETS[weather];
    this.targetBaseSpeed = tgt.baseSpeedMps;
    this.targetGustAmp = tgt.gustAmpMps;
    this.targetRain = tgt.rainIntensity;
    if (immediate) {
      this.currentBaseSpeed = tgt.baseSpeedMps;
      this.currentGustAmp = tgt.gustAmpMps;
      this.currentRain = tgt.rainIntensity;
      this.syncStateView();
    }
  }

  /**
   * Advances wind gusts and advection smoothly with zero allocations.
   */
  step(dtSec: number): ReadonlyWindState {
    const dt = Math.max(0, Math.min(dtSec, 0.25));
    this.elapsedSec += dt;

    // Gentle exponential smoothing toward weather wind target
    const blend = 1 - Math.exp(-dt * 0.45);
    this.currentBaseSpeed += (this.targetBaseSpeed - this.currentBaseSpeed) * blend;
    this.currentGustAmp += (this.targetGustAmp - this.currentGustAmp) * blend;
    this.currentRain += (this.targetRain - this.currentRain) * blend;

    // Slow, non-repeating alpine valley breeze undulation
    const angleDrift =
      Math.sin(this.elapsedSec * 0.055) * 0.14 + Math.cos(this.elapsedSec * 0.031) * 0.08;
    const baseAngle = Math.atan2(0.574, -0.819) + angleDrift;
    this.dirX = Math.cos(baseAngle);
    this.dirZ = Math.sin(baseAngle);

    const gustRaw =
      0.5 +
      0.32 * Math.sin(this.elapsedSec * 0.29) +
      0.18 * Math.sin(this.elapsedSec * 0.71 + 1.4);
    this.gust = Math.max(0, Math.min(1, gustRaw));
    this.speedMps = Math.max(0.35, this.currentBaseSpeed + (this.gust - 0.5) * this.currentGustAmp);

    // Advect macro wind patches across lake surface at ~55% of 10 m breeze speed
    const patchSpeed = this.speedMps * 0.55;
    this.advectX += this.dirX * patchSpeed * dt;
    this.advectZ += this.dirZ * patchSpeed * dt;

    this.syncStateView();
    return this.stateView;
  }

  getState(): ReadonlyWindState {
    return this.stateView;
  }

  private syncStateView(): void {
    this.strength = Math.max(0.2, Math.min(1.0, this.speedMps / 3.4));
    this.stateView.dirX = this.dirX;
    this.stateView.dirZ = this.dirZ;
    this.stateView.speedMps = this.speedMps;
    this.stateView.strength = this.strength;
    this.stateView.gust = this.gust;
    this.stateView.advectX = this.advectX;
    this.stateView.advectZ = this.advectZ;
    this.stateView.rainIntensity = this.currentRain;
  }
}
