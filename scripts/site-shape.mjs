/**
 * Analytic site plan shared by the terrain bake and the forest layout: lake outline, stream, path and
 * building plots. Changing a formula here requires re-running both bakes.
 */
export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Deterministic 2D hash + value noise + ridge fBm
export function hash2(ix, iz) {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + 1442695041;
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

export function vnoise(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

export function fbm(x, z, octaves = 5) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i += 1) {
    sum += amp * (vnoise(x * freq, z * freq) * 2 - 1);
    norm += amp;
    const nx = x * 0.8 - z * 0.6;
    const nz = x * 0.6 + z * 0.8;
    x = nx + 17.3;
    z = nz + 9.7;
    freq *= 2.04;
    amp *= 0.5;
  }
  return sum / norm;
}

/**
 * Signed distance proxy to the irregular alpine lake outline:
 * < 0 inside lake, 0 at shoreline, > 0 on land (approximate metres).
 */
export function lakeOutlineMetric(wx, wz) {
  const angle = Math.atan2(wz, wx);

  // Base 240 m E-W (rx=118) by 150 m N-S (rz=74) organic harmonics
  let rx = 117.0;
  let rz = 73.5;

  const organic =
    0.062 * Math.sin(angle * 2.0 + 0.45) +
    0.052 * Math.cos(angle * 3.0 - 0.65) +
    0.036 * Math.sin(angle * 5.0 + 1.15) +
    0.032 * fbm(wx * 0.016, wz * 0.016, 3);

  // 1. Rocky point / promontory jutting into west-northwest lake around (-88, -14)
  const dProm = Math.hypot((wx + 88) / 26, (wz + 14) / 17);
  const promPush = -0.25 * Math.exp(-dProm * dProm * 1.35);

  // 2. North-east stream inlet cove around (+84, -56)
  const dNeCove = Math.hypot((wx - 84) / 26, (wz + 56) / 22);
  const neCove = 0.23 * Math.exp(-dNeCove * dNeCove * 1.25);

  // 3. North-west sheltered reed cove around (-62, -62)
  const dNwCove = Math.hypot((wx + 62) / 30, (wz + 62) / 18);
  const nwCove = 0.17 * Math.exp(-dNwCove * dNwCove * 1.3);

  // 4. South-east shelter cove around (+92, +48)
  const dSeCove = Math.hypot((wx - 92) / 24, (wz - 48) / 19);
  const seCove = 0.16 * Math.exp(-dSeCove * dSeCove * 1.35);

  // Gentle shoreline anchoring near south building (X=-20, Z=67) without squaring the coast
  const bldgShoreMask = Math.exp(-Math.pow((wx + 20) / 36, 2) - Math.pow((wz - 67) / 20, 2));
  const radialScale = 1.0 + (organic + promPush + neCove + nwCove + seCove) * (1 - 0.35 * bldgShoreMask);

  rx *= radialScale;
  rz *= radialScale;

  const normDist = Math.hypot(wx / rx, wz / rz);
  const approxRadius = Math.hypot(rx * Math.cos(angle), rz * Math.sin(angle));
  return (normDist - 1.0) * approxRadius;
}

/**
 * Signed distance to the north-east alpine stream centerline winding from
 * (+280, -240) down into the NE cove at (+78, -50).
 */
export function streamDistanceAndT(wx, wz) {
  const dx = wx - 78;
  const dz = wz + 50;
  const dirX = 0.7071;
  const dirZ = -0.7071;
  const along = dx * dirX + dz * dirZ;
  if (along < -18 || along > 310) return { dist: 999, along };
  const t = clamp(along / 260, 0, 1);
  const perp = -dx * dirZ + dz * dirX;
  const meander = Math.sin(t * Math.PI * 3.1 + 0.4) * 16.0 * smoothstep(0, 0.25, t);
  return { dist: Math.abs(perp - meander), along };
}

/** Distance of the loop path centre line from the shoreline at a world position. */
export function pathCentreOffset(wx, wz) {
  return 10.5 + Math.sin(Math.atan2(wz, wx) * 3.0) * 1.6;
}

/** Terraces reserved for the six small dwellings on the eastern slope. */
export const DWELLING_SITES = [
  [146, -32],
  [158, -14],
  [142, 4],
  [164, 18],
  [148, 34],
  [136, 48],
];
