import type { WeatherId } from '../debug/camera-views.ts';

export type TimeSpeedMode = 'paused' | 'real' | 'fast';

export interface TimeWeatherCallbacks {
  readonly onTimeChange: (hours: number) => void;
  readonly onTimeSpeedChange: (speed: TimeSpeedMode) => void;
  readonly onWeatherChange: (weather: WeatherId) => void;
}

export interface TimeWeatherSectionHandle {
  readonly element: HTMLElement;
  syncTime(hours: number): void;
  syncSpeed(speed: TimeSpeedMode): void;
  syncWeather(weather: WeatherId): void;
}

const TIME_PRESETS: readonly { label: string; hours: number; weather?: WeatherId }[] = [
  { label: 'الفجر', hours: 5.05, weather: 'mist' },
  { label: 'الصباح', hours: 6.25, weather: 'mist' },
  { label: 'الظهر', hours: 12.5, weather: 'clear' },
  { label: 'الغسق', hours: 19.35, weather: 'broken-cloud' },
  { label: 'الليل', hours: 23.5, weather: 'clear' },
];

const WEATHER_OPTIONS: readonly { label: string; id: WeatherId }[] = [
  { label: 'ضباب صباحي', id: 'mist' },
  { label: 'صافٍ', id: 'clear' },
  { label: 'غيوم متفرقة', id: 'broken-cloud' },
  { label: 'غائم', id: 'overcast' },
];

const SPEED_OPTIONS: readonly { label: string; id: TimeSpeedMode }[] = [
  { label: 'ثابت', id: 'paused' },
  { label: 'حقيقي', id: 'real' },
  { label: 'سريع', id: 'fast' },
];

export function formatClockHours(rawHours: number): string {
  const norm = ((rawHours % 24) + 24) % 24;
  const h = Math.floor(norm);
  const m = Math.floor((norm - h) * 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Builds the Arabic RTL Time-of-Day & Sky Weather settings drawer section (Phase 2).
 * Includes 24-hour scrubber, 5 Section-6 presets, time flow speed, and weather selector.
 */
export function createTimeWeatherSection(
  initialTimeHours: number,
  initialSpeed: TimeSpeedMode,
  initialWeather: WeatherId,
  callbacks: TimeWeatherCallbacks,
): TimeWeatherSectionHandle {
  const sec = document.createElement('section');
  sec.className = 'drawer-section';

  const title = document.createElement('h3');
  title.textContent = 'الوقت والسماء (20 يونيو — 46° شمالاً)';
  sec.append(title);

  // 24-hour time slider with numeric clock readout
  const timeRow = document.createElement('label');
  timeRow.className = 'setting-row';
  const timeLabel = document.createElement('span');
  timeLabel.textContent = `الساعة: ${formatClockHours(initialTimeHours)}`;
  const timeSlider = document.createElement('input');
  timeSlider.type = 'range';
  timeSlider.min = '0';
  timeSlider.max = '24';
  timeSlider.step = '0.05';
  timeSlider.value = initialTimeHours.toFixed(2);
  timeSlider.addEventListener('input', () => {
    const val = Number.parseFloat(timeSlider.value);
    timeLabel.textContent = `الساعة: ${formatClockHours(val)}`;
    callbacks.onTimeChange(val);
  });
  timeRow.append(timeLabel, timeSlider);
  sec.append(timeRow);

  // 5 quick time presets (Dawn, Morning, Noon, Dusk, Night)
  const presetRow = document.createElement('div');
  presetRow.className = 'btn-row';
  for (const preset of TIME_PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = preset.label;
    btn.addEventListener('click', () => {
      syncTime(preset.hours);
      callbacks.onTimeChange(preset.hours);
      if (preset.weather) {
        syncWeather(preset.weather);
        callbacks.onWeatherChange(preset.weather);
      }
    });
    presetRow.append(btn);
  }
  sec.append(presetRow);

  // Time progression speed (Paused / Real-time / Fast)
  const speedRow = document.createElement('div');
  speedRow.className = 'btn-row';
  const speedBtns = new Map<TimeSpeedMode, HTMLButtonElement>();
  for (const opt of SPEED_OPTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = `الزمن: ${opt.label}`;
    btn.addEventListener('click', () => {
      syncSpeed(opt.id);
      callbacks.onTimeSpeedChange(opt.id);
    });
    speedBtns.set(opt.id, btn);
    speedRow.append(btn);
  }
  sec.append(speedRow);

  // Weather preset selector
  const weatherRow = document.createElement('div');
  weatherRow.className = 'btn-row';
  const weatherBtns = new Map<WeatherId, HTMLButtonElement>();
  for (const opt of WEATHER_OPTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = opt.label;
    btn.addEventListener('click', () => {
      syncWeather(opt.id);
      callbacks.onWeatherChange(opt.id);
    });
    weatherBtns.set(opt.id, btn);
    weatherRow.append(btn);
  }
  sec.append(weatherRow);

  const syncTime = (hours: number): void => {
    const norm = ((hours % 24) + 24) % 24;
    timeSlider.value = norm.toFixed(2);
    timeLabel.textContent = `الساعة: ${formatClockHours(norm)}`;
  };

  const syncSpeed = (speed: TimeSpeedMode): void => {
    for (const [id, btn] of speedBtns) {
      btn.classList.toggle('active-choice', id === speed);
    }
  };

  const syncWeather = (weather: WeatherId): void => {
    for (const [id, btn] of weatherBtns) {
      btn.classList.toggle('active-choice', id === weather);
    }
  };

  syncSpeed(initialSpeed);
  syncWeather(initialWeather);

  return {
    element: sec,
    syncTime,
    syncSpeed,
    syncWeather,
  };
}
