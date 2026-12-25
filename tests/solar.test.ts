import { describe, expect, it } from 'vitest';
import {
  computeCelestialState,
  evaluateAtmosphereState,
  SITE_LATITUDE_DEG,
  SOLSTICE_DECLINATION_DEG,
} from '../src/sky-weather/solar.ts';

describe('Solar & lunar ephemeris (46° N, 20 June summer solstice)', () => {
  it('places solar noon due south (+Z) at 90 - 46 + 23.44 = 67.44 deg altitude', () => {
    const noon = computeCelestialState(12.0);
    const expectedAlt = 90 - SITE_LATITUDE_DEG + SOLSTICE_DECLINATION_DEG;
    expect(noon.sunAltitudeDeg).toBeCloseTo(expectedAlt, 1);
    expect(noon.sunAzimuthDeg).toBeCloseTo(180, 1);
    // +Z is South, +Y is Up
    expect(noon.sunDirection.z).toBeGreaterThan(0.35);
    expect(noon.sunDirection.y).toBeGreaterThan(0.9);
    expect(Math.abs(noon.sunDirection.x)).toBeLessThan(0.01);
    expect(noon.isNightKeyLight).toBe(false);
  });

  it('places solar midnight below horizon (~-20.56 deg) and activates moon key light', () => {
    const midnight = computeCelestialState(0.0);
    const expectedAlt = -(90 - SITE_LATITUDE_DEG - SOLSTICE_DECLINATION_DEG);
    expect(midnight.sunAltitudeDeg).toBeCloseTo(expectedAlt, 1);
    expect(midnight.isNightKeyLight).toBe(true);
    // Waxing gibbous alpine summer moon sits cleanly above the horizon near midnight
    expect(midnight.moonAltitudeDeg).toBeGreaterThan(20);
    expect(midnight.moonDirection.y).toBeGreaterThan(0.34);
  });

  it('places summer solstice sunrise near 04:15 ENE and sunset near 19:45 WNW', () => {
    const sunrise = computeCelestialState(4.25);
    expect(Math.abs(sunrise.sunAltitudeDeg)).toBeLessThan(2.5);
    // ENE azimuth (~54 deg): +X (East), -Z (North)
    expect(sunrise.sunAzimuthDeg).toBeGreaterThan(45);
    expect(sunrise.sunAzimuthDeg).toBeLessThan(70);
    expect(sunrise.sunDirection.x).toBeGreaterThan(0.7);
    expect(sunrise.sunDirection.z).toBeLessThan(-0.4);

    const sunset = computeCelestialState(19.75);
    expect(Math.abs(sunset.sunAltitudeDeg)).toBeLessThan(2.5);
    // WNW azimuth (~306 deg): -X (West), -Z (North)
    expect(sunset.sunAzimuthDeg).toBeGreaterThan(290);
    expect(sunset.sunAzimuthDeg).toBeLessThan(315);
    expect(sunset.sunDirection.x).toBeLessThan(-0.7);
    expect(sunset.sunDirection.z).toBeLessThan(-0.4);
  });

  it('enforces Section 6 color discipline (rose-violet dawn/dusk, never orange-dominated, readable night)', () => {
    const dawn = evaluateAtmosphereState(5.0, 'mist');
    // Rose-violet Mie scatter at dawn has strong blue channel relative to green (never orange/yellow)
    expect(dawn.skyMieColor.b).toBeGreaterThan(dawn.skyMieColor.g);
    expect(dawn.aerialColor.b).toBeGreaterThan(dawn.aerialColor.r);
    expect(dawn.keyColor.b).toBeGreaterThan(0.75);

    const noon = evaluateAtmosphereState(12.5, 'clear');
    expect(noon.keyIntensity).toBeGreaterThan(2.5);
    expect(noon.starVisibility).toBe(0);
    expect(noon.exposure).toBeLessThan(0.95);

    const night = evaluateAtmosphereState(23.5, 'clear');
    expect(night.celestial.isNightKeyLight).toBe(true);
    expect(night.starVisibility).toBeGreaterThan(0.9);
    expect(night.moonVisibility).toBeGreaterThan(0.9);
    // Night hemisphere fill & adaptive exposure stay readable without washing out stars
    expect(night.hemiIntensity).toBeGreaterThan(0.15);
    expect(night.exposure).toBeGreaterThan(noon.exposure * 1.8);
  });
});
