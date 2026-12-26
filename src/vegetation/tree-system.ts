import * as THREE from 'three/webgpu';
import type { VegetationConfig } from '../config/types.ts';
import { MAIN_LAYER, REFLECTION_LAYER, SHADOW_CASTER_MARGIN, SHADOW_LAYER_BASE } from '../config/types.ts';
import { DisposableRegistry } from '../core/lifecycle.ts';
import { VERTEX_WORDS, impostorBounds, type ForestLayout } from './forest-format.ts';
import { DEADWOOD_TOPOLOGY, DEADWOOD_VARIANTS } from './generator/deadwood.ts';
import type { TreeLibrary } from './generator/tree-builder.ts';
import { TREE_VARIANT_COUNT } from './generator/tree-species.ts';
import { createCardIndex, createImpostorMaterial, type ImpostorTextures } from './impostor-material.ts';
import { ImpostorBoundsTable, PlantInstanceTable } from './instance-table.ts';
import { DrawList, PlantVertexStorage } from './plant-storage.ts';
import type { PlantUniforms } from './plant-uniforms.ts';
import { PlantGrid, SidePlanes } from './plant-grid.ts';
import { createTreeMaterial, FADE_BAND, LodRange, type TreeTextures } from './tree-material.ts';

const IMPOSTOR_LEVEL = 3;
const MAX_CASCADES = 4;

export interface ShadowCascadeView {
  readonly light: THREE.Object3D & { readonly target: THREE.Object3D };
  readonly camera: THREE.OrthographicCamera;
}

/** Space whose contents can shade one cascade: a square prism from the light down to its receivers. */
class LightBox {
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private cx = 0;
  private cy = 0;
  private top = 0;
  private half = 0;
  private depth = 0;

  set({ light, camera }: ShadowCascadeView): void {
    this.dir.subVectors(light.position, light.target.position).normalize();
    this.right.set(0, 1, 0).cross(this.dir).normalize();
    this.up.copy(this.dir).cross(this.right);
    this.cx = light.position.dot(this.right);
    this.cy = light.position.dot(this.up);
    this.top = light.position.dot(this.dir);
    this.half = Math.max(camera.right, camera.top) + 0.5;
    // The cascade's square is as wide as the longest diagonal of its slice, which bounds the depth too
    this.depth = Math.min(camera.far, SHADOW_CASTER_MARGIN + this.half * 2);
  }

  touches(x: number, y: number, z: number, radius: number): boolean {
    const { right, up, dir } = this;
    if (Math.abs(x * right.x + y * right.y + z * right.z - this.cx) > this.half + radius) return false;
    if (Math.abs(x * up.x + y * up.y + z * up.z - this.cy) > this.half + radius) return false;
    const below = this.top - (x * dir.x + y * dir.y + z * dir.z);
    return below > -radius && below < this.depth + radius;
  }
}

/** Draws every tree, fallen trunk and stump: one instanced call per detail level and pass. */
export class TreeSystem {
  readonly group = new THREE.Group();
  readonly trees: PlantInstanceTable;
  readonly deadwood: PlantInstanceTable;
  private readonly registry = new DisposableRegistry();
  private readonly grid: PlantGrid;
  private readonly planes = new SidePlanes();
  private readonly ranges = [new LodRange(), new LodRange(), new LodRange(), new LodRange()] as const;
  private readonly reflectionNear = new LodRange();
  private readonly reflectionFar = new LodRange();
  private readonly woodRange = new LodRange();
  private readonly lists: DrawList[] = [];
  private readonly main: DrawList[] = [];
  private readonly reflectedGeometry: DrawList;
  private readonly reflectedCards: DrawList;
  private readonly wood: DrawList;
  /** [cascade][detail level]; level 0 never casts. */
  private readonly shadows: (DrawList | null)[][] = [];
  private readonly woodShadows: DrawList[] = [];
  private config: VegetationConfig;
  private readonly uniforms: PlantUniforms;
  private readonly box = new LightBox();

  constructor(
    layout: ForestLayout,
    library: TreeLibrary,
    deadwoodWords: Uint32Array,
    textures: { readonly tree: TreeTextures; readonly impostor: ImpostorTextures },
    uniforms: PlantUniforms,
    ground: { sampleHeight(x: number, z: number): number; sampleNormal(x: number, z: number): THREE.Vector3 },
    config: VegetationConfig,
  ) {
    this.uniforms = uniforms;
    this.config = config;
    this.group.name = 'Lake2100 / Forest';
    const level0 = library.lods[0];
    if (!level0) throw new Error('Tree library has no geometry');
    const size = level0.topology.vertexCount * VERTEX_WORDS;
    const bounds = Array.from({ length: TREE_VARIANT_COUNT }, (_, v) =>
      impostorBounds(level0.words.subarray(v * size, (v + 1) * size), level0.topology.vertexCount),
    );
    const groundAt = (x: number, z: number): number => ground.sampleHeight(x, z);
    this.trees = this.registry.track(
      PlantInstanceTable.fromRecords(layout.trees, groundAt, (v) => {
        const b = bounds[v];
        return { height: (b?.centreY ?? 5) * 2 + 0.3, reach: b?.halfWidth ?? 3 };
      }),
    );
    // Fallen wood follows the ground under it instead of leaning
    this.deadwood = this.registry.track(
      PlantInstanceTable.fromRecords(
        layout.deadwood,
        groundAt,
        (v) => ({ height: 1, reach: (DEADWOOD_VARIANTS[v]?.length ?? 1) / 2 }),
        (r) => {
          const n = ground.sampleNormal(r.x, r.z);
          return [n.x / n.y, n.z / n.y];
        },
      ),
    );
    this.grid = new PlantGrid(this.trees);

    const stores = library.lods.map((l) => this.registry.track(new PlantVertexStorage(l.topology, l.words)));
    const woodStore = this.registry.track(new PlantVertexStorage(DEADWOOD_TOPOLOGY, deadwoodWords));
    const boundsTable = this.registry.track(new ImpostorBoundsTable(bounds));
    const card = createCardIndex();
    const { trees, deadwood } = this;
    const material = (level: number, name: string, range: LodRange): THREE.Material =>
      this.registry.track(
        createTreeMaterial({
          name,
          uniforms,
          table: trees,
          storage: stores[level] as PlantVertexStorage,
          textures: textures.tree,
          range,
          detail: level === 0 ? 'near' : level === 1 ? 'mid' : 'far',
          ...(level > 0 ? { bounds: boundsTable } : {}),
        }),
      );
    const cards = (name: string, range: LodRange, facing: 'eye' | 'light', mirrored = false): THREE.Material =>
      this.registry.track(createImpostorMaterial({ name, uniforms, table: trees, bounds: boundsTable, textures: textures.impostor, range, facing, mirrored }));
    const woodMaterial = this.registry.track(
      createTreeMaterial({ name: 'Forest / Deadwood', uniforms, table: deadwood, storage: woodStore, textures: textures.tree, range: this.woodRange, detail: 'rigid' }),
    );

    const levelMaterials: THREE.Material[] = [];
    this.ranges.forEach((range, level) => {
      const m = level === IMPOSTOR_LEVEL ? cards('Forest / Far', range, 'eye') : material(level, `Forest / Detail${level}`, range);
      levelMaterials.push(m);
      const index = level === IMPOSTOR_LEVEL ? card : (stores[level] as PlantVertexStorage).index;
      this.main.push(this.add(`Forest / Detail${level}`, index, m, trees.count, MAIN_LAYER, true));
    });
    this.wood = this.add('Forest / Deadwood', woodStore.index, woodMaterial, deadwood.count, MAIN_LAYER, true);
    this.reflectedGeometry = this.add(
      'Forest / ReflectedNear',
      (stores[2] as PlantVertexStorage).index,
      material(2, 'Forest / ReflectedNear', this.reflectionNear),
      trees.count,
      REFLECTION_LAYER,
      false,
    );
    this.reflectedCards = this.add('Forest / ReflectedFar', card, cards('Forest / ReflectedFar', this.reflectionFar, 'eye', true), trees.count, REFLECTION_LAYER, false);

    const shadowCards = cards('Forest / ShadowCard', this.ranges[3], 'light');
    for (let c = 0; c < MAX_CASCADES; c += 1) {
      const lists: (DrawList | null)[] = [null, null, null, null];
      for (let level = 1; level <= IMPOSTOR_LEVEL; level += 1) {
        const caster = level === IMPOSTOR_LEVEL ? shadowCards : (levelMaterials[level] as THREE.Material);
        const index = level === IMPOSTOR_LEVEL ? card : (stores[level] as PlantVertexStorage).index;
        const list = this.add(`Forest / Shadow${c}.${level}`, index, caster, trees.count, SHADOW_LAYER_BASE + c, false);
        list.mesh.castShadow = true;
        lists[level] = list;
      }
      this.shadows.push(lists);
      if (c < 2) {
        const list = this.add(`Forest / WoodShadow${c}`, woodStore.index, woodMaterial, deadwood.count, SHADOW_LAYER_BASE + c, false);
        list.mesh.castShadow = true;
        this.woodShadows.push(list);
      }
    }
    this.setConfig(config);
  }

  private add(name: string, index: THREE.BufferAttribute, material: THREE.Material, capacity: number, layer: number, receive: boolean): DrawList {
    const list = this.registry.track(new DrawList(name, index, material, capacity));
    list.mesh.layers.set(layer);
    list.mesh.receiveShadow = receive;
    this.group.add(list.mesh);
    this.lists.push(list);
    return list;
  }

  setConfig(config: VegetationConfig): void {
    this.config = config;
    this.uniforms.cardShadowFrom.value = config.shadowGeometryDistances[1];
    const [a, b, c] = config.treeLodDistances;
    this.ranges[0].set(-1e3, a);
    this.ranges[1].set(a, b);
    this.ranges[2].set(b, c);
    this.ranges[3].set(c, 1e6);
    this.reflectionNear.set(-1e3, config.reflectionGeometryDistance);
    this.reflectionFar.set(config.reflectionGeometryDistance, 1e6);
    this.woodRange.set(-1e3, config.deadwoodDistance);
    for (const lists of this.shadows) for (const list of lists) if (list) this.clear(list);
    for (const list of this.woodShadows) this.clear(list);
  }

  setWarmUp(on: boolean): void {
    for (const list of this.lists) {
      list.warmUp = on;
      if (on) this.clear(list);
    }
  }

  private clear(list: DrawList): void {
    list.reset();
    list.commit();
  }

  /** Rebuilds the visible lists of the main and reflected views. Allocation-free. */
  update(camera: THREE.Camera): void {
    const { trees, grid, planes, main, config } = this;
    camera.updateMatrixWorld();
    planes.setFromCamera(camera);
    const { x: ex, y: ey, z: ez } = camera.position;
    for (const list of main) list.reset();
    this.wood.reset();
    this.reflectedGeometry.reset();
    this.reflectedCards.reset();
    const [d0, d1, d2] = config.treeLodDistances;
    const fade = 1 - FADE_BAND;
    const reflected = config.reflectionGeometryDistance;
    const { order } = grid;
    grid.sortCells(ex, ez);
    for (let k = 0; k < grid.cellCount; k += 1) {
      const cell = grid.nearest[k] as number;
      const seen = grid.cellVisible(cell, planes, 1);
      const mirrored = grid.cellVisible(cell, planes, -1);
      if (!seen && !mirrored) continue;
      const end = grid.start[cell + 1] as number;
      for (let j = grid.start[cell] as number; j < end; j += 1) {
        const i = order[j] as number;
        const x = trees.x(i);
        const y = trees.y(i);
        const z = trees.z(i);
        const top = y + (trees.height[i] as number);
        const reach = trees.reach[i] as number;
        const d = Math.hypot(x - ex, y - ey, z - ez) * trees.bias(i);
        if (seen && planes.seesColumn(x, y, top, z, reach)) {
          if (d < d0) (main[0] as DrawList).push(i);
          if (d >= d0 * fade && d < d1) (main[1] as DrawList).push(i);
          if (d >= d1 * fade && d < d2) (main[2] as DrawList).push(i);
          if (d >= d2 * fade) (main[3] as DrawList).push(i);
        }
        if (mirrored && planes.seesColumn(x, -top, -y, z, reach)) {
          if (d < reflected) this.reflectedGeometry.push(i);
          if (d >= reflected * fade) this.reflectedCards.push(i);
        }
      }
    }
    const { deadwood } = this;
    for (let i = 0; i < deadwood.count; i += 1) {
      const d = Math.hypot(deadwood.x(i) - ex, deadwood.y(i) - ey, deadwood.z(i) - ez) * deadwood.bias(i);
      if (d < config.deadwoodDistance && planes.sees(deadwood.x(i), deadwood.y(i), deadwood.z(i), (deadwood.reach[i] as number) + 0.5)) this.wood.push(i);
    }
    for (const list of main) list.commit();
    this.wood.commit();
    this.reflectedGeometry.commit();
    this.reflectedCards.commit();
  }

  /** Collects the casters of one shadow cascade: everything between the light and its slice of the view. */
  updateShadowCascade(cascade: number, view: ShadowCascadeView): void {
    const lists = this.shadows[cascade];
    if (!lists) return;
    const { trees, grid, box, config } = this;
    box.set(view);
    const eye = this.uniforms.viewPos.value;
    const [near, mid] = config.shadowGeometryDistances;
    for (const list of lists) list?.reset();
    grid.sortTowardLight(view.light.position.x - view.light.target.position.x, view.light.position.z - view.light.target.position.z);
    for (let k = 0; k < grid.cellCount; k += 1) {
      const cell = grid.towardLight[k] as number;
      const start = grid.start[cell] as number;
      const end = grid.start[cell + 1] as number;
      if (start === end) continue;
      if (!box.touches(grid.centre[cell * 3] as number, grid.centre[cell * 3 + 1] as number, grid.centre[cell * 3 + 2] as number, grid.radius[cell] as number)) continue;
      for (let j = start; j < end; j += 1) {
        const i = grid.order[j] as number;
        const half = (trees.height[i] as number) * 0.5;
        const x = trees.x(i);
        const y = trees.y(i);
        const z = trees.z(i);
        if (!box.touches(x, y + half, z, half + (trees.reach[i] as number) * 0.4)) continue;
        const d = Math.hypot(x - eye.x, y - eye.y, z - eye.z) * trees.bias(i);
        lists[d < near ? 1 : d < mid ? 2 : IMPOSTOR_LEVEL]?.push(i);
      }
    }
    for (const list of lists) list?.commit();
    const wood = this.woodShadows[cascade];
    if (!wood) return;
    wood.reset();
    for (let i = 0; i < this.deadwood.count; i += 1) {
      if (box.touches(this.deadwood.x(i), this.deadwood.y(i), this.deadwood.z(i), (this.deadwood.reach[i] as number) + 0.5)) wood.push(i);
    }
    wood.commit();
  }

  /** Triangles submitted per pass by the last culling, for the budget tests. */
  load(): { instances: number[]; main: number; reflection: number; shadow: number[] } {
    return {
      instances: this.main.map((l) => l.count),
      main: this.main.reduce((sum, l) => sum + l.triangles, this.wood.triangles),
      reflection: this.reflectedGeometry.triangles + this.reflectedCards.triangles,
      shadow: this.shadows.map((lists, c) => lists.reduce((sum, l) => sum + (l?.triangles ?? 0), this.woodShadows[c]?.triangles ?? 0)),
    };
  }

  dispose(): void {
    this.group.removeFromParent();
    this.registry.dispose();
  }
}
