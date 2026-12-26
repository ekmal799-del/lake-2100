import * as THREE from 'three/webgpu';
import {
  abs,
  cameraPosition,
  clamp,
  cos,
  float,
  int,
  length,
  max,
  mix,
  normalize,
  positionWorld,
  pow,
  sin,
  smoothstep,
  texture,
  transformNormalToView,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import groundAlbedoUrl from '../assets/terrain/ground-albedo-array.ktx2?url';
import groundNormalUrl from '../assets/terrain/ground-normal-array.ktx2?url';
import groundOrmUrl from '../assets/terrain/ground-orm-array.ktx2?url';
import terrainMacroNormalUrl from '../assets/terrain/terrain-macro-normal.ktx2?url';
import terrainSplatUrl from '../assets/terrain/terrain-splat.ktx2?url';
import {
  buildHeightfieldShadowNode,
  type HeightfieldShadowConfig,
} from '../render/heightfield-shadow.ts';
import { CANOPY_LIGHT } from '../vegetation/canopy-light.ts';
import { uTemporalLodBias } from '../render/texture-lod.ts';
import { evalUnderwaterCaustics } from '../water/water-waves.ts';
import { GroundNodeMaterial } from './ground-node-material.ts';
import { TERRAIN_HALF_SPAN, TERRAIN_WORLD_SPAN } from './terrain-height.ts';

export interface TerrainGroundTextureArrays {
  readonly albedo: THREE.Texture;
  readonly normal: THREE.Texture;
  readonly orm: THREE.Texture;
}

/** Eroded relief of the hero valley, reused by the far ridges for real gully & crag detail. */
export interface TerrainReliefTextures {
  readonly macroNormal: THREE.Texture;
  readonly splat: THREE.Texture;
}

export interface TerrainMaterialBundle {
  readonly material: THREE.MeshStandardNodeMaterial;
  readonly relief: TerrainReliefTextures;
  readonly textures: readonly THREE.Texture[];
  readonly groundArrays: TerrainGroundTextureArrays;
  setInReflectionPass(active: boolean): void;
  setWaterOptics(
    timeSec: number,
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    causticsStrength: number,
    rainWetness: number,
  ): void;
  dispose(): void;
}

/**
 * Loads all 5 KTX2 terrain assets (transcoded on device to hardware ASTC) and constructs
 * the unified zero-tiling 5-material alpine ground shader in TSL:
 *   Layer 0: Forest Floor (pine needles & woodland humus)
 *   Layer 1: Alpine Moss (damp shaded slopes & moisture pockets)
 *   Layer 2: Gravel (alluvial fans, lakeside loop trail, stream bed & beach)
 *   Layer 3: Wet Mud (shoreline transition & drainage hollows)
 *   Layer 4: Alpine Granite Rock (steep slopes & rocky headland, triplanar projected)
 *
 * Uses 5 KTX2 texture bindings (+ 1 R16Float height texture = 6 total, safely below WebGPU's
 * 16-sampled-texture stage limit alongside CSM shadows & PMREM IBL).
 * Contains ZERO fragment Discard() instructions.
 */
export async function createTerrainMaterial(
  renderer: THREE.WebGPURenderer,
  baseUrl: string,
  heightShadowConfig: HeightfieldShadowConfig | null = null,
  canopyTexture: THREE.Texture | null = null,
): Promise<TerrainMaterialBundle> {
  const loader = new KTX2Loader();
  loader.setTranscoderPath(`${baseUrl}libs/basis/`);
  loader.detectSupport(renderer);

  const [albedoArr, normalArr, ormArr, splatTex, macroNormalTex] = await Promise.all([
    loader.loadAsync(groundAlbedoUrl),
    loader.loadAsync(groundNormalUrl),
    loader.loadAsync(groundOrmUrl),
    loader.loadAsync(terrainSplatUrl),
    loader.loadAsync(terrainMacroNormalUrl),
  ]);
  loader.dispose();

  albedoArr.colorSpace = THREE.SRGBColorSpace;
  normalArr.colorSpace = THREE.NoColorSpace;
  ormArr.colorSpace = THREE.NoColorSpace;
  splatTex.colorSpace = THREE.NoColorSpace;
  macroNormalTex.colorSpace = THREE.NoColorSpace;

  for (const arr of [albedoArr, normalArr, ormArr]) {
    arr.wrapS = THREE.RepeatWrapping;
    arr.wrapT = THREE.RepeatWrapping;
    arr.anisotropy = 4;
    arr.needsUpdate = true;
  }
  for (const wtex of [splatTex, macroNormalTex]) {
    wtex.wrapS = THREE.ClampToEdgeWrapping;
    wtex.wrapT = THREE.ClampToEdgeWrapping;
    wtex.needsUpdate = true;
  }

  const material = new GroundNodeMaterial({
    roughness: 1.0,
    metalness: 0.0,
  });
  material.name = 'Lake2100 / ErodedAlpineTerrain';

  type Vec2Node = typeof positionWorld.xz;

  const uInReflectionPass = uniform(0.0);
  // The reflection is not temporally upscaled, so it keeps unbiased mips
  const lodBias = uTemporalLodBias.mul(float(1.0).sub(uInReflectionPass));

  // Smooth world-space multi-frequency organic variation (breaks up distant repetition)
  const macroNoise2 = (p: Vec2Node) => {
    const a = sin(p.x.mul(0.031).add(cos(p.y.mul(0.027)))).mul(0.5);
    const b = cos(p.x.mul(0.073).sub(p.y.mul(0.061)).add(1.4)).mul(0.32);
    const c = sin(p.x.mul(0.145).add(p.y.mul(0.129)).sub(0.8)).mul(0.18);
    return a.add(b).add(c).mul(0.5).add(0.5);
  };

  // Dual-scale golden-angle rotated sampler eliminates visible tiling at ALL camera distances
  const rotUv = (uvIn: Vec2Node, scale: number, offX: number, offY: number) =>
    vec2(
      uvIn.x.mul(0.7986).sub(uvIn.y.mul(0.6018)),
      uvIn.x.mul(0.6018).add(uvIn.y.mul(0.7986)),
    )
      .mul(scale)
      .add(vec2(offX, offY));

  const worldUv = positionWorld.xz
    .add(TERRAIN_HALF_SPAN)
    .div(TERRAIN_WORLD_SPAN)
    .clamp(0.001, 0.999);
  const splat = texture(splatTex, worldUv).bias(lodBias);
  const macroN = normalize(texture(macroNormalTex, worldUv).bias(lodBias).rgb.mul(2.0).sub(1.0));
  const camDist = length(positionWorld.sub(cameraPosition));
  // The fine tile still resolves far beyond 100 m; keep a share of it so distant slopes stay textured
  const distBlend = smoothstep(float(14.0), float(210.0), camDist).mul(0.82);

  const sampleDualAlbedo = (layer: number, baseScale: number) => {
    const p = positionWorld.xz;
    const dLayer = int(layer);
    const cNear = texture(albedoArr, p.mul(baseScale)).bias(lodBias).depth(dLayer).rgb;
    const cFar = texture(
      albedoArr,
      rotUv(p, baseScale * 0.29, 0.37 * (layer + 1), 0.71 * (layer + 1)),
    )
      .bias(lodBias)
      .depth(dLayer)
      .rgb;
    return mix(cNear, cFar, distBlend);
  };

  const sampleDualOrm = (layer: number, baseScale: number) => {
    const p = positionWorld.xz;
    const dLayer = int(layer);
    const oNear = texture(ormArr, p.mul(baseScale)).depth(dLayer).rgb;
    const oFar = texture(
      ormArr,
      rotUv(p, baseScale * 0.29, 0.37 * (layer + 1), 0.71 * (layer + 1)),
    )
      .depth(dLayer)
      .rgb;
    return mix(oNear, oFar, distBlend);
  };

  const sampleDualNormalXY = (layer: number, baseScale: number) => {
    const p = positionWorld.xz;
    const dLayer = int(layer);
    const nNear = texture(normalArr, p.mul(baseScale)).bias(lodBias).depth(dLayer).xy.mul(2.0).sub(1.0);
    const nFar = texture(
      normalArr,
      rotUv(p, baseScale * 0.29, 0.37 * (layer + 1), 0.71 * (layer + 1)),
    )
      .bias(lodBias)
      .depth(dLayer)
      .xy.mul(2.0)
      .sub(1.0);
    return mix(nNear, nFar, distBlend);
  };

  // Metres per tile follow the size of the needles, moss and pebbles in the scans
  const SCALE = [0.42, 0.3, 0.34, 0.3] as const;

  // Triplanar weights for steep alpine rock cliffs (layer 4) so vertical faces NEVER stretch
  const triW = pow(abs(macroN), vec3(4.0));
  const triNorm = triW.div(max(triW.x.add(triW.y).add(triW.z), float(0.0001)));
  const rockScale = float(0.11);
  const rockLayer = int(4);

  const o0 = sampleDualOrm(0, SCALE[0]);
  const o1 = sampleDualOrm(1, SCALE[1]);
  const o2 = sampleDualOrm(2, SCALE[2]);
  const o3 = sampleDualOrm(3, SCALE[3]);
  const o4 = texture(ormArr, positionWorld.zy.mul(rockScale))
    .depth(rockLayer)
    .rgb.mul(triNorm.x)
    .add(texture(ormArr, positionWorld.xz.mul(rockScale)).depth(rockLayer).rgb.mul(triNorm.y))
    .add(texture(ormArr, positionWorld.xy.mul(rockScale)).depth(rockLayer).rgb.mul(triNorm.z));

  // Shared geological weight evaluation (hoisted once across albedo, roughness, and normal)
  const moisture = splat.r;
  const sediment = splat.g;
  const pathMask = splat.b;
  const y = positionWorld.y;
  const slope = clamp(float(1.0).sub(macroN.y), 0.0, 1.0);
  // R: crowns overhead, G: undergrowth on the ground
  const cover = canopyTexture ? texture(canopyTexture, worldUv).rg : vec2(0.0);
  const canopy = cover.r;
  // Broad organic patches (heath, meadow, bare turf) from the scanned height channel at 47 m and
  // 165 m periods; the analytic waves alone read as a regular pattern on open hillsides
  const patchTex = texture(ormArr, rotUv(positionWorld.xz, 1 / 47, 0.13, 0.57))
    .depth(rockLayer)
    .b.add(texture(ormArr, rotUv(positionWorld.zx, 1 / 165, 0.71, 0.29)).depth(rockLayer).b)
    .mul(0.5)
    .sub(0.12);
  const organicPatch = smoothstep(0.3, 0.7, patchTex);
  const patchNoise = mix(macroNoise2(positionWorld.xz), organicPatch, 0.55);
  const patchFine = macroNoise2(positionWorld.xz.mul(2.3).add(vec2(130.0, -70.0)));
  const strataBand = sin(
    y.mul(0.24).add(sin(positionWorld.x.mul(0.025).sub(positionWorld.z.mul(0.019))).mul(2.1)),
  )
    .mul(0.5)
    .add(0.5);

  // 4: Alpine granite bedrock on genuinely steep cliffs (>30 deg) & rugged crag outcrops,
  // modulated by macro noise so gullies transition organically instead of uniform grey stripes
  const cliffOnset = smoothstep(0.19, 0.44, slope.add(patchNoise.sub(0.5).mul(0.08)));
  const rockScore = cliffOnset
    .mul(1.22)
    .add(smoothstep(30.0, 60.0, y).mul(0.22))
    .add(o4.b.mul(0.24));

  // 3: Wet mud in damp shore hollows and deeper silt below -2.6 m (shallow shelf stays washed alpine gravel!)
  const deepSilt = smoothstep(-1.4, -3.4, y).mul(0.92);
  const shoreMud = smoothstep(1.05, 0.12, y)
    .mul(smoothstep(-1.2, -0.05, y))
    .mul(float(0.35).add(patchFine.mul(0.35)))
    .mul(float(1.0).sub(smoothstep(0.14, 0.28, slope)));
  const hollowMud = smoothstep(0.72, 0.96, moisture)
    .mul(0.45)
    .mul(float(1.0).sub(smoothstep(0.15, 0.3, slope)));
  const mudScore = max(max(shoreMud, hollowMud), deepSilt).add(o3.b.mul(0.16));

  // 2: Washed alpine pebbles & gravel along loop path, alluvial stream fans, beach, and 0..-2.8 m clear lakebed shelf
  const bayPatch = smoothstep(0.32, 0.78, patchNoise);
  const beachBand = smoothstep(1.6, 0.3, abs(y.sub(0.45)))
    .mul(0.48)
    .mul(bayPatch.add(sediment.mul(0.6)).clamp(0.0, 1.0));
  const shallowPebbleShelf = smoothstep(-3.2, -0.35, y)
    .mul(smoothstep(0.45, -0.08, y))
    .mul(1.18);
  const gravelScore = pathMask
    .mul(1.38)
    .add(sediment.mul(0.68))
    .add(beachBand)
    .add(shallowPebbleShelf)
    .add(o2.b.mul(0.22));

  // Where the plant map keeps the ground bare, a cushion of moss alone looks like spilled paint
  const trodden = smoothstep(0.35, 0.02, cover.g).mul(smoothstep(245, 225, positionWorld.xz.length()));
  // 1: Rich boreal moss on moist shaded hills and north-facing slopes (reaches near damp shore)
  const northBias = clamp(macroN.z.negate().mul(0.5).add(0.5), 0.0, 1.0);
  const mossScore = smoothstep(
    0.22,
    0.78,
    moisture.mul(0.65).add(northBias.mul(0.35)).add(patchNoise.mul(0.4)),
  )
    .mul(smoothstep(0.18, 1.4, y))
    .mul(float(1.0).sub(smoothstep(0.26, 0.48, slope)))
    .mul(float(0.95).sub(canopy.mul(0.3)))
    .mul(float(1.0).sub(trodden.mul(0.6)))
    .add(o1.b.sub(0.5).mul(0.45).add(0.11));

  // 0: Pine-needle forest floor across rolling woodland slopes & benches
  const forestScore = float(0.54)
    .add(patchFine.mul(0.24))
    .add(canopy.mul(0.34))
    .mul(smoothstep(0.15, 1.6, y))
    .mul(float(1.0).sub(smoothstep(0.24, 0.46, slope)))
    .add(o0.b.sub(0.5).mul(0.4).add(0.08));

  const maxScore = max(max(max(forestScore, mossScore), max(gravelScore, mudScore)), rockScore);
  const sharpness = float(0.17);
  const rw0 = max(forestScore.sub(maxScore.sub(sharpness)), float(0.0));
  const rw1 = max(mossScore.sub(maxScore.sub(sharpness)), float(0.0));
  const rw2 = max(gravelScore.sub(maxScore.sub(sharpness)), float(0.0));
  const rw3 = max(mudScore.sub(maxScore.sub(sharpness)), float(0.0));
  const rw4 = max(rockScore.sub(maxScore.sub(sharpness)), float(0.0));
  const wSum = max(rw0.add(rw1).add(rw2).add(rw3).add(rw4), float(0.0001));

  const w0 = rw0.div(wSum);
  const w1 = rw1.div(wSum);
  const w2 = rw2.div(wSum);
  const w3 = rw3.div(wSum);
  const w4 = rw4.div(wSum);

  // Calibrated physically realistic linear albedos (deep boreal earth, mossy turf, clean washed alpine pebbles, dark gneiss)
  // The litter scan is needles and leaves under trees; in the open the same relief reads as grass thatch
  const c0 = sampleDualAlbedo(0, SCALE[0]).mul(mix(vec3(1.3, 1.62, 0.95), vec3(0.86, 0.84, 0.74), smoothstep(0.12, 0.6, canopy)));
  const c1 = sampleDualAlbedo(1, SCALE[1]).mul(vec3(0.98, 1.08, 0.78));
  const c2 = sampleDualAlbedo(2, SCALE[2]).mul(vec3(0.76, 0.75, 0.7));
  const c3 = sampleDualAlbedo(3, SCALE[3]).mul(vec3(0.56, 0.56, 0.52));
  const rockTri = texture(albedoArr, positionWorld.zy.mul(rockScale))
    .bias(lodBias)
    .depth(rockLayer)
    .rgb.mul(triNorm.x)
    .add(
      texture(albedoArr, positionWorld.xz.mul(rockScale))
        .bias(lodBias)
        .depth(rockLayer)
        .rgb.mul(triNorm.y),
    )
    .add(
      texture(albedoArr, positionWorld.xy.mul(rockScale))
        .bias(lodBias)
        .depth(rockLayer)
        .rgb.mul(triNorm.z),
    );
  const rockFar = texture(albedoArr, rotUv(positionWorld.xz, 0.038, 0.41, 0.19)).depth(rockLayer).rgb;
  const rockStrataTint = mix(vec3(0.62, 0.62, 0.62), vec3(1.0, 0.98, 0.93), strataBand);
  // The planar far tile only helps on flat rock; on cliff faces it would smear downhill
  const c4 = mix(rockTri, rockFar, triNorm.y.mul(0.32)).mul(rockStrataTint);

  const baseAlbedo = c0.mul(w0).add(c1.mul(w1)).add(c2.mul(w2)).add(c3.mul(w3)).add(c4.mul(w4));
  const macroTint = mix(vec3(0.82, 0.88, 0.84), vec3(1.08, 1.05, 0.97), patchNoise);
  // Sun-cured ochre turf and rust-brown heath against fresh green, on vegetated ground only
  const heathTint = mix(vec3(0.84, 1.04, 0.74), vec3(1.3, 1.02, 0.7), organicPatch);
  const vegetationTint = mix(vec3(1.0), heathTint, w0.add(w1).mul(smoothstep(2.0, 9.0, y)).mul(0.75));
  const microAo = o0.r.mul(w0).add(o1.r.mul(w1)).add(o2.r.mul(w2)).add(o3.r.mul(w3)).add(o4.r.mul(w4));
  // Occlusion only dims ambient light in reality; low floors here would sink sunlit slopes into the haze
  const cavityAo = mix(float(0.4), float(1.0), splat.a);
  // Crowns overhead take away most of the sky; near the eye the sun patches come from the shadow maps,
  // beyond their range the same map stands in for the missing tree shadows
  const canopyShade = float(1.0).sub(canopy.mul(mix(float(0.5), float(0.72), smoothstep(140.0, 300.0, camDist))));
  // Plants cast no shadow maps of their own: the soil between them is darkened where they stand dense
  const plantShade = float(1.0).sub(cover.g.mul(0.32));
  const totalAo = mix(float(0.6), float(1.0), microAo).mul(cavityAo).mul(canopyShade).mul(plantShade);
  // What reaches the forest floor has passed through leaves: warmer and greener than open skylight
  const canopyFilter = mix(vec3(1.0), CANOPY_LIGHT, canopy);

  // During PlanarReflectionPass (shadowMap.enabled = false), apply fast 5-step heightfield
  // mountain shadows to reflected slopes so the lake reflects sunlit vs shaded valleys accurately.
  const reflShadowFactor = heightShadowConfig
    ? mix(
        float(1.0),
        mix(float(0.44), float(1.0), buildHeightfieldShadowNode(heightShadowConfig, true)),
        uInReflectionPass,
      )
    : float(1.0);

  const uWaterTime = uniform(0.0);
  const uSunDir = uniform(new THREE.Vector3(0.6, 0.35, -0.7));
  const uSunColor = uniform(new THREE.Color(0xfff4e2));
  const uCausticsStrength = uniform(0.0);
  const uRainWetness = uniform(0.0);

  // Organic wave-lap darkened wet band strictly around emergent shoreline (Y = -0.05..+0.60 m).
  // Submerged shallow pebbles (Y < -0.05 m) keep natural sunlit wet mineral albedo (~0.76) and
  // matte roughness (no air-water specular reflection underwater!) so clear 2.5 m refraction reads crisply.
  const lapRipple = sin(positionWorld.x.mul(0.55).add(positionWorld.z.mul(0.41)).add(uWaterTime.mul(0.85)))
    .mul(0.055)
    .add(cos(positionWorld.x.mul(0.23).sub(positionWorld.z.mul(0.31))).mul(0.065));
  const emergentMask = smoothstep(float(-0.08), float(0.06), y);
  const submergedMask = float(1.0).sub(emergentMask);
  const shoreWet = smoothstep(float(0.62).add(lapRipple), float(0.02), y).mul(emergentMask);
  const totalWet = max(shoreWet, uRainWetness.mul(0.65).mul(emergentMask));
  const wetDarken = mix(float(1.0), float(0.44), totalWet);
  const submergeAlbedoFactor = mix(float(1.0), float(0.78), submergedMask);

  const litAlbedo = baseAlbedo
    .mul(macroTint)
    .mul(vegetationTint)
    .mul(canopyFilter)
    .mul(totalAo)
    .mul(wetDarken)
    .mul(submergeAlbedoFactor)
    .mul(reflShadowFactor);
  // Subtle natural mineral warmth in the 0..-2.4 m shallow pebble shelf, cooling in deeper silt
  const deepBedFade = smoothstep(float(-1.4), float(-4.0), y);
  const bedAlbedo = mix(
    litAlbedo,
    litAlbedo.mul(vec3(0.62, 0.76, 0.78)),
    deepBedFade.mul(0.45),
  );
  material.colorNode = bedAlbedo;

  // Sunlit shallow lakebed caustics: physically modulated by bed albedo (focused sunlight, never
  // additive white paint) and smoothly faded by 32 m so distant/drone views never alias into speckles
  const causticWeb = evalUnderwaterCaustics(positionWorld, uWaterTime, uSunDir);
  const causticDistFade = smoothstep(float(32.0), float(7.0), camDist);
  const bedShadow = heightShadowConfig ? buildHeightfieldShadowNode(heightShadowConfig, true) : float(1.0);
  const causticGlow = uSunColor.rgb
    .mul(causticWeb)
    .mul(bedShadow)
    .mul(uCausticsStrength)
    .mul(causticDistFade)
    .mul(float(1.0).sub(uInReflectionPass))
    .mul(bedAlbedo.add(vec3(0.06)))
    .mul(0.52);
  material.emissiveNode = causticGlow;

  // Roughness: glossy damp air-water film (~0.24) ONLY on emergent wet shore & rain-wetted dry land;
  // submerged bed (y < 0) stays physically matte (~0.84) with zero underwater sky-mirror reflection!
  const baseRough = o0.g
    .mul(w0)
    .add(o1.g.mul(w1))
    .add(o2.g.mul(w2))
    .add(o3.g.mul(w3))
    .add(o4.g.mul(w4))
    .clamp(0.48, 0.97);
  const shoreFilm = smoothstep(float(0.64).add(lapRipple), float(0.04), y).mul(emergentMask);
  const glossyWet = max(shoreFilm.mul(0.88), uRainWetness.mul(0.55).mul(emergentMask));
  const emergentRough = mix(baseRough, float(0.24), glossyWet);
  material.roughnessNode = mix(emergentRough, float(0.86), submergedMask);
  // Fibrous ground barely reflects, bare stone more, a film of water fully; shade hides part of the sky
  const dryReflectance = w0.add(w1).mul(0.12).add(w2.add(w3).add(w4).mul(0.6));
  material.reflectanceNode = mix(dryReflectance, float(1.0), glossyWet).mul(totalAo);

  // Perturbed world normal (crisp 1024x1024 eroded macro normal + stronger rocky micro relief)
  const detailFade = float(1.0).sub(smoothstep(float(85.0), float(330.0), camDist));
  const rockDetailBoost = float(1.0).add(w4.mul(0.45));
  const detailXY = sampleDualNormalXY(0, SCALE[0])
    .mul(w0)
    .add(sampleDualNormalXY(1, SCALE[1]).mul(w1))
    .add(sampleDualNormalXY(2, SCALE[2]).mul(w2))
    .add(sampleDualNormalXY(3, SCALE[3]).mul(w3))
    .mul(detailFade.mul(0.95));
  // Rock relief is projected per axis like its albedo, so vertical faces keep crisp joints
  const rockNormalXY = (uvIn: Vec2Node) =>
    texture(normalArr, uvIn.mul(rockScale)).bias(lodBias).depth(rockLayer).xy.mul(2.0).sub(1.0);
  const nZY = rockNormalXY(positionWorld.zy).mul(triNorm.x);
  const nXZ = rockNormalXY(positionWorld.xz).mul(triNorm.y);
  const nXY = rockNormalXY(positionWorld.xy).mul(triNorm.z);
  const rockRelief = vec3(nXZ.x.add(nXY.x), nZY.y.add(nXY.y), nZY.x.add(nXZ.y)).mul(
    w4.mul(rockDetailBoost).mul(detailFade.mul(0.75).add(0.25)),
  );
  const perturbedWorldN = normalize(
    macroN.add(vec3(detailXY.x, 0.0, detailXY.y)).add(rockRelief),
  );
  material.normalNode = normalize(transformNormalToView(perturbedWorldN));

  const textures = [albedoArr, normalArr, ormArr, splatTex, macroNormalTex] as const;

  return {
    material,
    textures,
    relief: { macroNormal: macroNormalTex, splat: splatTex },
    groundArrays: { albedo: albedoArr, normal: normalArr, orm: ormArr },
    setInReflectionPass(active: boolean) {
      uInReflectionPass.value = active ? 1.0 : 0.0;
    },
    setWaterOptics(timeSec, sunDir, sunColor, causticsStrength, rainWetness) {
      uWaterTime.value = timeSec;
      uSunDir.value.copy(sunDir);
      uSunColor.value.copy(sunColor);
      uCausticsStrength.value = causticsStrength;
      uRainWetness.value = rainWetness;
    },
    dispose() {
      material.dispose();
      for (const tex of textures) tex.dispose();
    },
  };
}
