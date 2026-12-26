import type * as THREE from 'three/webgpu';
import {
  Fn,
  float,
  length,
  mix,
  normalize,
  positionPrevious,
  smoothstep,
  step,
  texture,
  uniform,
  varying,
  varyingProperty,
  vec2,
  vec3,
  vec4,
  vertexIndex,
} from 'three/tsl';
import { uTemporalLodBias } from '../render/texture-lod.ts';
import { CANOPY_LIGHT } from './canopy-light.ts';
import { FIRST_BARK_LAYER, FOLIAGE_ALPHA_REF, TREE_LAYER } from './forest-format.ts';
import { bumpNormal, ditherNoise, FoliageNodeMaterial, worldToViewNormal } from './foliage-material.ts';
import type { ImpostorBoundsTable, PlantInstanceTable } from './instance-table.ts';
import type { PlantVertexStorage } from './plant-storage.ts';
import {
  beforeShadowCard,
  behindShadowCard,
  branchSway,
  gustAt,
  leafFlutter,
  nightColor,
  trunkSway,
  type FloatNode,
  type PlantUniforms,
  type Vec3Node,
  type WindFrame,
} from './plant-uniforms.ts';

export interface TreeTextures {
  readonly albedo: THREE.Texture;
  /** R,G tangent normal, B roughness, A light transmission. */
  readonly detail: THREE.Texture;
}

/** Share of a detail range that is spent cross-fading into the next level. */
export const FADE_BAND = 0.16;

/**
 * Distances at which one level replaces another. `near` is where this level fades in, `far` where it
 * fades out; both levels of a boundary use the same dither, so together they always cover the tree once.
 */
export class LodRange {
  readonly near = uniform(0);
  readonly far = uniform(1e6);

  set(near: number, far: number): void {
    this.near.value = near;
    this.far.value = far;
  }

  /** x: share faded in at the near boundary, y: share faded out at the far boundary. */
  weights(distance: FloatNode, farDistance = distance): THREE.Node<'vec2'> {
    const ramp = (d: FloatNode, edge: FloatNode): FloatNode => d.sub(edge.mul(1 - FADE_BAND)).div(edge.mul(FADE_BAND).max(1e-3)).clamp();
    return vec2(ramp(distance, this.near), ramp(farDistance, this.far));
  }
}

export interface TreeMaterialOptions {
  readonly name: string;
  readonly uniforms: PlantUniforms;
  readonly table: PlantInstanceTable;
  /** Set on standing trees whose shadow may come from a flat card. */
  readonly bounds?: ImpostorBoundsTable;
  readonly storage: PlantVertexStorage;
  readonly textures: TreeTextures;
  readonly range: LodRange;
  /** 'near' adds leaf flutter and bark relief, 'rigid' is for fallen wood. */
  readonly detail: 'near' | 'mid' | 'far' | 'rigid';
}

/** Moss colour in linear reflectance; follows the ground's moss layer. */
const MOSS = vec3(0.052, 0.077, 0.02);
/** Humus splashed and grown up the foot of a trunk. */
const SOIL = vec3(0.034, 0.03, 0.017);

export function createTreeMaterial(o: TreeMaterialOptions): FoliageNodeMaterial {
  const { uniforms: u, table, bounds, storage, textures, range } = o;
  const near = o.detail === 'near';
  const rigid = o.detail === 'rigid';
  const vUv = varyingProperty('vec3', 'plantUvLayer');
  const vNormal = varyingProperty('vec3', 'plantNormal');
  const vTraits = varyingProperty('vec4', 'plantTraits'); // visibility, hue, health, height above ground
  const vFade = varyingProperty('vec2', 'plantFade');
  const vCard = varyingProperty('vec2', 'plantShadowCard'); // metres behind the card, share of the card

  const positionNode = Fn(() => {
    const inst = table.read();
    const v = storage.read(inst.variant, vertexIndex as unknown as THREE.Node<'uint'>);
    const local = v.position.toVar();
    const rest = inst.toWorld(local).toVar();
    const height = local.y.mul(inst.scale);
    vUv.assign(vec3(v.uv, v.layer));
    vNormal.assign(normalize(inst.rotate(v.normal)));
    vTraits.assign(vec4(v.visibility, inst.hue, inst.health, height));
    const eyeDistance = length(inst.base.sub(u.viewPos)).mul(inst.lodBias);
    vFade.assign(range.weights(eyeDistance));
    if (bounds) {
      const centre = inst.toWorld(vec3(0, bounds.read(inst.variant).z, 0));
      vCard.assign(vec2(behindShadowCard(u, centre, rest), smoothstep(u.cardShadowFrom.mul(0.9), u.cardShadowFrom, eyeDistance)));
    }
    if (rigid) {
      positionPrevious.assign(rest);
      return rest;
    }
    const swayAt = (frame: WindFrame): Vec3Node => {
      const gust = gustAt(u, frame, inst.base.xz).toVar();
      const d = trunkSway(u, frame, gust, height, inst.phase).add(
        branchSway(u, frame, gust, v.flex.mul(inst.scale), v.phase.add(inst.phase)),
      );
      return near ? d.add(leafFlutter(frame, gust, v.flex, v.uv.x.mul(3.1).add(v.uv.y.mul(5.7)).add(v.phase))) : d;
    };
    positionPrevious.assign(rest.add(swayAt(u.before)));
    return rest.add(swayAt(u.now));
  })();

  // The shadow pass needs neither motion vectors nor shading inputs
  const castShadowPositionNode = Fn(() => {
    const inst = table.read();
    const v = storage.read(inst.variant, vertexIndex as unknown as THREE.Node<'uint'>);
    const local = v.position.toVar();
    vUv.assign(vec3(v.uv, v.layer));
    const rest = inst.toWorld(local);
    if (rigid) return rest;
    const gust = gustAt(u, u.now, inst.base.xz).toVar();
    return rest
      .add(trunkSway(u, u.now, gust, local.y.mul(inst.scale), inst.phase))
      .add(branchSway(u, u.now, gust, v.flex.mul(inst.scale), v.phase.add(inst.phase)));
  })();

  const uv = vUv.xy;
  const layer = vUv.z.add(0.5).toInt();
  const isBark = step(FIRST_BARK_LAYER - 0.5, vUv.z);
  const isLeaf = isBark.oneMinus();
  const albedo = texture(textures.albedo, uv).depth(layer).bias(uTemporalLodBias);
  const detail = texture(textures.detail, uv).depth(layer).bias(uTemporalLodBias);
  const [visibility, hue, health, height] = [vTraits.x, vTraits.y, vTraits.z, vTraits.w];

  const material = new FoliageNodeMaterial(o.name, {
    leaf: isLeaf,
    transmission: detail.a,
    visibility,
    sheen: isLeaf.mul(0.024).add(u.rainWetness.mul(0.09)),
  });
  material.positionNode = positionNode;
  material.castShadowPositionNode = castShadowPositionNode;
  if (bounds) material.receivedShadowPositionNode = beforeShadowCard(u, vCard.x, vCard.y);

  // Every individual has its own green: bluish to yellowish, lush to worn
  const leafTint = mix(vec3(0.82, 0.95, 0.96), vec3(1.16, 1.05, 0.72), hue)
    .mul(mix(0.78, 1.14, health))
    .mul(mix(0.8, 1.06, visibility));
  const barkTint = mix(vec3(0.8, 0.74, 0.68), vec3(1.1, 0.98, 0.86), hue);
  const worldNormal = normalize(vNormal);
  const relief = detail.xy.mul(2).sub(1);
  const viewNormal = worldToViewNormal(worldNormal);
  const surfaceNormal = o.detail === 'far' ? viewNormal : bumpNormal(viewNormal, uv, relief.mul(isBark.add(isLeaf.mul(0.35))));

  let bark: Vec3Node = albedo.rgb.mul(barkTint);
  if (o.detail !== 'far') {
    const barkLight = albedo.g.mul(3.2).clamp();
    const shadeSide = worldNormal.z.negate().mul(0.5).add(0.5);
    // Fallen wood is overgrown from above, standing trunks from the root up on their north side
    const damp = rigid
      ? smoothstep(0.05, 0.8, worldNormal.y.add(hue.mul(0.6)).add(relief.x.mul(0.25)).sub(0.1)).mul(0.9)
      : smoothstep(2.6, 0.1, height.add(relief.y.mul(0.5)).add(health.mul(1.1))).mul(shadeSide.mul(0.8).add(0.25));
    const endGrain = step(TREE_LAYER.endGrain - 0.5, vUv.z).oneMinus();
    bark = mix(bark, MOSS.mul(barkLight.mul(0.9).add(0.55)), damp.mul(endGrain).mul(smoothstep(0.75, 0.35, barkLight.sub(damp.mul(0.5)))));
  }
  if (!rigid) bark = mix(bark, SOIL, smoothstep(1.05, 0.04, height.add(relief.x.add(relief.y).mul(0.3)).add(hue.sub(0.5).mul(0.4))).mul(0.88));
  material.colorNode = nightColor(u, mix(albedo.rgb.mul(leafTint), bark, isBark)).mul(float(1).sub(u.rainWetness.mul(0.22)));
  material.normalNode = surfaceNormal;
  // Bark relief still has to read in the shade: facets turned upwards receive a little more sky
  const lift = surfaceNormal.sub(viewNormal).dot(worldToViewNormal(vec3(0, 1, 0))).mul(0.7);
  const relieved: FloatNode = o.detail === 'far' ? float(1) : lift.add(1);
  material.skyShade = (sky) => varying(sky(vNormal)).mul(relieved).mul(mix(vec3(1), CANOPY_LIGHT, isBark.mul(0.6).add(isLeaf.mul(0.3))));

  const noise = ditherNoise(u);
  const solid = albedo.a.greaterThan(FOLIAGE_ALPHA_REF).or(isBark.greaterThan(0.5));
  material.maskNode = solid.and(noise.lessThan(vFade.x)).and(noise.greaterThanEqual(vFade.y));
  const shadowAlpha = texture(textures.albedo, uv).depth(layer).bias(float(0.6)).a;
  material.maskShadowNode = shadowAlpha.greaterThan(FOLIAGE_ALPHA_REF).or(isBark.greaterThan(0.5));
  return material;
}
