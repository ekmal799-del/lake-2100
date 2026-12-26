export type GraphicsModeId = 'performance' | 'quality';

export type BenchmarkSceneKind = 'simple-terrain' | 'synthetic-stress';

export type OutputScaleOption = 1.0 | 0.75;

export interface StressBudgetTargets {
  readonly mainTriangles: number;
  readonly shadowTriangles: number;
  readonly reflectionTriangles: number;
  readonly totalDrawCalls: number;
  readonly foliageLayers: number;
  readonly foliageClusterCount: number;
}

export interface VegetationConfig {
  /** Distances in metres (for a 22 m tree) at which geometry steps down; beyond the last: impostors. */
  readonly treeLodDistances: readonly [number, number, number];
  /** Reflected trees use the coarsest geometry up to here and impostors beyond. */
  readonly reflectionGeometryDistance: number;
  /** Casters use the second and third detail level up to these distances, cards facing the light beyond. */
  readonly shadowGeometryDistances: readonly [number, number];
  readonly deadwoodDistance: number;
  /** Undergrowth: single blades and leaves up to here, clumps up to `plantDistance`. */
  readonly bladeDistance: number;
  readonly plantDistance: number;
  /** 'sparse' draws the first share of the planted undergrowth, 'full' all of it. */
  readonly undergrowth: 'sparse' | 'full';
}

export interface GraphicsModeConfig {
  readonly id: GraphicsModeId;
  readonly labelAr: string;
  readonly targetFps: number;
  readonly maxGpuMs: number;
  readonly startingResolutionScale: number;
  readonly minResolutionScale: number;
  readonly maxResolutionScale: number;
  readonly drsSteps: readonly number[];
  readonly maxMainTriangles: number;
  readonly maxDrawCalls: number;
  readonly csmCascades: 3 | 4;
  readonly csmMapSizes: readonly number[];
  readonly csmMaxFar: number;
  readonly csmCachedFromCascade: number;
  readonly reflectionScale: number;
  readonly rippleSimSize: 256 | 512;
  readonly rippleWorldSpanM: number;
  readonly shadowUpdateIntervalFrames: number;
  readonly vegetation: VegetationConfig;
  readonly stressTargets: StressBudgetTargets;
}

export interface WorldConstants {
  readonly eyeHeightM: number;
  readonly capsuleRadiusM: number;
  readonly capsuleHeightM: number;
  readonly walkSpeedMps: number;
  readonly jogSpeedMps: number;
  readonly maxStepHeightM: number;
  readonly maxSlopeDeg: number;
  readonly gravityMps2: number;
  readonly fixedStepSec: number;
  readonly waterLevelY: number;
  readonly startPosition: readonly [number, number, number];
  readonly startYawRad: number;
  readonly startPitchRad: number;
  readonly walkRadiusM: number;
}

export const WORLD_CONSTANTS: WorldConstants = {
  eyeHeightM: 1.7,
  capsuleRadiusM: 0.3,
  capsuleHeightM: 1.8,
  walkSpeedMps: 2.2,
  jogSpeedMps: 4.5,
  maxStepHeightM: 0.35,
  maxSlopeDeg: 40,
  gravityMps2: 18.0,
  fixedStepSec: 1 / 60,
  waterLevelY: 0,
  // West shore boardwalk (-118, 30) looking east-southeast toward south-shore site (X -43..+3, Z 68..84)
  startPosition: [-118, 1.72, 30],
  startYawRad: -1.16,
  startPitchRad: -0.02,
  walkRadiusM: 230,
};

export const REFLECTION_LAYER = 1;
/** Metres of casters kept between the light and the slice of view a cascade covers. */
export const SHADOW_CASTER_MARGIN = 95;
/** Layers SHADOW_LAYER_BASE + n hold shadow-only casters of cascade n. */
export const SHADOW_LAYER_BASE = 10;
export const MAIN_LAYER = 0;
