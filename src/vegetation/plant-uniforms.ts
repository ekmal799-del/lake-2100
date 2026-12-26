import * as THREE from 'three/webgpu';
import { dot, float, mix, positionWorld, sin, uniform, vec3 } from 'three/tsl';
import type { ReadonlyWindState } from '../core/wind.ts';

export type FloatNode = THREE.Node<'float'>;
export type Vec2Node = THREE.Node<'vec2'>;
export type Vec3Node = THREE.Node<'vec3'>;

/** Wind of one frame: x = strength, y = gust, z = seconds; `advect` is the drift of the gust field. */
export interface WindFrame {
  readonly state: THREE.UniformNode<'vec3', THREE.Vector3>;
  readonly advect: THREE.UniformNode<'vec2', THREE.Vector2>;
}

/**
 * Per-frame inputs shared by every plant material. The previous frame's wind is kept so that
 * swaying leaves write exact motion vectors for temporal upscaling.
 */
export class PlantUniforms {
  /** Eye of the main camera in every pass, so detail levels agree between view, reflection and shadow. */
  readonly viewPos = uniform(new THREE.Vector3());
  readonly keyDir = uniform(new THREE.Vector3(0.6, 0.35, -0.7));
  readonly windDir = uniform(new THREE.Vector2(-0.8, 0.57));
  readonly now: WindFrame = { state: uniform(new THREE.Vector3(0.35, 0.4, 0)), advect: uniform(new THREE.Vector2()) };
  readonly before: WindFrame = { state: uniform(new THREE.Vector3(0.35, 0.4, 0)), advect: uniform(new THREE.Vector2()) };
  /** Rotates the cross-fade dither every frame; temporal accumulation then resolves it to a blend. */
  readonly ditherFrame = uniform(0);
  readonly rainWetness = uniform(0);
  /** 0 by day, 1 when only the moon lights the leaves. */
  readonly moonlit = uniform(0);
  /** Eye distance, scaled by the tree's detail bias, from which its shadow is cast by a flat card. */
  readonly cardShadowFrom = uniform(50);

  update(camera: THREE.Camera, wind: ReadonlyWindState, timeSec: number, frozen: boolean): void {
    this.viewPos.value.copy(camera.position);
    this.windDir.value.set(wind.dirX, wind.dirZ);
    if (frozen) {
      this.now.state.value.set(wind.strength, wind.gust, timeSec);
      this.now.advect.value.set(wind.advectX, wind.advectZ);
    }
    this.before.state.value.copy(this.now.state.value);
    this.before.advect.value.copy(this.now.advect.value);
    this.now.state.value.set(wind.strength, wind.gust, timeSec);
    this.now.advect.value.set(wind.advectX, wind.advectZ);
    this.ditherFrame.value = (this.ditherFrame.value + 1) % 64;
    this.rainWetness.value = wind.rainIntensity;
  }
}

/**
 * Metres a point lies behind the plane of its tree's shadow card, seen from the light. The card stands
 * in the middle of the crown and would cut a straight, slanted shadow edge across its own tree.
 */
export const behindShadowCard = (u: PlantUniforms, centre: Vec3Node, point: Vec3Node): FloatNode => centre.sub(point).dot(u.keyDir);

/** The eye sees hardly any colour by moonlight; without this, leaves glow green in a blue night. */
export const nightColor = (u: PlantUniforms, day: Vec3Node): Vec3Node =>
  mix(day, vec3(0.9, 1, 1.12).mul(dot(day, vec3(0.2126, 0.7152, 0.0722))), u.moonlit.mul(0.68));

/** Where to look up received shadows so that only other trees' cards can shade the point. */
export const beforeShadowCard = (u: PlantUniforms, behind: FloatNode, share: FloatNode): Vec3Node =>
  positionWorld.add(u.keyDir.mul(behind.max(0).add(0.8).mul(share)));

/** Gust intensity 0..1 of the wind field at a ground position: broad waves travelling downwind. */
export function gustAt(u: PlantUniforms, frame: WindFrame, ground: Vec2Node): FloatNode {
  const q = ground.sub(frame.advect);
  const along = q.dot(u.windDir);
  const across = q.x.mul(u.windDir.y).sub(q.y.mul(u.windDir.x));
  const wave = sin(along.mul(0.115).add(sin(across.mul(0.047)).mul(1.9)))
    .mul(0.34)
    .add(sin(along.mul(0.27).add(across.mul(0.083))).mul(0.16));
  return wave.add(0.5).mul(float(0.55).add(frame.state.y.mul(0.65)));
}

/** Sway of a whole tree at `height` metres above its root (metres, horizontal). */
export function trunkSway(u: PlantUniforms, frame: WindFrame, gust: FloatNode, height: FloatNode, phase: FloatNode): Vec3Node {
  const { state } = frame;
  const bend = height.max(0).mul(1 / 18).pow(1.7);
  const swing = sin(state.z.mul(0.93).add(phase.mul(6.283)))
    .mul(0.6)
    .add(sin(state.z.mul(1.51).add(phase.mul(17.1))).mul(0.28));
  const push = state.x.mul(bend).mul(gust.mul(0.2).add(swing.mul(gust.mul(0.08).add(0.035))));
  const cross = state.x.mul(bend).mul(sin(state.z.mul(0.71).add(phase.mul(11.3)))).mul(0.03);
  return vec3(
    u.windDir.x.mul(push).sub(u.windDir.y.mul(cross)),
    0,
    u.windDir.y.mul(push).add(u.windDir.x.mul(cross)),
  );
}

/** Bobbing of one branch or spray; `flex` rises from the trunk to the leaf tips. */
export function branchSway(u: PlantUniforms, frame: WindFrame, gust: FloatNode, flex: FloatNode, phase: FloatNode): Vec3Node {
  const { state } = frame;
  const amount = state.x.mul(flex).mul(gust.mul(0.1).add(0.02));
  const bob = sin(state.z.mul(1.93).add(phase.mul(6.283)));
  const twist = sin(state.z.mul(2.71).add(phase.mul(23.1)));
  return vec3(
    u.windDir.x.mul(bob.mul(0.5).add(0.6)).mul(amount).add(twist.mul(amount).mul(0.25)),
    bob.mul(amount).mul(-0.62),
    u.windDir.y.mul(bob.mul(0.5).add(0.6)).mul(amount).sub(twist.mul(amount).mul(0.25)),
  );
}

/** Quick shiver of single leaves, only worth its cost close to the eye. */
export function leafFlutter(frame: WindFrame, gust: FloatNode, flex: FloatNode, seed: FloatNode): Vec3Node {
  const { state } = frame;
  const a = state.x.mul(flex).mul(gust.mul(0.022).add(0.003));
  return vec3(
    sin(state.z.mul(5.9).add(seed.mul(31.7))).mul(a),
    sin(state.z.mul(7.3).add(seed.mul(47.3))).mul(a),
    sin(state.z.mul(6.7).add(seed.mul(19.1))).mul(a),
  );
}
