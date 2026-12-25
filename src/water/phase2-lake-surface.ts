import * as THREE from 'three/webgpu';
import {
  Fn,
  attribute,
  cameraPosition,
  clamp,
  cos,
  dot,
  exp,
  float,
  length,
  max,
  mix,
  normalize,
  positionWorld,
  pow,
  screenUV,
  sin,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import { MAIN_LAYER, WORLD_CONSTANTS } from '../config/types.ts';
import type { DisposableRegistry } from '../core/lifecycle.ts';
import type { AtmosphereLightingState } from '../sky-weather/solar.ts';
import type { TerrainHeightfield } from '../world/terrain-height.ts';

export interface Phase2LakeSurfaceHandle {
  readonly mesh: THREE.Mesh;
  setTimeSec(elapsedSec: number): void;
  applyAtmosphere(state: AtmosphereLightingState): void;
}

/**
 * Calm Phase 2 alpine lake surface (Y = 0) sampling HDR PlanarReflectionPass with:
 * - Exact per-vertex water depth sampled from TerrainHeightfield for soft shore absorption
 * - Subtle multi-octave alpine capillary ripples (calmer inside sheltered shallows)
 * - Physical Schlick Fresnel (IOR 1.333 -> F0 = 0.02)
 * - Analytical sun/moon specular glint path across the micro-rippled water
 * Full refraction, Beer-Lambert caustics, shore foam, and wind patches expand in Phase 3.
 */
export function createPhase2LakeSurface(
  heightfield: TerrainHeightfield,
  reflectionTexture: THREE.Texture | null,
  disposables: DisposableRegistry,
): Phase2LakeSurfaceHandle {
  // 192x144 (~1.6 m quads matching heightfield) gives smooth curved shorelines with zero sawtooth
  const waterGeom = disposables.track(new THREE.PlaneGeometry(310, 230, 192, 144));
  waterGeom.rotateX(-Math.PI / 2);

  const posAttr = waterGeom.getAttribute('position');
  const depths = new Float32Array(posAttr.count);
  for (let i = 0; i < posAttr.count; i += 1) {
    const wx = posAttr.getX(i);
    const wz = posAttr.getZ(i);
    const groundY = heightfield.sampleHeight(wx, wz);
    depths[i] = Math.max(0, WORLD_CONSTANTS.waterLevelY - groundY);
  }
  waterGeom.setAttribute('aWaterDepth', new THREE.BufferAttribute(depths, 1));

  const uTime = uniform(0.0);
  const uKeyDir = uniform(new THREE.Vector3(0.6, 0.35, -0.7));
  const uKeyColor = uniform(new THREE.Color(0xf4f0ea));
  const uWaterDeep = uniform(new THREE.Color(0x09161c));
  const uWaterShallow = uniform(new THREE.Color(0x1b2926));
  const uSkyFallback = uniform(new THREE.Color(0x7d97ad));
  const uSpecStrength = uniform(1.4);

  const waterMat = disposables.track(new THREE.MeshBasicNodeMaterial());
  waterMat.name = 'Lake2100 / Phase2CalmAlpineWater';
  waterMat.fog = true;

  waterMat.colorNode = Fn(() => {
    const depth = attribute('aWaterDepth', 'float');
    const p = positionWorld.xz;
    const t = uTime;

    // Macro organic alpine breeze patches: glassy mirror pockets alternating with gentle ripples
    const windPatch = sin(p.x.mul(0.037).add(p.y.mul(0.023)).add(sin(p.y.mul(0.051)).mul(1.7)))
      .mul(cos(p.x.mul(0.029).sub(p.y.mul(0.043))))
      .mul(0.45)
      .add(0.62)
      .clamp(0.18, 1.0);

    // 5 non-orthogonal irrational-ratio capillary wave octaves (eliminates waffle/grid repetition!)
    const ph1 = p.x.mul(0.73).add(p.y.mul(0.41)).add(t.mul(0.52));
    const ph2 = p.x.mul(-0.54).add(p.y.mul(0.97)).sub(t.mul(0.67));
    const ph3 = p.x.mul(1.61).sub(p.y.mul(1.18)).add(t.mul(0.89));
    const ph4 = p.x.mul(-1.93).sub(p.y.mul(2.47)).sub(t.mul(1.14));
    const ph5 = p.x.mul(3.87).add(p.y.mul(2.91)).add(t.mul(1.48));

    const shoreCalm = smoothstep(float(0.12), float(1.8), depth);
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
    const waterN = normalize(vec3(nx, float(1.0), nz));

    const toCam = cameraPosition.sub(positionWorld);
    const camDist = length(toCam);
    const viewDir = toCam.div(max(camDist, float(0.001)));

    const ndotv = clamp(dot(waterN, viewDir), float(0.0), float(1.0));
    const fresnel = float(0.02).add(float(0.98).mul(pow(ndotv.oneMinus(), float(5.0))));

    // Clamp UV ripple distortion strictly to zero right along shallow banks so reflection never bleeds sky
    const distAtten = float(1.0).div(float(1.0).add(camDist.mul(0.009)));
    const uvOffset = vec2(nx, nz).mul(float(0.28).mul(distAtten).mul(shoreCalm));
    const reflUv = screenUV.flipY().add(uvOffset).clamp(0.002, 0.998);
    const reflColor = reflectionTexture ? texture(reflectionTexture, reflUv).rgb : uSkyFallback;

    const depthFactor = float(1.0).sub(exp(depth.mul(0.52).negate()));
    const transmitted = mix(uWaterShallow, uWaterDeep, depthFactor);

    const halfVec = normalize(uKeyDir.add(viewDir));
    const ndoth = max(dot(waterN, halfVec), float(0.0));
    const specTight = pow(ndoth, float(520.0)).mul(2.4);
    const specBroad = pow(ndoth, float(64.0)).mul(0.06).mul(windPatch);
    const specGlint = uKeyColor.mul(specTight.add(specBroad)).mul(uSpecStrength).mul(shoreCalm);

    const edgeSoft = smoothstep(float(0.0), float(0.55), depth);
    const reflWeight = clamp(
      fresnel.mul(0.95).mul(float(0.25).add(edgeSoft.mul(0.75))),
      float(0.02),
      float(0.96),
    );
    return mix(transmitted, reflColor, reflWeight).add(specGlint);
  })();

  const mesh = new THREE.Mesh(waterGeom, waterMat);
  mesh.name = 'Lake2100 / LakeSurface';
  mesh.position.y = WORLD_CONSTANTS.waterLevelY;
  mesh.layers.set(MAIN_LAYER);
  mesh.receiveShadow = false;

  return {
    mesh,
    setTimeSec(elapsedSec: number) {
      uTime.value = elapsedSec;
    },
    applyAtmosphere(st: AtmosphereLightingState) {
      uKeyDir.value.set(st.keyDirection.x, st.keyDirection.y, st.keyDirection.z);
      uKeyColor.value.setRGB(st.keyColor.r, st.keyColor.g, st.keyColor.b);

      const dayAmt = THREE.MathUtils.clamp((st.celestial.sunAltitudeDeg + 4) / 18, 0, 1);
      uWaterDeep.value.setRGB(
        THREE.MathUtils.lerp(0.003, 0.018, dayAmt),
        THREE.MathUtils.lerp(0.008, 0.048, dayAmt),
        THREE.MathUtils.lerp(0.018, 0.062, dayAmt),
      );
      uWaterShallow.value.setRGB(
        THREE.MathUtils.lerp(0.012, 0.062, dayAmt),
        THREE.MathUtils.lerp(0.018, 0.088, dayAmt),
        THREE.MathUtils.lerp(0.026, 0.082, dayAmt),
      );
      uSkyFallback.value.setRGB(st.aerialColor.r, st.aerialColor.g, st.aerialColor.b);
      uSpecStrength.value = st.celestial.isNightKeyLight
        ? 0.85 * st.moonVisibility
        : THREE.MathUtils.lerp(0.65, 1.35, dayAmt) * (st.keyIntensity / 2.8);
    },
  };
}
