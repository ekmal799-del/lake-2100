import * as THREE from 'three/webgpu';
import {
  asin,
  atan,
  float,
  Fn,
  floor,
  length,
  mix,
  normalize,
  positionPrevious,
  texture,
  varying,
  varyingProperty,
  vec2,
  vec3,
  vertexIndex,
} from 'three/tsl';
import { CANOPY_LIGHT } from './canopy-light.ts';
import { FOLIAGE_ALPHA_REF, IMPOSTOR } from './forest-format.ts';
import { ditherNoise, FoliageNodeMaterial, worldToViewNormal } from './foliage-material.ts';
import type { ImpostorBoundsTable, PlantInstanceTable } from './instance-table.ts';
import { beforeShadowCard, behindShadowCard, gustAt, nightColor, trunkSway, type FloatNode, type PlantUniforms, type Vec3Node, type WindFrame } from './plant-uniforms.ts';
import type { LodRange } from './tree-material.ts';

export interface ImpostorTextures {
  readonly albedo: THREE.Texture;
  /** R,G normal along the frame's right and up axes, B visibility inside the crown. */
  readonly normal: THREE.Texture;
}

export interface ImpostorOptions {
  readonly name: string;
  readonly uniforms: PlantUniforms;
  readonly table: PlantInstanceTable;
  readonly bounds: ImpostorBoundsTable;
  readonly textures: ImpostorTextures;
  readonly range: LodRange;
  /** Shadow casters face the light instead of the eye. */
  readonly facing: 'eye' | 'light';
  /** Mirrored camera of the lake reflection. */
  readonly mirrored?: boolean;
}

const DEG = Math.PI / 180;

/**
 * Far trees: one card per tree showing the nearest of 8 x 3 baked views. The view is picked per pixel
 * with dithered rounding, so turning around a tree blends its views instead of switching them.
 */
export function createImpostorMaterial(o: ImpostorOptions): FoliageNodeMaterial {
  const { uniforms: u, table, bounds, textures, range } = o;
  const vCorner = varyingProperty('vec2', 'cardCorner');
  const vView = varyingProperty('vec3', 'cardView'); // azimuth in frames, elevation row, variant
  const vRight = varyingProperty('vec3', 'cardRight');
  const vUp = varyingProperty('vec3', 'cardUp');
  const vTraits = varyingProperty('vec2', 'cardTraits');
  const vFade = varyingProperty('vec2', 'cardFade');
  const vBehind = varyingProperty('float', 'cardBehind');

  const place = (motion: boolean): Vec3Node => Fn(() => {
    const inst = table.read();
    const frame = bounds.read(inst.variant).toVar();
    const corner = vec2(
      (vertexIndex as unknown as THREE.Node<'uint'>).bitAnd(1).toFloat().mul(2).sub(1),
      (vertexIndex as unknown as THREE.Node<'uint'>).shiftRight(1).toFloat().mul(2).sub(1),
    ).toVar();
    const centre = inst.base.add(inst.rotate(vec3(0, frame.z.mul(inst.scale), 0))).toVar();
    const eye = o.mirrored ? u.viewPos.mul(vec3(1, -1, 1)) : u.viewPos;
    const toward = (o.facing === 'light' ? normalize(u.keyDir) : normalize(eye.sub(centre))).toVar();
    const flat = normalize(vec2(toward.x, toward.z).add(vec2(1e-5, 0))).toVar();
    const right = vec3(flat.y, 0, flat.x.negate()).toVar();
    const up = toward.cross(right).toVar();

    // Direction of view in the tree's own frame; azimuth 0 looks from +Z and grows towards +X
    const azimuth = atan(flat.x, flat.y).add(inst.yaw);
    const elevation = asin(toward.y.clamp(-1, 1)).div(DEG);
    const [e0, e1, e2] = IMPOSTOR.elevations;
    const row = elevation.sub(e0).div(e1 - e0).clamp().add(elevation.sub(e1).div(e2 - e1).clamp());
    vCorner.assign(corner.mul(0.5).add(0.5));
    vView.assign(vec3(azimuth.div(Math.PI * 2).mul(IMPOSTOR.azimuths).add(IMPOSTOR.azimuths * 4), row, inst.variant.toFloat()));
    vRight.assign(right);
    vUp.assign(up);
    vTraits.assign(vec2(inst.hue, inst.health));
    vFade.assign(range.weights(length(inst.base.sub(u.viewPos)).mul(inst.lodBias)));

    const p = centre
      .add(right.mul(corner.x.mul(frame.x).mul(inst.scale)))
      .add(up.mul(corner.y.mul(frame.y).mul(inst.scale)))
      .toVar();
    vBehind.assign(behindShadowCard(u, centre, p));
    const height = p.y.sub(inst.base.y).max(0);
    const swayAt = (f: WindFrame): Vec3Node => trunkSway(u, f, gustAt(u, f, inst.base.xz), height, inst.phase);
    if (motion) positionPrevious.assign(p.add(swayAt(u.before)));
    return p.add(swayAt(u.now));
  })();

  const noise = ditherNoise(u);
  const pick = (value: FloatNode, seed: number): FloatNode => floor(value.add(noise.mul(seed).fract()));
  const column = pick(vView.x, 1).mod(IMPOSTOR.azimuths);
  const row = pick(vView.y, 7.31).clamp(0, IMPOSTOR.elevations.length - 1);
  const inset = vec2(vCorner.x, vCorner.y.oneMinus()).clamp(0.006, 0.994);
  const uv = vec2(column, row).add(inset).div(vec2(IMPOSTOR.azimuths, IMPOSTOR.elevations.length));
  // The jump between neighbouring views would otherwise select the smallest mip along dither edges
  const smooth = inset.div(vec2(IMPOSTOR.azimuths, IMPOSTOR.elevations.length));
  const layer = vView.z.add(0.5).toInt();
  const albedo = texture(textures.albedo, uv).depth(layer).grad(smooth.dFdx(), smooth.dFdy());
  const surface = texture(textures.normal, uv).depth(layer).grad(smooth.dFdx(), smooth.dFdy());

  const nxy = surface.xy.mul(2).sub(1);
  const nz = nxy.dot(nxy).oneMinus().max(0.02).sqrt();
  const toViewer = normalize(vRight).cross(normalize(vUp));
  const worldNormal = normalize(normalize(vRight).mul(nxy.x).add(normalize(vUp).mul(nxy.y)).add(toViewer.mul(nz)));
  const visibility = surface.b;
  const [hue, health] = [vTraits.x, vTraits.y];

  const material = new FoliageNodeMaterial(o.name, {
    leaf: float(0.92),
    transmission: float(0.42),
    visibility,
    sheen: float(0.02),
  });
  material.positionNode = place(true);
  material.castShadowPositionNode = place(false);
  material.receivedShadowPositionNode = beforeShadowCard(u, vBehind, float(1));
  const tint = mix(vec3(0.82, 0.95, 0.96), vec3(1.16, 1.05, 0.72), hue).mul(mix(0.78, 1.14, health)).mul(mix(0.8, 1.06, visibility));
  material.colorNode = nightColor(u, albedo.rgb.mul(tint)).mul(float(1).sub(u.rainWetness.mul(0.22)));
  material.normalNode = worldToViewNormal(worldNormal);
  material.skyShade = (sky) => {
    const side = varying(sky(vRight.cross(vUp).add(vec3(0, 0.05, 0)).normalize()));
    const above = varying(sky(vec3(0, 1, 0)));
    const below = varying(sky(vec3(0, -1, 0)));
    const y = worldNormal.y;
    return mix(side, y.greaterThan(0).select(above, below), y.mul(y)).mul(mix(vec3(1), CANOPY_LIGHT, 0.3));
  };
  const solid = albedo.a.greaterThan(FOLIAGE_ALPHA_REF);
  material.maskNode = solid.and(noise.lessThan(vFade.x));
  material.maskShadowNode = solid;
  return material;
}

/** Index of the two-triangle card used by every impostor draw. */
export const createCardIndex = (): THREE.BufferAttribute => new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 2, 1, 3]), 1);
