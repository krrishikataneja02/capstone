// Renderer, camera, controls, sky + sun lighting, and the render loop.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { sunDirection } from './sun.js';

const IST_OFFSET_MIN = 330;

export const isMobile = matchMedia('(max-width: 760px), (pointer: coarse)').matches;

/** A Date for "today in Dehradun at hh:mm IST", independent of viewer timezone. */
export function istDate(minutes, base = new Date()) {
  const ist = new Date(base.getTime() + IST_OFFSET_MIN * 60000);
  const utcMidnightOfIstDay = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
  return new Date(utcMidnightOfIstDay + (minutes - IST_OFFSET_MIN) * 60000);
}
export function istMinutesNow() {
  const ist = new Date(Date.now() + IST_OFFSET_MIN * 60000);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function createScene(container, { origin, yAt }) {
  const renderer = new THREE.WebGLRenderer({ antialias: !isMobile || devicePixelRatio < 2, powerPreference: 'high-performance', logarithmicDepthBuffer: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, isMobile ? 1.5 : 1.75));
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.62;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);

  const css = new CSS2DRenderer();
  css.setSize(innerWidth, innerHeight);
  Object.assign(css.domElement.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '2' });
  container.appendChild(css.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(isMobile ? 55 : 45, innerWidth / innerHeight, 0.5, 80000);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = 1.48;
  controls.minDistance = 12;
  controls.maxDistance = 9000;
  controls.screenSpacePanning = false;
  controls.zoomToCursor = true;

  // --- sky + light ---------------------------------------------------------
  const sky = new Sky();
  sky.scale.setScalar(400000);
  scene.add(sky);
  // The Preetham model goes near-white a few degrees above the horizon once tone-mapped; the campus photos show
  // a deep, saturated blue from ~10 degrees up. Deepen and saturate the visible sky with height (daytime only:
  // the boost fades out as the sun sets, so golden hour and night keep the model's own colours).
  sky.material.fragmentShader = sky.material.fragmentShader.replace('gl_FragColor = vec4( retColor, 1.0 );', `
      {
        float elev = clamp(normalize(vWorldPosition - cameraPosition).y, 0.0, 1.0);
        float k = smoothstep(0.0, 0.35, elev) * smoothstep(0.08, 0.35, vSunDirection.y);
        float lum = dot(retColor, vec3(0.2126, 0.7152, 0.0722));
        // ACES flattens bright highlights to white, so the sky is darkened before tone mapping as well as saturated
        float kk = smoothstep(0.0, 0.18, elev) * smoothstep(0.08, 0.35, vSunDirection.y);
        vec3 sat = mix(vec3(lum), retColor, 1.0 + 1.3 * kk);
        retColor = max(sat * (1.0 - 0.62 * kk), 0.0) * vec3(0.92, 0.97, 1.05);
      }
      gl_FragColor = vec4( retColor, 1.0 );`);
  sky.material.needsUpdate = true;
  const su = sky.material.uniforms;
  su.turbidity.value = 5.5;
  su.rayleigh.value = 1.4;
  su.mieCoefficient.value = 0.004;
  su.mieDirectionalG.value = 0.82;

  const sun = new THREE.DirectionalLight(0xffffff, 3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(isMobile ? 1024 : 2048, isMobile ? 1024 : 2048);
  const sc = sun.shadow.camera;
  sc.left = -420; sc.right = 420; sc.top = 420; sc.bottom = -420; sc.near = 10; sc.far = 4000;
  sc.updateProjectionMatrix();
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.6;
  scene.add(sun, sun.target);
  const hemi = new THREE.HemisphereLight(0xcfe0f5, 0x5b5a44, 0.9);
  scene.add(hemi);
  scene.fog = new THREE.FogExp2(0xb9c9d8, 0.000075);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const envSky = new Sky();
  envSky.scale.setScalar(1000);
  envScene.add(envSky);
  let envRT = null;

  const state = {
    timeOverride: null,         // minutes IST, or null for live
    weather: { cloud: 0.2, fog: 0, rain: 0, storm: 0 },
    sunDir: new THREE.Vector3(0, 1, 0),
    night: 0,
    lastEnvKey: '',
  };
  const listeners = { frame: [], light: [] };

  const sunColor = new THREE.Color(), fogColor = new THREE.Color();
  function updateLighting(force = false) {
    const date = state.timeOverride == null ? new Date() : istDate(state.timeOverride);
    const d = sunDirection(date, origin.lat, origin.lon);
    state.sunDir.set(d.x, d.y, d.z).normalize();
    const alt = Math.asin(d.y);
    const day = smooth(-0.06, 0.18, d.y);
    const golden = 1 - smooth(0.05, 0.35, d.y);
    state.night = 1 - smooth(-0.12, 0.04, d.y);
    const wx = state.weather;
    const dim = 1 - 0.55 * wx.cloud - 0.25 * wx.rain - 0.2 * wx.storm;

    su.sunPosition.value.copy(state.sunDir);
    // clear winter air over the Doon valley: the campus photos show a deep blue sky, not a hazy one
    su.turbidity.value = 2.0 + 9 * wx.cloud + 7 * wx.fog;
    su.rayleigh.value = 2.4 + 1.2 * golden * day + 0.6 * (1 - day) - 1.2 * wx.cloud;
    su.mieCoefficient.value = 0.0025 + 0.004 * wx.cloud;

    sunColor.setHSL(0.09 + 0.03 * (1 - golden), 0.55 * golden + 0.15, 0.62 + 0.3 * (1 - golden));
    sun.color.copy(sunColor);
    // strong key light + modest fill: the photos show crisp shadows under a clear Doon sky
    sun.intensity = 3.8 * day * dim;
    // at night the fill turns into faint blue moonlight so the campus never goes pitch black
    hemi.intensity = 0.3 + 0.3 * day * (0.8 + 0.2 * dim);
    hemi.color.setHSL(0.6, 0.45 * day + 0.35 * (1 - day), 0.35 + 0.45 * day);
    hemi.groundColor.setHSL(0.15, 0.25, 0.08 + 0.22 * day);

    fogColor.setHSL(0.58 - 0.06 * golden * day, 0.25 + 0.15 * day - 0.15 * wx.cloud, 0.08 + 0.62 * day * (1 - 0.25 * wx.rain));
    scene.fog.color.copy(fogColor);
    scene.fog.density = 0.00006 + 0.00009 * wx.cloud + 0.0004 * wx.fog + 0.00015 * wx.rain;
    renderer.toneMappingExposure = 0.56 + 0.08 * day + 0.3 * state.night;

    // re-bake the environment map only when the sky has visibly changed
    const key = `${Math.round(alt * 60)}|${wx.cloud.toFixed(1)}|${wx.fog.toFixed(1)}`;
    if (force || key !== state.lastEnvKey) {
      state.lastEnvKey = key;
      envSky.material.uniforms.sunPosition.value.copy(state.sunDir);
      for (const k of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG']) envSky.material.uniforms[k].value = su[k].value;
      envRT?.dispose();
      envRT = pmrem.fromScene(envScene, 0, 1, 2000);
      scene.environment = envRT.texture;
      if ('environmentIntensity' in scene) scene.environmentIntensity = 0.12 + 0.33 * day;
    }
    listeners.light.forEach(f => f(state));
  }

  function placeSunShadow() {
    const t = controls.target;
    // keep the shadow frustum centred on what the user is looking at
    const c = new THREE.Vector3(Math.round(t.x / 50) * 50, t.y, Math.round(t.z / 50) * 50);
    sun.target.position.copy(c);
    sun.position.copy(c).addScaledVector(state.sunDir.y > 0.02 ? state.sunDir : new THREE.Vector3(0.3, 1, 0.2).normalize(), 1800);
  }

  // --- camera flights ----------------------------------------------------
  let flight = null;
  function flyTo(target, { distance, polar = 0.95, azimuth = null, duration = 1400 } = {}) {
    const fromPos = camera.position.clone(), fromTarget = controls.target.clone();
    const offset = camera.position.clone().sub(controls.target);
    const sph = new THREE.Spherical().setFromVector3(offset);
    sph.radius = distance ?? sph.radius;
    sph.phi = polar;
    if (azimuth != null) sph.theta = azimuth;
    const toPos = target.clone().add(new THREE.Vector3().setFromSpherical(sph));
    flight = { t0: performance.now(), duration, fromPos, fromTarget, toPos, toTarget: target.clone() };
  }
  const stopFlight = () => { flight = null; };
  controls.addEventListener('start', stopFlight);

  function keepAboveGround() {
    const g = yAt(camera.position.x, -camera.position.z);
    if (camera.position.y < g + 3) camera.position.y = g + 3;
    const tg = yAt(controls.target.x, -controls.target.z);
    if (Math.abs(controls.target.y - tg) > 0.5 && !flight) controls.target.y += (tg - controls.target.y) * 0.2;
  }

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
    css.setSize(innerWidth, innerHeight);
  });

  const clock = new THREE.Clock();
  let lightTimer = 0, activeControls = controls;
  function loop() {
    const dt = Math.min(clock.getDelta(), 0.1);
    const now = performance.now();
    if (flight) {
      const k = easeInOut(Math.min(1, (now - flight.t0) / flight.duration));
      camera.position.lerpVectors(flight.fromPos, flight.toPos, k);
      controls.target.lerpVectors(flight.fromTarget, flight.toTarget, k);
      // arc up a little mid-flight so long hops don't skim the rooftops
      camera.position.y += Math.sin(k * Math.PI) * flight.fromPos.distanceTo(flight.toPos) * 0.12;
      if (k >= 1) flight = null;
    }
    if (activeControls === controls) {
      controls.update();
      keepAboveGround();
    }
    lightTimer -= dt;
    if (lightTimer <= 0) { updateLighting(); lightTimer = state.timeOverride == null ? 20 : 0.05; }
    placeSunShadow();
    listeners.frame.forEach(f => f(dt, now));
    renderer.render(scene, camera);
    css.render(scene, camera);
    requestAnimationFrame(loop);
  }

  return {
    renderer, scene, camera, controls, css, sun, state, flyTo, stopFlight,
    get flying() { return !!flight; },
    onFrame: (f) => listeners.frame.push(f),
    onLight: (f) => listeners.light.push(f),
    setTime(minutes) { state.timeOverride = minutes; lightTimer = 0; },
    setWeather(w) { Object.assign(state.weather, w); updateLighting(true); },
    useControls(c) { activeControls = c; controls.enabled = c === controls; },
    start() { updateLighting(true); loop(); },
  };
}
