import type * as THREE from 'three/webgpu';
import {
  clamp,
  cos,
  float,
  normalize,
  sin,
  smoothstep,
  vec3,
} from 'three/tsl';

/**
 * Shared 5-octave non-orthogonal alpine lake capillary wave normal evaluator.
 * Invoked identically by both the main-pass lake surface shader and the
 * post-TAAU full-resolution reflected sun disc pass so specular glints and
 * the reflected solar disc break and shimmer across the exact same ripples.
 */
export function evalLakeWaveNormal(
  worldXZ: THREE.Node<'vec2'>,
  timeSec: THREE.Node<'float'>,
  waterDepth: THREE.Node<'float'>,
) {
  // Macro organic alpine breeze patches: glassy mirror pockets alternating with gentle ripples
  const windPatch = clamp(
    sin(worldXZ.x.mul(0.037).add(worldXZ.y.mul(0.023)).add(sin(worldXZ.y.mul(0.051)).mul(1.7)))
      .mul(cos(worldXZ.x.mul(0.029).sub(worldXZ.y.mul(0.043))))
      .mul(0.45)
      .add(0.62),
    float(0.18),
    float(1.0),
  );

  // 5 non-orthogonal irrational-ratio capillary wave octaves (eliminates grid/waffle repetition)
  const ph1 = worldXZ.x.mul(0.73).add(worldXZ.y.mul(0.41)).add(timeSec.mul(0.52));
  const ph2 = worldXZ.x.mul(-0.54).add(worldXZ.y.mul(0.97)).sub(timeSec.mul(0.67));
  const ph3 = worldXZ.x.mul(1.61).sub(worldXZ.y.mul(1.18)).add(timeSec.mul(0.89));
  const ph4 = worldXZ.x.mul(-1.93).sub(worldXZ.y.mul(2.47)).sub(timeSec.mul(1.14));
  const ph5 = worldXZ.x.mul(3.87).add(worldXZ.y.mul(2.91)).add(timeSec.mul(1.48));

  const shoreCalm = smoothstep(float(0.12), float(1.8), waterDepth);
  const rippleAmp = float(0.014).mul(windPatch).mul(float(0.12).add(shoreCalm.mul(0.88)));

  const nx = cos(ph1)
    .mul(0.32)
    .add(cos(ph2).mul(-0.24))
    .add(cos(ph3).mul(0.22))
    .add(cos(ph4).mul(-0.14))
    .add(cos(ph5).mul(0.08))
    .mul(rippleAmp);
  const nz = cos(ph1)
    .mul(0.18)
    .add(cos(ph2).mul(0.34))
    .add(cos(ph3).mul(-0.16))
    .add(cos(ph4).mul(-0.19))
    .add(cos(ph5).mul(0.09))
    .mul(rippleAmp);

  const normal = normalize(vec3(nx, float(1.0), nz));
  return { normal, nx, nz, windPatch, shoreCalm };
}
