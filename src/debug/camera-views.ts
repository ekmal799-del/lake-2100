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
    name: 'West Boardwalk Start (ESE across lake to south shore)',
    position: [-118, 3.45, 30],
    lookAt: [-20, 4.5, 74],
    fov: 56,
  },
  {
    id: 2,
    name: 'North-West Shore looking SE across lake toward south shore',
    position: [-95, 2.95, -58],
    lookAt: [-16, 4.0, 74],
    fov: 54,
  },
  {
    id: 3,
    name: 'South Shore Bench Edge looking North across lake to ridges & towers',
    position: [-20, 3.95, 73],
    lookAt: [12, 22.0, -180],
    fov: 56,
  },
  {
    id: 4,
    name: 'South Arrival Slope looking North-West across lake',
    position: [-20, 6.8, 96],
    lookAt: [-18, 6.0, -40],
    fov: 54,
  },
  {
    id: 5,
    name: 'South Terrace Great-Room Axis looking North-East across lake',
    position: [-26, 3.95, 76],
    lookAt: [16, 12.0, -80],
    fov: 56,
  },
  {
    id: 6,
    name: 'Eastern Slope Dwelling Terraces Vantage looking West across lake',
    position: [155, 10.1, 12],
    lookAt: [-30, 5.0, 20],
    fov: 54,
  },
  {
    id: 7,
    name: 'North-East Stream Cove looking South-West across lake',
    position: [88, 6.6, -68],
    lookAt: [-18, 4.5, 42],
    fov: 55,
  },
  {
    id: 8,
    name: 'South-East Shore Approach looking West-North-West across lake',
    position: [98, 6.7, 72],
    lookAt: [-28, 5.0, 22],
    fov: 54,
  },
  {
    id: 9,
    name: 'Drone High Overview from North Ridge looking South',
    position: [20, 68, -165],
    lookAt: [-12, 2.0, 42],
    fov: 52,
  },
  {
    id: 10,
    name: 'Drone High Overview from South-West Ridge looking North-East',
    position: [-165, 92, 130],
    lookAt: [10, 8.0, -30],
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

  const rawTime = Number.parseFloat(params.get('time') ?? '6.25');
  const timeHours = Number.isFinite(rawTime) ? ((rawTime % 24) + 24) % 24 : 6.25;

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
