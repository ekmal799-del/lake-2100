import * as THREE from 'three/webgpu';
import { MAIN_LAYER, REFLECTION_LAYER, type VegetationConfig } from '../config/types.ts';
import { DisposableRegistry } from '../core/lifecycle.ts';
import type { UnderstoryLibrary } from './generator/understory-builder.ts';
import { PlantGrid, SidePlanes } from './plant-grid.ts';
import { DrawList, PlantVertexStorage } from './plant-storage.ts';
import type { PlantUniforms } from './plant-uniforms.ts';
import { FADE_BAND, LodRange } from './tree-material.ts';
import type { UnderstoryField } from './understory-layout.ts';
import { createUnderstoryMaterial } from './understory-material.ts';

const CELL_M = 8;
/** Reeds stand tall against the water and stay visible this much further than other plants. */
const REED_RANGE = 3;

interface FieldParts {
  readonly field: UnderstoryField;
  readonly grid: PlantGrid;
  readonly nearRange: LodRange;
  readonly farRange: LodRange;
  readonly near: DrawList;
  readonly far: DrawList;
  readonly mirrored: DrawList | null;
}

export interface UnderstoryResources {
  readonly library: UnderstoryLibrary;
  readonly albedo: THREE.Texture;
  readonly canopy: { readonly texture: THREE.Texture; readonly halfSpan: number };
  readonly cover: UnderstoryField;
  readonly reeds: UnderstoryField;
  readonly uniforms: PlantUniforms;
}

/** Ground cover around the walker: two detail levels per field, dithered into each other and out. */
export class UnderstorySystem {
  readonly group = new THREE.Group();
  private readonly registry = new DisposableRegistry();
  private readonly planes = new SidePlanes();
  private readonly lists: DrawList[] = [];
  private readonly cover: FieldParts;
  private readonly reeds: FieldParts;
  private nearDistance = 15;
  private farDistance = 45;
  private full = false;

  constructor(resources: UnderstoryResources, config: VegetationConfig, extent: number) {
    this.group.name = 'Lake2100 / Undergrowth';
    const stores = resources.library.lods.map((l) => this.registry.track(new PlantVertexStorage(l.topology, l.words)));
    this.cover = this.createField('Undergrowth', resources, resources.cover, stores, extent, false);
    this.reeds = this.createField('Reeds', resources, resources.reeds, stores, extent, true);
    this.setConfig(config);
  }

  private createField(
    name: string,
    { uniforms, albedo, canopy }: UnderstoryResources,
    field: UnderstoryField,
    stores: readonly PlantVertexStorage[],
    extent: number,
    reflected: boolean,
  ): FieldParts {
    this.registry.track(field.table);
    const [fine, coarse] = stores as [PlantVertexStorage, PlantVertexStorage];
    const nearRange = new LodRange();
    const farRange = new LodRange();
    const list = (part: string, storage: PlantVertexStorage, range: LodRange, layer: number, mirrored: boolean): DrawList => {
      const material = this.registry.track(
        createUnderstoryMaterial({ name: `${name} / ${part}`, uniforms, table: field.table, storage, albedo, canopy, range, mirrored }),
      );
      const drawn = this.registry.track(new DrawList(`${name} / ${part}`, storage.index, material, Math.min(field.table.count, 24_000)));
      drawn.mesh.layers.set(layer);
      drawn.mesh.receiveShadow = layer === MAIN_LAYER;
      this.group.add(drawn.mesh);
      this.lists.push(drawn);
      return drawn;
    };
    return {
      field,
      grid: new PlantGrid(field.table, CELL_M, extent),
      nearRange,
      farRange,
      near: list('Near', fine, nearRange, MAIN_LAYER, false),
      far: list('Far', coarse, farRange, MAIN_LAYER, false),
      mirrored: reflected ? list('Mirrored', coarse, farRange, REFLECTION_LAYER, true) : null,
    };
  }

  setConfig(config: VegetationConfig): void {
    this.nearDistance = config.bladeDistance;
    this.farDistance = config.plantDistance;
    this.full = config.undergrowth === 'full';
    for (const [parts, far] of [[this.cover, this.farDistance], [this.reeds, this.farDistance * REED_RANGE]] as const) {
      parts.nearRange.set(-1e3, this.nearDistance);
      parts.farRange.set(this.nearDistance, far);
    }
  }

  setWarmUp(on: boolean): void {
    for (const list of this.lists) list.warmUp = on;
  }

  update(camera: THREE.Camera): void {
    this.planes.setFromCamera(camera);
    this.collect(this.cover, camera.position, this.farDistance);
    this.collect(this.reeds, camera.position, this.farDistance * REED_RANGE);
  }

  private collect({ field, grid, near, far, mirrored }: FieldParts, eye: THREE.Vector3, range: number): void {
    const { table } = field;
    const { planes, nearDistance } = this;
    const limit = this.full ? table.count : field.sparse;
    near.reset();
    far.reset();
    mirrored?.reset();
    grid.sortCells(eye.x, eye.z);
    // The nearest-fading plants still reach a little past the configured distance
    const cells = grid.countWithin(range * 1.6);
    for (let k = 0; k < cells; k += 1) {
      const cell = grid.nearest[k] as number;
      const seen = grid.cellVisible(cell, planes, 1);
      const seenMirrored = mirrored !== null && grid.cellVisible(cell, planes, -1);
      if (!seen && !seenMirrored) continue;
      const end = grid.start[cell + 1] as number;
      for (let j = grid.start[cell] as number; j < end; j += 1) {
        const i = grid.order[j] as number;
        if (i >= limit) break;
        const x = table.x(i);
        const y = table.y(i);
        const z = table.z(i);
        const d = Math.hypot(x - eye.x, y - eye.y, z - eye.z);
        if (d * table.rangeBias(i) > range) continue;
        const radius = Math.max(table.height[i] as number, table.reach[i] as number);
        const scaled = d * table.bias(i);
        if (seen && planes.sees(x, y, z, radius)) {
          if (scaled < nearDistance) near.push(i);
          if (scaled >= nearDistance * (1 - FADE_BAND)) far.push(i);
        }
        if (seenMirrored && scaled >= nearDistance * (1 - FADE_BAND) && planes.sees(x, -y, z, radius)) mirrored?.push(i);
      }
    }
    near.commit();
    far.commit();
    mirrored?.commit();
  }

  load(): { instances: number[]; main: number; reflection: number } {
    const { cover, reeds } = this;
    const main = [cover.near, cover.far, reeds.near, reeds.far];
    return {
      instances: main.map((l) => l.count),
      main: main.reduce((sum, l) => sum + l.triangles, 0),
      reflection: reeds.mirrored?.triangles ?? 0,
    };
  }

  dispose(): void {
    this.group.removeFromParent();
    this.registry.dispose();
  }
}
