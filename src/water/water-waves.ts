import type * as THREE from 'three/webgpu';
import { clamp, cos, float, normalize, sin, smoothstep, vec2, vec3 } from 'three/tsl';

/**
 * Shared 5-octave non-orthogonal alpine lake capillary wave + traveling wind-patch evaluator.
 * Invoked identically by both the main-pass Phase 3 lake surface shader and the
 * post-TAAU full-resolution reflected sun disc pass so reflections, refractions, specular
 * glints, and the reflected solar disc shimmer across the exact same wind-driven ripples.
 */
export function evalLakeWaveNormal(
  worldXZ: THREE.Node<'vec2'>,
  timeSec: THREE.Node<'float'>,
  waterDepth: THREE.Node<'float'>,
  windAdvect: THREE.Node<'vec2'> = vec2(0.0, 0.0),
  windStrength: THREE.Node<'float'> = float(0.42),
) {
  // Domain-warped organic traveling wind patches: glassy mirror pockets alternating with
  // rippled breeze bands drifting smoothly across the lake from the shared WindField.
  const patchP = worldXZ.sub(windAdvect);
  const warpX = sin(patchP.y.mul(0.044).add(patchP.x.mul(0.019))).mul(1.85);
  const warpZ = cos(patchP.x.mul(0.039).sub(patchP.y.mul(0.024))).mul(1.65);
  const pA = sin(patchP.x.mul(0.036).add(patchP.y.mul(0.022)).add(warpX));
  const pB = cos(patchP.x.mul(0.028).sub(patchP.y.mul(0.047)).add(warpZ));
  const pC = sin(patchP.x.mul(0.071).add(patchP.y.mul(0.063)).sub(timeSec.mul(0.09)));

  const rawPatch = pA.mul(pB).mul(0.58).add(pC.mul(0.22)).add(0.45);
  // Calm alpine lake keeps real glassy mirror pockets (0.07) alternating with clearly readable breeze bands (1.0)
  const windPatch = clamp(
    smoothstep(float(0.24), float(0.76), rawPatch).mul(0.93).add(0.07),
    float(0.07),
    float(1.0),
  );

  // 5 non-orthogonal irrational-ratio capillary & short-gravity wave octaves
  // (zero grid/waffle repetition at any viewing altitude)
  const driftXZ = worldXZ.sub(windAdvect.mul(0.4));
  const ph1 = driftXZ.x.mul(0.74).add(driftXZ.y.mul(0.43)).add(timeSec.mul(0.62));
  const ph2 = driftXZ.x.mul(-0.56).add(driftXZ.y.mul(1.02)).sub(timeSec.mul(0.78));
  const ph3 = driftXZ.x.mul(1.73).sub(driftXZ.y.mul(1.31)).add(timeSec.mul(1.02));
  const ph4 = driftXZ.x.mul(-2.37).sub(driftXZ.y.mul(2.89)).sub(timeSec.mul(1.34));
  const ph5 = driftXZ.x.mul(4.53).add(driftXZ.y.mul(3.47)).add(timeSec.mul(1.74));

  const shoreCalm = smoothstep(float(0.08), float(1.75), waterDepth);
  const windAmp = float(0.62).add(windStrength.mul(1.05));
  const rippleAmp = float(0.022)
    .mul(windAmp)
    .mul(windPatch)
    .mul(float(0.18).add(shoreCalm.mul(0.82)));

  const nx = cos(ph1)
    .mul(0.34)
    .add(cos(ph2).mul(-0.25))
    .add(cos(ph3).mul(0.22))
    .add(cos(ph4).mul(-0.14))
    .add(cos(ph5).mul(0.09))
    .mul(rippleAmp);
  const nz = cos(ph1)
    .mul(0.19)
    .add(cos(ph2).mul(0.35))
    .add(cos(ph3).mul(-0.17))
    .add(cos(ph4).mul(-0.19))
    .add(cos(ph5).mul(0.1))
    .mul(rippleAmp);

  const normal = normalize(vec3(nx, float(1.0), nz));
  return { normal, nx, nz, windPatch, shoreCalm };
}

/**
 * Subtle physical vertex elevation (1–3 cm in calm alpine conditions, strictly 0 at shore)
 * evaluated at both current time (positionLocal) and previous time (positionPrevious)
 * so VelocityNode emits exact TAAU motion vectors for moving water waves.
 */
export function evalLakeVertexElevation(
  worldXZ: THREE.Node<'vec2'>,
  timeSec: THREE.Node<'float'>,
  waterDepth: THREE.Node<'float'>,
  windStrength: THREE.Node<'float'>,
): THREE.Node<'float'> {
  const shoreMask = smoothstep(float(0.18), float(2.2), waterDepth);
  const w1 = sin(worldXZ.x.mul(0.38).add(worldXZ.y.mul(0.24)).add(timeSec.mul(0.68)));
  const w2 = cos(worldXZ.x.mul(-0.29).add(worldXZ.y.mul(0.47)).sub(timeSec.mul(0.54)));
  const amp = float(0.008).add(windStrength.mul(0.014));
  return w1.mul(0.6).add(w2.mul(0.4)).mul(amp).mul(shoreMask);
}

/**
 * Subtle physically grounded dual-layer underwater caustic web projected along the sun's
 * refracted direction onto shallow lakebed pebbles and submerged boulders (0.04 m .. 2.8 m).
 * Shared by terrain-material.ts and shore-rocks.ts so caustics cross seamlessly from bed to stone.
 */
export function evalUnderwaterCaustics(
  worldPos: THREE.Node<'vec3'>,
  timeSec: THREE.Node<'float'>,
  sunDir: THREE.Node<'vec3'>,
): THREE.Node<'float'> {
  const depthM = worldPos.y.negate();
  const shallowIn = smoothstep(float(0.03), float(0.22), depthM);
  const deepOut = float(1.0).sub(smoothstep(float(1.65), float(3.0), depthM));
  const depthEnvelope = shallowIn.mul(deepOut);

  // Project along refracted solar ray onto Y = 0 surface wave plane
  const invSunY = float(1.0).div(sunDir.y.max(0.24));
  const projXZ = worldPos.xz.add(sunDir.xz.mul(depthM.mul(invSunY).mul(0.72)));

  // Delicate 20–35 cm alpine sunlit caustic interference web (zero wide stripes or grid artifacts)
  const wX = sin(projXZ.y.mul(2.9).add(timeSec.mul(0.65))).mul(0.28);
  const wZ = cos(projXZ.x.mul(3.1).sub(timeSec.mul(0.58))).mul(0.28);
  const pX = projXZ.x.add(wX);
  const pZ = projXZ.y.add(wZ);

  const a1 = sin(pX.mul(5.15).add(pZ.mul(3.27)).add(timeSec.mul(1.12)));
  const a2 = sin(pX.mul(-3.89).add(pZ.mul(5.63)).sub(timeSec.mul(0.94)));
  const b1 = cos(pX.mul(7.61).sub(pZ.mul(6.43)).add(timeSec.mul(1.42)));
  const b2 = cos(pX.mul(4.57).add(pZ.mul(8.19)).sub(timeSec.mul(1.25)));

  const ridgeA = float(1.0).sub(a1.add(a2).mul(0.5).abs());
  const ridgeB = float(1.0).sub(b1.add(b2).mul(0.5).abs());
  const web = ridgeA
    .mul(ridgeA)
    .mul(ridgeA)
    .mul(ridgeA)
    .mul(0.68)
    .add(ridgeB.mul(ridgeB).mul(ridgeB).mul(ridgeB).mul(0.56));
  return clamp(web.sub(0.22).mul(1.75), float(0.0), float(1.0)).mul(depthEnvelope);
}

