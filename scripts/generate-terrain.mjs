import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Deterministic Lake 2100 Terrain Baker:
 * Generates a 1024x1024 heightfield over [-420, +420] m (840 m x 840 m, 0.82 m/texel)
 * following every Section 3 world layout requirement:
 * - Irregular alpine lake (~240 m E-W x 150 m N-S, max depth -9 m) with coves,
 *   west-northwest rocky promontory, north-west shallow reed shelf, NE stream cove.
 * - South shore main building bench (X -43..+3, Z 68..84, Y ~ 2.25 m) dropping into water north of Z=66.
 * - West shore boardwalk start landing (-118, 30, Y ~ 1.45 m) looking ESE at the south building.
 * - Gently terraced ~670 m lakeside loop path bed.
 * - Incised NE rocky mountain stream gully feeding the north-east cove.
 * - Surrounding alpine valley hills rising to ~60 m within 400 m (broad valley floor, local
 *   granite cliff bands, north saddle towards the far towers), sculpted by 480,000
 *   particle-based hydraulic erosion droplets + thermal talus relaxation.
 * - Outputs (src/assets/terrain, content-hashed by Vite so devices never keep a stale bake):
 *     heightfield.bin (1024x1024 Uint16, range [MIN_H, MAX_H] = TERRAIN_MIN_H/MAX_H in terrain-height.ts)
 *     terrain-splat.ktx2 (R=moisture/flow, G=sediment, B=path, A=cavityAO)
 *     terrain-macro-normal.ktx2 (world-space eroded macro normals)
 * - Tools: KTX_BIN (default: `ktx` from KTX-Software 4.4.2 on PATH), python3 with Pillow.
 */

const SIZE = 1024;
const WORLD_SPAN = 840; // [-420, +420] m
const HALF_SPAN = WORLD_SPAN * 0.5;
const CELL_SIZE = WORLD_SPAN / (SIZE - 1);
const MIN_H = -12.0;
const MAX_H = 72.0;

const KTX_BIN = process.env.KTX_BIN || 'ktx';
const OUT_DIR = path.resolve(process.env.TERRAIN_OUT_DIR || 'src/assets/terrain');
const SCRATCH_DIR = path.resolve(
  process.env.TERRAIN_SCRATCH_DIR || path.join(os.tmpdir(), 'lake-2100-terrain-bake'),
);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Deterministic 2D hash + value noise + ridge fBm
function hash2(ix, iz) {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + 1442695041;
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function vnoise(x, z) {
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

function fbm(x, z, octaves = 5) {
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

function ridgedFbm(x, z, octaves = 5, sharpness = 2.35) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  let weight = 1.0;
  for (let i = 0; i < octaves; i += 1) {
    const raw = 1 - Math.abs(vnoise(x * freq, z * freq) * 2 - 1);
    const n = Math.pow(raw, sharpness) * weight;
    // Musgrave-style ridge weighting concentrates crisp secondary crags along main arêtes
    weight = clamp(n * 1.85, 0.25, 1.0);
    sum += amp * n;
    norm += amp;
    const nx = x * 0.8 - z * 0.6;
    const nz = x * 0.6 + z * 0.8;
    x = nx + 31.1;
    z = nz + 13.7;
    freq *= 2.12;
    amp *= 0.5;
  }
  return sum / norm;
}

/** Rolls summits off smoothly so peaks settle just above 60 m instead of being cut flat. */
function softSummit(h) {
  const knee = 46;
  const room = 19;
  return h <= knee ? h : knee + room * (1 - Math.exp(-(h - knee) / room));
}

/**
 * Signed distance proxy to the irregular alpine lake outline:
 * < 0 inside lake, 0 at shoreline, > 0 on land (approximate metres).
 */
function lakeOutlineMetric(wx, wz) {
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
function streamDistanceAndT(wx, wz) {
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

function buildBaseTerrain() {
  const heights = new Float32Array(SIZE * SIZE);
  const pathMask = new Float32Array(SIZE * SIZE);
  const protectMask = new Float32Array(SIZE * SIZE);
  const streamMask = new Float32Array(SIZE * SIZE);
  const cliffMask = new Float32Array(SIZE * SIZE);

  for (let gz = 0; gz < SIZE; gz += 1) {
    const wz = -HALF_SPAN + gz * CELL_SIZE;
    for (let gx = 0; gx < SIZE; gx += 1) {
      const wx = -HALF_SPAN + gx * CELL_SIZE;
      const idx = gz * SIZE + gx;

      const shoreDist = lakeOutlineMetric(wx, wz);

      let h = 0;
      if (shoreDist < 0) {
        const depthT = clamp(-shoreDist / 68, 0, 1);
        h = -9.0 * Math.pow(depthT, 1.38);

        // Shallow reed-bed shelf in NW bay (-82..-28, -74..-44) -> stays -0.15..-1.1 m
        const reedShelf =
          Math.exp(-Math.pow((wx + 56) / 30, 2) - Math.pow((wz + 58) / 16, 2)) *
          smoothstep(-28, -2, shoreDist);
        h = h * (1 - 0.78 * reedShelf) - 0.45 * reedShelf;
        h += fbm(wx * 0.04, wz * 0.04, 3) * 0.35 * smoothstep(0, -8, shoreDist);
        protectMask[idx] = 1.0;
      } else {
        // Anisotropic glacial alpine valley geology (NO circular crater rim!)
        // Domain-warp coordinates for natural curved geological ridges and glacial spurs
        const warpX = wx + fbm(wx * 0.0028 + 1.4, wz * 0.0028 - 3.2, 3) * 75.0;
        const warpZ = wz + fbm(wx * 0.0028 - 5.1, wz * 0.0028 + 2.7, 3) * 75.0;

        // Broad valley floor, then a rise to ~60 m at 300-400 m modulated by asymmetric spurs & passes
        const riseNear = smoothstep(0, 26, shoreDist) * 2.2;
        const slopeBase = Math.pow(clamp((shoreDist - 8) / 295, 0, 1.4), 1.35) * 15.0;

        // Asymmetric alpine massifs:
        // - South-southeast massif behind main building
        // - North-west & north-east flanking ridges framing a north saddle toward far towers
        // - Broad forested eastern hillside for the 6 dwellings
        const sMassif =
          Math.exp(-Math.pow((warpX - 15) / 230, 2) - Math.pow((warpZ - 285) / 140, 2)) * 19.0;
        const nwMassif =
          Math.exp(-Math.pow((warpX + 235) / 170, 2) - Math.pow((warpZ + 240) / 150, 2)) * 21.0;
        const neMassif =
          Math.exp(-Math.pow((warpX - 260) / 155, 2) - Math.pow((warpZ + 200) / 150, 2)) * 18.0;
        const swShoulder =
          Math.exp(-Math.pow((warpX + 265) / 160, 2) - Math.pow((warpZ - 175) / 145, 2)) * 13.0;
        const eastHill =
          Math.exp(-Math.pow((warpX - 285) / 150, 2) - Math.pow((warpZ - 25) / 185, 2)) * 13.0;

        // Chiseled alpine ridge spines, sharp granite rock spurs & micro cliff relief
        const spine = ridgedFbm(warpX * 0.0044 + 2.3, warpZ * 0.0044 - 1.7, 5, 2.1) * 47.0;
        const cragRibs = ridgedFbm(warpX * 0.0115 - 4.1, warpZ * 0.0115 + 3.2, 5, 2.6) * 9.0;
        const fineCrags = ridgedFbm(wx * 0.028 + 1.9, wz * 0.028 - 2.6, 4, 2.4) * 3.1;
        const midDetail = fbm(wx * 0.014, wz * 0.014, 4) * 3.8;
        const microDetail = fbm(wx * 0.048, wz * 0.048, 3) * 0.85;

        // Low pass on the north axis so the 1.6 km ridge and its three towers read from the south shore
        const northSaddle =
          1 - 0.5 * Math.exp(-Math.pow((wx + 12) / 78, 2)) * smoothstep(-95, -230, wz);

        const hillBlend = smoothstep(14, 165, shoreDist);
        const upperCragBlend = smoothstep(30, 125, shoreDist);
        const massifSum = (sMassif + nwMassif + neMassif + swShoulder + eastHill + spine) * hillBlend;

        // Eastern apron: the hillside starts right behind the path so dwellings can sit into a real slope
        const eastApron =
          smoothstep(15, 62, shoreDist) *
          smoothstep(70, 125, wx) *
          Math.exp(-Math.pow((wz - 6) / 70, 2)) *
          10.0;

        h =
          riseNear +
          eastApron +
          (slopeBase + massifSum + cragRibs * upperCragBlend) * northSaddle +
          fineCrags * upperCragBlend +
          midDetail * hillBlend +
          microDetail * smoothstep(2, 16, shoreDist);

        // Granite cliff bands in ~120 m patches: steep risers between vegetated ledges. They keep real
        // rock faces in the landscape at 60 m, where a uniformly lowered massif would turn into soft downs.
        const cliffPatch =
          smoothstep(0.46, 0.68, vnoise(warpX * 0.0088 + 11.3, warpZ * 0.0088 - 7.9)) * upperCragBlend;
        if (cliffPatch > 0.01) {
          const bandH = 10.5;
          const level = h / bandH + fbm(wx * 0.011 + 4.4, wz * 0.011 - 6.1, 3) * 0.85;
          const frac = level - Math.floor(level);
          h += (smoothstep(0.3, 0.66, frac) - frac) * bandH * 0.85 * cliffPatch;
          cliffMask[idx] = cliffPatch;
        }

        // Subtle glacial bedrock strata terracing on steeper high rock slopes (>18 m)
        const strataMask = smoothstep(18, 44, h) * upperCragBlend;
        if (strataMask > 0.01) {
          const strataPhase = h * 0.34 + fbm(wx * 0.018, wz * 0.018, 2) * 1.4;
          h += Math.sin(strataPhase) * 0.72 * strataMask;
        }
        h = softSummit(h);

        // Rocky promontory bluff at (-88, -14): granite shoulder plunging cleanly into lake
        const dProm = Math.hypot((wx + 94) / 22, (wz + 14) / 15);
        h += Math.exp(-dProm * dProm) * 5.2 * smoothstep(0, 7, shoreDist);

        protectMask[idx] = smoothstep(14, 0, shoreDist) * 0.72;
      }

      // Carve north-east stream gully
      const st = streamDistanceAndT(wx, wz);
      if (st.dist < 28 && st.along > -12) {
        const gullyW = 8.0 + smoothstep(0, 200, st.along) * 6.5;
        const channelCut = Math.exp(-Math.pow(st.dist / gullyW, 2)) * smoothstep(-12, 16, st.along);
        const bedTarget = Math.max(-0.5, (st.along / 260) * 28.0 - 0.8);
        h = h * (1 - 0.68 * channelCut) + bedTarget * (0.68 * channelCut) - 1.5 * channelCut;
        streamMask[idx] = Math.exp(-Math.pow(st.dist / 5.2, 2)) * smoothstep(-6, 12, st.along);
        protectMask[idx] = Math.max(protectMask[idx], channelCut * 0.85);
      }

      // Gently grade ~670 m lakeside loop path bed (shoreDist ~ 8..13 m around lake)
      const pathCenter = 10.5 + Math.sin(Math.atan2(wz, wx) * 3.0) * 1.6;
      const pathDist = Math.abs(shoreDist - pathCenter);
      if (pathDist < 4.5 && shoreDist > 3.0) {
        const inBldgFootprint = wx > -45 && wx < 5 && wz > 65 && wz < 87;
        if (!inBldgFootprint) {
          const pWeight = smoothstep(4.5, 1.4, pathDist);
          const targetPathH = clamp(h * 0.55 + 1.65 * 0.45, 1.25, 4.2);
          h = h * (1 - pWeight * 0.65) + targetPathH * (pWeight * 0.65);
          pathMask[idx] = smoothstep(2.6, 0.9, pathDist);
          protectMask[idx] = Math.max(protectMask[idx], pWeight * 0.9);
        }
      }

      // Grade South Shore Main Building bench strictly on dry ground (Z 71..85) so waterline curves organically
      if (shoreDist > 2.0) {
        const bxDist = Math.max(0, Math.max(-43 - wx, wx - 3));
        const bzDist = Math.max(0, Math.max(71 - wz, wz - 85));
        const bDist = Math.hypot(bxDist, bzDist);
        if (bDist < 16) {
          const w = smoothstep(16, 2.5, bDist) * smoothstep(2.0, 5.5, shoreDist);
          h = h * (1 - w) + 2.25 * w;
          protectMask[idx] = Math.max(protectMask[idx], w);
        }
      }

      // Grade West Shore Start Landing (-118, 30, Y = 1.45 m)
      const sDist = Math.hypot(wx + 118, wz - 30);
      if (sDist < 14 && shoreDist > 1.0) {
        const w = smoothstep(14, 3.0, sDist) * smoothstep(1.0, 4.0, shoreDist);
        h = h * (1 - w) + 1.45 * w;
        pathMask[idx] = Math.max(pathMask[idx], smoothstep(7, 2.5, sDist));
        protectMask[idx] = Math.max(protectMask[idx], w);
      }

      // Six subtle eastern-slope natural terraces for Phase 5 small dwellings (X 138..178, Z -36..+48)
      const dwellingSites = [
        [146, -32],
        [158, -14],
        [142, 4],
        [164, 18],
        [148, 34],
        [136, 48],
      ];
      for (const [dx0, dz0] of dwellingSites) {
        const dd = Math.hypot(wx - dx0, wz - dz0);
        if (dd < 11) {
          const w = smoothstep(11, 4.0, dd) * 0.45;
          const shelfH = clamp(h, 5.0, 18.0);
          h = h * (1 - w) + shelfH * w;
        }
      }

      // Runoff leaving the map has nowhere to deposit and would dig pits into the border that the
      // far-ridge skirt stitches onto, so erosion fades out over the last 34 m.
      const edgeDist = HALF_SPAN - Math.max(Math.abs(wx), Math.abs(wz));
      protectMask[idx] = Math.max(protectMask[idx], smoothstep(40, 6, edgeDist));

      heights[idx] = clamp(h, MIN_H + 0.2, MAX_H - 0.5);
    }
  }

  return { heights, pathMask, protectMask, streamMask, cliffMask };
}

function createPrng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Real particle-based hydraulic erosion (480,000 droplets) + thermal talus relaxation.
 * Carves realistic dendritic gullies and deposits alluvial gravel fans at slope bases.
 */
function runHydraulicAndThermalErosion(heights, protectMask, cliffMask) {
  const flowAccum = new Float32Array(SIZE * SIZE);
  const sedimentDeposit = new Float32Array(SIZE * SIZE);
  const rand = createPrng(210002);

  // Precompute circular erosion brush (radius 3 cells)
  const brushRadius = 3;
  const brushOffsets = [];
  let weightSum = 0;
  for (let dz = -brushRadius; dz <= brushRadius; dz += 1) {
    for (let dx = -brushRadius; dx <= brushRadius; dx += 1) {
      const dist = Math.hypot(dx, dz);
      if (dist < brushRadius) {
        const w = 1 - dist / brushRadius;
        brushOffsets.push([dx, dz, w]);
        weightSum += w;
      }
    }
  }
  for (const b of brushOffsets) b[2] /= weightSum;

  const droplets = 480_000;
  const maxSteps = 92;
  const inertia = 0.06;
  const sedimentCapacityFactor = 4.6;
  const minSedimentCapacity = 0.014;
  const erodeSpeed = 0.34;
  const depositSpeed = 0.24;
  const evaporateSpeed = 0.012;
  const gravity = 4.2;

  for (let d = 0; d < droplets; d += 1) {
    let posX = 4 + rand() * (SIZE - 9);
    let posZ = 4 + rand() * (SIZE - 9);
    let dirX = 0;
    let dirZ = 0;
    let speed = 1.0;
    let water = 1.0;
    let sediment = 0.0;

    for (let step = 0; step < maxSteps; step += 1) {
      const ix = Math.floor(posX);
      const iz = Math.floor(posZ);
      if (ix < 3 || ix >= SIZE - 4 || iz < 3 || iz >= SIZE - 4) break;

      const fx = posX - ix;
      const fz = posZ - iz;
      const idx00 = iz * SIZE + ix;
      const h00 = heights[idx00];
      const h10 = heights[idx00 + 1];
      const h01 = heights[idx00 + SIZE];
      const h11 = heights[idx00 + SIZE + 1];

      // Stop if droplet enters lake surface
      const curH =
        h00 * (1 - fx) * (1 - fz) +
        h10 * fx * (1 - fz) +
        h01 * (1 - fx) * fz +
        h11 * fx * fz;
      if (curH <= 0.1) break;

      const gradX = (h10 - h00) * (1 - fz) + (h11 - h01) * fz;
      const gradZ = (h01 - h00) * (1 - fx) + (h11 - h10) * fx;

      dirX = dirX * inertia - gradX * (1 - inertia);
      dirZ = dirZ * inertia - gradZ * (1 - inertia);
      const len = Math.hypot(dirX, dirZ);
      if (len < 1e-5) {
        const a = rand() * Math.PI * 2;
        dirX = Math.cos(a);
        dirZ = Math.sin(a);
      } else {
        dirX /= len;
        dirZ /= len;
      }

      const newX = posX + dirX;
      const newZ = posZ + dirZ;
      const nix = Math.floor(newX);
      const niz = Math.floor(newZ);
      if (nix < 3 || nix >= SIZE - 4 || niz < 3 || niz >= SIZE - 4) break;

      const nfx = newX - nix;
      const nfz = newZ - niz;
      const nidx = niz * SIZE + nix;
      const newH =
        heights[nidx] * (1 - nfx) * (1 - nfz) +
        heights[nidx + 1] * nfx * (1 - nfz) +
        heights[nidx + SIZE] * (1 - nfx) * nfz +
        heights[nidx + SIZE + 1] * nfx * nfz;

      const deltaH = newH - curH;
      const prot = protectMask[idx00];
      const allow = 1 - prot;

      flowAccum[idx00] += water * 0.08;

      const capacity = Math.max(-deltaH * speed * water * sedimentCapacityFactor, minSedimentCapacity);
      if (sediment > capacity || deltaH > 0) {
        const amountToDeposit =
          deltaH > 0 ? Math.min(deltaH, sediment) : (sediment - capacity) * depositSpeed;
        const dep = amountToDeposit * allow;
        sediment -= amountToDeposit;
        heights[idx00] += dep * (1 - fx) * (1 - fz);
        heights[idx00 + 1] += dep * fx * (1 - fz);
        heights[idx00 + SIZE] += dep * (1 - fx) * fz;
        heights[idx00 + SIZE + 1] += dep * fx * fz;
        sedimentDeposit[idx00] += dep * 1.4;
      } else {
        const amountToErode = Math.min((capacity - sediment) * erodeSpeed, -deltaH) * allow;
        for (const [bx, bz, bw] of brushOffsets) {
          const ex = ix + bx;
          const ez = iz + bz;
          const eIdx = ez * SIZE + ex;
          const localAllow = 1 - protectMask[eIdx];
          const deltaErode = amountToErode * bw * localAllow;
          heights[eIdx] = Math.max(-11.5, heights[eIdx] - deltaErode);
        }
        sediment += amountToErode;
      }

      speed = Math.sqrt(Math.max(0.02, speed * speed + Math.max(-deltaH, 0) * gravity));
      water *= 1 - evaporateSpeed;
      posX = newX;
      posZ = newZ;
    }
  }

  // Thermal talus relaxation (4 passes, steeper granite repose) keeps cliffs angular & craggy
  const talusRepose = CELL_SIZE * 1.08; // ~47.2 deg loose alpine scree repose
  const talusCliffExtra = CELL_SIZE * 1.1; // up to ~65 deg where solid granite cliff bands stand
  const nextH = new Float32Array(heights);
  for (let iter = 0; iter < 4; iter += 1) {
    nextH.set(heights);
    for (let z = 2; z < SIZE - 2; z += 1) {
      for (let x = 2; x < SIZE - 2; x += 1) {
        const idx = z * SIZE + x;
        if (heights[idx] <= 0.1 || protectMask[idx] > 0.85) continue;
        const hC = heights[idx];
        const talusThreshold = talusRepose + talusCliffExtra * cliffMask[idx];
        const neighbors = [idx - 1, idx + 1, idx - SIZE, idx + SIZE];
        let maxDiff = 0;
        let sumExcess = 0;
        for (const nIdx of neighbors) {
          const diff = hC - heights[nIdx];
          if (diff > talusThreshold) {
            sumExcess += diff - talusThreshold;
            if (diff > maxDiff) maxDiff = diff;
          }
        }
        if (sumExcess > 0) {
          const move = 0.28 * (maxDiff - talusThreshold) * (1 - protectMask[idx]);
          nextH[idx] -= move;
          for (const nIdx of neighbors) {
            const diff = hC - heights[nIdx];
            if (diff > talusThreshold) {
              const share = ((diff - talusThreshold) / sumExcess) * move;
              nextH[nIdx] += share;
              sedimentDeposit[nIdx] += share * 0.8;
            }
          }
        }
      }
    }
    heights.set(nextH);
  }

  // 3-pass gentle shoreline polish strictly within [-0.9 m, +1.0 m] eliminates flat shelf stair-steps at Y = 0
  for (let pass = 0; pass < 3; pass += 1) {
    nextH.set(heights);
    for (let z = 2; z < SIZE - 2; z += 1) {
      for (let x = 2; x < SIZE - 2; x += 1) {
        const idx = z * SIZE + x;
        const hC = heights[idx];
        if (hC < -0.9 || hC > 1.0) continue;
        const bandW = 1 - Math.abs(hC - 0.05) / 0.95;
        const smoothW = clamp(bandW, 0, 1) * 0.55;
        const avg =
          (heights[idx - 1] +
            heights[idx + 1] +
            heights[idx - SIZE] +
            heights[idx + SIZE] +
            heights[idx - SIZE - 1] * 0.5 +
            heights[idx - SIZE + 1] * 0.5 +
            heights[idx + SIZE - 1] * 0.5 +
            heights[idx + SIZE + 1] * 0.5) /
          6.0;
        nextH[idx] = hC * (1 - smoothW) + avg * smoothW;
      }
    }
    heights.set(nextH);
  }

  return { flowAccum, sedimentDeposit };
}

/**
 * Computes multi-direction horizon-based cavity AO + crisp world-space macro normals
 * from the eroded heightfield.
 */
function computeNormalsAndSplat(heights, pathMask, streamMask, flowAccum, sedimentDeposit) {
  const splatRgba = new Uint8Array(SIZE * SIZE * 4);
  const normalRgba = new Uint8Array(SIZE * SIZE * 4);
  const previewRgb = new Uint8Array(SIZE * SIZE * 3);

  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
  ];

  for (let z = 0; z < SIZE; z += 1) {
    const z0 = Math.max(0, z - 1);
    const z1 = Math.min(SIZE - 1, z + 1);
    for (let x = 0; x < SIZE; x += 1) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(SIZE - 1, x + 1);
      const idx = z * SIZE + x;

      const hC = heights[idx];
      const dhdx = (heights[z * SIZE + x1] - heights[z * SIZE + x0]) / ((x1 - x0) * CELL_SIZE);
      const dhdz = (heights[z1 * SIZE + x] - heights[z0 * SIZE + x]) / ((z1 - z0) * CELL_SIZE);

      let nx = -dhdx;
      let ny = 1.0;
      let nz = -dhdz;
      const nLen = Math.hypot(nx, ny, nz);
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;

      // Encode world normal in RGBA (R=nx, G=ny, B=nz)
      const p4 = idx * 4;
      normalRgba[p4] = clamp(Math.round((nx * 0.5 + 0.5) * 255), 0, 255);
      normalRgba[p4 + 1] = clamp(Math.round((ny * 0.5 + 0.5) * 255), 0, 255);
      normalRgba[p4 + 2] = clamp(Math.round((nz * 0.5 + 0.5) * 255), 0, 255);
      normalRgba[p4 + 3] = 255;

      // Horizon-based local cavity AO (samples 3, 8, and 18 cells away in 8 directions)
      let occSum = 0;
      for (const [dx, dz] of dirs) {
        let maxSin = 0;
        for (const r of [3, 8, 18]) {
          const sx = clamp(x + dx * r, 0, SIZE - 1);
          const sz = clamp(z + dz * r, 0, SIZE - 1);
          const dist = Math.hypot(dx * r, dz * r) * CELL_SIZE;
          const dh = heights[sz * SIZE + sx] - hC;
          const sinAng = dh / Math.hypot(dh, dist);
          if (sinAng > maxSin) maxSin = sinAng;
        }
        occSum += clamp(maxSin, 0, 1);
      }
      const cavityAo = clamp(1.0 - (occSum / dirs.length) * 1.28, 0.2, 1.0);

      // Moisture (R): high near water, in stream channel, and along hydraulic drainage rills
      const waterProximity = smoothstep(3.8, -0.3, hC);
      const flowNorm = clamp(Math.log1p(flowAccum[idx] * 2.2) * 0.34, 0, 1);
      const northShadeMoisture = clamp((-nz * 0.5 + 0.5) * 0.22, 0, 0.22);
      const moisture = clamp(
        Math.max(waterProximity, streamMask[idx] * 0.95, flowNorm * 0.85) + northShadeMoisture * (1 - waterProximity),
        0,
        1,
      );

      // Sediment / gravel (G): alluvial fans + stream bed + shore beach band
      const sedNorm = clamp(Math.log1p(sedimentDeposit[idx] * 6.0) * 0.42, 0, 1);
      const shoreGravel = smoothstep(2.2, 0.4, Math.abs(hC - 0.35)) * 0.55;
      const sediment = clamp(Math.max(sedNorm, streamMask[idx] * 0.85, shoreGravel), 0, 1);

      // Loop path mask (B)
      const pathVal = clamp(pathMask[idx], 0, 1);

      splatRgba[p4] = Math.round(moisture * 255);
      splatRgba[p4 + 1] = Math.round(sediment * 255);
      splatRgba[p4 + 2] = Math.round(pathVal * 255);
      splatRgba[p4 + 3] = Math.round(cavityAo * 255);

      // Hillshade preview PNG for visual layout QA
      const p3 = idx * 3;
      const sunDot = clamp(nx * 0.62 + ny * 0.56 - nz * 0.55, 0, 1);
      const lit = (0.3 + 0.7 * sunDot) * cavityAo;
      if (hC <= 0) {
        const depthFade = clamp(1 + hC / 10, 0.2, 1);
        previewRgb[p3] = Math.round(28 * depthFade);
        previewRgb[p3 + 1] = Math.round(74 * depthFade);
        previewRgb[p3 + 2] = Math.round(98 * depthFade);
      } else {
        const rockW = smoothstep(0.76, 0.56, ny);
        let r = 82 * (1 - rockW) + 128 * rockW;
        let g = 104 * (1 - rockW) + 132 * rockW;
        let b = 76 * (1 - rockW) + 136 * rockW;
        if (pathVal > 0.3) {
          r = r * 0.4 + 175 * 0.6;
          g = g * 0.4 + 162 * 0.6;
          b = b * 0.4 + 138 * 0.6;
        }
        previewRgb[p3] = clamp(Math.round(r * lit), 0, 255);
        previewRgb[p3 + 1] = clamp(Math.round(g * lit), 0, 255);
        previewRgb[p3 + 2] = clamp(Math.round(b * lit), 0, 255);
      }
    }
  }

  return { splatRgba, normalRgba, previewRgb };
}

function writeRawAndEncodeKtx2(rgba, outKtxPath, tmpPngPath) {
  // Use python3 PIL to write PNG cleanly then encode UASTC+Zstd KTX2 via ktx CLI
  const rawPath = `${tmpPngPath}.raw`;
  fs.writeFileSync(rawPath, rgba);
  execFileSync('python3', [
    '-c',
    `from PIL import Image; raw=open("${rawPath}","rb").read(); Image.frombytes("RGBA",(${SIZE},${SIZE}),raw).save("${tmpPngPath}")`,
  ]);
  fs.unlinkSync(rawPath);

  execFileSync(KTX_BIN, [
    'create',
    '--format',
    'R8G8B8A8_UNORM',
    '--assign-tf',
    'linear',
    '--generate-mipmap',
    '--encode',
    'uastc',
    '--uastc-quality',
    '2',
    '--zstd',
    '18',
    tmpPngPath,
    outKtxPath,
  ]);
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(SCRATCH_DIR, { recursive: true });

  console.log('1. Sculpting base 1024x1024 Lake 2100 basin, coves, promontory, stream, bench & alpine crags...');
  const { heights, pathMask, protectMask, streamMask, cliffMask } = buildBaseTerrain();

  console.log('2. Running 480,000-droplet hydraulic erosion + 4-pass granite thermal talus relaxation...');
  const { flowAccum, sedimentDeposit } = runHydraulicAndThermalErosion(
    heights,
    protectMask,
    cliffMask,
  );

  // Verify key Section 3 landmark heights
  const sampleAt = (wx, wz) => {
    const gx = clamp(((wx + HALF_SPAN) / WORLD_SPAN) * (SIZE - 1), 0, SIZE - 1);
    const gz = clamp(((wz + HALF_SPAN) / WORLD_SPAN) * (SIZE - 1), 0, SIZE - 1);
    return heights[Math.round(gz) * SIZE + Math.round(gx)];
  };
  let minH = Infinity;
  let maxH = -Infinity;
  for (let i = 0; i < heights.length; i += 1) {
    if (heights[i] < minH) minH = heights[i];
    if (heights[i] > maxH) maxH = heights[i];
  }
  console.log(
    `   Height range: ${minH.toFixed(2)} m .. ${maxH.toFixed(2)} m | Lake center (0,0): ${sampleAt(0, 0).toFixed(2)} m | Start (-118,30): ${sampleAt(-118, 30).toFixed(2)} m | South bldg (-20,76): ${sampleAt(-20, 76).toFixed(2)} m | North ridge (0,-350): ${sampleAt(0, -350).toFixed(2)} m`,
  );

  // Save compact Uint16 heightfield.bin
  const u16 = new Uint16Array(SIZE * SIZE);
  const invRange = 65535 / (MAX_H - MIN_H);
  for (let i = 0; i < heights.length; i += 1) {
    u16[i] = clamp(Math.round((heights[i] - MIN_H) * invRange), 0, 65535);
  }
  const binPath = path.join(OUT_DIR, 'heightfield.bin');
  fs.writeFileSync(binPath, Buffer.from(u16.buffer));
  console.log(`3. Wrote ${binPath} (${(fs.statSync(binPath).size / 1024).toFixed(1)} KB)`);

  console.log('4. Computing macro normals, horizon cavity AO, and encoding KTX2 terrain maps...');
  const { splatRgba, normalRgba, previewRgb } = computeNormalsAndSplat(
    heights,
    pathMask,
    streamMask,
    flowAccum,
    sedimentDeposit,
  );

  writeRawAndEncodeKtx2(
    splatRgba,
    path.join(OUT_DIR, 'terrain-splat.ktx2'),
    path.join(SCRATCH_DIR, 'terrain-splat.png'),
  );
  writeRawAndEncodeKtx2(
    normalRgba,
    path.join(OUT_DIR, 'terrain-macro-normal.ktx2'),
    path.join(SCRATCH_DIR, 'terrain-macro-normal.png'),
  );

  // Write hillshade preview PNG for immediate visual verification
  const rawPrev = path.join(SCRATCH_DIR, 'hillshade.raw');
  const prevPng = path.join(SCRATCH_DIR, 'terrain-hillshade-preview.png');
  fs.writeFileSync(rawPrev, previewRgb);
  execFileSync('python3', [
    '-c',
    `from PIL import Image; raw=open("${rawPrev}","rb").read(); Image.frombytes("RGB",(${SIZE},${SIZE}),raw).save("${prevPng}")`,
  ]);
  fs.unlinkSync(rawPrev);

  for (const name of ['terrain-splat.ktx2', 'terrain-macro-normal.ktx2']) {
    const p = path.join(OUT_DIR, name);
    console.log(`   ${name}: ${(fs.statSync(p).size / 1024).toFixed(1)} KB`);
  }
  console.log(`   Hillshade preview: ${prevPng}`);
}

main();
