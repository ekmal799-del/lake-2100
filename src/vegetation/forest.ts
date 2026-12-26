import * as THREE from 'three/webgpu';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import layoutUrl from '../assets/forest/forest-layout.dat?url';
import impostorAlbedoUrl from '../assets/forest/impostor-albedo.ktx2?url';
import impostorNormalUrl from '../assets/forest/impostor-normal.ktx2?url';
import plantAlbedoUrl from '../assets/forest/plant-albedo.ktx2?url';
import treeAlbedoUrl from '../assets/forest/tree-albedo.ktx2?url';
import treeDetailUrl from '../assets/forest/tree-detail.ktx2?url';
import type { VegetationConfig } from '../config/types.ts';
import { DisposableRegistry } from '../core/lifecycle.ts';
import type { ReadonlyWindState } from '../core/wind.ts';
import { COVER_HALF_SPAN, decodeLayout, type ForestLayout } from './forest-format.ts';
import { ForestStones } from './forest-stones.ts';
import { buildDeadwood, DEADWOOD_LOGS, DEADWOOD_VARIANTS } from './generator/deadwood.ts';
import { buildTreeLibrary } from './generator/tree-builder.ts';
import { colliderRadius, INDIVIDUALS_PER_SPECIES, TREE_SPECIES } from './generator/tree-species.ts';
import { PlantUniforms } from './plant-uniforms.ts';
import { TreeSystem, type ShadowCascadeView } from './tree-system.ts';
import { plantUnderstory } from './understory-layout.ts';
import { UnderstorySystem } from './understory-system.ts';
import { buildUnderstoryLibrary } from './generator/understory-builder.ts';

export interface ForestGround {
  sampleHeight(x: number, z: number): number;
  sampleNormal(x: number, z: number): THREE.Vector3;
}

const CANOPY_SIZE = 512;
const CANOPY_HALF_SPAN = 420;
const CANOPY_CHANNELS = 2;
/** Undergrowth is planted a little beyond the 230 m walking radius. */
const UNDERGROWTH_RADIUS = 250;
const UNDERGROWTH_DENSITY = { sparse: 1.7, full: 2.6 } as const;

export async function loadForestLayout(): Promise<ForestLayout> {
  const response = await fetch(layoutUrl);
  if (!response.ok) throw new Error(`Failed to fetch forest layout (${response.status})`);
  const packed = new Blob([await response.arrayBuffer()]);
  const unpacked = new Response(packed.stream().pipeThrough(new DecompressionStream('gzip')));
  return decodeLayout(await unpacked.arrayBuffer());
}

/**
 * Plant cover over the whole map, 0..1. Red: crowns, which shade the ground and everything growing on
 * it. Green: undergrowth, which shades the soil between its stems.
 */
export function createCanopyTexture(layout: ForestLayout): THREE.DataTexture {
  const cover = new Float32Array(CANOPY_SIZE * CANOPY_SIZE);
  const metres = (CANOPY_HALF_SPAN * 2) / CANOPY_SIZE;
  for (const t of layout.trees) {
    const species = TREE_SPECIES[Math.floor(t.variant / INDIVIDUALS_PER_SPECIES)];
    const tree = species?.individuals[t.variant % INDIVIDUALS_PER_SPECIES];
    if (!species || !tree || species.habit === 'snag') continue;
    const r = (tree.crownRadius * t.scale * 1.45) / metres;
    const cx = (t.x + CANOPY_HALF_SPAN) / metres - 0.5;
    const cz = (t.z + CANOPY_HALF_SPAN) / metres - 0.5;
    const strength = tree.height * t.scale > 9 ? 0.62 : 0.42;
    for (let z = Math.max(0, Math.ceil(cz - r)); z <= Math.min(CANOPY_SIZE - 1, cz + r); z += 1) {
      for (let x = Math.max(0, Math.ceil(cx - r)); x <= Math.min(CANOPY_SIZE - 1, cx + r); x += 1) {
        const d = Math.hypot(x - cx, z - cz) / r;
        if (d >= 1) continue;
        const i = z * CANOPY_SIZE + x;
        const a = strength * (1 - d * d);
        cover[i] = 1 - (1 - (cover[i] as number)) * (1 - a);
      }
    }
  }
  const data = new Uint8Array(cover.length * CANOPY_CHANNELS);
  const n = layout.coverSize;
  cover.forEach((v, i) => {
    data[i * CANOPY_CHANNELS] = Math.round(v * 255);
    const px = Math.floor(((i % CANOPY_SIZE) + 0.5) * metres - CANOPY_HALF_SPAN + COVER_HALF_SPAN);
    const pz = Math.floor((Math.floor(i / CANOPY_SIZE) + 0.5) * metres - CANOPY_HALF_SPAN + COVER_HALF_SPAN);
    const planted = px >= 0 && pz >= 0 && px < n && pz < n ? (layout.density[pz * n + px] ?? 0) : 0;
    data[i * CANOPY_CHANNELS + 1] = planted;
  });
  const tex = new THREE.DataTexture(data, CANOPY_SIZE, CANOPY_SIZE, THREE.RGFormat, THREE.UnsignedByteType);
  tex.name = 'Lake2100 / CanopyCover';
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** Six-sided prisms around trunks and boxes along logs, for the walker's collision mesh. */
export function buildForestColliders(layout: ForestLayout, ground: ForestGround, reach: number): THREE.BufferGeometry[] {
  const positions: number[] = [];
  const index: number[] = [];
  const prism = (x: number, z: number, r: number, sides: number, turn: number, stretch: number, low: number, high: number): void => {
    const base = positions.length / 3;
    for (let s = 0; s < sides; s += 1) {
      const a = (s / sides) * Math.PI * 2 + Math.PI / sides;
      const px = Math.cos(a) * r * stretch;
      const pz = Math.sin(a) * r;
      const wx = x + px * Math.cos(turn) - pz * Math.sin(turn);
      const wz = z + px * Math.sin(turn) + pz * Math.cos(turn);
      positions.push(wx, low, wz, wx, high, wz);
    }
    for (let s = 0; s < sides; s += 1) {
      const a = base + s * 2;
      const b = base + ((s + 1) % sides) * 2;
      index.push(a, a + 1, b, b, a + 1, b + 1);
      if (s > 1) index.push(base + 1, base + s * 2 + 1, base + (s - 1) * 2 + 1);
    }
  };
  for (const t of layout.trees) {
    if (Math.hypot(t.x, t.z) > reach) continue;
    const y = ground.sampleHeight(t.x, t.z);
    prism(t.x, t.z, colliderRadius(t), 6, t.yaw, 1, y - 1, y + 2.6);
  }
  for (const d of layout.deadwood) {
    const v = DEADWOOD_VARIANTS[d.variant];
    if (!v || Math.hypot(d.x, d.z) > reach) continue;
    const y = ground.sampleHeight(d.x, d.z);
    if (d.variant >= DEADWOOD_LOGS) {
      prism(d.x, d.z, v.radius * d.scale * 1.15, 6, d.yaw, 1, y - 0.5, y + v.length * d.scale);
      continue;
    }
    // A log on a slope is covered by short boxes that step down with the ground
    const length = v.length * d.scale;
    const parts = Math.max(2, Math.round(length / 1.6));
    for (let p = 0; p < parts; p += 1) {
      const along = ((p + 0.5) / parts - 0.5) * length;
      const x = d.x + Math.cos(d.yaw) * along;
      const z = d.z + Math.sin(d.yaw) * along;
      const gy = ground.sampleHeight(x, z);
      const r = v.radius * d.scale * 1.2;
      prism(x, z, r, 4, d.yaw, length / parts / (2 * r) + 0.05, gy - 0.5, gy + v.radius * d.scale * 1.6);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return [geometry];
}

/** Everything that grows: owns the plant textures, the shared wind inputs and the tree renderer. */
export class Forest {
  readonly group: THREE.Group;
  readonly trees: TreeSystem;
  readonly understory: UnderstorySystem;
  readonly uniforms: PlantUniforms;
  private readonly registry: DisposableRegistry;
  private readonly canopy: THREE.DataTexture;
  private readonly layout: ForestLayout;
  private stones: ForestStones | null = null;

  private constructor(registry: DisposableRegistry, uniforms: PlantUniforms, trees: TreeSystem, understory: UnderstorySystem, canopy: THREE.DataTexture, layout: ForestLayout) {
    this.registry = registry;
    this.uniforms = uniforms;
    this.trees = trees;
    this.understory = understory;
    this.canopy = canopy;
    this.layout = layout;
    this.group = new THREE.Group();
    this.group.name = 'Lake2100 / Vegetation';
    this.group.add(trees.group, understory.group);
  }

  static async load(
    renderer: THREE.WebGPURenderer,
    baseUrl: string,
    layout: ForestLayout,
    canopy: THREE.DataTexture,
    ground: ForestGround,
    config: VegetationConfig,
  ): Promise<Forest> {
    const registry = new DisposableRegistry();
    const loader = new KTX2Loader();
    loader.setTranscoderPath(`${baseUrl}libs/basis/`);
    loader.detectSupport(renderer);
    const load = async (url: string, colour: boolean, repeat: boolean): Promise<THREE.Texture> => {
      const tex = registry.track(await loader.loadAsync(url));
      tex.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
      tex.wrapT = tex.wrapS;
      tex.needsUpdate = true;
      return tex;
    };
    const [albedo, detail, farAlbedo, farNormal, plantAlbedo] = await Promise.all([
      load(treeAlbedoUrl, true, true),
      load(treeDetailUrl, false, true),
      load(impostorAlbedoUrl, true, false),
      load(impostorNormalUrl, false, false),
      load(plantAlbedoUrl, true, false),
    ]);
    loader.dispose();
    const uniforms = new PlantUniforms();
    const trees = registry.track(
      new TreeSystem(
        layout,
        buildTreeLibrary(),
        buildDeadwood(),
        { tree: { albedo, detail }, impostor: { albedo: farAlbedo, normal: farNormal } },
        uniforms,
        ground,
        config,
      ),
    );
    const canopyMap = { data: canopy.image.data as Uint8Array, size: CANOPY_SIZE, halfSpan: CANOPY_HALF_SPAN, stride: CANOPY_CHANNELS };
    const understory = registry.track(
      new UnderstorySystem(
        {
          library: buildUnderstoryLibrary(),
          albedo: plantAlbedo,
          canopy: { texture: canopy, halfSpan: CANOPY_HALF_SPAN },
          uniforms,
          ...plantUnderstory(layout, canopyMap, ground, UNDERGROWTH_DENSITY, UNDERGROWTH_RADIUS),
        },
        config,
        UNDERGROWTH_RADIUS + 6,
      ),
    );
    return new Forest(registry, uniforms, trees, understory, canopy, layout);
  }

  /** Loose stones share the shore boulders' granite material. */
  addStones(material: THREE.Material, ground: ForestGround): void {
    this.stones = this.registry.track(new ForestStones(this.layout, ground, material, 0.05, UNDERGROWTH_RADIUS));
    this.group.add(this.stones.mesh);
  }

  /** Mean crown cover 0..1 in the few metres around a position. */
  shadeAround(x: number, z: number): number {
    const data = this.canopy.image.data as Uint8Array;
    const scale = CANOPY_SIZE / (CANOPY_HALF_SPAN * 2);
    const cx = Math.round((x + CANOPY_HALF_SPAN) * scale);
    const cz = Math.round((z + CANOPY_HALF_SPAN) * scale);
    let sum = 0;
    for (let j = -4; j <= 4; j += 2) for (let i = -4; i <= 4; i += 2) sum += data[((cz + j) * CANOPY_SIZE + cx + i) * CANOPY_CHANNELS] ?? 0;
    return sum / (25 * 255);
  }

  setConfig(config: VegetationConfig): void {
    this.trees.setConfig(config);
    this.understory.setConfig(config);
  }

  update(camera: THREE.Camera, wind: ReadonlyWindState, timeSec: number, frozen: boolean): void {
    this.uniforms.update(camera, wind, timeSec, frozen);
    this.trees.update(camera);
    this.understory.update(camera);
    this.stones?.update(camera.position);
  }

  /**
   * Renders one hidden frame in which every detail level, shadow and reflection list draws something,
   * so no pipeline has to be built while walking.
   */
  warmUp(camera: THREE.Camera, wind: ReadonlyWindState, render: () => void): void {
    this.trees.setWarmUp(true);
    this.understory.setWarmUp(true);
    this.update(camera, wind, 0, true);
    render();
    this.trees.setWarmUp(false);
    this.understory.setWarmUp(false);
    this.update(camera, wind, 0, true);
  }

  updateShadowCascade(cascade: number, view: ShadowCascadeView): void {
    this.trees.updateShadowCascade(cascade, view);
  }

  dispose(): void {
    this.registry.dispose();
  }
}
