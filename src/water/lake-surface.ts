import * as THREE from 'three/webgpu';
import {
  Fn,
  abs,
  attribute,
  cameraFar,
  cameraNear,
  cameraPosition,
  clamp,
  cos,
  dot,
  exp,
  float,
  ivec2,
  length,
  max,
  min,
  mix,
  normalize,
  perspectiveDepthToViewZ,
  positionLocal,
  positionPrevious,
  positionView,
  positionWorld,
  pow,
  screenUV,
  sin,
  smoothstep,
  step,
  texture,
  textureSize,
  uniform,
  vec2,
  vec3,
  viewportTexture,
} from 'three/tsl';
import { MAIN_LAYER, WORLD_CONSTANTS } from '../config/types.ts';
import type { DisposableRegistry } from '../core/lifecycle.ts';
import type { ReadonlyWindState } from '../core/wind.ts';
import type { AtmosphereLightingState } from '../sky-weather/solar.ts';
import type { TerrainHeightfield } from '../world/terrain-height.ts';
import type { LakeRippleSimulation } from './ripple-sim.ts';
import { evalLakeVertexElevation, evalLakeWaveNormal } from './water-waves.ts';

export interface LakeSurfaceHandle {
  readonly mesh: THREE.Mesh;
  updateSimulationUniforms(
    elapsedSec: number,
    prevElapsedSec: number,
    wind: ReadonlyWindState,
  ): void;
  syncRippleTexture(rippleTex: THREE.StorageTexture): void;
  applyAtmosphere(state: AtmosphereLightingState): void;
}

/**
 * Hero Phase 3 Alpine Lake Surface (Section 5 contract):
 * - Clear alpine shallows visible to ~2.5 m via single-copy bilinear pre-water refraction
 *   (LinearFilter FramebufferTexture + FloatType DepthTexture) with above-water and sky rejection
 * - Physically calibrated Beer-Lambert RGB depth absorption along the true refracted ray
 *   column + depth-varying alpine scattering adapting across all 5 times of day
 * - Shared WindField driving traveling calm/rippled breeze patches + 5-octave non-orthogonal
 *   capillary waves + WebGPU Compute ripple simulation normals (rain drops & robot wakes)
 * - Exact TAAU vertex motion vectors via positionLocal (uTime) + positionPrevious (uPrevTime)
 * - Soft zero-seam shoreline feathering + distance-faded ambient-lit contact meniscus
 * - Accurate HDR planar reflections with grazing bottom-edge guard, 5-tap edge-aware ridge
 *   anti-aliasing, reflection-depth gated tight specular glint, and Schlick Fresnel (F0 = 0.02)
 */
export function createLakeSurface(
  heightfield: TerrainHeightfield,
  reflectionTexture: THREE.Texture | null,
  reflectionDepthTexture: THREE.DepthTexture | null,
  rippleSim: LakeRippleSimulation,
  reversedDepthBuffer: boolean,
  disposables: DisposableRegistry,
): LakeSurfaceHandle {
  // 168x126 = 42,336 triangles in 1 draw call (within 45k Perf water budget, ~1.84 m shore quads)
  const waterGeom = disposables.track(new THREE.PlaneGeometry(310, 230, 168, 126));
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
  const uPrevTime = uniform(0.0);
  const uWindAdvect = uniform(new THREE.Vector2(0.0, 0.0));
  const uWindStrength = uniform(0.36);
  const uRainIntensity = uniform(0.0);

  const uKeyDir = uniform(new THREE.Vector3(0.6, 0.35, -0.7));
  const uKeyColor = uniform(new THREE.Color(0xf4f0ea));
  const uWaterDeep = uniform(new THREE.Color(0x09161c));
  const uWaterShallow = uniform(new THREE.Color(0x162b28));
  const uFoamTint = uniform(new THREE.Color(0x9fb3be));
  const uSkyFallback = uniform(new THREE.Color(0x7d97ad));
  const uSpecStrength = uniform(1.3);

  const waterMat = disposables.track(new THREE.MeshBasicNodeMaterial());
  waterMat.name = 'Lake2100 / Phase3HeroAlpineWater';
  waterMat.fog = true;
  // transparent=true guarantees post-opaque render order so viewportTexture copies capture
  // the submerged lakebed, rocks, and boardwalk pilings BEFORE water draws.
  // blending=NoBlending keeps linear HDR shore feathering inside the shader with zero velocity-MRT
  // alpha corruption and zero rg11b10ufloat blend-factor hazards; depthWrite=true preserves Y=0 depth.
  waterMat.transparent = true;
  waterMat.blending = THREE.NoBlending;
  waterMat.depthWrite = true;

  // Vertex wave displacement with matching previous-frame positionPrevious for exact TAAU motion vectors
  waterMat.positionNode = Fn(() => {
    const vDepth = attribute('aWaterDepth', 'float');
    const localPos = positionLocal;
    const worldXZ = vec2(localPos.x, localPos.z);
    const hCurr = evalLakeVertexElevation(worldXZ, uTime, vDepth, uWindStrength);
    const hPrev = evalLakeVertexElevation(worldXZ, uPrevTime, vDepth, uWindStrength);
    positionPrevious.assign(vec3(localPos.x, localPos.y.add(hPrev), localPos.z));
    return vec3(localPos.x, localPos.y.add(hCurr), localPos.z);
  })();

  const reflTexNode = reflectionTexture ? texture(reflectionTexture) : null;
  const reflDepthNode = reflectionDepthTexture ? texture(reflectionDepthTexture) : null;
  const rippleTexNode = texture(rippleSim.getOutputTexture());
  const uRippleWindow = rippleSim.getWindowRectUniform();

  // Bilinear FramebufferTexture eliminates NearestFilter blockiness in underwater refraction
  // while ViewportTextureNode automatically matches scenePass's rg11b10ufloat format & cleans up clones.
  const linearBgFb = disposables.track(new THREE.FramebufferTexture());
  linearBgFb.minFilter = THREE.LinearFilter;
  linearBgFb.magFilter = THREE.LinearFilter;
  linearBgFb.generateMipmaps = false;

  // Explicit FloatType DepthTexture matches PassNode's reversedDepthBuffer depth32float attachment
  // (Three.js default ViewportDepthTextureNode creates UnsignedIntType -> depth24plus, breaking WebGPU copy!).
  const bgDepthTex = disposables.track(
    new THREE.DepthTexture(1, 1, reversedDepthBuffer ? THREE.FloatType : THREE.UnsignedIntType),
  );
  // Single pre-water opaque depth copy per frame (reused for refracted depth lookup without a 2nd copy)
  const bgDepthBase = viewportTexture(screenUV, null, bgDepthTex);

  waterMat.colorNode = Fn(() => {
    const vertDepth = attribute('aWaterDepth', 'float');
    const wp = positionWorld;

    // 1. Shared 5-octave traveling wind-patch capillary waves + GPU compute ripple normals
    const wave = evalLakeWaveNormal(wp.xz, uTime, vertDepth, uWindAdvect, uWindStrength);

    const rUv = wp.xz.sub(uRippleWindow.xy).mul(uRippleWindow.z);
    const inWinX = smoothstep(float(0.03), float(0.15), rUv.x).mul(
      smoothstep(float(0.97), float(0.85), rUv.x),
    );
    const inWinZ = smoothstep(float(0.03), float(0.15), rUv.y).mul(
      smoothstep(float(0.97), float(0.85), rUv.y),
    );
    const winMask = inWinX.mul(inWinZ).mul(uRippleWindow.w);
    const rState = rippleTexNode.sample(rUv.clamp(0.005, 0.995));
    const rippleH = rState.r.mul(winMask);
    const rippleNx = rState.b.mul(0.92).mul(winMask);
    const rippleNz = rState.a.mul(0.92).mul(winMask);

    // Subtle far-field rain micro-ripples outside the 48-64 m high-res compute window
    const farRainMask = uRainIntensity.mul(float(1.0).sub(winMask)).mul(wave.shoreCalm);
    const rF1 = sin(wp.x.mul(5.8).add(wp.z.mul(4.3)).add(uTime.mul(6.2)));
    const rF2 = cos(wp.x.mul(-4.7).add(wp.z.mul(6.4)).sub(uTime.mul(5.5)));
    const farRainNx = rF1.mul(0.022).mul(farRainMask);
    const farRainNz = rF2.mul(0.022).mul(farRainMask);

    const totalNx = wave.nx.add(rippleNx).add(farRainNx);
    const totalNz = wave.nz.add(rippleNz).add(farRainNz);
    const waterN = normalize(vec3(totalNx, float(1.0), totalNz));

    const toCam = cameraPosition.sub(wp);
    const camDist = length(toCam);
    const viewDir = toCam.div(max(camDist, float(0.001)));

    // 2. True pre-water optical depth & bilinear refractive sampling (clear shallows to ~2.5 m)
    const waterViewZ = positionView.z.negate();
    const rawBgViewZ = perspectiveDepthToViewZ(bgDepthBase.r, cameraNear, cameraFar).negate();
    const rawColM = max(rawBgViewZ.sub(waterViewZ), float(0.0));

    // Organic refracted UV warp fading smoothly to 0 at 0 m contact & far distance
    const refrFade = clamp(rawColM.mul(0.55), float(0.0), float(1.0)).div(
      float(1.0).add(camDist.mul(0.035)),
    );
    const refrUv = screenUV
      .add(vec2(totalNx, totalNz).mul(float(0.19).mul(refrFade)))
      .clamp(0.002, 0.998);

    const bgDepthRefr = bgDepthBase.sample(refrUv);
    bgDepthRefr.updateBeforeType = THREE.NodeUpdateType.NONE;
    const refrBgViewZ = perspectiveDepthToViewZ(bgDepthRefr.r, cameraNear, cameraFar).negate();

    // Reject refracted sample if refrUv lands on an above-water rock/post/shore OR on background sky
    const acceptRefr = step(waterViewZ.add(0.015), refrBgViewZ).mul(
      step(refrBgViewZ, float(4200.0)),
    );
    const finalRefrUv = mix(screenUV, refrUv, acceptRefr);
    const waterColM = mix(rawColM, max(refrBgViewZ.sub(waterViewZ), float(0.0)), acceptRefr);

    // Single bilinear pre-water opaque scene color copy (rg11b10ufloat)
    const refractedBg = viewportTexture(finalRefrUv, null, linearBgFb).rgb;

    // Physically calibrated glacier-fed alpine Beer-Lambert extinction:
    // Crystal-clear pebble bed, boulders & submerged pilings visible to ~2.5 m vertical depth
    // (~4.5–6 m slant ray), transitioning smoothly into cold deep alpine slate beyond.
    const extinction = vec3(0.44, 0.19, 0.24);
    const transmittance = exp(waterColM.negate().mul(extinction));
    const scatterBlend = float(1.0).sub(exp(waterColM.mul(0.3).negate()));
    const waterVolumeCol = mix(uWaterShallow, uWaterDeep, scatterBlend);
    const transmitted = refractedBg
      .mul(transmittance)
      .add(waterVolumeCol.mul(vec3(1.0).sub(transmittance)));

    // 3. Physical Schlick Fresnel (IOR 1.333 -> F0 = 0.02)
    const ndotv = clamp(dot(waterN, viewDir), float(0.0), float(1.0));
    const fresnel = float(0.02).add(float(0.98).mul(pow(ndotv.oneMinus(), float(5.0))));

    // 4. HDR Planar reflection with grazing bottom-edge bank guard & 5-tap edge-aware ridge AA
    const distAtten = float(1.0).div(float(1.0).add(camDist.mul(0.0085)));
    const bottomGuard = smoothstep(float(0.992), float(0.84), screenUV.y);
    const uvOffset = vec2(totalNx, totalNz).mul(
      float(0.36).mul(distAtten).mul(wave.shoreCalm).mul(bottomGuard),
    );
    const reflUv = screenUV.flipY().add(uvOffset).clamp(0.002, 0.998);

    let reflColor: THREE.Node<'vec3'> = uSkyFallback.rgb;
    if (reflTexNode) {
      const rSizeF = vec2(textureSize(reflTexNode, 0)).max(vec2(64.0));
      const stepUv = vec2(0.75).div(rSizeF);
      const c0 = reflTexNode.sample(reflUv).rgb;
      const c1 = reflTexNode
        .sample(reflUv.add(vec2(stepUv.x, stepUv.y)).clamp(0.002, 0.998))
        .rgb;
      const c2 = reflTexNode
        .sample(reflUv.add(vec2(stepUv.x.negate(), stepUv.y)).clamp(0.002, 0.998))
        .rgb;
      const c3 = reflTexNode
        .sample(reflUv.add(vec2(stepUv.x, stepUv.y.negate())).clamp(0.002, 0.998))
        .rgb;
      const c4 = reflTexNode
        .sample(reflUv.add(vec2(stepUv.x.negate(), stepUv.y.negate())).clamp(0.002, 0.998))
        .rgb;

      const cMin = min(c0, min(min(c1, c2), min(c3, c4)));
      const cMax = max(c0, max(max(c1, c2), max(c3, c4)));
      const edgeContrast = length(cMax.sub(cMin));
      const aaBlend = smoothstep(float(0.05), float(0.24), edgeContrast).mul(0.78);
      const avg5 = c0.mul(0.32).add(c1.add(c2).add(c3).add(c4).mul(0.17));
      reflColor = mix(c0, avg5, aaBlend);
    }

    // 5-tap reflection-depth sky visibility so tight sun glitter never punches through mountain silhouettes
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

    // 5. Crisp solar/lunar capillary sparkle (narrow highlight prevents plastic broad glare on calm shallows)
    const halfVec = normalize(uKeyDir.add(viewDir));
    const ndoth = max(dot(waterN, halfVec), float(0.0));
    const specTight = pow(ndoth, float(640.0)).mul(2.1).mul(skyGlintVis);
    const specBroad = pow(ndoth, float(190.0))
      .mul(0.055)
      .mul(smoothstep(float(0.28), float(0.95), wave.windPatch))
      .mul(skyGlintVis);
    const specGlint = uKeyColor
      .mul(specTight.add(specBroad))
      .mul(uSpecStrength)
      .mul(smoothstep(float(0.04), float(0.38), waterColM));

    // Subtle micro-roughness sky sheen across rippled wind patches so breeze bands read cleanly
    // even when looking away from the sun (calm pockets stay mirror-crisp, breeze bands scatter faintly)
    const breezeScatter = wave.windPatch
      .sub(0.12)
      .max(0.0)
      .mul(0.055)
      .mul(float(1.0).sub(fresnel.mul(0.55)))
      .mul(smoothstep(float(0.3), float(2.0), waterColM));
    const reflWithBreeze = mix(reflColor, uSkyFallback.rgb.mul(0.72), breezeScatter);

    // 6. Soft organic contact meniscus around near rocks, posts & wet shore (fades cleanly at distance)
    const meniscusDistFade = smoothstep(float(58.0), float(12.0), camDist);
    const contactBand = smoothstep(float(0.24), float(0.025), waterColM).mul(
      smoothstep(float(0.006), float(0.045), waterColM),
    );
    const foamNoiseA = sin(wp.x.mul(3.9).add(wp.z.mul(2.7)).add(uTime.mul(0.65)))
      .mul(cos(wp.x.mul(-2.8).add(wp.z.mul(4.6)).sub(uTime.mul(0.5))))
      .mul(0.5)
      .add(0.5);
    const lapWave = sin(waterColM.mul(26.0).sub(uTime.mul(1.55)).add(foamNoiseA.mul(3.2)))
      .mul(0.5)
      .add(0.5);
    const foamActivity = float(0.13)
      .add(uWindStrength.mul(0.14))
      .add(uRainIntensity.mul(0.11))
      .add(abs(rippleH).mul(1.4));
    const meniscus = contactBand
      .mul(smoothstep(float(0.42), float(0.88), foamNoiseA.mul(0.65).add(lapWave.mul(0.35))))
      .mul(clamp(foamActivity, float(0.11), float(0.28)))
      .mul(meniscusDistFade);

    // Crisp raindrop & robot-wake splash ring highlights where compute ripple height crests
    const rainCrest = smoothstep(float(0.042), float(0.13), abs(rippleH))
      .mul(uRainIntensity.mul(0.18).add(0.06))
      .mul(smoothstep(float(0.05), float(0.28), waterColM));

    const shoreFeather = smoothstep(float(0.0), float(0.14), waterColM);
    const reflWeight = clamp(
      fresnel.mul(0.95).mul(float(0.15).add(smoothstep(float(0.0), float(0.45), waterColM).mul(0.85))),
      float(0.02),
      float(0.96),
    );

    const surfaceColor = mix(transmitted, reflWithBreeze, reflWeight)
      .add(specGlint)
      .add(uFoamTint.rgb.mul(meniscus.add(rainCrest)));

    // Zero-seam linear HDR blend right into wet shore gravel, rocks, & timber pilings
    return mix(refractedBg, surfaceColor, shoreFeather);
  })();

  const mesh = new THREE.Mesh(waterGeom, waterMat);
  mesh.name = 'Lake2100 / HeroLakeSurface';
  mesh.position.y = WORLD_CONSTANTS.waterLevelY;
  mesh.layers.set(MAIN_LAYER);
  mesh.receiveShadow = false;
  mesh.renderOrder = 2;

  return {
    mesh,
    updateSimulationUniforms(elapsedSec, prevElapsedSec, wind) {
      uTime.value = elapsedSec;
      uPrevTime.value = prevElapsedSec;
      uWindAdvect.value.set(wind.advectX, wind.advectZ);
      uWindStrength.value = wind.strength;
      uRainIntensity.value = wind.rainIntensity;
    },
    syncRippleTexture(rippleTex) {
      rippleTexNode.value = rippleTex;
    },
    applyAtmosphere(st: AtmosphereLightingState) {
      uKeyDir.value.set(st.keyDirection.x, st.keyDirection.y, st.keyDirection.z);
      uKeyColor.value.setRGB(st.keyColor.r, st.keyColor.g, st.keyColor.b);

      const dayAmt = THREE.MathUtils.clamp((st.celestial.sunAltitudeDeg + 4) / 18, 0, 1);
      // Calibrated alpine lake volume scattering (never neon cyan, never flat black)
      uWaterDeep.value.setRGB(
        THREE.MathUtils.lerp(0.004, 0.016, dayAmt),
        THREE.MathUtils.lerp(0.01, 0.044, dayAmt),
        THREE.MathUtils.lerp(0.02, 0.058, dayAmt),
      );
      uWaterShallow.value.setRGB(
        THREE.MathUtils.lerp(0.012, 0.056, dayAmt),
        THREE.MathUtils.lerp(0.022, 0.098, dayAmt),
        THREE.MathUtils.lerp(0.032, 0.092, dayAmt),
      );
      // Ambient-matched subtle meniscus/foam tint (soft cool pearl by day, quiet blue-grey at night)
      uFoamTint.value.setRGB(
        THREE.MathUtils.lerp(0.035, 0.34, dayAmt) * (0.65 + st.hemiIntensity * 0.4),
        THREE.MathUtils.lerp(0.048, 0.38, dayAmt) * (0.65 + st.hemiIntensity * 0.4),
        THREE.MathUtils.lerp(0.065, 0.41, dayAmt) * (0.65 + st.hemiIntensity * 0.4),
      );
      uSkyFallback.value.setRGB(st.aerialColor.r, st.aerialColor.g, st.aerialColor.b);
      uSpecStrength.value = st.celestial.isNightKeyLight
        ? 0.88 * st.moonVisibility
        : THREE.MathUtils.lerp(0.65, 1.38, dayAmt) * (st.keyIntensity / 2.8);
    },
  };
}
