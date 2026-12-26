import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { decodeLayout } from '../src/vegetation/forest-format.ts';
import { TerrainHeightfield } from '../src/world/terrain-height.ts';

const read = (path: string): ArrayBuffer => {
  const file = readFileSync(new URL(path, import.meta.url));
  const bytes = path.endsWith('.dat') ? gunzipSync(file) : file;
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
};

/** The shipped terrain and forest layout, decoded by the game's own readers. */
export const ground = TerrainHeightfield.decode(read('../src/assets/terrain/heightfield.bin'));
export const layout = decodeLayout(read('../src/assets/forest/forest-layout.dat'));
