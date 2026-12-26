import * as THREE from 'three/webgpu';
import {
  cameraViewMatrix,
  dFdx,
  dFdy,
  diffuseColor,
  dot,
  float,
  interleavedGradientNoise,
  inverseSqrt,
  materialEnvIntensity,
  max,
  normalize,
  normalView,
  pmremTexture,
  positionView,
  positionViewDirection,
  screenCoordinate,
  smoothstep,
  vec2,
  vec3,
} from 'three/tsl';
import type { FloatNode, PlantUniforms, Vec2Node, Vec3Node } from './plant-uniforms.ts';

export interface LeafOptics {
  /** 1 on leaves and needles, 0 on bark. */
  readonly leaf: FloatNode;
  /** Share of light passing through the leaf, 0..1. */
  readonly transmission: FloatNode;
  /** Sky and sun visibility inside the crown or sward, 0..1. */
  readonly visibility: FloatNode;
  /** Strength of the waxy sheen. */
  readonly sheen: FloatNode;
}

interface IndirectContext {
  readonly context: { readonly irradiance: Vec3Node; readonly reflectedLight: THREE.LightingModelReflectedLight };
}

const accumulate = (target: THREE.Node, value: Vec3Node): void => {
  (target as unknown as { addAssign(v: THREE.Node): void }).addAssign(value);
};

/**
 * Light on thin leaves, much cheaper than the full physical model over many overlapping layers:
 * wrapped diffuse on the lit side, coloured transmission when the sun stands behind the leaf, a small
 * sheen, and the crown's own shade on both sunlight and skylight.
 */
class FoliageLightingModel extends THREE.LightingModel {
  private readonly optics: LeafOptics;

  constructor(optics: LeafOptics) {
    super();
    this.optics = optics;
  }

  override direct({ lightDirection, lightColor, reflectedLight }: THREE.LightingModelDirectInput): void {
    const { leaf, transmission, visibility, sheen } = this.optics;
    const l = lightDirection as Vec3Node;
    const energy = (lightColor as Vec3Node).mul(smoothstep(0.02, 0.62, visibility));
    const nl = dot(normalView, l);
    const wrap = leaf.mul(0.38);
    const lit = nl.add(wrap).div(wrap.add(1)).clamp().div(wrap.add(1));
    const albedo = diffuseColor.rgb;
    accumulate(reflectedLight.directDiffuse, energy.mul(lit).mul(albedo).mul(1 / Math.PI));

    // Light through the blade is filtered twice by chlorophyll: yellower and more saturated
    const through = positionViewDirection.negate().dot(normalize(l.add(normalView.mul(0.35)))).clamp();
    const glow = through.pow(4).mul(1.7).add(nl.negate().mul(0.5).add(0.5).clamp().mul(0.42));
    const leafTint = albedo.mul(vec3(1.55, 1.42, 0.5));
    accumulate(
      reflectedLight.directDiffuse,
      energy.mul(glow).mul(leaf).mul(transmission).mul(leafTint).mul(1 / Math.PI),
    );

    const halfway = normalize(l.add(positionViewDirection));
    const gloss = dot(normalView, halfway).clamp().pow(22).mul(nl.clamp()).mul(sheen);
    accumulate(reflectedLight.directSpecular, energy.mul(gloss));
  }

  override indirect(builder: THREE.NodeBuilder): void {
    const { irradiance, reflectedLight } = (builder as unknown as IndirectContext).context;
    const { leaf, transmission, visibility } = this.optics;
    // Skylight is passed on from leaf to leaf, so the inside of a crown is green and dim, never black
    const scattered = leaf.mul(transmission).mul(visibility.oneMinus().mul(0.55).add(0.45));
    const albedo = diffuseColor.rgb;
    const bounced = albedo.mul(vec3(1.5, 1.45, 0.75)).mul(scattered);
    accumulate(reflectedLight.indirectDiffuse, irradiance.mul(albedo.mul(visibility.mul(0.72).add(0.28)).add(bounced)).mul(1 / Math.PI));
  }
}

/** Skylight arriving from around a world direction, as given by the scene's environment map. */
export type SkyLight = (direction: Vec3Node) => Vec3Node;

interface EnvironmentInternals {
  _pmremNode: THREE.Node | null;
  _getPMREMNodeCache(renderer: THREE.Renderer): WeakMap<object, THREE.Node>;
  _getEnvTexture(state: THREE.NodeBuilder): THREE.Texture;
}

/**
 * Sky lighting for leaves. EnvironmentNode filters the environment map once per pixel, which is wasted
 * on dense foliage: the light changes slowly over a crown, so the material evaluates it per vertex.
 */
class LeafSkyNode extends THREE.EnvironmentNode {
  private readonly shade: (sky: SkyLight) => Vec3Node;

  constructor(envNode: THREE.Node, shade: (sky: SkyLight) => Vec3Node) {
    super(envNode);
    this.shade = shade;
  }

  override setup(builder: THREE.NodeBuilder): THREE.Node | null | undefined {
    const internals = this as unknown as EnvironmentInternals;
    const source = this.envNode as THREE.Node & { readonly isTextureNode?: boolean };
    let env: THREE.Node = source;
    if (source.isTextureNode) {
      // Same cache as the base class, whose updateBefore() swaps in the new sky when the time changes
      const cache = internals._getPMREMNodeCache((builder as unknown as { renderer: THREE.Renderer }).renderer);
      env = cache.get(source) ?? (pmremTexture(internals._getEnvTexture(builder)) as unknown as THREE.Node);
      cache.set(source, env);
      internals._pmremNode = env;
      this.updateBeforeType = THREE.NodeUpdateType.RENDER;
    }
    const sky: SkyLight = (direction) =>
      (env as unknown as Vec3Node).context({ getUV: () => direction, getTextureLevel: () => float(1) }).mul(materialEnvIntensity).mul(Math.PI);
    accumulate((builder as unknown as IndirectContext).context.irradiance, this.shade(sky));
    return null;
  }
}

/** Opaque cut-out plant surface; reuses the standard material's sky lighting, fog and shadows. */
export class FoliageNodeMaterial extends THREE.MeshStandardNodeMaterial {
  /** Read by CachedCSMShadowNode: the hills' shade on a plant is soft enough to interpolate. */
  readonly terrainShadeInVertexStage = true;
  /** Light from the sky on this plant; wrap the calls in `varying` to evaluate them per vertex. */
  skyShade: ((sky: SkyLight) => Vec3Node) | null = null;
  private readonly optics: LeafOptics;

  constructor(name: string, optics: LeafOptics) {
    super({ roughness: 1, metalness: 0, side: THREE.DoubleSide });
    this.name = name;
    this.optics = optics;
  }

  override setupLightingModel(): THREE.PhysicalLightingModel {
    // The declared return type is narrower than what the renderer needs: any LightingModel
    return new FoliageLightingModel(this.optics) as unknown as THREE.PhysicalLightingModel;
  }

  override setupEnvironment(builder: THREE.NodeBuilder): THREE.EnvironmentNode | null {
    const env = super.setupEnvironment(builder) as THREE.EnvironmentNode | null;
    return env?.envNode && this.skyShade ? new LeafSkyNode(env.envNode, this.skyShade) : env;
  }
}

/** World-space direction to view space, without the two-sided flip that would split a leaf's shading. */
export const worldToViewNormal = (n: Vec3Node): Vec3Node => normalize(cameraViewMatrix.transformDirection(n));

/** Per-pixel, per-frame noise in 0..1 for dithered cross-fades. */
export function ditherNoise(u: PlantUniforms): FloatNode {
  return interleavedGradientNoise(screenCoordinate.xy.add(vec2(u.ditherFrame.mul(5.588238), u.ditherFrame.mul(2.399963))));
}

/** Tangent-space detail normal without stored tangents, from screen-space derivatives. */
export function bumpNormal(n: Vec3Node, uv: Vec2Node, detail: Vec2Node): Vec3Node {
  const q0 = dFdx(positionView);
  const q1 = dFdy(positionView);
  const st0 = dFdx(uv);
  const st1 = dFdy(uv);
  const a = q1.cross(n);
  const b = n.cross(q0);
  const t = a.mul(st0.x).add(b.mul(st1.x));
  const bt = a.mul(st0.y).add(b.mul(st1.y));
  const s = inverseSqrt(max(max(dot(t, t), dot(bt, bt)), float(1e-12)));
  return normalize(n.add(t.mul(detail.x.mul(s))).add(bt.mul(detail.y.mul(s))));
}
