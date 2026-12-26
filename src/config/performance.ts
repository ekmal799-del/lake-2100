import type { GraphicsModeConfig } from './types.ts';

export const PERFORMANCE_CONFIG: GraphicsModeConfig = {
  id: 'performance',
  labelAr: 'الأداء',
  targetFps: 60,
  maxGpuMs: 13.0,
  // Pad 3 starting internal: 1696 x 1200 (0.50 of 3392 x 2400)
  startingResolutionScale: 0.5,
  minResolutionScale: 0.42,
  maxResolutionScale: 0.6,
  drsSteps: [0.42, 0.46, 0.5, 0.55, 0.6],
  maxMainTriangles: 1_200_000,
  maxDrawCalls: 250,
  csmCascades: 3,
  csmMapSizes: [1024, 1024, 1024],
  csmMaxFar: 220,
  csmCachedFromCascade: 2,
  reflectionScale: 0.45,
  rippleSimSize: 256,
  rippleWorldSpanM: 48,
  shadowUpdateIntervalFrames: 6,
  stressTargets: {
    mainTriangles: 1_140_000,
    shadowTriangles: 300_000,
    reflectionTriangles: 175_000,
    totalDrawCalls: 238,
    foliageLayers: 4,
    foliageClusterCount: 4_800,
  },
};
