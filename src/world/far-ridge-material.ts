import * as THREE from 'three/webgpu';
import {
  abs,
  clamp,
  float,
  fract,
  int,
  length,
  mix,
  normalWorld,
  normalize,
  positionWorld,
  sign,
  smoothstep,
  texture,
  transformNormalToView,
  vec2,
  vec3,
} from 'three/tsl';
import type { TerrainGroundTextureArrays, TerrainReliefTextures } from './terrain-material.ts';

const LAYER_FOREST = 0;
const LAYER_MOSS = 1;
const LAYER_ROCK = 4;

/**
 * Forested alpine shader for the 420 m .. 4 km ridges. Every texture is one the hero terrain already
 * loads, so it costs no download and no extra GPU memory:
 * - the eroded normal & drainage maps of the hero valley, mirrored across the ridges at two scales
 *   and rotations, carve gullies and crags far below the size of the ridge triangles;
 * - the ground PBR layers keep the material identity continuous across the 420 m border.
 */
export function createFarRidgeMaterial(
  ground: TerrainGroundTextureArrays,
  relief: TerrainReliefTextures,
): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.94, metalness: 0.0 });
  material.name = 'Lake2100 / FarRidges';

  const p = positionWorld.xz;

  /** One eroded relief octave: world-space normal offset (xz), drainage moisture and cavity. */
  const reliefOctave = (coverM: number, angleRad: number, offX: number, offZ: number) => {
    const c = Math.cos(angleRad);
    const s = Math.sin(angleRad);
    const q = vec2(p.x.mul(c).sub(p.y.mul(s)), p.x.mul(s).add(p.y.mul(c)))
      .div(coverM * 2)
      .add(vec2(offX, offZ));
    // Mirrored repeat: continuous across tiles, and the normal flips with the mirrored axis
    const uv = abs(fract(q).mul(2.0).sub(1.0));
    const flip = sign(fract(q).sub(0.5));
    const n = texture(relief.macroNormal, uv).xz.mul(2.0).sub(1.0).mul(flip);
    const drainage = texture(relief.splat, uv);
    return {
      offset: vec2(n.x.mul(c).add(n.y.mul(s)), n.y.mul(c).sub(n.x.mul(s))),
      moisture: drainage.r,
      cavity: drainage.a,
    };
  };
  const broad = reliefOctave(1150, 0.7, 0.31, 0.18);
  const fine = reliefOctave(410, 2.2, 0.62, 0.77);

  // The first 260 m continue the hero hillside, which already carries this relief in its geometry
  const borderDist = length(p).sub(430.0);
  const reliefStrength = smoothstep(-20.0, 260.0, borderDist).mul(0.55).add(0.45);
  const relXZ = broad.offset.mul(0.85).add(fine.offset.mul(0.6)).mul(reliefStrength);
  const n = normalize(normalWorld.add(vec3(relXZ.x, 0.0, relXZ.y)));
  material.normalNode = normalize(transformNormalToView(n));

  const layer = (index: number, periodM: number) =>
    texture(ground.albedo, p.div(periodM)).depth(int(index)).rgb;
  const clump = texture(ground.orm, p.yx.div(210)).depth(int(LAYER_MOSS)).b;

  const slope = clamp(float(1.0).sub(n.y), 0.0, 1.0);
  const y = positionWorld.y;

  // Meadow continues the hero turf; conifer forest takes over with distance, below a ragged treeline
  const meadow = layer(LAYER_MOSS, 31).mul(vec3(0.98, 1.02, 0.7));
  const conifer = layer(LAYER_FOREST, 23)
    .mul(vec3(0.26, 0.38, 0.24))
    .add(vec3(0.008, 0.014, 0.008))
    .mul(mix(float(0.7), float(1.25), clump));
  const treeline = smoothstep(
    float(205.0),
    float(120.0),
    y.add(clump.sub(0.5).mul(90.0)).sub(broad.moisture.mul(45.0)),
  );
  const forestCover = smoothstep(-40.0, 420.0, borderDist)
    .mul(0.55)
    .add(broad.moisture.mul(0.35))
    .add(clump.sub(0.5).mul(0.9))
    .smoothstep(0.22, 0.5)
    .mul(treeline);
  const vegetation = mix(meadow, conifer, forestCover);

  const granite = mix(
    layer(LAYER_ROCK, 58),
    texture(ground.albedo, vec2(p.x.add(p.y), y).div(47)).depth(int(LAYER_ROCK)).rgb,
    smoothstep(0.2, 0.5, slope),
  ).mul(vec3(0.95, 0.94, 0.9));
  const rockCover = smoothstep(0.2, 0.42, slope)
    .add(smoothstep(170.0, 330.0, y).mul(0.55))
    .clamp(0.0, 1.0);

  const cavity = mix(float(0.45), float(1.0), broad.cavity.mul(fine.cavity));
  material.colorNode = mix(vegetation, granite, rockCover).mul(cavity);
  return material;
}
