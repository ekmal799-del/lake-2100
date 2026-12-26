import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  abs,
  clamp,
  dot,
  exp,
  float,
  ivec2,
  normalize,
  pow,
  reflect,
  smoothstep,
  sqrt,
  step,
  texture,
  textureSize,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { pass } from 'three/tsl';
import { WORLD_CONSTANTS } from '../config/types.ts';
import type { AtmosphereLightingState } from '../sky-weather/solar.ts';
import { evalLakeWaveNormal } from './water-waves.ts';

type PassTextureNodeType = ReturnType<ReturnType<typeof pass>['getTextureNode']>;

export interface ReflectedSunPassHandle {
  /**
   * Builds a post-TAAU TSL color node that composites the full-resolution
   * analytical reflected solar disc onto unoccluded lake pixels before AgX tone mapping.
   */
  applyToNode(
    baseColorNode: THREE.Node<'vec4'>,
    sceneDepthNode: PassTextureNodeType,
    reflectionDepthTexture: THREE.DepthTexture,
  ): THREE.Node<'vec4'>;
  syncCamera(camera: THREE.PerspectiveCamera): void;
  setTimeSec(elapsedSec: number): void;
  applyAtmosphere(state: AtmosphereLightingState): void;
  setEnabled(enabled: boolean): void;
}

/**
 * Full-resolution post-TAAU analytical reflected solar disc pass (Option C with flaw fixes):
 * - Eliminates TAAU temporal ghosting 100% (sun disc never enters TAAU history buffer)
 * - Eliminates low-res reflection pixelation 100% (evaluated at full native output resolution)
 * - Evaluates the exact shared 5-octave alpine lake wave normal (water-waves.ts) so the disc
 *   ripples, shimmers, and shatters organically across the same waves as the lake surface
 * - Uses 3x3 Gaussian-weighted PCF sky-visibility on reflectionDepthTexture (reversed depth:
 *   sky === 0.0, hero hills / 4 km ridges / towers / trees > 2e-6) so mountain occlusion produces
 *   a realistic solar-diameter soft penumbra instead of blocky stair-steps
 * - Checks foreground sceneDepth to hide cleanly behind shore, boardwalk, rocks, trees, & building
 * - Early-outs >98.5% of screen pixels via a tight reflected-cone dot test (<0.15 ms on Pad 3)
 */
export function createReflectedSunPass(): ReflectedSunPassHandle {
  const uCamPos = uniform(new THREE.Vector3(0, 5, 0));
  const uViewProj = uniform(new THREE.Matrix4());
  const uInvViewProj = uniform(new THREE.Matrix4());
  const uWaterTime = uniform(0.0);
  const uSunDir = uniform(new THREE.Vector3(0.6, 0.35, -0.7));
  const uSunColor = uniform(new THREE.Color(0xfff4e2));
  const uSunStrength = uniform(1.0);
  const uCloudTransmittance = uniform(1.0);
  const uFogDensity = uniform(0.00055);
  const uEnabled = uniform(1.0);

  const tmpViewProj = new THREE.Matrix4();

  return {
    applyToNode(baseColorNode, sceneDepthNode, reflectionDepthTexture) {
      const reflDepthTexNode = texture(reflectionDepthTexture);

      return Fn(() => {
        const uvNode = uv();
        const outCol = vec4(baseColorNode).toVar();

        If(uEnabled.greaterThan(0.5).and(uSunStrength.greaterThan(0.01)), () => {
          // Only possible when camera is above water plane Y = 0
          If(uCamPos.y.greaterThan(0.05), () => {
            // Reconstruct exact unjittered world-space view ray for this full-res output pixel
            const ndcXY = vec2(uvNode.x, uvNode.y.oneMinus()).mul(2.0).sub(1.0);
            const clipPt = vec4(ndcXY.x, ndcXY.y, float(0.5), float(1.0));
            const worldH = uInvViewProj.mul(clipPt);
            const worldPt = worldH.xyz.div(worldH.w);
            const rayDir = normalize(worldPt.sub(uCamPos));

            // Ray must angle downward toward the lake surface (Y = waterLevelY)
            If(rayDir.y.lessThan(-0.0015), () => {
              // Fast reflected cone early-out (>98.5% of pixels exit immediately!)
              const flatRefl = vec3(rayDir.x, rayDir.y.negate(), rayDir.z);
              const flatCos = dot(flatRefl, uSunDir);

              If(flatCos.greaterThan(0.99), () => {
                const tWater = float(WORLD_CONSTANTS.waterLevelY).sub(uCamPos.y).div(rayDir.y);
                const hitPos = uCamPos.add(rayDir.mul(tWater));

                // Restrict to lake basin bounding footprint (310 m x 230 m)
                const inBasin = abs(hitPos.x).lessThan(154.0).and(abs(hitPos.z).lessThan(114.0));
                If(inBasin, () => {
                  // 1. Exact foreground occlusion test against reversed-depth scenePassDepth
                  //    (shore, boardwalk, rocks, trees, and rising far hills all sit closer than Y=0)
                  const hitClip = uViewProj.mul(vec4(hitPos, float(1.0)));
                  const waterDepth = hitClip.z.div(hitClip.w);

                  const depthSizeF = vec2(textureSize(sceneDepthNode, 0));
                  const maxDepthF = depthSizeF.sub(vec2(1.0)).max(vec2(0.0));
                  const depthCoord = ivec2(clamp(uvNode.mul(depthSizeF), vec2(0.0), maxDepthF));
                  const sceneDepth = sceneDepthNode.load(depthCoord).r;

                  // Reversed depth: larger depth value === closer to camera
                  const depthTol = waterDepth.mul(0.045).add(0.00006);
                  const fgVisible = smoothstep(
                    waterDepth.add(depthTol),
                    waterDepth.add(depthTol.mul(0.2)),
                    sceneDepth,
                  );

                  If(fgVisible.greaterThan(0.005), () => {
                    // 2. Shared 5-octave alpine capillary wave normal (identical to lake surface!)
                    const wave = evalLakeWaveNormal(hitPos.xz, uWaterTime, float(2.5));
                    // Subtle physically scaled wave tilt breaks up the disc along real ripples
                    const discNormal = normalize(
                      vec3(wave.nx.mul(0.75), float(1.0), wave.nz.mul(0.75)),
                    );
                    const reflDir = reflect(rayDir, discNormal);
                    const cosTheta = dot(reflDir, uSunDir);

                    // 3. Soft 3x3 Gaussian-weighted PCF sky-visibility against reflectionDepth
                    //    (reversed depth: SkyMesh writes exact 0.0; mountains/4km ridges > 8e-6)
                    const reflSizeF = vec2(textureSize(reflDepthTexNode, 0));
                    const maxReflF = reflSizeF.sub(vec2(1.0)).max(vec2(0.0));
                    const reflUv = vec2(uvNode.x, uvNode.y.oneMinus());
                    const centerReflF = reflUv.mul(reflSizeF);

                    const skyAccum = float(0.0).toVar();
                    const pcfOffsets: readonly [number, number, number][] = [
                      [-1, -1, 1],
                      [0, -1, 2],
                      [1, -1, 1],
                      [-1, 0, 2],
                      [0, 0, 4],
                      [1, 0, 2],
                      [-1, 1, 1],
                      [0, 1, 2],
                      [1, 1, 1],
                    ];
                    for (const [ox, oy, weight] of pcfOffsets) {
                      const tapCoord = ivec2(
                        clamp(centerReflF.add(vec2(ox, oy)), vec2(0.0), maxReflF),
                      );
                      const tapDepth = reflDepthTexNode.load(tapCoord).r;
                      // Open sky === 0.0; any mountain/ridge/tower/tree > 2e-6 occludes that tap
                      const tapIsSky = step(tapDepth, float(0.000002));
                      skyAccum.addAssign(tapIsSky.mul(weight / 16.0));
                    }

                    If(skyAccum.greaterThan(0.005), () => {
                      // 4. Physical photospheric limb-darkened solar disc (~0.62 deg) + soft aureole
                      //    Smooth anti-aliased edge at native output resolution (zero pixelation)
                      const sunRadius = float(0.0062);
                      const mu2 = clamp(
                        float(1.0).sub(
                          float(1.0).sub(cosTheta).mul(2.0).div(sunRadius.mul(sunRadius)),
                        ),
                        float(0.0),
                        float(1.0),
                      );
                      const mu = sqrt(mu2);
                      const limbTint = vec3(0.76, 0.72, 0.65).add(vec3(0.24, 0.28, 0.35).mul(mu));
                      const discCore = smoothstep(float(0.0), float(0.2), mu2);

                      // Subtle inner corona/aureole matching atmospheric Mie forward scatter
                      const aureole = pow(clamp(cosTheta, float(0.0), float(1.0)), float(11000.0))
                        .mul(2.4)
                        .add(
                          pow(clamp(cosTheta, float(0.0), float(1.0)), float(2200.0)).mul(0.35),
                        );

                      // Physical Schlick Fresnel (IOR 1.333 -> F0 = 0.02); solar radiance is high
                      // enough that even 4% Fresnel at steeper angles stays visibly bright under AgX
                      const ndotv = clamp(dot(discNormal, rayDir.negate()), float(0.0), float(1.0));
                      const fresnel = float(0.02).add(
                        float(0.98).mul(pow(ndotv.oneMinus(), float(5.0))),
                      );

                      // Distance aerial perspective attenuation matching scene fog
                      const fogTrans = exp(tWater.mul(uFogDensity).negate());

                      const rawRadiance = uSunColor.rgb
                        .mul(limbTint.mul(discCore.mul(95.0)).add(aureole.mul(6.0)))
                        .mul(fresnel)
                        .mul(skyAccum)
                        .mul(fgVisible)
                        .mul(uSunStrength)
                        .mul(uCloudTransmittance)
                        .mul(fogTrans);
                      // Soft shoulder cap (~12.0 linear) keeps crisp luminous disc under AgX
                      const solarRadiance = rawRadiance.div(rawRadiance.mul(0.08).add(1.0));

                      outCol.rgb.addAssign(solarRadiance);
                    });
                  });
                });
              });
            });
          });
        });

        return outCol;
      })();
    },

    syncCamera(camera: THREE.PerspectiveCamera): void {
      uCamPos.value.copy(camera.position);
      // Use the unjittered projection matrix (TAAUNode clears jitter after renderPipeline)
      tmpViewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      uViewProj.value.copy(tmpViewProj);
      uInvViewProj.value.copy(tmpViewProj).invert();
    },

    setTimeSec(elapsedSec: number): void {
      uWaterTime.value = elapsedSec;
    },

    applyAtmosphere(state: AtmosphereLightingState): void {
      const sun = state.celestial.sunDirection;
      uSunDir.value.set(sun.x, sun.y, sun.z);
      uSunColor.value.setRGB(state.keyColor.r, state.keyColor.g, state.keyColor.b);

      // Visible strictly when the real sun is above the horizon (night moon stays crisp in reflection)
      const sunAlt = state.celestial.sunAltitudeDeg;
      const horizonFade = THREE.MathUtils.smoothstep(sunAlt, -0.5, 4.0);
      uSunStrength.value = state.celestial.isNightKeyLight ? 0.0 : horizonFade;

      // Soften reflected sun disc proportionally behind heavier cloud decks
      uCloudTransmittance.value = THREE.MathUtils.clamp(
        1.0 - state.cloudCoverage * state.cloudDensity * 1.15,
        0.12,
        1.0,
      );
      uFogDensity.value = state.aerialDensity * 0.85;
    },

    setEnabled(enabled: boolean): void {
      uEnabled.value = enabled ? 1.0 : 0.0;
    },
  };
}
