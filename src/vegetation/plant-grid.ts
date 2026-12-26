import * as THREE from 'three/webgpu';
import type { PlantInstanceTable } from './instance-table.ts';

const CELL_M = 21;
const HALF_SPAN = 420;
const LIGHT_BINS = 128;
const SIDE = Math.ceil((HALF_SPAN * 2) / CELL_M);

/** Left, right, top and bottom planes of a view; near and far never matter for tall plants. */
export class SidePlanes {
  private readonly n = new Float64Array(16);
  private readonly matrix = new THREE.Matrix4();

  setFromCamera(camera: THREE.Camera): void {
    const e = this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
    for (let p = 0; p < 4; p += 1) {
      const axis = p >> 1;
      const sign = p & 1 ? 1 : -1;
      let length = 0;
      for (let c = 0; c < 4; c += 1) {
        const v = (e[c * 4 + 3] as number) + sign * (e[c * 4 + axis] as number);
        this.n[p * 4 + c] = v;
        if (c < 3) length += v * v;
      }
      const inv = 1 / Math.sqrt(length);
      for (let c = 0; c < 4; c += 1) this.n[p * 4 + c] = (this.n[p * 4 + c] as number) * inv;
    }
  }

  sees(x: number, y: number, z: number, radius: number): boolean {
    const n = this.n;
    for (let p = 0; p < 16; p += 4) {
      if ((n[p] as number) * x + (n[p + 1] as number) * y + (n[p + 2] as number) * z + (n[p + 3] as number) < -radius) return false;
    }
    return true;
  }

  /** Same test for an upright column from `low` to `high`, much tighter than a sphere for tall trees. */
  seesColumn(x: number, low: number, high: number, z: number, radius: number): boolean {
    const n = this.n;
    for (let p = 0; p < 16; p += 4) {
      const ny = n[p + 1] as number;
      if ((n[p] as number) * x + ny * (ny > 0 ? high : low) + (n[p + 2] as number) * z + (n[p + 3] as number) < -radius) return false;
    }
    return true;
  }
}

/** Plants bucketed into square cells with bounding spheres, visited nearest first. */
export class PlantGrid {
  readonly cellCount = SIDE * SIDE;
  /** `order[start[c] .. start[c + 1])` are the plants of cell c. */
  readonly start = new Uint32Array(SIDE * SIDE + 1);
  readonly order: Uint32Array;
  readonly centre = new Float32Array(SIDE * SIDE * 3);
  readonly radius = new Float32Array(SIDE * SIDE);
  /** Cells sorted by distance from the eye; near trees drawn first hide the ones behind them early. */
  readonly nearest = new Uint32Array(SIDE * SIDE);
  /** Cells sorted from the light side; casters drawn first hide most of those behind them. */
  readonly towardLight = new Uint32Array(SIDE * SIDE);
  private readonly lightCount = new Uint32Array(LIGHT_BINS + 1);
  private lightX = 0;
  private lightZ = 0;
  private readonly ringCount = new Uint32Array(SIDE * 2 + 2);
  private lastColumn = -1;
  private lastRow = -1;

  constructor(table: PlantInstanceTable) {
    this.order = new Uint32Array(table.count);
    const cellOf = (i: number): number => {
      const c = Math.min(SIDE - 1, Math.max(0, Math.floor((table.x(i) + HALF_SPAN) / CELL_M)));
      const r = Math.min(SIDE - 1, Math.max(0, Math.floor((table.z(i) + HALF_SPAN) / CELL_M)));
      return r * SIDE + c;
    };
    const counts = new Uint32Array(this.cellCount);
    for (let i = 0; i < table.count; i += 1) {
      const c = cellOf(i);
      counts[c] = (counts[c] as number) + 1;
    }
    for (let c = 0; c < this.cellCount; c += 1) this.start[c + 1] = (this.start[c] as number) + (counts[c] as number);
    const cursor = this.start.slice(0, this.cellCount);
    for (let i = 0; i < table.count; i += 1) {
      const c = cellOf(i);
      const slot = cursor[c] as number;
      this.order[slot] = i;
      cursor[c] = slot + 1;
    }
    for (let c = 0; c < this.cellCount; c += 1) {
      const from = this.start[c] as number;
      const to = this.start[c + 1] as number;
      if (from === to) continue;
      let low = Infinity;
      let high = -Infinity;
      let reach = 0;
      for (let j = from; j < to; j += 1) {
        const i = this.order[j] as number;
        low = Math.min(low, table.y(i));
        high = Math.max(high, table.y(i) + (table.height[i] as number));
        reach = Math.max(reach, table.reach[i] as number);
      }
      this.centre[c * 3] = -HALF_SPAN + ((c % SIDE) + 0.5) * CELL_M;
      this.centre[c * 3 + 1] = (low + high) / 2;
      this.centre[c * 3 + 2] = -HALF_SPAN + (Math.floor(c / SIDE) + 0.5) * CELL_M;
      this.radius[c] = Math.hypot(CELL_M * 0.7072 + reach, (high - low) / 2);
    }
  }

  /** Counting sort of the cells by ring distance; only redone when the eye enters another cell. */
  sortCells(x: number, z: number): void {
    const column = Math.floor((x + HALF_SPAN) / CELL_M);
    const row = Math.floor((z + HALF_SPAN) / CELL_M);
    if (column === this.lastColumn && row === this.lastRow) return;
    this.lastColumn = column;
    this.lastRow = row;
    const { ringCount } = this;
    ringCount.fill(0);
    const ringOf = (c: number): number =>
      Math.min(ringCount.length - 2, Math.max(Math.abs((c % SIDE) - column), Math.abs(Math.floor(c / SIDE) - row)));
    for (let c = 0; c < this.cellCount; c += 1) {
      const ring = ringOf(c) + 1;
      ringCount[ring] = (ringCount[ring] as number) + 1;
    }
    for (let i = 1; i < ringCount.length; i += 1) ringCount[i] = (ringCount[i] as number) + (ringCount[i - 1] as number);
    for (let c = 0; c < this.cellCount; c += 1) {
      const ring = ringOf(c);
      const slot = ringCount[ring] as number;
      this.nearest[slot] = c;
      ringCount[ring] = slot + 1;
    }
  }

  /** Re-sorts `towardLight` once the light has turned by more than about two degrees. */
  sortTowardLight(x: number, z: number): void {
    const length = Math.hypot(x, z) || 1;
    const dx = x / length;
    const dz = z / length;
    if (dx * this.lightX + dz * this.lightZ > 0.9994) return;
    this.lightX = dx;
    this.lightZ = dz;
    const { lightCount } = this;
    lightCount.fill(0);
    const middle = (SIDE - 1) / 2;
    const scale = (LIGHT_BINS - 1) / (SIDE * Math.SQRT2);
    const binOf = (c: number): number =>
      Math.floor((SIDE * Math.SQRT1_2 - ((c % SIDE) - middle) * dx - (Math.floor(c / SIDE) - middle) * dz) * scale);
    for (let c = 0; c < this.cellCount; c += 1) {
      const bin = binOf(c) + 1;
      lightCount[bin] = (lightCount[bin] as number) + 1;
    }
    for (let i = 1; i < lightCount.length; i += 1) lightCount[i] = (lightCount[i] as number) + (lightCount[i - 1] as number);
    for (let c = 0; c < this.cellCount; c += 1) {
      const bin = binOf(c);
      const slot = lightCount[bin] as number;
      this.towardLight[slot] = c;
      lightCount[bin] = slot + 1;
    }
  }

  /** `mirror` = -1 tests the cell's image in the lake surface instead. */
  cellVisible(cell: number, planes: SidePlanes, mirror: 1 | -1): boolean {
    if (this.start[cell] === this.start[cell + 1]) return false;
    return planes.sees(
      this.centre[cell * 3] as number,
      (this.centre[cell * 3 + 1] as number) * mirror,
      this.centre[cell * 3 + 2] as number,
      this.radius[cell] as number,
    );
  }
}
