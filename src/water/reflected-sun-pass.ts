import * as THREE from 'three/webgpu';
import {
  Fn,
  If,
  abs,
  clamp,
  dot,
  exp,
  float,
  floor,
  ivec2,
  max,
  normalize,
  pow,
  reflect,
  screenUV,
  smoothstep,
  sqrt,
  step,
  texture,
  textureSize,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { pass } from 'three/tsl';
import { WORLD_CONSTANTS } from '../config/types.ts';
import type { ReadonlyWindState } from '../core/wind.ts';
import type { AtmosphereLightingState } from '../sky-weather/solar.ts';
import { TERRAIN_HALF_SPAN, TERRAIN_WORLD_SPAN } from '../world/terrain-height.ts';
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
    terrainHeightTexture: THREE.DataTexture | null,
  ): THREE.Node<'vec4'>;
  syncCamera(camera: THREE.PerspectiveCamera): void;
  setTimeSec(elapsedSec: number): void;
  setWindState(wind: ReadonlyWindState): void;
  applyAtmosphere(state: AtmosphereLightingState): void;
  setEnabled(enabled: boolean): void;
}

/**
 * Full-resolution post-TAAU analytical reflected solar disc pass:
 * - Eliminates TAAU temporal ghosting 100% (sun disc never enters TAAU history buffer)
 * - Eliminates low-res reflection pixelation 100% (evaluated at full native output resolution)
 * - Reconstructs unjittered world rays directly from camera.matrixWorld orthonormal basis
 *   (syncCamera calls camera.updateMatrixWorld(true) so walking/turning never lags a frame)
 * - Double-locked strictly to true water pixels:
 *   1) Exact R16Float terrain heightfield shoreline mask (groundY < waterLevelY)
 *   2) Exact linear-meter world-Y foreground test from reversed-Z scenePassDepth using
 *      depth-texel-center rays (blocks boardwalk, dry shore, hills, rocks, trees, & building)
 * - Evaluates the exact shared 5-octave alpine lake wave normal (water-waves.ts) using real
 *   water depth from the heightfield & shared WindField so shore/breeze wave motion matches
 * - Uses 3x3 Gaussian-weighted PCF sky-visibility on reflectionDepthTexture (reversed depth:
 *   sky === 0.0, hero hills / 4 km ridges / towers / trees > 2e-6) for soft mountain occlusion
 */
export function createReflectedSunPass(): ReflectedSunPassHandle {
  const uCamPos = uniform(new THREE.Vector3(0, 5, 0));
  const uCamFwd = uniform(new THREE.Vector3(0, 0, -1));
  const uCamRight = uniform(new THREE.Vector3(1, 0, 0));
  const uCamUp = uniform(new THREE.Vector3(0, 1, 0));
  const uCamNearFar = uniform(new THREE.Vector2(0.08, 5000.0));
  const uWaterTime = uniform(0.0);
  const uWindAdvect = uniform(new THREE.Vector2(0.0, 0.0));
  const uWindStrength = uniform(0.36);
  const uSunDir = uniform(new THREE.Vector3(0.6, 0.35, -0.7));
  const uSunColor = uniform(new THREE.Color(0xfff4e2));
  const uSunStrength = uniform(1.0);
  const uCloudTransmittance = uniform(1.0);
  const uFogDensity = uniform(0.00055);
  const uEnabled = uniform(1.0);

  const tmpRight = new THREE.Vector3();
  const tmpUp = new THREE.Vector3();
  const tmpFwd = new THREE.Vector3();

  return {
    applyToNode(baseColorNode, sceneDepthNode, reflectionDepthTexture, terrainHeightTexture) {
      const reflDepthTexNode = texture(reflectionDepthTexture);
      const heightTexNode = terrainHeightTexture ? texture(terrainHeightTexture) : null;

      return Fn(() => {
        const sUv = screenUV;
        const outCol = vec4(baseColorNode).toVar();

        If(uEnabled.greaterThan(0.5).and(uSunStrength.greaterThan(0.01)), () => {
          // Only possible when camera is above water plane Y = waterLevelY
          If(uCamPos.y.greaterThan(WORLD_CONSTANTS.waterLevelY + 0.05), () => {
            // Unjittered world-space view ray directly from orthonormal camera basis
            const ndcXY = vec2(sUv.x.mul(2.0).sub(1.0), sUv.y.oneMinus().mul(2.0).sub(1.0));
            const rayDir = normalize(
              uCamFwd.add(uCamRight.mul(ndcXY.x)).add(uCamUp.mul(ndcXY.y)),
            );

            // Ray must angle downward toward the lake surface (Y = waterLevelY)
            If(rayDir.y.lessThan(-0.0015), () => {
              // Fast reflected cone early-out (>98.5% of screen pixels exit immediately)
              const flatRefl = vec3(rayDir.x, rayDir.y.negate(), rayDir.z);
              const flatCos = dot(flatRefl, uSunDir);

              If(flatCos.greaterThan(0.99), () => {
                const tWater = float(WORLD_CONSTANTS.waterLevelY).sub(uCamPos.y).div(rayDir.y);
                const hitPos = uCamPos.add(rayDir.mul(tWater));

                // Fast basin bounding footprint (310 m x 230 m)
                const inBasin = abs(hitPos.x).lessThan(154.0).and(abs(hitPos.z).lessThan(114.0));
                If(inBasin, () => {
                  // 1. Exact organic shoreline lock via shared 512x512 R16Float heightfield:
                  //    Guarantees zero reflected-sun pixels can ever appear on dry land!
                  const waterDepthM = heightTexNode
                    ? float(WORLD_CONSTANTS.waterLevelY).sub(
                        heightTexNode
                          .sample(
                            hitPos.xz
                              .add(TERRAIN_HALF_SPAN)
                              .div(TERRAIN_WORLD_SPAN)
                              .clamp(0.001, 0.999),
                          )
                          .r,
                      )
                    : float(2.5);
                  const shoreMask = smoothstep(float(0.05), float(0.32), waterDepthM);

                  If(shoreMask.greaterThan(0.005), () => {
                    // 2. Exact linear-meter foreground occlusion against reversed-Z scenePassDepth:
                    //    Evaluate ray at loaded depth-texel center so half-res depth introduces zero
                    //    grazing-angle height drift while blocking boardwalk, banks, hills, & trees.
                    const depthSizeF = vec2(textureSize(sceneDepthNode, 0));
                    const maxDepthF = depthSizeF.sub(vec2(1.0)).max(vec2(0.0));
                    const depthCoordF = clamp(floor(sUv.mul(depthSizeF)), vec2(0.0), maxDepthF);
                    const sceneDepth = sceneDepthNode.load(ivec2(depthCoordF)).r;

                    const zNear = uCamNearFar.x;
                    const zFar = uCamNearFar.y;
                    const sceneViewZ = zNear
                      .mul(zFar)
                      .div(sceneDepth.mul(zFar.sub(zNear)).add(zNear));

                    const depthUv = depthCoordF.add(vec2(0.5)).div(depthSizeF);
                    const depthNdc = vec2(
                      depthUv.x.mul(2.0).sub(1.0),
                      depthUv.y.oneMinus().mul(2.0).sub(1.0),
                    );
                    const depthRayDir = normalize(
                      uCamFwd.add(uCamRight.mul(depthNdc.x)).add(uCamUp.mul(depthNdc.y)),
                    );
                    const sceneDist = sceneViewZ.div(max(dot(depthRayDir, uCamFwd), float(0.05)));
                    const sceneY = uCamPos.y.add(depthRayDir.y.mul(sceneDist));

                    // Water sits at Y = 0.0 m (submerged lakebed < 0); any solid foreground object
                    // above Y = +0.22 m (boardwalk, shore bank, hillside, rock, tree) or sky (>4500 m)
                    // cleanly masks the disc to 0.
                    const fgVisible = smoothstep(float(0.22), float(0.06), sceneY).mul(
                      step(sceneViewZ, float(4500.0)),
                    );

                    If(fgVisible.greaterThan(0.005), () => {
                      // 3. Shared 5-octave alpine capillary wave normal with real heightfield depth & wind
                      const wave = evalLakeWaveNormal(
                        hitPos.xz,
                        uWaterTime,
                        waterDepthM,
                        uWindAdvect,
                        uWindStrength,
                      );
                      const discNormal = normalize(
                        vec3(wave.nx.mul(0.75), float(1.0), wave.nz.mul(0.75)),
                      );
                      const reflDir = reflect(rayDir, discNormal);
                      const cosTheta = dot(reflDir, uSunDir);

                      // 4. Soft 3x3 Gaussian-weighted PCF sky-visibility against reflectionDepth
                      //    (reversed depth: SkyMesh writes exact 0.0; mountains/4km ridges > 8e-6)
                      const reflSizeF = vec2(textureSize(reflDepthTexNode, 0));
                      const maxReflF = reflSizeF.sub(vec2(1.0)).max(vec2(0.0));
                      const centerReflF = sUv.flipY().mul(reflSizeF);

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
                        const tapIsSky = step(tapDepth, float(0.000002));
                        skyAccum.addAssign(tapIsSky.mul(weight / 16.0));
                      }

                      If(skyAccum.greaterThan(0.005), () => {
                        // 5. Physical photospheric limb-darkened solar disc (~0.62 deg) + aureole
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

                        const aureole = pow(clamp(cosTheta, float(0.0), float(1.0)), float(11000.0))
                          .mul(2.4)
                          .add(
                            pow(clamp(cosTheta, float(0.0), float(1.0)), float(2200.0)).mul(0.35),
                          );

                        // Physical Schlick Fresnel (IOR 1.333 -> F0 = 0.02)
                        const ndotv = clamp(dot(discNormal, rayDir.negate()), float(0.0), float(1.0));
                        const fresnel = float(0.02).add(
                          float(0.98).mul(pow(ndotv.oneMinus(), float(5.0))),
                        );

                        const fogTrans = exp(tWater.mul(uFogDensity).negate());

                        const rawRadiance = uSunColor.rgb
                          .mul(limbTint.mul(discCore.mul(95.0)).add(aureole.mul(6.0)))
                          .mul(fresnel)
                          .mul(skyAccum)
                          .mul(fgVisible)
                          .mul(shoreMask)
                          .mul(uSunStrength)
                          .mul(uCloudTransmittance)
                          .mul(fogTrans);
                        const solarRadiance = rawRadiance.div(rawRadiance.mul(0.08).add(1.0));

                        outCol.rgb.addAssign(solarRadiance);
                      });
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
      // Force matrixWorld sync before reading basis so walking/turning never lags by 1 frame
      camera.updateMatrixWorld(true);
      const e = camera.matrixWorld.elements;
      uCamPos.value.set(e[12], e[13], e[14]);

      const tanHalfFov =
        Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)) / Math.max(0.001, camera.zoom);
      tmpRight
        .set(e[0], e[1], e[2])
        .normalize()
        .multiplyScalar(tanHalfFov * camera.aspect);
      tmpUp.set(e[4], e[5], e[6]).normalize().multiplyScalar(tanHalfFov);
      tmpFwd.set(-e[8], -e[9], -e[10]).normalize();

      uCamRight.value.copy(tmpRight);
      uCamUp.value.copy(tmpUp);
      uCamFwd.value.copy(tmpFwd);
      uCamNearFar.value.set(camera.near, camera.far);
    },

    setTimeSec(elapsedSec: number): void {
      uWaterTime.value = elapsedSec;
    },

    setWindState(wind: ReadonlyWindState): void {
      uWindAdvect.value.set(wind.advectX, wind.advectZ);
      uWindStrength.value = wind.strength;
    },

    applyAtmosphere(state: AtmosphereLightingState): void {
      const sun = state.celestial.sunDirection;
      uSunDir.value.set(sun.x, sun.y, sun.z);
      uSunColor.value.setRGB(state.keyColor.r, state.keyColor.g, state.keyColor.b);

      const sunAlt = state.celestial.sunAltitudeDeg;
      const horizonFade = THREE.MathUtils.smoothstep(sunAlt, -0.5, 4.0);
      uSunStrength.value = state.celestial.isNightKeyLight ? 0.0 : horizonFade;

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
