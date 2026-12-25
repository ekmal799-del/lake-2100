import * as THREE from 'three/webgpu';
import {
  Fn,
  cameraPosition,
  dot,
  exp,
  float,
  fog,
  length,
  max,
  mix,
  positionWorld,
  pow,
  smoothstep,
  uniform,
} from 'three/tsl';
import type { AtmosphereLightingState } from './solar.ts';

export interface AerialPerspectiveController {
  readonly fogNode: THREE.Node;
  applyState(state: AtmosphereLightingState): void;
}

/**
 * Physically motivated alpine aerial perspective + thin horizontal low lake mist.
 * Assigned directly to scene.fogNode (verified in Three.js r188 Fog.js & NodeManager.js).
 * - Cool blue-grey Rayleigh distance hazing separates 400 m .. 4 km ridge silhouettes.
 * - Subtle Mie forward-scattering glow strictly close to the sun direction (never orange-washed).
 * - Thin horizontal lake mist (Y = 0..14 m) beyond 18 m, strongest in early morning and lifting at noon.
 */
export function createAerialPerspectiveFog(): AerialPerspectiveController {
  const uSunDir = uniform(new THREE.Vector3(0.6, 0.35, -0.7));
  const uAerialColor = uniform(new THREE.Color(0x8faac2));
  const uAerialSunGlow = uniform(new THREE.Color(0xcfd4de));
  const uAerialDensity = uniform(0.00032);
  const uSunGlowStrength = uniform(0.28);

  const uMistColor = uniform(new THREE.Color(0xaec0ce));
  const uMistDensity = uniform(0.0014);
  const uMistHeight = uniform(12.0);

  const fogColorNode = Fn(() => {
    const toFrag = positionWorld.sub(cameraPosition);
    const dist = length(toFrag);
    const viewDir = toFrag.div(max(dist, float(0.001)));

    const sunAlign = max(dot(viewDir, uSunDir), float(0.0));
    const mieGlow = pow(sunAlign, float(8.0)).mul(uSunGlowStrength).clamp(0.0, 0.48);
    const aerialTint = mix(uAerialColor, uAerialSunGlow, mieGlow);

    const wisp = positionWorld.x
      .mul(0.017)
      .sin()
      .mul(positionWorld.z.mul(0.021).cos())
      .mul(0.32)
      .add(0.75);
    const avgHeight = max(cameraPosition.y, float(0.0))
      .add(max(positionWorld.y, float(0.0)))
      .mul(0.5);
    const mistDecay = exp(avgHeight.div(max(uMistHeight, float(1.0))).negate());
    const mistNearFade = smoothstep(float(28.0), float(125.0), dist);
    const mistFactor = float(1.0)
      .sub(exp(dist.mul(uMistDensity).mul(mistDecay).mul(mistNearFade).mul(wisp).negate()))
      .clamp(0.0, 0.4);

    const aerialFactor = float(1.0).sub(exp(dist.mul(uAerialDensity).negate())).clamp(0.0, 0.88);
    const mistShare = mistFactor
      .div(max(aerialFactor.add(mistFactor), float(0.0001)))
      .clamp(0.0, 1.0);
    return mix(aerialTint, uMistColor, mistShare.mul(0.58));
  })();

  const fogFactorNode = Fn(() => {
    const toFrag = positionWorld.sub(cameraPosition);
    const dist = length(toFrag);
    const aerialFactor = float(1.0).sub(exp(dist.mul(uAerialDensity).negate())).clamp(0.0, 0.88);

    const wisp = positionWorld.x
      .mul(0.017)
      .sin()
      .mul(positionWorld.z.mul(0.021).cos())
      .mul(0.32)
      .add(0.75);
    const avgHeight = max(cameraPosition.y, float(0.0))
      .add(max(positionWorld.y, float(0.0)))
      .mul(0.5);
    const mistDecay = exp(avgHeight.div(max(uMistHeight, float(1.0))).negate());
    const mistNearFade = smoothstep(float(28.0), float(125.0), dist);
    const mistFactor = float(1.0)
      .sub(exp(dist.mul(uMistDensity).mul(mistDecay).mul(mistNearFade).mul(wisp).negate()))
      .clamp(0.0, 0.4);

    return float(1.0).sub(float(1.0).sub(aerialFactor).mul(float(1.0).sub(mistFactor)));
  })();

  const fogNode = fog(fogColorNode, fogFactorNode);

  return {
    fogNode,
    applyState(state: AtmosphereLightingState) {
      uSunDir.value.set(
        state.celestial.sunDirection.x,
        state.celestial.sunDirection.y,
        state.celestial.sunDirection.z,
      );
      uAerialColor.value.setRGB(state.aerialColor.r, state.aerialColor.g, state.aerialColor.b);
      uAerialSunGlow.value.setRGB(
        state.aerialSunGlowColor.r,
        state.aerialSunGlowColor.g,
        state.aerialSunGlowColor.b,
      );
      uAerialDensity.value = state.aerialDensity;
      // Reduce Mie sun glow at night when sun is below horizon
      uSunGlowStrength.value = state.celestial.isNightKeyLight ? 0.0 : 0.34;
      uMistColor.value.setRGB(state.mistColor.r, state.mistColor.g, state.mistColor.b);
      uMistDensity.value = state.mistDensity;
      uMistHeight.value = state.mistHeight;
    },
  };
}
