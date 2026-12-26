import { clamp, lerp } from '../core/math.ts';
import type { WeatherId } from '../debug/camera-views.ts';

export const SITE_LATITUDE_DEG = 46.0;
export const SOLSTICE_DECLINATION_DEG = 23.439; // 20 June summer solstice

export interface Vec3Tuple {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface CelestialState {
  readonly timeHours: number;
  readonly sunAltitudeDeg: number;
  readonly sunAzimuthDeg: number; // 0 = North (-Z), 90 = East (+X), 180 = South (+Z), 270 = West (-X)
  readonly sunDirection: Vec3Tuple;
  readonly moonAltitudeDeg: number;
  readonly moonAzimuthDeg: number;
  readonly moonDirection: Vec3Tuple;
  readonly isNightKeyLight: boolean;
}

export interface RgbTuple {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface AtmosphereLightingState {
  readonly celestial: CelestialState;
  readonly keyDirection: Vec3Tuple;
  readonly keyColor: RgbTuple;
  readonly keyIntensity: number;
  readonly hemiSkyColor: RgbTuple;
  readonly hemiGroundColor: RgbTuple;
  readonly hemiIntensity: number;
  readonly skyRayleigh: number;
  readonly skyMieCoefficient: number;
  readonly skyMieDirectionalG: number;
  readonly skyMieColor: RgbTuple;
  readonly skyAbsorptionScale: number;
  readonly cloudCoverage: number;
  readonly cloudDensity: number;
  readonly cloudElevation: number;
  readonly starVisibility: number;
  readonly moonVisibility: number;
  readonly nightSkyZenith: RgbTuple;
  readonly nightSkyHorizon: RgbTuple;
  readonly aerialColor: RgbTuple;
  readonly aerialSunGlowColor: RgbTuple;
  readonly aerialDensity: number;
  readonly mistColor: RgbTuple;
  readonly mistDensity: number;
  readonly mistHeight: number;
  readonly exposure: number;
  readonly envIntensity: number;
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function mixRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  const k = clamp(t, 0, 1);
  return {
    r: lerp(a.r, b.r, k),
    g: lerp(a.g, b.g, k),
    b: lerp(a.b, b.b, k),
  };
}

function altAzToDir(altRad: number, azRad: number): Vec3Tuple {
  const cosAlt = Math.cos(altRad);
  return {
    x: cosAlt * Math.sin(azRad), // +X = East
    y: Math.sin(altRad), // +Y = Up
    z: -cosAlt * Math.cos(azRad), // +Z = South, -Z = North
  };
}

/**
 * Computes physically accurate solar and lunar directions for Lake 2100:
 * 46° N latitude, 20 June (summer solstice).
 * Coordinate frame: +X East, +Z South, +Y Up.
 */
export function computeCelestialState(rawTimeHours: number): CelestialState {
  const timeHours = ((rawTimeHours % 24) + 24) % 24;
  const lat = SITE_LATITUDE_DEG * DEG2RAD;
  const dec = SOLSTICE_DECLINATION_DEG * DEG2RAD;
  const hourAngle = (timeHours - 12.0) * 15.0 * DEG2RAD;

  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinDec = Math.sin(dec);
  const cosDec = Math.cos(dec);

  const sinAlt = clamp(sinLat * sinDec + cosLat * cosDec * Math.cos(hourAngle), -1, 1);
  const altRad = Math.asin(sinAlt);
  const cosAlt = Math.max(1e-5, Math.cos(altRad));

  const cosAz = clamp((sinDec - sinLat * sinAlt) / (cosLat * cosAlt), -1, 1);
  const sinAz = clamp((-cosDec * Math.sin(hourAngle)) / cosAlt, -1, 1);
  let azRad = Math.atan2(sinAz, cosAz);
  if (azRad < 0) azRad += Math.PI * 2;

  const sunDirection = altAzToDir(altRad, azRad);
  const sunAltitudeDeg = altRad * RAD2DEG;
  const sunAzimuthDeg = azRad * RAD2DEG;

  // Waxing gibbous alpine summer moon (declination -10.5 deg -> ~30 deg SE at 23:30)
  const moonDec = -10.5 * DEG2RAD;
  const moonHourAngle = hourAngle + Math.PI - 0.62;
  const sinMAlt = clamp(
    sinLat * Math.sin(moonDec) + cosLat * Math.cos(moonDec) * Math.cos(moonHourAngle),
    -1,
    1,
  );
  const mAltRad = Math.asin(sinMAlt);
  const cosMAlt = Math.max(1e-5, Math.cos(mAltRad));
  const cosMAz = clamp((Math.sin(moonDec) - sinLat * sinMAlt) / (cosLat * cosMAlt), -1, 1);
  const sinMAz = clamp((-Math.cos(moonDec) * Math.sin(moonHourAngle)) / cosMAlt, -1, 1);
  let mAzRad = Math.atan2(sinMAz, cosMAz);
  if (mAzRad < 0) mAzRad += Math.PI * 2;

  const moonDirection = altAzToDir(mAltRad, mAzRad);

  return {
    timeHours,
    sunAltitudeDeg,
    sunAzimuthDeg,
    sunDirection,
    moonAltitudeDeg: mAltRad * RAD2DEG,
    moonAzimuthDeg: mAzRad * RAD2DEG,
    moonDirection,
    isNightKeyLight: sunAltitudeDeg < -1.5,
  };
}

/**
 * Evaluates physically grounded alpine atmosphere, lighting, mist, and exposure
 * strictly obeying Section 6 color discipline:
 * - Natural greens, blue-greys, stone; NEVER orange/yellow-dominated frames.
 * - Dawn and dusk lean rose and soft violet with gentle warmth only near the sun.
 * - Night retains crisp deep alpine navy sky, bright stars/moon, and readable shadows.
 */
export function evaluateAtmosphereState(
  timeHours: number,
  weather: WeatherId,
): AtmosphereLightingState {
  const celestial = computeCelestialState(timeHours);
  const alt = celestial.sunAltitudeDeg;

  const dayFactor = smoothstep(-2.0, 14.0, alt);
  const highNoonFactor = smoothstep(18.0, 58.0, alt);
  const twilightBand = smoothstep(-10.0, 1.5, alt) * (1.0 - smoothstep(4.0, 18.0, alt));
  const nightFactor = 1.0 - smoothstep(-9.0, 2.0, alt);

  const isOvercast = weather === 'overcast' || weather === 'light-rain';
  const isMist = weather === 'mist';
  const isBroken = weather === 'broken-cloud';

  const weatherCloudCov = isOvercast ? 0.72 : isBroken ? 0.42 : isMist ? 0.22 : 0.16;
  const weatherCloudDen = isOvercast ? 0.56 : isBroken ? 0.38 : 0.26;
  const weatherSunAtten =
    weather === 'light-rain' ? 0.32 : weather === 'overcast' ? 0.44 : isMist ? 0.92 : 1.0;

  let keyDirection: Vec3Tuple;
  let keyColor: RgbTuple;
  let keyIntensity: number;

  if (!celestial.isNightKeyLight) {
    keyDirection = {
      x: celestial.sunDirection.x,
      y: Math.max(0.06, celestial.sunDirection.y),
      z: celestial.sunDirection.z,
    };
    const horizonRose: RgbTuple = { r: 0.96, g: 0.82, b: 0.85 };
    const morningIvory: RgbTuple = { r: 0.98, g: 0.95, b: 0.92 };
    const noonWhite: RgbTuple = { r: 0.98, g: 0.99, b: 1.0 };
    const lowToMid = mixRgb(horizonRose, morningIvory, smoothstep(0.0, 15.0, alt));
    keyColor = mixRgb(lowToMid, noonWhite, highNoonFactor);
    // Strong direct sunlight gives crisp alpine ridge relief & shadow definition under 0.44..0.68 exposure.
    // The high-sun term keeps direct light well above sky fill, as on a real clear day; without it open
    // slopes read as overcast. Dawn and dusk (sun below 8 deg) are untouched.
    const baseSunPower =
      lerp(0.95, 3.4, smoothstep(-1.5, 16.0, alt)) +
      smoothstep(8.0, 38.0, alt) * 2.4 +
      highNoonFactor * 1.1;
    keyIntensity = baseSunPower * weatherSunAtten;
  } else {
    keyDirection = {
      x: celestial.moonDirection.x,
      y: Math.max(0.2, celestial.moonDirection.y),
      z: celestial.moonDirection.z,
    };
    keyColor = { r: 0.62, g: 0.76, b: 0.98 };
    const moonElevScale = smoothstep(-2.0, 24.0, celestial.moonAltitudeDeg);
    keyIntensity = (0.36 + 0.28 * moonElevScale) * (isOvercast ? 0.5 : 1.0);
  }

  // Restrained hemisphere ambient fill (keeps shadows readable — never crushed black at night!)
  const nightHemiSky: RgbTuple = { r: 0.13, g: 0.21, b: 0.36 };
  const twilightHemiSky: RgbTuple = { r: 0.42, g: 0.45, b: 0.66 };
  const dayHemiSky: RgbTuple = { r: 0.48, g: 0.64, b: 0.86 };
  let hemiSkyColor = mixRgb(nightHemiSky, dayHemiSky, dayFactor);
  hemiSkyColor = mixRgb(hemiSkyColor, twilightHemiSky, twilightBand * 0.72);

  const nightHemiGround: RgbTuple = { r: 0.055, g: 0.075, b: 0.105 };
  const dayHemiGround: RgbTuple = { r: 0.16, g: 0.19, b: 0.15 };
  const hemiGroundColor = mixRgb(nightHemiGround, dayHemiGround, dayFactor);
  const hemiIntensity = lerp(0.38, 0.48, dayFactor) * (isOvercast ? 1.25 : 1.0);

  // SkyMesh scattering parameters tuned for crisp deep alpine blue at noon & rose-violet at dawn/dusk
  const skyRayleigh = lerp(1.3, 2.75, dayFactor) + twilightBand * 0.6;
  const skyMieCoefficient =
    (isMist ? 0.0032 : isOvercast ? 0.0048 : 0.0014) * lerp(0.8, 1.15, twilightBand);
  const skyMieDirectionalG = lerp(0.85, 0.78, highNoonFactor);
  const skyMieColor: RgbTuple = mixRgb(
    { r: 0.48, g: 0.66, b: 0.98 },
    { r: 0.84, g: 0.62, b: 0.81 },
    twilightBand,
  );
  const skyAbsorptionScale = lerp(1.35, 2.5, twilightBand);

  // Deep crisp alpine midnight navy sky (stars & horizon mountain silhouettes read with clarity)
  const nightSkyZenith: RgbTuple = { r: 0.0035, g: 0.0075, b: 0.02 };
  const nightSkyHorizon: RgbTuple = { r: 0.018, g: 0.032, b: 0.06 };

  // Aerial perspective over 400 m .. 4 km layered ridges (matches calibrated SkyMesh horizon radiance)
  const nightAerial: RgbTuple = { r: 0.018, g: 0.031, b: 0.056 };
  const twilightAerial: RgbTuple = { r: 0.36, g: 0.37, b: 0.52 };
  const morningAerial: RgbTuple = { r: 0.46, g: 0.58, b: 0.72 };
  const noonAerial: RgbTuple = { r: 0.52, g: 0.68, b: 0.88 };
  let aerialColor = mixRgb(nightAerial, mixRgb(morningAerial, noonAerial, highNoonFactor), dayFactor);
  aerialColor = mixRgb(aerialColor, twilightAerial, twilightBand * 0.84);

  const aerialSunGlowColor: RgbTuple = mixRgb(
    { r: 0.72, g: 0.8, b: 0.92 },
    { r: 0.92, g: 0.7, b: 0.78 },
    twilightBand,
  );

  const aerialDensity = isOvercast ? 0.00042 : isMist ? 0.00028 : 0.00016;

  // Delicate low lake mist (Y = 0..8.5 m): clings subtly over water without washing out entire hills
  const morningMistBias = smoothstep(-4.0, 8.0, alt) * (1.0 - smoothstep(16.0, 34.0, alt));
  const mistDensity = isMist
    ? lerp(0.00055, 0.00135, Math.max(morningMistBias, nightFactor * 0.25))
    : weather === 'clear'
      ? 0.00012 * morningMistBias
      : 0.00045 * morningMistBias;
  const mistHeight = isMist ? 8.5 : 6.0;
  const mistColor = mixRgb(aerialColor, { r: 0.72, g: 0.78, b: 0.85 }, 0.3 * dayFactor);

  // Calibrated AgX exposure for Three.js r188 SkyMesh HDR radiance:
  // Noon 0.44 (rich cerulean sky, zero whiteout), Morning 0.58, Dawn/Dusk 0.70, Night 0.98
  const exposure = lerp(0.98, lerp(0.58, 0.44, highNoonFactor), dayFactor) + twilightBand * 0.14;
  // Restrained PMREM envIntensity prevents HDR SkyMesh IBL from bleaching shaded terrain & timber
  const envIntensity = lerp(0.28, lerp(0.38, 0.32, highNoonFactor), dayFactor);

  return {
    celestial,
    keyDirection,
    keyColor,
    keyIntensity,
    hemiSkyColor,
    hemiGroundColor,
    hemiIntensity,
    skyRayleigh,
    skyMieCoefficient,
    skyMieDirectionalG,
    skyMieColor,
    skyAbsorptionScale,
    cloudCoverage: weatherCloudCov,
    cloudDensity: weatherCloudDen,
    cloudElevation: isOvercast ? 0.38 : 0.56,
    starVisibility: smoothstep(-1.0, -9.5, alt) * (isOvercast ? 0.18 : 1.0),
    moonVisibility:
      smoothstep(10.0, -3.5, alt) *
      smoothstep(-2.0, 6.0, celestial.moonAltitudeDeg) *
      (isOvercast ? 0.35 : 1.0),
    nightSkyZenith,
    nightSkyHorizon,
    aerialColor,
    aerialSunGlowColor,
    aerialDensity,
    mistColor,
    mistDensity,
    mistHeight,
    exposure,
    envIntensity,
  };
}
