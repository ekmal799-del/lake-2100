import * as THREE from 'three/webgpu';
import {
  abs,
  cameraPosition,
  clamp,
  float,
  int,
  length,
  max,
  mix,
  normalWorld,
  normalize,
  positionWorld,
  pow,
  smoothstep,
  texture,
  transformNormalToView,
  uniform,
  vec3,
} from 'three/tsl';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { REFLECTION_LAYER } from '../config/types.ts';
import type { DisposableRegistry } from '../core/lifecycle.ts';
import { createPrng } from '../core/math.ts';
import { CANOPY_LIGHT } from '../vegetation/canopy-light.ts';
import { evalUnderwaterCaustics } from '../water/water-waves.ts';
import { GroundNodeMaterial } from './ground-node-material.ts';
import { TERRAIN_HALF_SPAN, TERRAIN_WORLD_SPAN, type TerrainHeightfield } from './terrain-height.ts';
import type { TerrainGroundTextureArrays } from './terrain-material.ts';

export interface ShoreRocksHandle {
  readonly group: THREE.Group;
  readonly material: THREE.Material;
  setWaterOptics(
    timeSec: number,
    sunDir: THREE.Vector3,
    sunColor: THREE.Color,
    causticsStrength: number,
    rainWetness: number,
  ): void;
}

/**
 * Sculpts a natural weathered alpine granite boulder with welded smooth vertex normals
 * (no low-poly flat triangles), stratified ridges, and a flattened glacial base.
 */
function buildAlpineBoulderGeometry(seed: number): THREE.BufferGeometry {
  const rng = createPrng(seed);
  // Weld non-indexed IcosahedronGeometry vertices BEFORE displacing & computing normals
  // so every vertex shares smooth normals across adjacent faces (zero flat facets!).
  const raw = new THREE.IcosahedronGeometry(1.0, 2);
  const geom = mergeVertices(raw, 1e-4);
  raw.dispose();
  const pos = geom.getAttribute('position');

  const planes: [number, number, number, number][] = [];
  for (let i = 0; i < 6; i += 1) {
    const theta = rng() * Math.PI * 2;
    const phi = Math.acos(2 * rng() - 1);
    const nx = Math.sin(phi) * Math.cos(theta);
    const ny = Math.cos(phi);
    const nz = Math.sin(phi) * Math.sin(theta);
    planes.push([nx, ny, nz, 0.6 + rng() * 0.25]);
  }
  const sx = 0.88 + rng() * 0.42;
  const sy = 0.46 + rng() * 0.32;
  const sz = 0.84 + rng() * 0.44;
  const phaseA = rng() * 12;
  const phaseB = rng() * 12;

  for (let i = 0; i < pos.count; i += 1) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);

    const f1 = Math.sin(x * 2.9 + phaseA) * Math.cos(z * 2.6 + phaseB) * 0.14;
    const f2 = Math.cos(y * 4.1 - x * 2.2 + phaseB) * 0.08;
    const f3 = Math.sin((x + y + z) * 5.8 + phaseA) * 0.04;
    const r = 1.0 + f1 + f2 + f3;
    x *= r;
    y *= r;
    z *= r;

    for (const [px, py, pz, dist] of planes) {
      const d = x * px + y * py + z * pz;
      if (d > dist) {
        const cut = (d - dist) * 0.56;
        x -= px * cut;
        y -= py * cut;
        z -= pz * cut;
      }
    }

    if (y < -0.25) {
      y = -0.25 + (y + 0.25) * 0.52;
    }

    pos.setXYZ(i, x * sx, y * sy, z * sz);
  }

  geom.computeVertexNormals();
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Builds instanced alpine granite shoreline boulders and submerged shallow cobbles around
 * the lake perimeter, rocky point, west boardwalk shallows, NE stream cove, and south shore.
 * Splits emergent boulders (shadow-casting + reflected) from submerged/small shallow cobbles
 * (non-shadow-casting, main pass only) to keep CSM shadow triangle counts lean and prevent
 * submerged stones from ghosting into planar reflections.
 */
export function buildAlpineShoreRocks(
  heightfield: TerrainHeightfield,
  groundArrays: TerrainGroundTextureArrays,
  disposables: DisposableRegistry,
  colliderGeoms: THREE.BufferGeometry[],
  canopyTexture: THREE.Texture,
): ShoreRocksHandle {
  const group = new THREE.Group();
  group.name = 'Lake2100 / AlpineShoreRocks';

  const uWaterTime = uniform(0.0);
  const uSunDir = uniform(new THREE.Vector3(0.6, 0.35, -0.7));
  const uSunColor = uniform(new THREE.Color(0xfff4e2));
  const uCausticsStrength = uniform(0.0);
  const uRainWetness = uniform(0.0);

  const rockMat = disposables.track(
    new GroundNodeMaterial({ roughness: 0.86, metalness: 0.0 }),
  );
  rockMat.name = 'Lake2100 / ShorelineGraniteBoulder';

  const rockLayer = int(4);
  const triScale = float(0.42);

  const triBlend = pow(abs(normalWorld), vec3(4.0));
  const triNorm = triBlend.div(max(triBlend.x.add(triBlend.y).add(triBlend.z), float(0.001)));

  const albedoTex = texture(groundArrays.albedo, positionWorld.zy.mul(triScale))
    .depth(rockLayer)
    .rgb.mul(triNorm.x)
    .add(
      texture(groundArrays.albedo, positionWorld.xz.mul(triScale))
        .depth(rockLayer)
        .rgb.mul(triNorm.y),
    )
    .add(
      texture(groundArrays.albedo, positionWorld.xy.mul(triScale))
        .depth(rockLayer)
        .rgb.mul(triNorm.z),
    );

  // Triplanar granite normal map detail so close-up boulders show crisp mineral grain
  const nX = texture(groundArrays.normal, positionWorld.zy.mul(triScale)).depth(rockLayer).xy.mul(2.0).sub(1.0);
  const nY = texture(groundArrays.normal, positionWorld.xz.mul(triScale)).depth(rockLayer).xy.mul(2.0).sub(1.0);
  const nZ = texture(groundArrays.normal, positionWorld.xy.mul(triScale)).depth(rockLayer).xy.mul(2.0).sub(1.0);
  const detailWorldOffset = vec3(0.0, nX.y, nX.x)
    .mul(triNorm.x)
    .add(vec3(nY.x, 0.0, nY.y).mul(triNorm.y))
    .add(vec3(nZ.x, nZ.y, 0.0).mul(triNorm.z))
    .mul(0.68);
  rockMat.normalNode = normalize(transformNormalToView(normalize(normalWorld.add(detailWorldOffset))));

  const ormTex = texture(groundArrays.orm, positionWorld.xz.mul(triScale)).depth(rockLayer);

  const y = positionWorld.y;
  const emergentMask = smoothstep(float(-0.06), float(0.05), y);
  const submergedMask = float(1.0).sub(emergentMask);
  const wetBand = smoothstep(float(0.5), float(0.02), y).mul(emergentMask);
  const totalWet = max(wetBand, uRainWetness.mul(0.65).mul(emergentMask));

  // Subtle dark olive-mineral waterline patina strictly around Y = -0.10 .. +0.22 m
  const waterlinePatina = smoothstep(float(0.26), float(0.02), abs(y.sub(0.04))).mul(0.24);
  const rockColor = mix(albedoTex.mul(vec3(0.7, 0.67, 0.61)), vec3(0.12, 0.15, 0.12), waterlinePatina);
  const dryToWet = mix(float(1.0), float(0.48), totalWet);
  const submergeTint = mix(float(1.0), float(0.74), submergedMask);
  const topMoss = smoothstep(float(0.58), float(0.92), normalWorld.y)
    .mul(smoothstep(float(0.26), float(0.92), y))
    .mul(0.32);
  const finalAlbedo = mix(rockColor, vec3(0.14, 0.19, 0.11), topMoss)
    .mul(mix(float(0.64), float(1.0), ormTex.r))
    .mul(dryToWet)
    .mul(submergeTint);

  // Below closed crowns a stone gets less, and warmer, skylight; the ground around it does the same
  const canopy = texture(canopyTexture, positionWorld.xz.add(TERRAIN_HALF_SPAN).div(TERRAIN_WORLD_SPAN)).r;
  const canopyShade = float(1.0).sub(canopy.mul(0.55));
  rockMat.aoNode = canopyShade;
  rockMat.colorNode = finalAlbedo.mul(mix(vec3(1.0), CANOPY_LIGHT, canopy));
  // Realistic damp alpine granite roughness (0.34 above water, matte 0.80 submerged — zero chrome glare!)
  const dryRough = clamp(ormTex.g, float(0.62), float(0.95));
  const emergentRough = mix(dryRough, float(0.34), totalWet);
  rockMat.roughnessNode = mix(emergentRough, float(0.82), submergedMask);

  // Weathered, lichen-grown granite is far from polished; only its wet band mirrors the sky
  rockMat.reflectanceNode = mix(float(0.4), float(1.0), totalWet).mul(canopyShade);

  // Delicate sunlit caustics dancing across near submerged boulders (faded smoothly by 30 m)
  const rockCamDist = length(positionWorld.sub(cameraPosition));
  const rockCausticFade = smoothstep(float(30.0), float(6.0), rockCamDist);
  const caustics = evalUnderwaterCaustics(positionWorld, uWaterTime, uSunDir);
  rockMat.emissiveNode = uSunColor.rgb
    .mul(caustics)
    .mul(uCausticsStrength)
    .mul(rockCausticFade)
    .mul(finalAlbedo.add(vec3(0.05)))
    .mul(0.42);

  const variantCount = 5;
  const variantGeoms = Array.from({ length: variantCount }, (_, i) =>
    disposables.track(buildAlpineBoulderGeometry(9101 + i * 37)),
  );

  interface RockPlacement {
    x: number;
    y: number;
    z: number;
    rx: number;
    ry: number;
    rz: number;
    sx: number;
    sy: number;
    sz: number;
  }
  const emergentBuckets: RockPlacement[][] = Array.from({ length: variantCount }, () => []);
  const submergedBuckets: RockPlacement[][] = Array.from({ length: variantCount }, () => []);
  const rng = createPrng(314159);

  const pushRock = (
    wx: number,
    wz: number,
    scaleMin: number,
    scaleMax: number,
    sinkRatio: number,
    addCollider: boolean,
  ): void => {
    // Keep the west boardwalk & immediate south building bench clear
    if (wx > -123 && wx < -102 && Math.abs(wz - 30) < 3.6) return;
    if (wx > -45 && wx < 5 && wz > 65 && wz < 86) return;

    const groundY = heightfield.sampleHeight(wx, wz);
    if (groundY < -2.3 || groundY > 1.35) return;

    const baseS = scaleMin + rng() * (scaleMax - scaleMin);
    const sx = baseS * (0.86 + rng() * 0.36);
    const sy = baseS * (0.58 + rng() * 0.38);
    const sz = baseS * (0.86 + rng() * 0.36);
    const wy = groundY + sy * (0.3 - sinkRatio);
    const vIdx = Math.floor(rng() * variantCount);

    // Separate emergent shadow-casting boulders from underwater/low cobbles
    const isEmergent = wy + sy * 0.55 > 0.12 && baseS > 0.58;
    const bucket = isEmergent ? emergentBuckets[vIdx] : submergedBuckets[vIdx];
    if (!bucket) return;

    bucket.push({
      x: wx,
      y: wy,
      z: wz,
      rx: (rng() - 0.5) * 0.4,
      ry: rng() * Math.PI * 2,
      rz: (rng() - 0.5) * 0.4,
      sx,
      sy,
      sz,
    });

    if (addCollider && isEmergent && groundY > -0.15) {
      const col = disposables.track(new THREE.BoxGeometry(sx * 1.25, sy * 1.1, sz * 1.25));
      col.translate(wx, wy, wz);
      colliderGeoms.push(col);
    }
  };

  // 1. Natural shoreline-hugging clusters along the lake perimeter (zero isolated mid-water blobs)
  for (let deg = 0; deg < 360; deg += 5.0) {
    const rad = (deg * Math.PI) / 180;
    const cosA = Math.cos(rad);
    const sinA = Math.sin(rad);

    let shoreR = -1;
    for (let r = 45; r <= 165; r += 1.5) {
      if (heightfield.sampleHeight(cosA * r, sinA * r) >= 0) {
        shoreR = r;
        break;
      }
    }
    if (shoreR < 0) continue;

    // Emphasize natural granite clusters on the eastern rocky point and west jetty coves
    const isRockyPoint = deg >= 325 || deg <= 38;
    const isWestJettyZone = deg >= 152 && deg <= 185;
    const clusterProb = isRockyPoint ? 0.9 : isWestJettyZone ? 0.72 : 0.42;
    if (rng() > clusterProb) continue;

    const count = isRockyPoint ? 3 : 2;
    for (let c = 0; c < count; c += 1) {
      // Hugging the shoreline naturally (-3.8 m shallows to +2.2 m damp shore)
      const rOff = (rng() - 0.62) * 6.0;
      const tOff = (rng() - 0.5) * 4.2;
      const wx = cosA * (shoreR + rOff) - sinA * tOff;
      const wz = sinA * (shoreR + rOff) + cosA * tOff;
      const sMin = isRockyPoint ? 0.55 : 0.28;
      const sMax = isRockyPoint ? 1.75 : 0.95;
      pushRock(wx, wz, sMin, sMax, 0.38, isRockyPoint);
    }
  }

  // 2. Hero close-up clear-water boulder & cobble clusters flanking the west boardwalk shallows
  //    (visible in View 1 & looking off the boardwalk into 0.2–2.2 m crystal-clear water)
  const heroShallows: readonly [number, number, number, number][] = [
    // South flank of boardwalk (foreground shore -> shallow submerged stepping stones)
    [-108.5, 25.4, 0.55, 0.95],
    [-106.2, 24.8, 0.34, 0.65],
    [-103.6, 25.8, 0.38, 0.68],
    [-99.2, 26.8, 0.42, 0.78],
    [-95.5, 27.6, 0.38, 0.68],
    // North flank of boardwalk shallows
    [-107.6, 34.3, 0.58, 1.05],
    [-104.6, 34.8, 0.36, 0.72],
    [-100.4, 34.0, 0.44, 0.78],
    [-96.2, 32.2, 0.45, 0.8],
    [-92.5, 29.8, 0.38, 0.68],
    // South shore edge boulders (kept tight to shore so View 3's reflection center stays open & calm)
    [-26.5, 67.4, 0.46, 0.88],
    [-12.8, 67.8, 0.5, 0.92],
    // View 7 NE stream cove rocky edge (clustered at shore rather than floating mid-cove)
    [73.2, -57.2, 0.72, 1.35],
    [66.2, -56.4, 0.6, 1.15],
  ];
  for (const [hx, hz, sMin, sMax] of heroShallows) {
    pushRock(hx, hz, sMin, sMax, 0.38, true);
    pushRock(hx + (rng() - 0.5) * 2.1, hz + (rng() - 0.5) * 2.1, sMin * 0.42, sMin * 0.78, 0.44, false);
    pushRock(hx + (rng() - 0.5) * 2.5, hz + (rng() - 0.5) * 2.5, sMin * 0.32, sMin * 0.65, 0.48, false);
  }

  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();

  const populateMesh = (
    list: readonly RockPlacement[],
    geom: THREE.BufferGeometry,
    name: string,
    emergent: boolean,
  ): void => {
    if (list.length === 0) return;
    const im = new THREE.InstancedMesh(geom, rockMat, list.length);
    im.name = name;
    im.castShadow = emergent;
    im.receiveShadow = true;
    if (emergent) {
      im.layers.enable(REFLECTION_LAYER);
    }
    for (let i = 0; i < list.length; i += 1) {
      const r = list[i];
      if (!r) continue;
      pos.set(r.x, r.y, r.z);
      euler.set(r.rx, r.ry, r.rz);
      q.setFromEuler(euler);
      scl.set(r.sx, r.sy, r.sz);
      m4.compose(pos, q, scl);
      im.setMatrixAt(i, m4);
    }
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
    group.add(im);
  };

  for (let v = 0; v < variantCount; v += 1) {
    const geom = variantGeoms[v];
    const emList = emergentBuckets[v];
    const subList = submergedBuckets[v];
    if (!geom) continue;
    if (emList) populateMesh(emList, geom, `Lake2100 / ShoreRocksEmergent_Var${v}`, true);
    if (subList) populateMesh(subList, geom, `Lake2100 / ShoreRocksSubmerged_Var${v}`, false);
  }

  return {
    group,
    material: rockMat,
    setWaterOptics(timeSec, sunDir, sunColor, causticsStrength, rainWetness) {
      uWaterTime.value = timeSec;
      uSunDir.value.copy(sunDir);
      uSunColor.value.copy(sunColor);
      uCausticsStrength.value = causticsStrength;
      uRainWetness.value = rainWetness;
    },
  };
}
