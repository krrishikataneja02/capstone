// Extruded footprints with a procedural facade shader modelled on the Bidholi
// look. Each building carries a "look" (style.js): cladding (concrete, slate
// coursing, plaster, glass), window type (ribbon, punched + AC units, curtain),
// roof shape (flat, metal hip/gable, barrel), slate stair towers and an open
// ground floor on columns. Everything is merged into one draw call per group
// (campus / context); a per-vertex building id drives picking and highlighting.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { KINDS } from './geo.js';
import {
  CLADDING, WINDOWS, COLORS, TOWER, BRICK_BASE_FLOORS, packStyle, resolveStyle, roofGeometry, towerFootprints,
} from './style.js';

const glsl3 = (hex) => { const c = new THREE.Color(hex); return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`; };

export const FLOOR_H = 3.4;
const SINK = 1.5; // extrude below the lowest corner so slopes never show a gap

// painted village houses: cream, ochre, dusty pink, pale blue, grey
const CONTEXT_TINTS = [0xc2b59a, 0xb8a27a, 0xc9a99a, 0xa8b0b4, 0xb5ae9f, 0xc4b083, 0xa59d92];
const VILLAGE = packStyle(CLADDING.village, WINDOWS.village);

function footprintGeometry(poly, holes, height, yBase) {
  const shape = new THREE.Shape(poly.map(([e, n]) => new THREE.Vector2(e, n)));
  for (const h of holes || []) shape.holes.push(new THREE.Path(h.map(([e, n]) => new THREE.Vector2(e, n))));
  const g = new THREE.ExtrudeGeometry(shape, { depth: height + SINK, bevelEnabled: false, curveSegments: 1 });
  g.rotateX(-Math.PI / 2);            // shape (e, n) -> (x, -z); extrusion -> +y
  g.translate(0, yBase - SINK, 0);
  return g;
}

/** Per-vertex attributes the facade shader reads. `uOf(i)` gives the
 * along-the-wall coordinate (defaults to the extrude UVs). */
function decorate(g, { bid, yBase, top, style, color, colorOf, uOf }) {
  const n = g.attributes.position.count;
  const pos = g.attributes.position.array, uv = g.attributes.uv?.array;
  const aBid = new Float32Array(n).fill(bid);
  const aH = new Float32Array(n);
  const aU = new Float32Array(n);
  const aTop = new Float32Array(n).fill(top);
  const aStyle = new Float32Array(n);
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    aH[i] = pos[i * 3 + 1] - yBase;
    aU[i] = uOf ? uOf(i) : uv[i * 2];
    aStyle[i] = typeof style === 'function' ? style(i) : style;
    const c = colorOf ? colorOf(i) : color;
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  g.setAttribute('aBid', new THREE.BufferAttribute(aBid, 1));
  g.setAttribute('aH', new THREE.BufferAttribute(aH, 1));
  g.setAttribute('aU', new THREE.BufferAttribute(aU, 1));
  g.setAttribute('aTop', new THREE.BufferAttribute(aTop, 1));
  g.setAttribute('aStyle', new THREE.BufferAttribute(aStyle, 1));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  if (g.attributes.uv) g.deleteAttribute('uv');
  g.clearGroups();
  return g;
}

/** Non-indexed geometry from (east, north, up) triangles. */
function trianglesGeometry(verts, toScene) {
  const p = new Float32Array(verts.length * 3);
  verts.forEach((v, i) => { const [x, y, z] = toScene(v); p[i * 3] = x; p[i * 3 + 1] = y; p[i * 3 + 2] = z; });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  g.computeVertexNormals();
  return g;
}

/** Slate stair tower: a box with its own per-face 0..width coordinate so the
 * shader can cut two dark vertical slots into each face. */
function towerGeometry(t, yBase, top) {
  const [c0, c1, c2, c3] = t.corners;
  const y0 = yBase - SINK, y1 = yBase + top;
  const verts = [], us = [];
  const wall = (a, b, w) => {
    const q = [[a[0], y0, -a[1]], [b[0], y0, -b[1]], [b[0], y1, -b[1]], [a[0], y1, -a[1]]];
    for (const [i, u] of [[0, 0], [1, w], [2, w], [0, 0], [2, w], [3, 0]]) { verts.push(q[i]); us.push(u); }
  };
  wall(c0, c1, t.width); wall(c1, c2, t.depth); wall(c2, c3, t.width); wall(c3, c0, t.depth);
  const r = [[c0[0], y1, -c0[1]], [c1[0], y1, -c1[1]], [c2[0], y1, -c2[1]], [c3[0], y1, -c3[1]]];
  for (const i of [0, 1, 2, 0, 2, 3]) { verts.push(r[i]); us.push(0); }
  // make every face point outwards from the tower's centre
  const cx = (c0[0] + c1[0] + c2[0] + c3[0]) / 4, cz = -(c0[1] + c1[1] + c2[1] + c3[1]) / 4, cy = (y0 + y1) / 2;
  for (let i = 0; i < verts.length; i += 3) {
    const [a, b, c] = verts.slice(i, i + 3).map(v => new THREE.Vector3(...v));
    const nrm = new THREE.Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a));
    const mid = a.clone().add(b).add(c).divideScalar(3).sub(new THREE.Vector3(cx, cy, cz));
    if (nrm.dot(mid) < 0) { [verts[i + 1], verts[i + 2]] = [verts[i + 2], verts[i + 1]]; [us[i + 1], us[i + 2]] = [us[i + 2], us[i + 1]]; }
  }
  const g = trianglesGeometry(verts, v => v);
  return { g, us };
}

export function facadeMaterial(uniforms) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0.02 });
  const FH = FLOOR_H.toFixed(2);
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>
attribute float aBid; attribute float aH; attribute float aU; attribute float aTop; attribute float aStyle;
varying float vBid; varying float vH; varying float vU; varying float vTop; varying float vStyle; varying float vWall;
varying vec2 vXZ;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vBid = aBid; vH = aH; vU = aU; vTop = aTop; vStyle = aStyle; vWall = 1.0 - step(0.5, abs(normal.y));
vXZ = position.xz;`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>
uniform float uSel; uniform float uHover; uniform vec2 uFloorSel; uniform float uNight; uniform float uTime; uniform float uEdit;
uniform sampler2D uHeat; uniform float uHeatN; uniform float uStaff;
uniform sampler2D uGranite; uniform sampler2D uStrip;
uniform sampler2D uSatRoof; uniform vec4 uSatXf; uniform float uSatRoofOn;
uniform sampler2D uSatRoof2; uniform vec4 uSatXf2; uniform float uSatRoofOn2;
varying vec2 vXZ;
vec3 heatRamp(float t) {
  // one-hue sequential blue, light (low energy per m2) -> dark (high): dataviz reference ramp steps 100..700
  vec3 c0 = vec3(0.800, 0.890, 0.992), c1 = vec3(0.318, 0.612, 0.929), c2 = vec3(0.137, 0.439, 0.804), c3 = vec3(0.055, 0.239, 0.494);
  return t < 0.33 ? mix(c0, c1, t / 0.33) : t < 0.66 ? mix(c1, c2, (t - 0.33) / 0.33) : mix(c2, c3, (t - 0.66) / 0.34);
}
varying float vBid; varying float vH; varying float vU; varying float vTop; varying float vStyle; varying float vWall;
float fh(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
// blocks replaced by a detailed model (models.js): keep them for picking, don't draw them
if (texture2D(uHeat, vec2((vBid + 0.5) / uHeatN, 0.5)).a > 0.5) discard;
float st = floor(vStyle + 0.5);
float clad = mod(st, 8.0);
float win = mod(floor(st / 8.0), 8.0);
float pil = step(64.0, st);
float hh = max(vH, 0.0);
float flr = floor(hh / ${FH});
float fy = fract(hh / ${FH});
float winMask = 0.0;
float cellX = 0.0;
float acBox = 0.0;
// window opening in metres (the Bidholi blocks: rows of recessed windows with solid piers between them),
// for the frame, the shadowed reveal, the sill and the weathering streak below
float wx = 0.0, gx0 = 0.0, gx1 = 0.0, gy0 = 0.0, gy1 = 0.0, bay = 1.0;
if (win < 0.5) {
  // window rows: 2.3 m windows in 3 m bays
  bay = 3.0; gx0 = 0.12; gx1 = 0.88; gy0 = 0.36; gy1 = 0.80;
} else if (win < 1.5) {
  // separate windows, some with a split AC unit under the sill
  bay = 3.2; gx0 = 0.3; gx1 = 0.7; gy0 = 0.34; gy1 = 0.78;
}
if (win < 1.5) {
  cellX = floor(vU / bay);
  wx = fract(vU / bay);
  winMask = step(gx0, wx) * step(wx, gx1) * step(gy0, fy) * step(fy, gy1);
  if (win > 0.5) acBox = step(0.86, fh(vec2(cellX * 1.7 + vBid, flr * 3.1))) * step(0.36, wx) * step(wx, 0.6) * step(0.17, fy) * step(fy, 0.29);
} else if (win < 2.5) {
  // curtain wall: glass with a mullion grid
  cellX = floor(vU / 1.5);
  winMask = step(0.05, fract(vU / 1.5)) * step(0.04, fy);
} else if (win < 3.5) {
  winMask = 0.0;
} else if (win < 4.5) {
  // village houses: punched windows
  cellX = floor(vU / 3.0);
  float wx = fract(vU / 3.0);
  winMask = step(0.28, wx) * step(wx, 0.72) * step(0.36, fy) * step(fy, 0.8);
}
winMask *= vWall * step(hh, vTop - 0.75) * step(0.9, hh);
acBox *= vWall * step(0.9, hh) * step(hh, vTop - 0.75);
float frameM = 0.0, revealM = 0.0, sillM = 0.0, streakM = 0.0, glassV = 0.5;
if (win < 1.5) {
  float Wm = (gx1 - gx0) * bay, Hm = (gy1 - gy0) * ${FH};
  float du = (wx - gx0) * bay, dv = (fy - gy0) * ${FH};       // metres inside the opening
  vec2 aw = max(fwidth(vec2(vU, hh)), vec2(0.002));
  float fr = 0.07;
  frameM = max(max(1.0 - smoothstep(fr, fr + aw.x, du), smoothstep(Wm - fr - aw.x, Wm - fr, du)),
               max(1.0 - smoothstep(fr, fr + aw.y, dv), smoothstep(Hm - fr - aw.y, Hm - fr, dv)));
  frameM = max(frameM, 1.0 - smoothstep(0.035, 0.035 + aw.x, abs(du - Wm * 0.5)));   // mullion
  frameM = max(frameM, 1.0 - smoothstep(0.03, 0.03 + aw.y, abs(dv - Hm * 0.7)));     // transom
  // the opening is set back ~25 cm: the head and one jamb throw a shadow on the glass
  revealM = max(smoothstep(Hm - 0.22, Hm - 0.12, dv), 1.0 - smoothstep(0.08, 0.16, du));
  glassV = clamp(dv / Hm, 0.0, 1.0);
  float inX = step(gx0 - 0.02, wx) * step(wx, gx1 + 0.02);
  sillM = vWall * inX * step(fy, gy0) * step(gy0 - 0.03, fy) * step(0.9, hh) * step(hh, vTop - 0.75);
  // rain streaks below each sill, fading down the wall
  streakM = vWall * step(gx0 + 0.05, wx) * step(wx, gx1 - 0.05) * step(fy, gy0 - 0.03) * smoothstep(0.0, gy0, fy) * step(0.9, hh) * step(hh, vTop - 0.75)
          * (0.5 + 0.5 * fh(vec2(cellX + vBid * 2.1, flr)));
}
if (win > 4.5) {
  // stair tower: two dark full-height slots per face (vU runs 0..face width)
  float sw = ${TOWER.width.toFixed(2)};
  float a = abs(vU - sw * 0.36), b = abs(vU - sw * 0.64);
  winMask = vWall * step(min(a, b), 0.22) * step(1.2, hh) * step(hh, vTop - 1.0);
  cellX = floor(vU);
}
// open ground floor: deep shadowed recess behind columns every 6 m
float colm = step(fract(vU / 6.0), 0.09);
float pilo = pil * vWall * (1.0 - step(${FH}, hh)) * step(0.15, hh);
winMask *= 1.0 - pilo;
acBox *= 1.0 - pilo;
vec3 base = diffuseColor.rgb;
vec3 wall;
if (clad < 0.5) {
  // speckled granite panels: texture quilted from our Block 6 photo (8.5 m tile), 1.2 x 0.97 m panel grid
  // (speckle softened: from across a quad the granite reads as an even mid-grey, as in the photos)
  vec3 tg = mix(vec3(1.0), texture2D(uGranite, vec2(vU, hh) / 8.5).rgb / vec3(0.2993, 0.2691, 0.2236), 0.55);
  vec2 pc = vec2(vU / 1.2, hh / 0.97);
  float tone = fh(floor(pc) + vBid * 0.37);
  vec2 jd = abs(fract(pc + 0.5) - 0.5) * vec2(1.2, 0.97);          // metres to the nearest joint
  vec2 aa = max(fwidth(vec2(vU, hh)), vec2(0.004));
  float jl = max(1.0 - smoothstep(0.008, 0.008 + aa.x, jd.x), 1.0 - smoothstep(0.008, 0.008 + aa.y, jd.y));
  wall = base * tg * (0.93 + 0.12 * tone);
  float nearJ = 1.0 - smoothstep(0.01, 0.04, max(aa.x, aa.y));   // joints only where they are big enough to see
  wall = mix(wall, wall * 1.3 + 0.01, jl * 0.3 * nearJ * vWall);
} else if (clad > 3.5 && clad < 4.5) {
  float stone = fh(floor(vec2(vU * 1.6, hh * 2.6)));
  wall = base * (0.9 + 0.14 * stone);
} else if (clad < 1.5) {
  // strip stone (stair towers, Block 6/7 style): texture built from our close-up photo, 1 m tile
  vec3 ts = texture2D(uStrip, vec2(vU, hh) / 1.0).rgb / vec3(0.341, 0.3419, 0.3248);
  wall = base * ts;
} else if (clad > 5.5) {
  // red brick (Block 11) over a grey stone base of BRICK_BASE_FLOORS floors
  if (hh < ${(BRICK_BASE_FLOORS * FLOOR_H).toFixed(2)}) {
    float course = floor(hh / 0.24);
    float blk = floor((vU + fh(vec2(course, 7.0)) * 3.0) / (0.55 + 0.6 * fh(vec2(course, 3.0))));
    wall = ${glsl3(COLORS.slate)} * (0.8 + 0.3 * fh(vec2(blk, course))) * (0.82 + 0.18 * smoothstep(0.0, 0.12, fract(hh / 0.24)));
  } else {
    float row = floor(hh / 0.15);
    float bx = floor((vU + mod(row, 2.0) * 0.14) / 0.28);
    float mortar = step(0.12, fract(hh / 0.15)) * step(0.06, fract((vU + mod(row, 2.0) * 0.14) / 0.28));
    wall = base * (0.86 + 0.2 * fh(vec2(bx, row))) * (0.9 + 0.1 * mortar);
  }
} else if (clad < 2.5) {
  wall = base * (0.97 + 0.04 * fh(floor(vec2(vU * 0.5, hh * 0.5))));
} else if (clad < 3.5) {
  wall = base;
} else {
  // standing-seam metal
  float sf = fract(vU / 0.55);
  wall = base * (0.8 + 0.2 * smoothstep(0.0, 0.07, sf) * (1.0 - smoothstep(0.93, 1.0, sf)));
}
// dark slab line at each floor on concrete and plaster
float slab = vWall * (1.0 - smoothstep(0.0, 0.035, fy)) * step(0.9, hh) * (step(clad, 0.5) + step(1.5, clad) * step(clad, 2.5));
wall *= 1.0 - 0.18 * slab;
// the measured colours are sunlit walls as photographed; under this sun they render a touch light
wall *= mix(1.0, 0.84, step(clad, 2.5));   // concrete, slate, plaster
wall *= 1.0 - 0.1 * streakM;
// light precast coping along the roofline, dark stone plinth at the foot of the wall
float notVillage = 1.0 - step(3.5, clad) * step(clad, 4.5);
float cope = vWall * notVillage * step(vTop - 0.32, hh) * step(0.9, vTop);
wall = mix(wall, vec3(0.6, 0.59, 0.56) * (0.92 + 0.08 * fh(vec2(floor(vU / 1.5), vBid))), cope * 0.9);
float plinth = vWall * notVillage * (1.0 - step(0.6, hh));
wall = mix(wall, vec3(0.27, 0.26, 0.25) * (0.85 + 0.3 * fh(floor(vec2(vU * 2.2, hh * 4.0)))), plinth);
wall = mix(wall, wall * 0.26, pilo * (1.0 - colm));
// flat concrete roof: 2 m cast slabs with a little tone variation
vec3 roof = (base * 1.02 + 0.02) * (0.93 + 0.1 * fh(floor(vXZ / 2.0) + vBid));
{
  // the real rooftop from the satellite image (footprints were traced from the same kind of imagery):
  // the sharp campus layer where it covers, else the wider one
  vec2 r1 = vec2(uSatXf.x * vXZ.x + uSatXf.y, uSatXf.z * vXZ.y + uSatXf.w);
  vec2 r2 = vec2(uSatXf2.x * vXZ.x + uSatXf2.y, uSatXf2.z * vXZ.y + uSatXf2.w);
  float in1 = uSatRoofOn * step(0.0, min(min(r1.x, r1.y), min(1.0 - r1.x, 1.0 - r1.y)));
  float in2 = uSatRoofOn2 * step(0.0, min(min(r2.x, r2.y), min(1.0 - r2.x, 1.0 - r2.y)));
  vec3 s1 = texture2D(uSatRoof, clamp(r1, 0.0, 1.0)).rgb, s2 = texture2D(uSatRoof2, clamp(r2, 0.0, 1.0)).rgb;
  vec3 sr = mix(s2, s1, in1);
  // imagery is ~0.5 m/px: real from a distance, a smear up close, so fade to the concrete roof as the camera nears
  float farAway = smoothstep(90.0, 260.0, length(vViewPosition));
  roof = mix(roof, pow(sr, vec3(0.92)) * 1.12, max(in1, in2) * farAway);
}
vec3 glass = vec3(0.075, 0.09, 0.105);
float isMetal = step(4.5, clad) * step(clad, 5.5);
vec3 surf = isMetal > 0.5 ? wall : mix(roof, wall, vWall);
// glass catches more sky towards the top of the pane; dark grey aluminium frames; shadowed reveal
vec3 pane = glass * (0.8 + 0.6 * glassV) + vec3(0.0, 0.012, 0.03) * glassV;
pane = mix(pane, vec3(0.2, 0.205, 0.21), frameM);
pane *= 1.0 - 0.5 * revealM;
diffuseColor.rgb = mix(surf, pane, winMask);
diffuseColor.rgb = mix(diffuseColor.rgb, surf * 1.18 + 0.02, sillM);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.5, 0.51, 0.5), acBox);
float isSel = 1.0 - step(0.5, abs(vBid - uSel));
float isHover = 1.0 - step(0.5, abs(vBid - uHover));
float isFloor = (1.0 - step(0.5, abs(vBid - uFloorSel.x))) * step(uFloorSel.y - 0.001, flr) * step(flr, uFloorSel.y + 0.001) * vWall;
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.95, 0.62, 0.18), 0.22 * isSel + 0.10 * isHover);
// staff view: buildings with live data take the energy colour (windows stay readable); the rest fade to grey
vec4 heatTexel = texture2D(uHeat, vec2((vBid + 0.5) / uHeatN, 0.5));
float alertOn = 0.0;
if (uStaff > 0.5) {
  if (heatTexel.b > 0.5) {
    vec3 hc = heatRamp(heatTexel.r);
    diffuseColor.rgb = mix(hc, glass * 1.4, winMask * 0.6);
    alertOn = step(0.5, heatTexel.g);
  } else {
    float g = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
    diffuseColor.rgb = vec3(g) * 0.8 + 0.12;
  }
}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.18, winMask * (1.0 - frameM));
if (clad > 4.5 && clad < 5.5) roughnessFactor = 0.5;`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
metalnessFactor = mix(metalnessFactor, 0.7, winMask * (1.0 - frameM));
if (clad > 4.5 && clad < 5.5) metalnessFactor = 0.35;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
float lit = step(0.42, fh(vec2(flr * 7.13 + vBid * 3.31, cellX)));
totalEmissiveRadiance += vec3(1.0, 0.74, 0.42) * winMask * (1.0 - frameM) * lit * uNight * 1.4;
float pulse = 0.65 + 0.35 * sin(uTime * 3.0);
totalEmissiveRadiance += vec3(1.0, 0.6, 0.15) * isFloor * (0.55 + 0.45 * winMask) * pulse * 1.6;
totalEmissiveRadiance += vec3(0.95, 0.55, 0.12) * isSel * 0.08;
// open energy alert: pulse in the reserved critical red (#dc3c3d); the panel always names it in text too
totalEmissiveRadiance += vec3(0.86, 0.235, 0.24) * alertOn * (0.25 + 0.55 * (0.5 + 0.5 * sin(uTime * 4.0)));`);
  };
  m.customProgramCacheKey = () => 'upes-facade-v10';
  return m;
}

/** For each vertex of an extruded footprint: the index of the footprint wall it belongs to (-1 = roof/floor). */
function wallEdgeOf(g, poly) {
  const pos = g.attributes.position.array, n = pos.length / 3;
  const out = new Int16Array(n).fill(-1);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), nrm = new THREE.Vector3();
  for (let t = 0; t < n; t += 3) {
    a.fromArray(pos, t * 3); b.fromArray(pos, t * 3 + 3); c.fromArray(pos, t * 3 + 6);
    nrm.crossVectors(b.clone().sub(a), c.clone().sub(a)).normalize();
    if (Math.abs(nrm.y) > 0.5) continue;
    const e = (a.x + b.x + c.x) / 3, nn = -(a.z + b.z + c.z) / 3;
    let best = -1, bd = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      const dx = q[0] - p[0], dy = q[1] - p[1], l2 = dx * dx + dy * dy || 1;
      const s = Math.max(0, Math.min(1, ((e - p[0]) * dx + (nn - p[1]) * dy) / l2));
      const d = Math.hypot(e - p[0] - s * dx, nn - p[1] - s * dy);
      if (d < bd) { bd = d; best = i; }
    }
    out[t] = out[t + 1] = out[t + 2] = best;
  }
  return out;
}

const texLoader = new THREE.TextureLoader();
const texCache = new Map();
function decalTexture(url) {
  if (!texCache.has(url)) {
    const t = texLoader.load(url);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    texCache.set(url, t);
  }
  return texCache.get(url);
}

const BLANK = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
BLANK.needsUpdate = true;

/** Wall textures made from our own campus photos (blender/make_materials.py); mirrored so tiles never show a seam. */
function wallTexture(url) {
  if (!texCache.has(url)) {
    const t = texLoader.load(url);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.MirroredRepeatWrapping;
    t.anisotropy = 8;
    texCache.set(url, t);
  }
  return texCache.get(url);
}

/** Photo cut-outs (murals, signs) fixed flat onto a footprint wall: {tex, edge, along, bottom, width, height}. */
function decalMeshes(b, yBase) {
  const out = [];
  const ccw = b.poly.reduce((s, p, i) => { const q = b.poly[(i + 1) % b.poly.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) > 0;
  for (const d of b.decals || []) {
    const p = b.poly[d.edge], q = b.poly[(d.edge + 1) % b.poly.length];
    if (!p || !q) continue;
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    const tx = (q[0] - p[0]) / l, ty = (q[1] - p[1]) / l;
    const nx = ccw ? ty : -ty, ny = ccw ? -tx : tx;              // outward normal (east, north)
    const off = 0.06;
    const e = p[0] + tx * d.along + nx * off, n = p[1] + ty * d.along + ny * off;
    const mat = new THREE.MeshStandardMaterial({ map: decalTexture(d.tex), roughness: 0.85, metalness: 0,
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(d.width, d.height), mat);
    m.position.set(e, yBase + d.bottom + d.height / 2, -n);
    m.lookAt(e + nx, yBase + d.bottom + d.height / 2, -(n + ny));  // face outwards
    m.receiveShadow = true;
    m.name = `decal-${b.id}`;
    out.push(m);
  }
  return out;
}

/** Wall colour for a campus building from its look and type. */
function wallColor(b, style, bid, c) {
  if (style.cladding === 'slate') c.setHex(COLORS.slate);
  else if (style.cladding === 'brick') c.setHex(COLORS.brick);
  else if (style.cladding === 'concrete' && (!b.kind || b.kind === 'academic' || b.kind === 'other')) c.setHex(COLORS.concrete);
  else if (style.cladding === 'plaster') c.set(style.tint || COLORS.plaster);
  else if (style.cladding === 'glass') c.setHex(COLORS.glass);
  else c.setHex((KINDS[b.kind] || KINDS.other).color);
  if (style.tint && style.cladding !== 'plaster') c.set(style.tint);   // measured from that wall's photo
  // small per-building variation so neighbours read as separate blocks
  return c.offsetHSL(0, 0, ((bid * 0.618) % 1 - 0.5) * 0.05);
}

/**
 * @returns {{group, campus, context, list, uniforms, pick(intersection)}}
 * list[bid] is the merged building object; bids are unique across both meshes.
 */
export function buildBuildings(buildings, terrain, ground0) {
  const uniforms = {
    uSel: { value: -1 }, uHover: { value: -1 }, uFloorSel: { value: new THREE.Vector2(-1, -1) },
    uNight: { value: 0 }, uTime: { value: 0 }, uEdit: { value: 0 },
    uGranite: { value: wallTexture('textures/granite.jpg') }, uStrip: { value: wallTexture('textures/strip.jpg') },
    // filled in by main.js once the satellite imagery has loaded
    uSatRoof: { value: BLANK }, uSatXf: { value: new THREE.Vector4() }, uSatRoofOn: { value: 0 },
    uSatRoof2: { value: BLANK }, uSatXf2: { value: new THREE.Vector4() }, uSatRoofOn2: { value: 0 },
  };
  const list = [];
  const campusParts = [], contextParts = [], decals = [];
  const c = new THREE.Color();
  buildings.forEach((b) => {
    if (!b.poly || b.poly.length < 3) return;
    const base = b.base ?? Math.min(...b.poly.map(([e, n]) => terrain.at(e, n)));
    const yBase = base - ground0;
    const bid = list.length;
    const style = b.onCampus ? resolveStyle(b) : null;
    list.push({ ...b, bid, yBase, look: style });
    let g;
    try { g = footprintGeometry(b.poly, b.holes, b.height, yBase); } catch { return; }
    if (!b.onCampus) {
      c.setHex(CONTEXT_TINTS[bid % CONTEXT_TINTS.length]);
      contextParts.push(decorate(g, { bid, yBase, top: b.height, style: VILLAGE, color: c.clone() }));
      return;
    }
    const wc = wallColor(b, style, bid, c).clone();
    const packed = packStyle(CLADDING[style.cladding], WINDOWS[style.windows], style.pilotis);
    // walls the photos show without windows (e.g. Block 6's mural wall)
    const blank = new Set(Array.isArray(b.style?.blank) ? b.style.blank : []);
    let styleOf = packed;
    if (blank.size) {
      const edgeOf = wallEdgeOf(g, b.poly);
      const plain = packStyle(CLADDING[style.cladding], WINDOWS.none, style.pilotis);
      styleOf = i => (blank.has(edgeOf[i]) ? plain : packed);
    }
    campusParts.push(decorate(g, { bid, yBase, top: b.height, color: wc, style: styleOf }));
    if (b.decals?.length) decals.push(...decalMeshes(b, yBase));

    // pitched or curved roof on top of the flat one
    const roof = roofGeometry(b.poly, style.roof);
    if (roof) {
      const yTop = yBase + b.height;
      const rg = trianglesGeometry(roof.verts, ([e, n, h]) => [e, yTop + h, -n]);
      const rc = new THREE.Color(style.roofColor || COLORS.roof);
      const endStyle = packStyle(CLADDING[style.cladding], WINDOWS.none);
      const metal = packStyle(CLADDING.metal, WINDOWS.none);
      campusParts.push(decorate(rg, {
        bid, yBase, top: b.height, uOf: i => roof.along[i],
        style: i => (roof.part[(i / 3) | 0] === 'end' ? endStyle : metal),
        colorOf: i => (roof.part[(i / 3) | 0] === 'end' ? wc : rc),
      }));
    }

    // slate stair towers on the chosen walls
    const towerStyle = packStyle(CLADDING.slate, WINDOWS.slots);
    const tc = new THREE.Color(COLORS.tower).offsetHSL(0, 0, ((bid * 0.618) % 1 - 0.5) * 0.04);
    for (const t of towerFootprints(b.poly, style.towers)) {
      const top = b.height + TOWER.extra + (roof ? roof.rise : 0);
      const { g: tg, us } = towerGeometry(t, yBase, top);
      campusParts.push(decorate(tg, { bid, yBase, top, style: towerStyle, color: tc, uOf: i => us[i] }));
    }
  });
  // staff view: one texel per building id. r = energy per m2 (0..1), g = open alert, b = has live data
  const heatN = Math.max(1, list.length);
  const heatData = new Uint8Array(heatN * 4);
  const heatTex = new THREE.DataTexture(heatData, heatN, 1, THREE.RGBAFormat);
  heatTex.magFilter = heatTex.minFilter = THREE.NearestFilter;
  heatTex.needsUpdate = true;
  Object.assign(uniforms, { uHeat: { value: heatTex }, uHeatN: { value: heatN }, uStaff: { value: 0 } });
  /** byRef: Map(footprint id or editor key -> {heat: 0..1, alert: bool}); null switches the staff view off. */
  const setHeat = (byRef) => {
    for (let i = 0; i < heatN; i++) heatData[i * 4] = heatData[i * 4 + 1] = heatData[i * 4 + 2] = 0;  // alpha = hidden flag, kept
    if (byRef) {
      list.forEach((b, i) => {
        const h = byRef.get(b.id) || (b.editKey && byRef.get(b.editKey));
        if (!h) return;
        heatData[i * 4] = Math.round(Math.max(0, Math.min(1, h.heat)) * 255);
        heatData[i * 4 + 1] = h.alert ? 255 : 0;
        heatData[i * 4 + 2] = 255;
      });
    }
    heatTex.needsUpdate = true;
    uniforms.uStaff.value = byRef ? 1 : 0;
  };
  /** Footprint ids drawn by a detailed model instead (they stay pickable). Also hides their photo decals. */
  const setHidden = (ids) => {
    list.forEach((b, i) => { heatData[i * 4 + 3] = ids.has(b.id) ? 255 : 0; });
    heatTex.needsUpdate = true;
    for (const d of decals) d.visible = !ids.has(d.name.slice('decal-'.length));
  };
  const mat = facadeMaterial(uniforms);
  // shadow pass: hidden (model-replaced) blocks cast no shadow either
  const depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depthMat.onBeforeCompile = (s) => {
    s.uniforms.uHeat = uniforms.uHeat;
    s.uniforms.uHeatN = uniforms.uHeatN;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aBid; varying float vBid;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBid = aBid;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uHeat; uniform float uHeatN; varying float vBid;')
      .replace('void main() {', 'void main() {\n  if (texture2D(uHeat, vec2((vBid + 0.5) / uHeatN, 0.5)).a > 0.5) discard;');
  };
  depthMat.customProgramCacheKey = () => 'upes-facade-depth-v1';
  const group = new THREE.Group();
  const mk = (parts, name) => {
    if (!parts.length) return null;
    const mesh = new THREE.Mesh(mergeGeometries(parts), mat);
    mesh.customDepthMaterial = depthMat;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = name;
    group.add(mesh);
    return mesh;
  };
  const campus = mk(campusParts, 'buildings-campus');
  const context = mk(contextParts, 'buildings-context');
  for (const d of decals) group.add(d);
  const pick = (hit) => {
    if (!hit?.face) return null;
    const bid = hit.object.geometry.attributes.aBid.getX(hit.face.a);
    return list[Math.round(bid)] || null;
  };
  return { group, campus, context, list, uniforms, pick, setHeat, setHidden };
}

/** Top-centre of a building in scene space (for labels and camera framing). */
export function buildingTop(b) {
  return new THREE.Vector3(b.anchor[0], b.yBase + b.height, -b.anchor[1]);
}

export function buildingRadius(b) {
  let r = 0;
  for (const [e, n] of b.poly) r = Math.max(r, Math.hypot(e - b.anchor[0], n - b.anchor[1]));
  return r;
}
