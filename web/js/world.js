// Static world: terrain (near + horizon ring), roads, boundary wall, river,
// trees. Scene space: x = east, y = up (metres above campus origin ground),
// z = -north.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { pointInPolygon } from './geo.js';

export const toV3 = ([e, n], y = 0) => new THREE.Vector3(e, y, -n);

function hash2(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
const fbm = (x, y) => vnoise(x, y) * 0.55 + vnoise(x * 2.1, y * 2.1) * 0.3 + vnoise(x * 4.3, y * 4.3) * 0.15;

const C = (hex) => new THREE.Color(hex);
const PAL = {
  lawn: C(0x6f8f43), lawnDry: C(0x8f9658), paving: C(0x9c978a),
  farm: C(0x8b9a55), dry: C(0xa39a70), forest: C(0x445f33), forestDeep: C(0x34492a),
  scrub: C(0x6c7447), rock: C(0x7c7462), riverbed: C(0xa9a08a),
};

/** Ground material with a little procedural grain so close-ups aren't flat paint. */
function groundMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.97, metalness: 0 });
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vWPos;
float gh(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float gn(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.-2.*f);
  return mix(mix(gh(i), gh(i+vec2(1,0)), u.x), mix(gh(i+vec2(0,1)), gh(i+vec2(1,1)), u.x), u.y); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
float grain = gn(vWPos.xz * 0.35) * 0.6 + gn(vWPos.xz * 1.7) * 0.4;
diffuseColor.rgb *= 0.86 + 0.24 * grain;`);
  };
  return m;
}

function gridMesh(grid, ground0, colorAt, { sinkInside = null, sink = 0 } = {}) {
  const { w, h, cell, e0, n0 } = grid;
  const pos = new Float32Array(w * h * 3);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const k = j * w + i;
      const e = e0 + i * cell, n = n0 + j * cell;
      let y = grid.v[k] - ground0;
      if (sinkInside && sinkInside(e, n)) y = sinkInside(e, n) - sink;
      pos[k * 3] = e; pos[k * 3 + 1] = y; pos[k * 3 + 2] = -n;
    }
  }
  const idx = new Uint32Array((w - 1) * (h - 1) * 6);
  let t = 0;
  for (let j = 0; j < h - 1; j++) {
    for (let i = 0; i < w - 1; i++) {
      const a = j * w + i, b = a + 1, c = a + w, d = c + 1;
      idx[t++] = a; idx[t++] = b; idx[t++] = c;
      idx[t++] = b; idx[t++] = d; idx[t++] = c;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  const nrm = g.attributes.normal.array;
  const col = new Float32Array(w * h * 3);
  const tmp = new THREE.Color();
  for (let k = 0; k < w * h; k++) {
    const e = pos[k * 3], n = -pos[k * 3 + 2];
    colorAt(tmp, e, n, pos[k * 3 + 1] + ground0, nrm[k * 3 + 1]);
    col[k * 3] = tmp.r; col[k * 3 + 1] = tmp.g; col[k * 3 + 2] = tmp.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

function natureColor(out, e, n, elev, ny, minElev) {
  const slope = 1 - ny; // 0 flat .. ~0.5 steep
  const f = fbm(e * 0.004, n * 0.004);
  const rel = elev - minElev;
  if (slope > 0.16 || rel > 260) {
    out.copy(PAL.forest).lerp(PAL.forestDeep, Math.min(1, f * 1.3));
    if (slope > 0.42) out.lerp(PAL.rock, 0.45);
  } else if (slope > 0.07) {
    out.copy(PAL.scrub).lerp(PAL.forest, f);
  } else {
    out.copy(PAL.farm).lerp(PAL.dry, f * 0.9);
  }
  return out;
}

function decodeZones(z) {
  if (!z) return null;
  const bin = atob(z.b64), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return { w: z.w, h: z.h, v: out };
}

export function buildTerrain(terrain, geo, ground0) {
  const near = terrain.near, far = terrain.far;
  // campus / forest classification is precomputed per vertex by build_geo.py
  const zones = decodeZones(geo.nearZones);
  const zoneAt = (e, n) => {
    if (!zones) return pointInPolygon([e, n], geo.boundary) ? 1 : 0;
    const i = Math.round((e - near.e0) / near.cell), j = Math.round((n - near.n0) / near.cell);
    return zones.v[j * zones.w + i] || 0;
  };

  const nearGeo = gridMesh(near, ground0, (out, e, n, elev, ny) => {
    natureColor(out, e, n, elev, ny, near.min);
    const z = zoneAt(e, n);
    if (z === 1) {
      const f = fbm(e * 0.03, n * 0.03);
      out.copy(PAL.lawn).lerp(PAL.lawnDry, f * 0.6).lerp(PAL.paving, 0.12 + 0.18 * Math.max(0, f - 0.5));
    } else if (z === 2) {
      out.lerp(PAL.forest, 0.35);
    }
  });
  const mat = groundMaterial();
  const nearMesh = new THREE.Mesh(nearGeo, mat);
  nearMesh.receiveShadow = true;
  nearMesh.name = 'terrain-near';

  // Horizon ring: wherever the near grid exists, drop the far grid under it
  // so the detailed mesh always wins and there is no z-fighting.
  const inset = far.cell;
  const under = (e, n) => (e > near.e0 + inset && e < near.e1 - inset && n > near.n0 + inset && n < near.n1 - inset)
    ? near.at(e, n) - ground0 : null;
  const farGeo = gridMesh(far, ground0, (out, e, n, elev, ny) => natureColor(out, e, n, elev, ny * 0.96, near.min),
    { sinkInside: under, sink: 6 });
  const farMesh = new THREE.Mesh(farGeo, mat);
  farMesh.name = 'terrain-far';
  return { nearMesh, farMesh };
}

const ROAD_W = { road: 7, service: 4.5, track: 3, foot: 2, steps: 2.2 };
const ROAD_C = { road: 0x4f5357, service: 0x5d6064, track: 0x9b8a6a, foot: 0xb4ad9d, steps: 0xc2bcae };

/** Ribbon that follows the terrain; resampled every `step` m. */
export function ribbon(points, width, yAt, lift = 0.35, step = 3) {
  const dense = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [ax, ay] = points[i], [bx, by] = points[i + 1];
    const L = Math.hypot(bx - ax, by - ay), k = Math.max(1, Math.ceil(L / step));
    for (let s = 0; s < k; s++) dense.push([ax + (bx - ax) * s / k, ay + (by - ay) * s / k]);
  }
  dense.push(points.at(-1));
  if (dense.length < 2) return null;
  const pos = [], idx = [];
  for (let i = 0; i < dense.length; i++) {
    const p = dense[i], a = dense[Math.max(0, i - 1)], b = dense[Math.min(dense.length - 1, i + 1)];
    let dx = b[0] - a[0], dy = b[1] - a[1];
    const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
    const nx = -dy * width / 2, ny = dx * width / 2;
    const l = [p[0] + nx, p[1] + ny], r = [p[0] - nx, p[1] - ny];
    pos.push(l[0], yAt(l[0], l[1]) + lift, -l[1], r[0], yAt(r[0], r[1]) + lift, -r[1]);
    // counter-clockwise seen from above (left, right, next-left) so the face points up
    if (i) { const o = (i - 1) * 2; idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function paint(g, hex) {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export function buildRoads(geo, yAt) {
  const parts = [];
  // widest first so footpaths draw over road edges where they meet
  const order = ['road', 'service', 'track', 'steps', 'foot'];
  for (const kind of order) {
    for (const r of geo.roads.filter(r => r.kind === kind)) {
      const g = ribbon(r.pts, ROAD_W[kind], yAt, 0.3 + order.indexOf(kind) * 0.02);
      if (g) parts.push(paint(g, ROAD_C[kind]));
    }
  }
  for (const w of geo.water) {
    const g = ribbon(w.pts, w.kind === 'river' ? 14 : 5, yAt, 0.2, 6);
    if (g) parts.push(paint(g, 0x8aa6a8));
  }
  if (!parts.length) return null;
  const mesh = new THREE.Mesh(mergeGeometries(parts), new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.92, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
  mesh.receiveShadow = true;
  mesh.name = 'roads';
  return mesh;
}

/** Footpaths drawn in the editor: combined-graph edges from index `fromEdge` on. */
export function buildExtraPaths(graph, fromEdge, yAt) {
  const parts = [];
  for (const [a, b] of graph.edges.slice(fromEdge)) {
    const g = graph.nodes[a] && graph.nodes[b] && ribbon([graph.nodes[a], graph.nodes[b]], 2.2, yAt, 0.42, 2);
    if (g) parts.push(paint(g, ROAD_C.foot));
  }
  if (!parts.length) return null;
  const mesh = new THREE.Mesh(mergeGeometries(parts), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 }));
  mesh.receiveShadow = true;
  mesh.name = 'paths-manual';
  return mesh;
}

/** Low stone boundary wall along the campus edge. */
export function buildBoundaryWall(boundary, yAt) {
  const ring = [...boundary, boundary[0]];
  const pos = [], idx = [];
  let v = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[i + 1];
    const L = Math.hypot(bx - ax, by - ay), k = Math.max(1, Math.ceil(L / 4));
    for (let s = 0; s <= k; s++) {
      const x = ax + (bx - ax) * s / k, y = ay + (by - ay) * s / k, g = yAt(x, y);
      pos.push(x, g - 1, -y, x, g + 2.1, -y);
      if (s) { idx.push(v - 2, v, v - 1, v - 1, v, v + 1); }
      v += 2;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x8c8a82, roughness: 0.9, side: THREE.DoubleSide }));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'boundary-wall';
  return mesh;
}

/** Occupancy raster (2 m cells) so tree scattering can avoid buildings/roads fast. */
class Occupancy {
  constructor(e0, n0, e1, n1, cell = 2) {
    Object.assign(this, { e0, n0, cell, w: Math.ceil((e1 - e0) / cell), h: Math.ceil((n1 - n0) / cell) });
    this.g = new Uint8Array(this.w * this.h);
  }
  stampDisc(e, n, r) {
    const c = this.cell, i0 = Math.floor((e - r - this.e0) / c), i1 = Math.ceil((e + r - this.e0) / c);
    const j0 = Math.floor((n - r - this.n0) / c), j1 = Math.ceil((n + r - this.n0) / c);
    for (let j = Math.max(0, j0); j <= Math.min(this.h - 1, j1); j++)
      for (let i = Math.max(0, i0); i <= Math.min(this.w - 1, i1); i++) {
        const x = this.e0 + (i + 0.5) * c, y = this.n0 + (j + 0.5) * c;
        if ((x - e) ** 2 + (y - n) ** 2 <= r * r) this.g[j * this.w + i] = 1;
      }
  }
  stampPolygon(poly, pad) {
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    for (const [x, y] of poly) { minx = Math.min(minx, x); maxx = Math.max(maxx, x); miny = Math.min(miny, y); maxy = Math.max(maxy, y); }
    const c = this.cell;
    for (let y = miny - pad; y <= maxy + pad; y += c)
      for (let x = minx - pad; x <= maxx + pad; x += c)
        if (pointInPolygon([x, y], poly)) this.stampDisc(x, y, pad + c * 0.75);
  }
  stampLine(pts, r) {
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1], L = Math.hypot(bx - ax, by - ay), k = Math.max(1, Math.ceil(L / this.cell));
      for (let s = 0; s <= k; s++) this.stampDisc(ax + (bx - ax) * s / k, ay + (by - ay) * s / k, r);
    }
  }
  free(e, n) {
    const i = Math.floor((e - this.e0) / this.cell), j = Math.floor((n - this.n0) / this.cell);
    if (i < 0 || j < 0 || i >= this.w || j >= this.h) return false;
    return !this.g[j * this.w + i];
  }
}

/** Deterministic tree scatter: dense on forested slopes, sparse lawns on campus. */
export function buildTrees(geo, terrain, ground0, { budget = 7000 } = {}) {
  const near = terrain.near;
  const occ = new Occupancy(near.e0, near.n0, near.e1, near.n1);
  for (const b of geo.buildings) occ.stampPolygon(b.poly, 2.5);
  for (const r of geo.roads) occ.stampLine(r.pts, (ROAD_W[r.kind] || 3) / 2 + 1.5);
  for (const w of geo.water) occ.stampLine(w.pts, 9);

  let items = [];
  const boundary = geo.boundary;
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const STEP = 7;
  // collect every candidate first: stopping at the budget mid-scan used to spend
  // it all on the southern forest before the scan ever reached the campus
  for (let n = near.n0 + 4; n < near.n1 - 4; n += STEP) {
    for (let e = near.e0 + 4; e < near.e1 - 4; e += STEP) {
      const x = e + (rnd() - 0.5) * STEP, y = n + (rnd() - 0.5) * STEP;
      if (!occ.free(x, y)) continue;
      const onCampus = pointInPolygon([x, y], boundary);
      const elev = near.at(x, y);
      const sx = near.at(x + 5, y) - near.at(x - 5, y), sy = near.at(x, y + 5) - near.at(x, y - 5);
      const slope = Math.hypot(sx, sy) / 10;
      const f = fbm(x * 0.012, y * 0.012);
      let p;
      if (onCampus) p = 0.1 + 0.3 * (f > 0.55 ? 1 : 0);          // lawns with clumps
      else if (slope > 0.18 || elev - near.min > 200) p = 0.55 + 0.4 * f;   // forested hills
      else p = 0.05 + 0.25 * Math.max(0, f - 0.45);               // fields / settlement
      if (rnd() > p) continue;
      items.push({ x, y, g: elev - ground0, s: 0.75 + rnd() * 0.7, onCampus, hue: rnd(), d: Math.hypot(x, y) });
    }
  }
  if (items.length > budget) {
    // campus trees always; the rest nearest-first, since far slopes read as
    // forest from their terrain colour anyway
    const campus = items.filter(t => t.onCampus);
    const rest = items.filter(t => !t.onCampus).sort((a, b) => a.d - b.d);
    items = campus.concat(rest.slice(0, Math.max(0, budget - campus.length)));
  }

  const canopyGeo = new THREE.IcosahedronGeometry(1, 0);
  canopyGeo.scale(3.2, 3.6, 3.2);
  canopyGeo.translate(0, 6.2, 0);
  const trunkGeo = new THREE.CylinderGeometry(0.22, 0.32, 3.6, 5);
  trunkGeo.translate(0, 1.8, 0);
  const canopy = new THREE.InstancedMesh(canopyGeo, new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true }), items.length);
  const trunk = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: 0x5a4636, roughness: 1 }), items.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sv = new THREE.Vector3(), c = new THREE.Color();
  const greens = [0x4f7a3a, 0x5d8a43, 0x3f6531, 0x6b8f4a, 0x557d3d];
  items.forEach((t, i) => {
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), t.hue * Math.PI * 2);
    sv.set(t.s, t.s * (0.85 + t.hue * 0.35), t.s);
    m.compose(new THREE.Vector3(t.x, t.g - 0.2, -t.y), q, sv);
    canopy.setMatrixAt(i, m);
    trunk.setMatrixAt(i, m);
    c.setHex(greens[Math.floor(t.hue * greens.length)]);
    canopy.setColorAt(i, c);
  });
  canopy.castShadow = true;
  canopy.receiveShadow = true;
  canopy.name = 'trees';
  const group = new THREE.Group();
  group.add(canopy, trunk);
  group.userData.count = items.length;
  return group;
}
