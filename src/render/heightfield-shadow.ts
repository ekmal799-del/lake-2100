import type * as THREE from 'three/webgpu';
import {
  Fn,
  abs,
  clamp,
  float,
  max,
  positionWorld,
  smoothstep,
  texture,
} from 'three/tsl';
import { TERRAIN_HALF_SPAN, TERRAIN_WORLD_SPAN } from '../world/terrain-height.ts';

export interface HeightfieldShadowConfig {
  readonly heightTexture: THREE.DataTexture;
  readonly uKeyDir: THREE.Node<'vec3'>;
  readonly uStrength: THREE.Node<'float'>;
}

const MAIN_STEPS = [3.5, 8.5, 17.0, 30.0, 48.0, 72.0, 105.0, 148.0, 205.0] as const;
const REFLECTION_STEPS = [6.0, 18.0, 42.0, 88.0, 165.0] as const;

/**
 * Evaluates soft 24-hour alpine terrain self-shadowing by raymarching the compact
 * 512x512 R16Float heightfield texture along the active key light (sun or moon).
 *
 * Advantages over rendering all 36 high-detail terrain chunks into CSM cascades:
 * - Eliminates ~99% of Phase 2 shadow-pass triangles (~330k -> ~2k) and draw calls (54 -> ~4)
 * - Zero cascade frustum cutoff seams across the entire 840 m valley even at 3 deg sunrise/sunset
 * - Supports full 24-hour solar & lunar movement AND works inside the planar lake reflection
 */
export function buildHeightfieldShadowNode(
  config: HeightfieldShadowConfig,
  reflectionQuality = false,
): THREE.Node<'float'> {
  const heightTexNode = texture(config.heightTexture);
  const steps = reflectionQuality ? REFLECTION_STEPS : MAIN_STEPS;

  return Fn(() => {
    const wp = positionWorld;
    // Fade cleanly to unshadowed outside the 840 m heightfield box so far-ridges never clip
    const edgeDist = max(abs(wp.x), abs(wp.z));
    const inBounds = smoothstep(float(TERRAIN_HALF_SPAN - 4.0), float(TERRAIN_HALF_SPAN - 28.0), edgeDist);

    const occ = float(0.0).toVar();
    for (const dist of steps) {
      const d = float(dist);
      const sampleXZ = wp.xz.add(config.uKeyDir.xz.mul(d));
      const sampleUv = sampleXZ
        .add(TERRAIN_HALF_SPAN)
        .div(TERRAIN_WORLD_SPAN)
        .clamp(0.001, 0.999);
      const sampledH = heightTexNode.sample(sampleUv).r;
      // Progressive self-shadow bias avoids flat-slope acne while catching real 5-60 m alpine hills
      const rayY = wp.y.add(config.uKeyDir.y.mul(d)).add(float(0.55 + dist * 0.008));
      const penumbra = float(dist * 0.032 + 0.85);
      const stepOcc = clamp(sampledH.sub(rayY).div(penumbra), float(0.0), float(1.0));
      occ.assign(max(occ, stepOcc));
    }

    return float(1.0).sub(occ.mul(config.uStrength).mul(inBounds));
  })();
}
