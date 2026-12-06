// Real satellite imagery draped on the terrain (Esri World Imagery, streamed
// live in the browser with attribution; never downloaded to disk or shipped).
// Three layers, each shown the moment it arrives, so a slow network still gets
// a real-looking campus first:
//   hi  zoom 18 (~0.5 m/px, the best Esri has at Bidholi) over the campus core
//   mid zoom 17 (~1 m/px) over the rest of the detailed terrain
//   lo  zoom 13 (~19 m/px) over the horizon ring of hills
// Every layer maps scene (x, z) to texture uv with an affine transform: Web
// Mercator is linear to well under a pixel at these sizes.
import * as THREE from 'three';

const URL_T = (z, y, x) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
export const SAT_ATTRIB = 'Imagery © Esri, Maxar, Earthstar Geographics';
const CORE_HALF_M = 520;   // half-size of the zoom-18 square around the campus origin

export function lonlatToPx(lat, lon, z) {
  const n = 2 ** z * 256, lr = lat * Math.PI / 180;
  return [(lon + 180) / 360 * n, (1 - Math.log(Math.tan(lr) + 1 / Math.cos(lr)) / Math.PI) / 2 * n];
}

function loadTile(z, y, x, tries = 2) {
  return new Promise((res) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => res(img);
    img.onerror = () => (tries > 1 ? loadTile(z, y, x, tries - 1).then(res) : res(null));
    img.src = URL_T(z, y, x);
  });
}

const layerNames = ['Lo', 'Mid', 'Hi'];

/** Patch the shared terrain material once, before the first render; layers fill in later. */
export function prepareGround(material) {
  const U = { uSatOn: { value: 1 } };
  for (const L of layerNames) {
    U[`uSat${L}`] = { value: null };
    U[`uSat${L}Xf`] = { value: new THREE.Vector4() };
    U[`uSat${L}On`] = { value: 0 };
  }
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (s, r) => {
    prev?.call(material, s, r);
    Object.assign(s.uniforms, U);
    const decl = layerNames.map(L => `uniform sampler2D uSat${L}; uniform vec4 uSat${L}Xf; uniform float uSat${L}On;`).join('\n');
    const mix1 = (L) => `
  { vec2 uv = vec2(uSat${L}Xf.x * p.x + uSat${L}Xf.y, uSat${L}Xf.z * p.y + uSat${L}Xf.w);
    vec2 e = min(uv, 1.0 - uv);
    float a = smoothstep(0.0, 0.012, min(e.x, e.y)) * uSat${L}On;
    col = mix(col, pow(texture2D(uSat${L}, clamp(uv, 0.0, 1.0)).rgb, vec3(0.92)) * 1.18, a); }`;
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float uSatOn;\n${decl}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  // imagery already holds its own shading, so it is lifted a little before the scene's sun lights it
  vec2 p = vWPos.xz;
  vec3 col = diffuseColor.rgb;${layerNames.map(mix1).join('')}
  // up close the 0.5 m pixels smear: add ground-scale detail the image can't hold (grass clumps on green,
  // fine aggregate on grey paving), fading out where the image is sharp enough on its own
  float near = (1.0 - smoothstep(30.0, 160.0, length(vViewPosition))) * uSatOn;
  if (near > 0.0) {
    float n1 = gvn(p * 1.9), n2 = gvn(p * 0.47 + 17.0), n3 = gvn(p * 7.3 + 3.0);
    float green = smoothstep(0.0, 0.06, (col.g - max(col.r, col.b)) / (col.r + col.g + col.b + 1e-3));
    vec3 grass = col * (0.78 + 0.3 * n1 + 0.14 * n2) * vec3(0.96, 1.03, 0.94);
    vec3 pave = col * (0.92 + 0.1 * n3 + 0.06 * n2);
    col = mix(col, mix(pave, grass, green), near);
  }
  diffuseColor.rgb = mix(diffuseColor.rgb, col, uSatOn);
}`);
    s.fragmentShader = s.fragmentShader.replace('uniform float uSatOn;', `uniform float uSatOn;
float gvh(vec2 q) { vec3 p3 = fract(vec3(q.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float gvn(vec2 q) { vec2 i = floor(q), f = fract(q); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(gvh(i), gvh(i + vec2(1, 0)), f.x), mix(gvh(i + vec2(0, 1)), gvh(i + vec2(1, 1)), f.x), f.y); }`);
  };
  material.customProgramCacheKey = () => 'sat-ground-v3';
  material.needsUpdate = true;
  return U;
}

/**
 * Load the three layers into the uniforms from prepareGround. Calls onLayer(name, {tex, xf}) as each one lands.
 * Resolves when all are done (failed layers are skipped; the drawn ground stays there).
 */
export async function loadSatellite({ U, origin, nearBox, farBox, onLayer, onProgress }) {
  const phi = origin.lat * Math.PI / 180;
  const mPerDegLat = 110574, mPerDegLon = 111320 * Math.cos(phi);
  const toLL = (e, n) => [origin.lat + n / mPerDegLat, origin.lon + e / mPerDegLon];
  let tiles = 0;

  async function layer(name, z, [e0, n0, e1, n1], aniso) {
    const [s, w] = toLL(e0, n0), [nn, ee] = toLL(e1, n1);
    const [px0, py0] = lonlatToPx(nn, w, z), [px1, py1] = lonlatToPx(s, ee, z);
    const tx0 = Math.floor(px0 / 256), ty0 = Math.floor(py0 / 256), tx1 = Math.floor(px1 / 256), ty1 = Math.floor(py1 / 256);
    const W = (tx1 - tx0 + 1) * 256, H = (ty1 - ty0 + 1) * 256;
    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const g = canvas.getContext('2d');
    const jobs = [];
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) jobs.push([ty, tx]);
    const total = jobs.length;
    let failed = 0;
    await Promise.all(Array.from({ length: 12 }, async () => {
      while (jobs.length) {
        const [ty, tx] = jobs.shift();
        const img = await loadTile(z, ty, tx);
        if (img) g.drawImage(img, (tx - tx0) * 256, (ty - ty0) * 256); else failed++;
        onProgress?.(++tiles);
      }
    }));
    if (failed > total * 0.4) throw new Error(`${name}: ${failed}/${total} tiles failed`);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = aniso;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    // affine scene (x, z) -> uv, linearised at the campus origin (scene z = -north)
    const N = 2 ** z * 256;
    const [opx, opy] = lonlatToPx(origin.lat, origin.lon, z);
    const kx = N / (360 * mPerDegLon), kz = N / (360 * mPerDegLat * Math.cos(phi));
    const xf = new THREE.Vector4(kx / W, (opx - tx0 * 256) / W, -kz / H, 1 - (opy - ty0 * 256) / H);
    U[`uSat${name}`].value = tex;
    U[`uSat${name}Xf`].value.copy(xf);
    U[`uSat${name}On`].value = 1;
    onLayer?.(name, { tex, xf });
  }

  const C = CORE_HALF_M;
  const run = (name, z, box, aniso) => layer(name, z, box, aniso)
    .catch(e => console.warn('satellite layer skipped:', e.message));
  // the campus core first (that's what the camera looks at), the rest in parallel
  await Promise.all([
    run('Hi', 18, [-C, -C, C, C], 16),
    run('Lo', 13, farBox, 8),
    run('Mid', 17, nearBox, 16),
  ]);
}
