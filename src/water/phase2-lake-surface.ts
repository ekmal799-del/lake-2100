import * as THREE from 'three/webgpu';
import {
  Fn,
  attribute,
  cameraPosition,
  clamp,
  dot,
  exp,
  float,
  ivec2,
  length,
  max,
  min,
  mix,
  normalize,
  positionWorld,
  pow,
  screenUV,
  smoothstep,
  step,
  texture,
  textureSize,
  uniform,
  vec2,
} from 'three/tsl';
import { MAIN_LAYER, WORLD_CONSTANTS } from '../config/types.ts';
import type { DisposableRegistry } from '../core/lifecycle.ts';
import type { AtmosphereLightingState } from '../sky-weather/solar.ts';
import type { TerrainHeightfield } from '../world/terrain-height.ts';
import { evalLakeWaveNormal } from './water-waves.ts';

export interface Phase2LakeSurfaceHandle {
  readonly mesh: THREE.Mesh;
  setTimeSec(elapsedSec: number): void;
  applyAtmosphere(state: AtmosphereLightingState): void;
}

/**
 * Calm alpine lake surface (Y = 0) sampling HDR PlanarReflectionPass with:
 * - Exact per-vertex water depth sampled from TerrainHeightfield for soft shore absorption
 * - Shared 5-octave non-orthogonal capillary wave normals (identical to ReflectedSunPass)
 * - Edge-aware 5-tap sub-texel anti-aliasing on planar reflection to eliminate jagged
 *   reflected mountain silhouettes while keeping interiors crisp
 * - Reflection-depth sky-visibility gating on tight specular glint so sun glitter never
 *   glows straight through a shadowed mountain blocking the sun
 * - Physical Schlick Fresnel (IOR 1.333 -> F0 = 0.02)
 */
export function createPhase2LakeSurface(
  heightfield: TerrainHeightfield,
  reflectionTexture: THREE.Texture | null,
  reflectionDepthTexture: THREE.DepthTexture | null,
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

  const reflTexNode = reflectionTexture ? texture(reflectionTexture) : null;
  const reflDepthNode = reflectionDepthTexture ? texture(reflectionDepthTexture) : null;

  waterMat.colorNode = Fn(() => {
    const depth = attribute('aWaterDepth', 'float');
    const wave = evalLakeWaveNormal(positionWorld.xz, uTime, depth);
    const waterN = wave.normal;

    const toCam = cameraPosition.sub(positionWorld);
    const camDist = length(toCam);
    const viewDir = toCam.div(max(camDist, float(0.001)));

    const ndotv = clamp(dot(waterN, viewDir), float(0.0), float(1.0));
    const fresnel = float(0.02).add(float(0.98).mul(pow(ndotv.oneMinus(), float(5.0))));

    // Clamp UV ripple distortion strictly to zero along shallow banks so reflection never bleeds sky
    const distAtten = float(1.0).div(float(1.0).add(camDist.mul(0.009)));
    const uvOffset = vec2(wave.nx, wave.nz).mul(float(0.28).mul(distAtten).mul(wave.shoreCalm));
    const reflUv = screenUV.flipY().add(uvOffset).clamp(0.002, 0.998);

    // Edge-aware 5-tap sub-texel anti-aliasing on planar reflection:
    // smooths jagged mountain ridge silhouettes without blurring low-contrast interiors.
    let reflColor: THREE.Node<'vec3'> = uSkyFallback.rgb;
    if (reflTexNode) {
      const rSizeF = vec2(textureSize(reflTexNode, 0)).max(vec2(64.0));
      const stepUv = vec2(0.75).div(rSizeF);
      const c0 = reflTexNode.sample(reflUv).rgb;
      const c1 = reflTexNode.sample(reflUv.add(vec2(stepUv.x, stepUv.y)).clamp(0.002, 0.998)).rgb;
      const c2 = reflTexNode.sample(reflUv.add(vec2(stepUv.x.negate(), stepUv.y)).clamp(0.002, 0.998)).rgb;
      const c3 = reflTexNode.sample(reflUv.add(vec2(stepUv.x, stepUv.y.negate())).clamp(0.002, 0.998)).rgb;
      const c4 = reflTexNode.sample(reflUv.add(vec2(stepUv.x.negate(), stepUv.y.negate())).clamp(0.002, 0.998)).rgb;

      const cMin = min(c0, min(min(c1, c2), min(c3, c4)));
      const cMax = max(c0, max(max(c1, c2), max(c3, c4)));
      const edgeContrast = length(cMax.sub(cMin));
      const aaBlend = smoothstep(float(0.05), float(0.24), edgeContrast).mul(0.78);
      const avg5 = c0.mul(0.32).add(c1.add(c2).add(c3).add(c4).mul(0.17));
      reflColor = mix(c0, avg5, aaBlend);
    }

    // Soft 5-tap reflection-depth sky visibility so tight sun glitter never punches through mountains
    let skyGlintVis: THREE.Node<'float'> = float(1.0);
    if (reflDepthNode) {
      const rdSizeF = vec2(textureSize(reflDepthNode, 0));
      const maxRdF = rdSizeF.sub(vec2(1.0)).max(vec2(0.0));
      const cRdF = reflUv.mul(rdSizeF);
      const loadSky = (ox: number, oy: number) => {
        const coord = ivec2(clamp(cRdF.add(vec2(ox, oy)), vec2(0.0), maxRdF));
        return step(reflDepthNode.load(coord).r, float(0.000002));
      };
      skyGlintVis = loadSky(0, 0)
        .mul(0.36)
        .add(loadSky(1, 0).add(loadSky(-1, 0)).add(loadSky(0, 1)).add(loadSky(0, -1)).mul(0.16));
    }

    const depthFactor = float(1.0).sub(exp(depth.mul(0.52).negate()));
    const transmitted = mix(uWaterShallow, uWaterDeep, depthFactor);

    const halfVec = normalize(uKeyDir.add(viewDir));
    const ndoth = max(dot(waterN, halfVec), float(0.0));
    const specTight = pow(ndoth, float(520.0)).mul(2.1).mul(skyGlintVis);
    const specBroad = pow(ndoth, float(72.0))
      .mul(0.065)
      .mul(wave.windPatch)
      .mul(float(0.18).add(skyGlintVis.mul(0.82)));
    const specGlint = uKeyColor.mul(specTight.add(specBroad)).mul(uSpecStrength).mul(wave.shoreCalm);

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
