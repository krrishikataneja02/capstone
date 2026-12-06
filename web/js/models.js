// Detailed block models (web/data/models.json) that replace a footprint's extruded box: Block 6 built in Blender
// from a calibrated photo (blender/scene_block6.py --export). The .glb is in campus metres already; this module
// stands it on its footprint's ground, rebuilds the materials Blender drew with shader nodes (granite with its
// 1.2 x 0.97 m panel joints, strip stone, polished dark granite) from the same photo textures, and hides the box.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const tl = new THREE.TextureLoader();
function tex(url) {
  const t = tl.load(url);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.MirroredRepeatWrapping;
  t.anisotropy = 8;
  return t;
}

/**
 * Box-projected photo texture in the block's own frame (local x along the south face, y up, z = -into the
 * building), like Blender's box projection on Object coordinates. `joints` adds the panel grid of Block 6.
 */
function boxMaterial({ map, tile, gain, rough = 0.85, joints = null, toLocal }) {
  const m = new THREE.MeshStandardMaterial({ roughness: rough, metalness: 0 });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uMap: { value: map }, uToLocal: { value: toLocal }, uGain: { value: gain } });
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nuniform mat4 uToLocal; varying vec3 vL; varying vec3 vLN;')
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
vec4 wp = modelMatrix * vec4(transformed, 1.0);
vL = (uToLocal * wp).xyz;
vLN = normalize(mat3(uToLocal) * normalize(mat3(modelMatrix) * objectNormal));`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>
uniform sampler2D uMap; uniform vec3 uGain; varying vec3 vL; varying vec3 vLN;
float jh(vec3 p){ p = fract(p * vec3(.1031, .1030, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
{
  vec3 an = abs(vLN);
  vec3 w = pow(an, vec3(6.0)); w /= (w.x + w.y + w.z);
  vec3 c = texture2D(uMap, vec2(vL.x, vL.y) / ${tile.toFixed(3)}).rgb * w.z
         + texture2D(uMap, vec2(vL.z, vL.y) / ${tile.toFixed(3)}).rgb * w.x
         + texture2D(uMap, vec2(vL.x, vL.z) / ${tile.toFixed(3)}).rgb * w.y;
  c *= uGain;
${joints ? `
  // Block 6 panel grid: 1.2 m wide (offset ${joints.xOff}), 0.97 m tall (offset ${joints.zOff});
  // white sealant in the vertical joints, dark shadow in the horizontal ones, a tone per panel
  float h = vL.x * an.z + (-vL.z) * an.x;
  float vert = 1.0 - an.y;
  vec2 cell = vec2((h - ${joints.xOff}) / 1.2, (vL.y - ${joints.zOff}) / 0.97);
  vec2 dm = abs(fract(cell + 0.5) - 0.5) * vec2(1.2, 0.97);
  vec2 aa = max(fwidth(vec2(h, vL.y)), vec2(0.003));
  float vj = (1.0 - smoothstep(0.006, 0.006 + aa.x, dm.x)) * vert;
  float hj = (1.0 - smoothstep(0.004, 0.004 + aa.y, dm.y)) * vert;
  float tone = 0.94 + 0.12 * jh(vec3(floor(cell + 0.5), floor(an.x * 10.0 + 0.5)));
  c *= tone;
  // joints are millimetres wide: full strength up close, faint from a distance (else the wall reads as tiles)
  float near = 1.0 - smoothstep(0.006, 0.03, max(aa.x, aa.y));
  c = mix(c, c * 1.5 + 0.05, vj * (0.25 + 0.4 * near));
  c = mix(c, c * 0.35, hj * (0.3 + 0.4 * near));` : ''}
  diffuseColor.rgb = c;
}`);
  };
  m.customProgramCacheKey = () => `box-${tile}-${!!joints}`;
  return m;
}

function rebuildMaterials(root, toLocal) {
  const granite = tex('textures/granite.jpg'), strip = tex('textures/strip.jpg');
  const G = 2048 / 240;   // the granite tile covers 8.53 m, as in Blender
  const made = {
    granite: boxMaterial({ map: granite, tile: G, gain: new THREE.Vector3(0.8, 0.76, 0.7), joints: { xOff: 0.02, zOff: 0.23 }, toLocal }),
    dark_granite: boxMaterial({ map: granite, tile: G, gain: new THREE.Vector3(0.17, 0.17, 0.18), rough: 0.3, toLocal }),
    strip_stone: boxMaterial({ map: strip, tile: 1.0, gain: new THREE.Vector3(1.15, 1.14, 1.1), rough: 0.7, toLocal }),
    coping: new THREE.MeshStandardMaterial({ color: new THREE.Color(0.4, 0.4, 0.39), roughness: 0.8 }),
    roof: new THREE.MeshStandardMaterial({ color: new THREE.Color(0.28, 0.27, 0.26), roughness: 0.95 }),
    rubble: boxMaterial({ map: granite, tile: 2.0, gain: new THREE.Vector3(1.25, 1.15, 1.0), rough: 0.95, toLocal }),
    paving: new THREE.MeshStandardMaterial({ color: new THREE.Color(0.42, 0.41, 0.39), roughness: 0.9 }),
  };
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = o.receiveShadow = true;
    const name = o.material?.name || '';
    if (made[name]) o.material = made[name];
    else if (name.startsWith('mural_')) {
      // exported as BLEND, which also turns depth writing off and lets the wall behind paint over it
      o.material.alphaTest = 0.5;
      o.material.transparent = false;
      o.material.depthWrite = true;
      o.material.side = THREE.DoubleSide;
    } else if (/^(bract|leaf)/.test(name)) {
      o.material.side = THREE.DoubleSide;
      o.castShadow = true;
    }
  });
}

/** Terrain height under a point given in the model's own frame ([x along the face, z out from it]). */
function groundHeight(scene, frame, local) {
  const T = scene.getObjectByName('terrain-near');
  if (!T || !local) return null;
  const p = new THREE.Vector3(local[0], 0, local[1]).applyMatrix4(frame.matrixWorld);
  p.y = 1000;
  const hit = new THREE.Raycaster(p, new THREE.Vector3(0, -1, 0)).intersectObject(T)[0];
  return hit ? hit.point.y : null;
}

/**
 * Load every model in data/models.json and stand it on its footprint.
 * getB() returns the current buildings object (it is rebuilt by the editor); hidden boxes are re-applied by reapply().
 */
export async function loadModels(scene, getB) {
  const res = await fetch('data/models.json');
  if (!res.ok) return null;
  const { models = [] } = await res.json();
  const loader = new GLTFLoader();
  const hidden = new Set();
  const group = new THREE.Group();
  group.name = 'detailed-models';
  scene.add(group);
  for (const m of models) {
    const B = getB();
    const base = B.list.find(b => b.id === m.base);
    if (!base) { console.warn('model base footprint missing:', m.base); continue; }
    try {
      const gltf = await loader.loadAsync(m.url);
      const root = gltf.scene;
      root.updateMatrixWorld(true);
      // the block's own frame = its Blender root empty (south-face west corner, x along the face)
      const frame = root.getObjectByName(m.frame || 'Block6') || root;
      // stand it on the real ground where the photo was taken (in front of the photographed face), not on the
      // footprint's lowest corner: the campus slopes, and the bench and pots there must sit on the ground
      root.position.y = groundHeight(scene, frame, m.ground_local) ?? base.yBase;
      root.updateMatrixWorld(true);
      const toLocal = frame.matrixWorld.clone().invert();
      rebuildMaterials(root, toLocal);
      group.add(root);
      for (const id of m.hides || []) hidden.add(id);
    } catch (e) {
      console.warn('model failed to load:', m.url, e.message);
    }
  }
  const reapply = () => getB()?.setHidden?.(hidden);
  reapply();
  return { group, reapply, hidden };
}
