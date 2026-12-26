import * as THREE from 'three/webgpu';
import {
  Fn,
  abs,
  cameraPosition,
  clamp,
  cos,
  cross,
  dot,
  float,
  floor,
  fract,
  length,
  max,
  mix,
  normalize,
  positionWorld,
  pow,
  saturation,
  sin,
  smoothstep,
  uniform,
  vec3,
  vec4,
} from 'three/tsl';
import { SkyMesh } from 'three/addons/objects/SkyMesh.js';
import { REFLECTION_LAYER } from '../config/types.ts';
import { DisposableRegistry } from '../core/lifecycle.ts';
import type { WeatherId } from '../debug/camera-views.ts';
import { createAerialPerspectiveFog, type AerialPerspectiveController } from './aerial-fog.ts';
import { evaluateAtmosphereState, type AtmosphereLightingState } from './solar.ts';

const ENV_SKY_SATURATION = float(0.42);

/**
 * Physically based alpine sky, moon, starfield, dynamic PMREM environment IBL,
 * and aerial perspective controller (Phase 2, Section 6).
 *
 * Uses Three.js 0.188.0 SkyMesh (without deprecated turbidity) layered with an additive
 * night-sky/star/moon dome so dawn, morning, noon, dusk, and night all reflect accurately
 * in the lake and drive physically plausible PMREM IBL with zero pure-black shadows.
 */
export class AtmosphereSystem {
  readonly skyMesh: SkyMesh;
  readonly nightDomeMesh: THREE.Mesh;
  readonly aerialFog: AerialPerspectiveController;

  private readonly disposables = new DisposableRegistry();
  private readonly envScene: THREE.Scene;
  private readonly envSky: SkyMesh;
  private readonly envGround: THREE.Mesh;
  private readonly envGroundMat: THREE.MeshBasicNodeMaterial;
  private pmremGenerator: THREE.PMREMGenerator | null = null;
  private envRenderTarget: THREE.RenderTarget | null = null;

  // Night sky, stars, and moon uniforms
  private readonly uNightAmount = uniform(0.0);
  private readonly uStarVisibility = uniform(0.0);
  private readonly uMoonVisibility = uniform(0.0);
  private readonly uMoonDir = uniform(new THREE.Vector3(0.25, 0.52, 0.82));
  private readonly uNightZenith = uniform(new THREE.Color(0x050a14));
  private readonly uNightHorizon = uniform(new THREE.Color(0x111a28));

  private lastEnvBakedAlt = -999;
  private lastEnvWeather: WeatherId | null = null;
  private lastState: AtmosphereLightingState;

  constructor(initialTimeHours = 6.3, initialWeather: WeatherId = 'mist') {
    this.lastState = evaluateAtmosphereState(initialTimeHours, initialWeather);
    this.aerialFog = createAerialPerspectiveFog();

    // 1. Physically based daytime/twilight SkyMesh with volumetric alpine clouds
    this.skyMesh = new SkyMesh();
    this.skyMesh.scale.setScalar(10000);
    this.skyMesh.frustumCulled = false;
    this.skyMesh.layers.enable(REFLECTION_LAYER);
    this.skyMesh.cloudScale.value = 0.00018;
    this.skyMesh.cloudSpeed.value = 0.000012;
    this.skyMesh.sunSize.value = 1.05;
    this.skyMesh.showSunDisc.value = 1;

    // 2. Night sky dome: deep alpine navy zenith, procedural crisp stars + Milky Way + Moon disc/halo
    const nightGeom = this.disposables.track(new THREE.SphereGeometry(4100, 36, 24));
    const nightMat = this.disposables.track(new THREE.MeshBasicNodeMaterial());
    nightMat.side = THREE.BackSide;
    nightMat.depthWrite = false;
    nightMat.fog = false;
    // Pure RGB additive (1*src + 1*dst): never reads SrcAlpha, so WebGPU validates cleanly on rg11b10ufloat!
    nightMat.transparent = true;
    nightMat.blending = THREE.CustomBlending;
    nightMat.blendEquation = THREE.AddEquation;
    nightMat.blendSrc = THREE.OneFactor;
    nightMat.blendDst = THREE.OneFactor;
    nightMat.blendEquationAlpha = THREE.AddEquation;
    nightMat.blendSrcAlpha = THREE.OneFactor;
    nightMat.blendDstAlpha = THREE.OneFactor;

    // Procedural 3D cell hash for crisp anti-aliased multi-magnitude alpine stars
    const starLayer = (
      dirNode: typeof positionWorld,
      cellScale: number,
      threshold: number,
      coreRadius: number,
    ) =>
      Fn(() => {
        const p = dirNode.mul(cellScale);
        const cell = floor(p);
        const f = fract(p).sub(0.5);
        const h1 = fract(sin(dot(cell, vec3(127.1, 311.7, 74.7))).mul(43758.5453));
        const h2 = fract(sin(dot(cell, vec3(269.5, 183.3, 246.1))).mul(43758.5453));
        const h3 = fract(sin(dot(cell, vec3(113.5, 271.9, 124.6))).mul(43758.5453));
        const offset = vec3(h1, h2, h3).sub(0.5).mul(0.62);
        const d = length(f.sub(offset));
        const starCore = smoothstep(coreRadius, coreRadius * 0.14, d);
        const present = smoothstep(threshold, 1.0, h1);
        const brightness = pow(present, 1.8).mul(starCore);
        const starTint = mix(vec3(0.74, 0.85, 1.0), vec3(1.0, 0.93, 0.82), h2);
        return starTint.mul(brightness);
      })();

    nightMat.colorNode = Fn(() => {
      const dir = normalize(positionWorld.sub(cameraPosition));
      const upMask = smoothstep(-0.02, 0.08, dir.y);
      const horizBlend = pow(clamp(float(1.0).sub(max(dir.y, 0.0)), 0.0, 1.0), 3.6);

      // Deep alpine navy night zenith -> soft slate-indigo horizon airglow
      const nightGrad = mix(this.uNightZenith, this.uNightHorizon, horizBlend)
        .mul(this.uNightAmount)
        .mul(upMask);

      // Three-magnitude crisp alpine starfield (sized cleanly to survive 0.65x TAAU without vanishing)
      const horizonExtinction = smoothstep(0.04, 0.28, dir.y);
      const brightStars = starLayer(dir, 82.0, 0.968, 0.135).mul(2.9);
      const midStars = starLayer(dir, 142.0, 0.952, 0.155).mul(1.45);
      const faintStars = starLayer(dir, 225.0, 0.935, 0.175).mul(0.65);

      // Subtle organic galactic cloud band broken up by irregular dark dust rifts (zero straight beam)
      const mwPlane = abs(dot(dir, normalize(vec3(0.45, 0.32, -0.83))));
      const mwCloudA = sin(dir.x.mul(7.3).add(dir.z.mul(5.9)).add(dir.y.mul(4.1))).mul(0.5).add(0.5);
      const mwCloudB = sin(dir.x.mul(16.1).sub(dir.y.mul(13.4)).add(dir.z.mul(11.7))).mul(0.5).add(0.5);
      const dustRift = smoothstep(0.015, 0.11, abs(mwPlane.sub(mwCloudA.mul(0.06))));
      const milkyWay = pow(clamp(float(1.0).sub(mwPlane.mul(2.8)), 0.0, 1.0), 2.8)
        .mul(mwCloudA.mul(0.6).add(mwCloudB.mul(0.4)))
        .mul(dustRift)
        .mul(vec3(0.014, 0.022, 0.042))
        .mul(horizonExtinction);

      const starsTotal = brightStars
        .add(midStars)
        .add(faintStars)
        .add(milkyWay)
        .mul(this.uStarVisibility)
        .mul(horizonExtinction);

      // Physically curved 3D spherical waxing gibbous Moon (~1.0 deg visual diameter) + lunar maria
      const moonDot = dot(dir, this.uMoonDir);
      const moonAngularR = float(0.0185);
      const moonCosEdge = float(0.999829); // cos(0.0185 rad)
      const moonMask = smoothstep(moonCosEdge.sub(0.000045), moonCosEdge.add(0.000015), moonDot);
      const moonRight = normalize(cross(vec3(0.0, 1.0, 0.0), this.uMoonDir));
      const moonUp = normalize(cross(this.uMoonDir, moonRight));
      const lx = dot(dir, moonRight).div(moonAngularR).clamp(-1.0, 1.0);
      const ly = dot(dir, moonUp).div(moonAngularR).clamp(-1.0, 1.0);
      const r2 = lx.mul(lx).add(ly.mul(ly));
      const lz = max(float(0.0), float(1.0).sub(r2)).sqrt();
      const sphereN = normalize(vec3(lx, ly, lz));
      // Waxing gibbous illumination vector (lit from left-front, gently curved terminator on right)
      const phaseLit = dot(sphereN, normalize(vec3(-0.62, 0.18, 0.76)));
      const phaseShade = smoothstep(-0.08, 0.24, phaseLit);
      const mariaA = sin(lx.mul(3.4).add(ly.mul(4.1)).add(0.7)).mul(cos(lx.mul(2.8).sub(ly.mul(3.6)))).mul(0.5).add(0.5);
      const mariaB = sin(lx.mul(8.2).sub(ly.mul(7.5))).mul(0.5).add(0.5);
      const mariaMask = mariaA.mul(0.68).add(mariaB.mul(0.32));
      const moonAlbedo = mix(vec3(0.56, 0.60, 0.68), vec3(0.95, 0.96, 1.0), mariaMask);
      // Soft limb darkening at sphere edge + tiny earthshine on unlit sliver
      const earthshine = vec3(0.045, 0.06, 0.09).mul(moonMask);
      const moonDisc = moonAlbedo
        .mul(moonMask)
        .mul(phaseShade)
        .mul(lz.mul(0.35).add(0.65))
        .mul(3.6)
        .add(earthshine);

      const moonHaloTight = pow(max(moonDot, 0.0), 140.0).mul(vec3(0.14, 0.2, 0.34));
      const moonHaloWide = pow(max(moonDot, 0.0), 16.0).mul(vec3(0.02, 0.034, 0.062));
      const moonTotal = moonDisc
        .add(moonHaloTight)
        .add(moonHaloWide)
        .mul(this.uMoonVisibility)
        .mul(upMask);

      return nightGrad.add(starsTotal).add(moonTotal);
    })();

    this.nightDomeMesh = new THREE.Mesh(nightGeom, nightMat);
    this.nightDomeMesh.frustumCulled = false;
    this.nightDomeMesh.renderOrder = -999;
    this.nightDomeMesh.layers.enable(REFLECTION_LAYER);

    // 3. Dedicated mini scene for clean PMREM environment IBL baking (zero sun disc fireflies)
    this.envScene = new THREE.Scene();
    this.envSky = new SkyMesh();
    this.envSky.scale.setScalar(100);
    this.envSky.showSunDisc.value = 0;
    this.envSky.cloudCoverage.value = 0.0;
    // The analytic sky is a pure Rayleigh blue. Real shade also receives light from haze, clouds and
    // the sunlit ground, and the eye's white balance takes out most of the rest of the cast
    const envSkyMaterial = this.envSky.material as THREE.NodeMaterial;
    const envSkyColor = envSkyMaterial.colorNode as THREE.Node<'vec4'>;
    envSkyMaterial.colorNode = vec4(saturation(envSkyColor.rgb, ENV_SKY_SATURATION), 1);
    this.envScene.add(this.envSky);

    const envGroundGeom = this.disposables.track(new THREE.SphereGeometry(50, 16, 12, 0, Math.PI * 2, Math.PI * 0.5, Math.PI * 0.5));
    this.envGroundMat = this.disposables.track(
      new THREE.MeshBasicNodeMaterial({ color: 0x2a332b, side: THREE.BackSide }),
    );
    this.envGround = new THREE.Mesh(envGroundGeom, this.envGroundMat);
    this.envScene.add(this.envGround);
  }

  attachToScene(scene: THREE.Scene): void {
    scene.background = null;
    scene.fog = null;
    scene.fogNode = this.aerialFog.fogNode;
    scene.add(this.skyMesh);
    scene.add(this.nightDomeMesh);
  }

  getState(): AtmosphereLightingState {
    return this.lastState;
  }

  /**
   * Updates sky scattering, stars/moon, aerial perspective, directional/hemisphere lights,
   * renderer exposure, and (when solar elevation shifts meaningfully) refreshes PMREM IBL.
   */
  applyTimeAndWeather(
    timeHours: number,
    weather: WeatherId,
    camera: THREE.Camera,
    scene: THREE.Scene,
    renderer: THREE.WebGPURenderer,
    keyLight: THREE.DirectionalLight,
    hemiLight: THREE.HemisphereLight,
    forceBakeEnv = false,
  ): AtmosphereLightingState {
    const st = evaluateAtmosphereState(timeHours, weather);
    this.lastState = st;

    // Keep night dome centered on camera so stars/moon are always at optical infinity
    this.nightDomeMesh.position.copy(camera.position);

    const applySkyUniforms = (target: SkyMesh, includeClouds: boolean): void => {
      target.sunPosition.value.set(
        st.celestial.sunDirection.x * 4000,
        st.celestial.sunDirection.y * 4000,
        st.celestial.sunDirection.z * 4000,
      );
      target.rayleigh.value = st.skyRayleigh;
      target.mieCoefficient.value = st.skyMieCoefficient;
      target.mieDirectionalG.value = st.skyMieDirectionalG;
      target.mieColor.value.setRGB(st.skyMieColor.r, st.skyMieColor.g, st.skyMieColor.b);
      target.absorptionScale.value = st.skyAbsorptionScale;
      if (includeClouds) {
        target.cloudCoverage.value = st.cloudCoverage;
        target.cloudDensity.value = st.cloudDensity;
        target.cloudElevation.value = st.cloudElevation;
      }
    };

    applySkyUniforms(this.skyMesh, true);
    applySkyUniforms(this.envSky, false);

    // Update night sky, stars, and moon uniforms
    const alt = st.celestial.sunAltitudeDeg;
    const nightAmt = alt < 2.0 ? Math.min(1.0, Math.max(0.0, (2.0 - alt) / 11.0)) : 0.0;
    this.uNightAmount.value = nightAmt;
    this.uStarVisibility.value = st.starVisibility;
    this.uMoonVisibility.value = st.moonVisibility;
    this.uMoonDir.value.set(
      st.celestial.moonDirection.x,
      st.celestial.moonDirection.y,
      st.celestial.moonDirection.z,
    );
    this.uNightZenith.value.setRGB(st.nightSkyZenith.r, st.nightSkyZenith.g, st.nightSkyZenith.b);
    this.uNightHorizon.value.setRGB(st.nightSkyHorizon.r, st.nightSkyHorizon.g, st.nightSkyHorizon.b);

    // Update directional key light (sun by day, moon by night) & hemisphere sky/ground fill
    keyLight.position.set(
      st.keyDirection.x * 220,
      st.keyDirection.y * 220,
      st.keyDirection.z * 220,
    );
    keyLight.color.setRGB(st.keyColor.r, st.keyColor.g, st.keyColor.b);
    keyLight.intensity = st.keyIntensity;

    hemiLight.color.setRGB(st.hemiSkyColor.r, st.hemiSkyColor.g, st.hemiSkyColor.b);
    hemiLight.groundColor.setRGB(
      st.hemiGroundColor.r,
      st.hemiGroundColor.g,
      st.hemiGroundColor.b,
    );
    hemiLight.intensity = st.hemiIntensity;

    // Update aerial perspective + lake mist fogNode and adaptive tone-mapping exposure
    this.aerialFog.applyState(st);
    renderer.toneMappingExposure = st.exposure;
    scene.environmentIntensity = st.envIntensity;

    // Refresh PMREM environment IBL only on meaningful solar altitude or weather shift
    const altDelta = Math.abs(alt - this.lastEnvBakedAlt);
    if (forceBakeEnv || altDelta > 1.8 || weather !== this.lastEnvWeather || !this.envRenderTarget) {
      this.bakeEnvironmentIbl(renderer, scene, st, nightAmt);
      this.lastEnvBakedAlt = alt;
      this.lastEnvWeather = weather;
    }

    return st;
  }

  private bakeEnvironmentIbl(
    renderer: THREE.WebGPURenderer,
    scene: THREE.Scene,
    st: AtmosphereLightingState,
    nightAmt: number,
  ): void {
    if (!this.pmremGenerator) {
      this.pmremGenerator = new THREE.PMREMGenerator(renderer);
    }

    // At night, lift envScene background softly to deep alpine navy so PBR reflections stay natural
    if (nightAmt > 0.75) {
      this.envSky.visible = false;
      this.envScene.background = new THREE.Color(
        st.nightSkyHorizon.r * 1.4,
        st.nightSkyHorizon.g * 1.45,
        st.nightSkyHorizon.b * 1.6,
      );
    } else {
      this.envSky.visible = true;
      this.envScene.background = null;
    }

    this.envGroundMat.color.setRGB(
      st.hemiGroundColor.r,
      st.hemiGroundColor.g,
      st.hemiGroundColor.b,
    );

    const prevTarget = this.envRenderTarget;
    const nextTarget = this.pmremGenerator.fromScene(this.envScene, 0.025, 0.1, 250);
    this.envRenderTarget = nextTarget;
    scene.environment = nextTarget.texture;
    if (prevTarget) {
      prevTarget.dispose();
    }
  }

  dispose(): void {
    if (this.envRenderTarget) {
      this.envRenderTarget.dispose();
      this.envRenderTarget = null;
    }
    if (this.pmremGenerator) {
      this.pmremGenerator.dispose();
      this.pmremGenerator = null;
    }
    this.skyMesh.dispose();
    this.envSky.dispose();
    this.disposables.dispose();
  }
}
