import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import type { GraphicsModeConfig } from '../src/config/types.ts';
import { PERFORMANCE_CONFIG } from '../src/config/performance.ts';
import { QUALITY_CONFIG } from '../src/config/quality.ts';
import { FIXED_CAMERA_VIEWS } from '../src/debug/camera-views.ts';
import { CachedCSMShadowNode } from '../src/render/shadows.ts';
import { buildDeadwood } from '../src/vegetation/generator/deadwood.ts';
import { buildTreeLibrary } from '../src/vegetation/generator/tree-builder.ts';
import { createCanopyTexture } from '../src/vegetation/forest.ts';
import { buildUnderstoryLibrary } from '../src/vegetation/generator/understory-builder.ts';
import { PlantUniforms } from '../src/vegetation/plant-uniforms.ts';
import { TreeSystem } from '../src/vegetation/tree-system.ts';
import { plantUnderstory } from '../src/vegetation/understory-layout.ts';
import { UnderstorySystem } from '../src/vegetation/understory-system.ts';
import { layout, surface } from './forest-assets.ts';

const tex = new THREE.Texture();
const uniforms = new PlantUniforms();
const canopyTexture = createCanopyTexture(layout);
const planted = plantUnderstory(
  layout,
  { data: canopyTexture.image.data as Uint8Array, size: canopyTexture.image.width, halfSpan: 420, stride: 2 },
  surface,
  { sparse: 1.7, full: 2.6 },
  250,
);
const trees = new TreeSystem(
  layout,
  buildTreeLibrary(),
  buildDeadwood(),
  { tree: { albedo: tex, detail: tex }, impostor: { albedo: tex, normal: tex } },
  uniforms,
  surface,
  PERFORMANCE_CONFIG.vegetation,
);

interface Pose {
  readonly name: string;
  readonly position: readonly [number, number, number];
  readonly lookAt: readonly [number, number, number];
  readonly fov: number;
}

const understory = new UnderstorySystem(
  { library: buildUnderstoryLibrary(), albedo: tex, canopy: { texture: tex, halfSpan: 420 }, uniforms, ...planted },
  PERFORMANCE_CONFIG.vegetation,
  256,
);

/** Eye-level poses all over the walkable forest, four directions each. */
function forestPoses(): Pose[] {
  const poses: Pose[] = [];
  for (let k = 0; k < 90; k += 1) {
    const r = Math.sqrt((k + 0.5) / 90) * 215;
    const a = k * 2.39996;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const y = surface.sampleHeight(x, z);
    if (y < 0.4) continue;
    for (let d = 0; d < 4; d += 1) {
      const yaw = a + (d * Math.PI) / 2;
      poses.push({ name: `(${x.toFixed(0)}, ${z.toFixed(0)}) @${d}`, position: [x, y + 1.7, z], lookAt: [x + Math.cos(yaw), y + 1.7, z + Math.sin(yaw)], fov: 60 });
    }
  }
  return poses;
}

/** Eye-level poses around the site of the main building, which will bring its own triangles. */
function buildingPoses(): Pose[] {
  return [[-40, 70], [-20, 70], [0, 70], [-40, 82], [-20, 82], [0, 82]].flatMap(([x = 0, z = 0]) =>
    Array.from({ length: 8 }, (_, d) => {
      const y = surface.sampleHeight(x, z) + 1.7;
      const yaw = (d * Math.PI) / 4;
      return { name: `building (${x}, ${z}) @${d}`, position: [x, y, z], lookAt: [x + Math.cos(yaw), y, z + Math.sin(yaw)], fov: 60 } as const;
    }),
  );
}

function measure(mode: GraphicsModeConfig, pose: Pose): { main: number; reflection: number; shadow: number; ground: number; instances: number[] } {
  const camera = new THREE.PerspectiveCamera(pose.fov, 3392 / 2400, 0.1, 8000);
  camera.position.set(...pose.position);
  camera.lookAt(...pose.lookAt);
  camera.updateMatrixWorld();
  uniforms.viewPos.value.copy(camera.position);
  trees.update(camera);
  understory.update(camera);
  const scene = new THREE.Scene();
  const sun = new THREE.DirectionalLight();
  sun.position.set(120, 90, -70);
  scene.add(sun, sun.target);
  const csm = new CachedCSMShadowNode(sun, mode);
  csm._init({ camera, renderer: { coordinateSystem: THREE.WebGLCoordinateSystem, reversedDepthBuffer: false } });
  csm.onCascadeRefresh = (cascade, light, cam) => trees.updateShadowCascade(cascade, { light, camera: cam });
  csm.updateBefore({} as THREE.NodeFrame);
  const load = trees.load();
  return { main: load.main, reflection: load.reflection, shadow: load.shadow.reduce((a, b) => a + b, 0), ground: understory.load().main, instances: [...load.instances, ...understory.load().instances] };
}

describe('Forest geometry stays inside the Section 9 budgets', () => {
  // Tree share of the main, reflection and shadow triangle budgets in docs/RENDER-BUDGET.md
  const budgets = { performance: [500e3, 90e3, 200e3, 200e3], quality: [1000e3, 180e3, 560e3, 480e3] } as const;
  for (const mode of [PERFORMANCE_CONFIG, QUALITY_CONFIG]) {
    it(`${mode.id}: fixed views and the densest forest`, () => {
      trees.setConfig(mode.vegetation);
      understory.setConfig(mode.vegetation);
      const fixed = FIXED_CAMERA_VIEWS.map((v) => ({ name: `view ${v.id}`, position: v.position, lookAt: v.lookAt, fov: v.fov }));
      const rows = [...fixed, ...forestPoses()].map((pose) => ({ pose: pose.name, ...measure(mode, pose) }));
      if (process.env.FOREST_LOAD_REPORT) {
        const line = (r: (typeof rows)[number]): string =>
          `${r.pose}: main ${(r.main / 1e3).toFixed(0)}k [${r.instances.join(' ')}] reflection ${(r.reflection / 1e3).toFixed(0)}k shadow ${(r.shadow / 1e3).toFixed(0)}k undergrowth ${(r.ground / 1e3).toFixed(0)}k`;
        const top = [...rows].sort((a, b) => b.main + b.ground - a.main - a.ground).slice(0, 4);
        process.stdout.write(`${mode.id}\n${[...rows.slice(0, 10), ...top].map(line).join('\n')}\n`);
        const max = (key: 'main' | 'reflection' | 'shadow' | 'ground'): string => `${key} ${(Math.max(...rows.map((r) => r[key])) / 1e3).toFixed(0)}k`;
        process.stdout.write(`${mode.id} maxima: ${max('main')}, ${max('reflection')}, ${max('shadow')}, ${max('ground')}\n`);
      }
      const [main, reflection, shadow, undergrowth] = budgets[mode.id];
      expect(Math.max(...rows.map((r) => r.main))).toBeLessThan(main);
      expect(Math.max(...rows.map((r) => r.reflection))).toBeLessThan(reflection);
      expect(Math.max(...rows.map((r) => r.shadow))).toBeLessThan(shadow);
      expect(Math.max(...rows.map((r) => r.ground))).toBeLessThan(undergrowth);
    });

    it(`${mode.id}: leaves room for the main building`, () => {
      trees.setConfig(mode.vegetation);
      understory.setConfig(mode.vegetation);
      const loads = buildingPoses().map((pose) => measure(mode, pose)).map((r) => r.main + r.ground);
      if (process.env.FOREST_LOAD_REPORT) process.stdout.write(`${mode.id} at the building: ${(Math.max(...loads) / 1e3).toFixed(0)}k\n`);
      expect(Math.max(...loads)).toBeLessThan(mode.id === 'performance' ? 400e3 : 980e3);
    });
  }
});
