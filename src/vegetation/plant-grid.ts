import * as THREE from 'three/webgpu';
import type { PlantInstanceTable } from './instance-table.ts';

const LIGHT_BINS = 128;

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
  readonly side: number;
  readonly cellCount: number;
  /** `order[start[c] .. start[c + 1])` are the plants of cell c, lowest table index first. */
  readonly start: Uint32Array;
  readonly order: Uint32Array;
  readonly centre: Float32Array;
  readonly radius: Float32Array;
  /** Cells sorted by distance from the eye; near trees drawn first hide the ones behind them early. */
  readonly nearest: Uint32Array;
  /** Cells sorted from the light side; casters drawn first hide most of those behind them. */
  readonly towardLight: Uint32Array;
  private readonly lightCount = new Uint32Array(LIGHT_BINS + 1);
  private readonly ringCount: Uint32Array;
  private readonly cellM: number;
  private readonly halfSpan: number;
  private lightX = 0;
  private lightZ = 0;
  private lastColumn = -1;
  private lastRow = -1;

  constructor(table: PlantInstanceTable, cellM = 21, halfSpan = 420) {
    const side = Math.ceil((halfSpan * 2) / cellM);
    this.side = side;
    this.cellM = cellM;
    this.halfSpan = halfSpan;
    this.cellCount = side * side;
    this.start = new Uint32Array(this.cellCount + 1);
    this.centre = new Float32Array(this.cellCount * 3);
    this.radius = new Float32Array(this.cellCount);
    this.nearest = new Uint32Array(this.cellCount);
    this.towardLight = new Uint32Array(this.cellCount);
    this.ringCount = new Uint32Array(side * 2 + 2);
    this.order = new Uint32Array(table.count);
    const cellOf = (i: number): number => {
      const c = Math.min(side - 1, Math.max(0, Math.floor((table.x(i) + halfSpan) / cellM)));
      const r = Math.min(side - 1, Math.max(0, Math.floor((table.z(i) + halfSpan) / cellM)));
      return r * side + c;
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
      this.centre[c * 3] = -halfSpan + ((c % side) + 0.5) * cellM;
      this.centre[c * 3 + 1] = (low + high) / 2;
      this.centre[c * 3 + 2] = -halfSpan + (Math.floor(c / side) + 0.5) * cellM;
      this.radius[c] = Math.hypot(cellM * 0.7072 + reach, (high - low) / 2);
    }
  }

  /** Counting sort of the cells by ring distance; only redone when the eye enters another cell. */
  sortCells(x: number, z: number): void {
    const { side, cellM, halfSpan } = this;
    const column = Math.floor((x + halfSpan) / cellM);
    const row = Math.floor((z + halfSpan) / cellM);
    if (column === this.lastColumn && row === this.lastRow) return;
    this.lastColumn = column;
    this.lastRow = row;
    const { ringCount } = this;
    ringCount.fill(0);
    const ringOf = (c: number): number =>
      Math.min(ringCount.length - 2, Math.max(Math.abs((c % side) - column), Math.abs(Math.floor(c / side) - row)));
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

  /** Number of leading entries of `nearest` that lie within `metres` of the eye. */
  countWithin(metres: number): number {
    return this.ringCount[Math.min(this.ringCount.length - 2, Math.ceil(metres / this.cellM))] as number;
  }

  /** Re-sorts `towardLight` once the light has turned by more than about two degrees. */
  sortTowardLight(x: number, z: number): void {
    const length = Math.hypot(x, z) || 1;
    const dx = x / length;
    const dz = z / length;
    if (dx * this.lightX + dz * this.lightZ > 0.9994) return;
    this.lightX = dx;
    this.lightZ = dz;
    const { lightCount, side } = this;
    lightCount.fill(0);
    const middle = (side - 1) / 2;
    const scale = (LIGHT_BINS - 1) / (side * Math.SQRT2);
    const binOf = (c: number): number =>
      Math.floor((side * Math.SQRT1_2 - ((c % side) - middle) * dx - (Math.floor(c / side) - middle) * dz) * scale);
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
