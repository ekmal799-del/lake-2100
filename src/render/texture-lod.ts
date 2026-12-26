import { uniform } from 'three/tsl';

/**
 * Mip bias shared by the ground materials. The scene renders below display resolution and TAAU
 * reconstructs the rest from jittered samples, so mips picked for the internal resolution are too
 * blurry for the final image. RenderEngine keeps this at log2(internal / output).
 */
export const uTemporalLodBias = uniform(0.0);

export function temporalLodBias(internalToOutputScale: number): number {
  return Math.max(-1, Math.log2(Math.min(1, Math.max(internalToOutputScale, 1e-3))));
}
