import type * as THREE from 'three/webgpu';
import { float, Fn, length, mix, normalize, positionPrevious, smoothstep, step, texture, varying, varyingProperty, vec3, vec4, vertexIndex } from 'three/tsl';
import { uTemporalLodBias } from '../render/texture-lod.ts';
import { CANOPY_LIGHT } from './canopy-light.ts';
import { FOLIAGE_ALPHA_REF, PLANT_LAYER } from './forest-format.ts';
import { ditherNoise, FoliageNodeMaterial, worldToViewNormal } from './foliage-material.ts';
import type { PlantInstanceTable } from './instance-table.ts';
import type { PlantVertexStorage } from './plant-storage.ts';
import { branchSway, gustAt, nightColor, type PlantUniforms, type Vec3Node, type WindFrame } from './plant-uniforms.ts';
import type { LodRange } from './tree-material.ts';

export interface UnderstoryMaterialOptions {
  readonly name: string;
  readonly uniforms: PlantUniforms;
  readonly table: PlantInstanceTable;
  readonly storage: PlantVertexStorage;
  readonly albedo: THREE.Texture;
  /** Crown cover over the map and its half extent in metres. */
  readonly canopy: { readonly texture: THREE.Texture; readonly halfSpan: number };
  readonly range: LodRange;
  /** Drawn in the lake's mirror image: parts under water are flattened onto the surface. */
  readonly mirrored?: boolean;
}

/** Grasses, ferns, shrubs, reeds and litter, all from one texture array and one instanced call. */
export function createUnderstoryMaterial(o: UnderstoryMaterialOptions): FoliageNodeMaterial {
  const { uniforms: u, table, storage, range, canopy } = o;
  const vUv = varyingProperty('vec3', 'plantUvLayer');
  const vNormal = varyingProperty('vec3', 'plantNormal');
  const vTraits = varyingProperty('vec4', 'plantTraits'); // visibility, hue, health, crown cover
  const vFade = varyingProperty('vec2', 'plantFade');

  const positionNode = Fn(() => {
    const inst = table.read();
    const v = storage.read(inst.variant, vertexIndex as unknown as THREE.Node<'uint'>);
    const rest = inst.toWorld(v.position).toVar();
    vUv.assign(vec3(v.uv, v.layer));
    vNormal.assign(normalize(inst.rotate(v.normal)));
    const mapUv = inst.base.xz.div(canopy.halfSpan * 2).add(0.5);
    vTraits.assign(vec4(v.visibility, inst.hue, inst.health, texture(canopy.texture, mapUv).level(float(0)).r));
    const distance = length(inst.base.sub(u.viewPos)).toVar();
    vFade.assign(range.weights(distance.mul(inst.lodBias), distance.mul(inst.rangeBias)));

    // Stems give way around the walker instead of being cut by the near plane
    const away = rest.xz.sub(u.viewPos.xz).toVar();
    const gap = length(away).max(0.05).toVar();
    const push = away.div(gap).mul(smoothstep(0.85, 0.15, gap)).mul(v.flex).mul(0.4);
    const parted = rest.add(vec3(push.x, 0, push.y)).toVar();
    const swayAt = (frame: WindFrame): Vec3Node => {
      const gust = gustAt(u, frame, rest.xz).toVar();
      return branchSway(u, frame, gust, v.flex.mul(v.flex).mul(inst.scale).mul(1.7), v.phase.mul(0.3).add(inst.phase));
    };
    const settle = (p: Vec3Node): Vec3Node => (o.mirrored ? vec3(p.x, p.y.max(0.005), p.z) : p);
    positionPrevious.assign(settle(parted.add(swayAt(u.before))));
    return settle(parted.add(swayAt(u.now)));
  })();

  const layer = vUv.z.add(0.5).toInt();
  const albedo = texture(o.albedo, vUv.xy).depth(layer).bias(uTemporalLodBias);
  const [visibility, hue, health, cover] = [vTraits.x, vTraits.y, vTraits.z, vTraits.w];
  const living = step(PLANT_LAYER.litter - 0.5, vUv.z).oneMinus();
  const material = new FoliageNodeMaterial(o.name, {
    leaf: living,
    transmission: float(0.5),
    visibility,
    sheen: living.mul(0.014).add(u.rainWetness.mul(0.08)),
  });
  material.positionNode = positionNode;
  const tint = mix(vec3(0.84, 0.94, 0.9), vec3(1.14, 1.06, 0.74), hue).mul(mix(0.74, 1.12, health));
  material.colorNode = nightColor(u, albedo.rgb.mul(mix(vec3(0.9), tint, living)))
    .mul(mix(0.62, 1, visibility))
    .mul(float(1).sub(u.rainWetness.mul(0.22)));
  const worldNormal = normalize(vNormal);
  material.normalNode = worldToViewNormal(worldNormal);
  material.skyShade = (sky) => varying(sky(normalize(vNormal.add(vec3(0, 0.6, 0))))).mul(cover.mul(0.42).oneMinus()).mul(mix(vec3(1), CANOPY_LIGHT, cover));

  const noise = ditherNoise(u);
  material.maskNode = albedo.a
    .greaterThan(FOLIAGE_ALPHA_REF)
    .and(noise.lessThan(vFade.x))
    .and(noise.greaterThanEqual(vFade.y));
  return material;
}
