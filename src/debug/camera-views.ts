import type { BenchmarkSceneKind, GraphicsModeId, OutputScaleOption } from '../config/types.ts';

export type WeatherId = 'clear' | 'broken-cloud' | 'overcast' | 'light-rain' | 'mist';

export interface FixedCameraView {
  readonly id: number;
  readonly name: string;
  readonly position: readonly [number, number, number];
  readonly lookAt: readonly [number, number, number];
  readonly fov: number;
}

export interface ParsedUrlParams {
  readonly viewId: number | null;
  readonly timeHours: number;
  readonly weather: WeatherId;
  readonly mode: GraphicsModeId;
  readonly scene: BenchmarkSceneKind;
  readonly outputScale: OutputScaleOption;
  readonly seed: number;
  readonly freeze: boolean;
  readonly forceWebGlQa: boolean;
  readonly benchDurationOverrideSec: number | null;
}

/**
 * Ten fixed deterministic camera views spanning the Section 3 world layout
 * (used for repeatable before/after screenshots from Phase 1 onward).
 */
export const FIXED_CAMERA_VIEWS: readonly FixedCameraView[] = [
  {
    id: 1,
    name: 'West Boardwalk Start (ESE across lake to main building)',
    position: [-118, 3.6, 30],
    lookAt: [-20, 4.0, 74],
    fov: 56,
  },
  {
    id: 2,
    name: 'North-West Shore toward South Building',
    position: [-95, 5.0, -58],
    lookAt: [-20, 4.5, 74],
    fov: 54,
  },
  {
    id: 3,
    name: 'South Shore Building Deck looking North',
    position: [-20, 4.6, 67],
    lookAt: [0, 8.0, -90],
    fov: 58,
  },
  {
    id: 4,
    name: 'South Water Court Arrival',
    position: [-20, 3.8, 96],
    lookAt: [-20, 4.5, 76],
    fov: 54,
  },
  {
    id: 5,
    name: 'Great Room Interior Axis looking North across Lake',
    position: [-26, 4.1, 76],
    lookAt: [10, 3.0, -40],
    fov: 56,
  },
  {
    id: 6,
    name: 'Eastern Slope Dwellings Vantage',
    position: [132, 11.0, 12],
    lookAt: [-25, 4.0, 45],
    fov: 54,
  },
  {
    id: 7,
    name: 'North-East Stream & Footbridge Cove',
    position: [88, 5.2, -68],
    lookAt: [-10, 3.5, 40],
    fov: 55,
  },
  {
    id: 8,
    name: 'South-East Shore Robot Shelter Approach',
    position: [98, 4.4, 72],
    lookAt: [-20, 4.0, 68],
    fov: 54,
  },
  {
    id: 9,
    name: 'Drone High Overview from North Ridge',
    position: [20, 62, -165],
    lookAt: [-15, 2.0, 45],
    fov: 52,
  },
  {
    id: 10,
    name: 'Drone High Overview from South-West',
    position: [-165, 54, 130],
    lookAt: [0, 4.0, 10],
    fov: 52,
  },
] as const;

const VALID_WEATHERS = new Set<WeatherId>([
  'clear',
  'broken-cloud',
  'overcast',
  'light-rain',
  'mist',
]);

export function parseUrlParams(search: string): ParsedUrlParams {
  const params = new URLSearchParams(search);

  const rawView = params.get('view');
  let viewId: number | null = null;
  if (rawView !== null) {
    const parsed = Number.parseInt(rawView, 10);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= FIXED_CAMERA_VIEWS.length) {
      viewId = parsed;
    }
  }

  const rawTime = Number.parseFloat(params.get('time') ?? '6.5');
  const timeHours = Number.isFinite(rawTime) ? ((rawTime % 24) + 24) % 24 : 6.5;

  const rawWeather = params.get('weather') as WeatherId | null;
  const weather: WeatherId =
    rawWeather && VALID_WEATHERS.has(rawWeather) ? rawWeather : 'mist';

  const rawMode = params.get('mode');
  const mode: GraphicsModeId = rawMode === 'quality' ? 'quality' : 'performance';

  const rawScene = params.get('scene');
  const scene: BenchmarkSceneKind =
    rawScene === 'stress' || rawScene === 'synthetic-stress'
      ? 'synthetic-stress'
      : 'simple-terrain';

  const rawOut = params.get('outputScale');
  const outputScale: OutputScaleOption = rawOut === '0.75' ? 0.75 : 1.0;

  const rawSeed = Number.parseInt(params.get('seed') ?? '42', 10);
  const seed = Number.isFinite(rawSeed) ? rawSeed : 42;

  const freezeParam = params.get('freeze');
  // Fixed views freeze motion by default unless explicitly set to freeze=0
  const freeze = freezeParam !== null ? freezeParam !== '0' && freezeParam !== 'false' : viewId !== null;

  const forceWebGlQa = params.get('backend') === 'webgl';

  const rawBenchSec = params.get('benchDuration');
  let benchDurationOverrideSec: number | null = null;
  if (rawBenchSec !== null) {
    const parsed = Number.parseFloat(rawBenchSec);
    if (Number.isFinite(parsed) && parsed >= 2 && parsed <= 600) {
      benchDurationOverrideSec = parsed;
    }
  }

  return {
    viewId,
    timeHours,
    weather,
    mode,
    scene,
    outputScale,
    seed,
    freeze,
    forceWebGlQa,
    benchDurationOverrideSec,
  };
}

export function getFixedCameraView(viewId: number): FixedCameraView | null {
  return FIXED_CAMERA_VIEWS.find((v) => v.id === viewId) ?? null;
}
