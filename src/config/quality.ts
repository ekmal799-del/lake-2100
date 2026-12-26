import type { GraphicsModeConfig } from './types.ts';

export const QUALITY_CONFIG: GraphicsModeConfig = {
  id: 'quality',
  labelAr: 'الجودة',
  targetFps: 30,
  maxGpuMs: 27.0,
  // Pad 3 starting internal: 2205 x 1560 (0.65 of 3392 x 2400)
  startingResolutionScale: 0.65,
  minResolutionScale: 0.55,
  maxResolutionScale: 0.8,
  drsSteps: [0.55, 0.6, 0.65, 0.72, 0.8],
  maxMainTriangles: 2_500_000,
  maxDrawCalls: 400,
  csmCascades: 4,
  csmMapSizes: [2048, 1536, 1024, 1024],
  csmMaxFar: 320,
  csmCachedFromCascade: 2,
  reflectionScale: 0.58,
  rippleSimSize: 512,
  rippleWorldSpanM: 64,
  shadowUpdateIntervalFrames: 4,
  stressTargets: {
    mainTriangles: 2_380_000,
    shadowTriangles: 640_000,
    reflectionTriangles: 340_000,
    totalDrawCalls: 382,
    foliageLayers: 6,
    foliageClusterCount: 9_600,
  },
};
