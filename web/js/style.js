// Per-building "look": wall cladding, window type, roof shape, stair towers and
// open ground floors, modelled on the Bidholi reference photos. Pure maths, no
// three.js, so the geometry is unit-testable under node. buildings.js turns the
// triangles into meshes.

export const CLADDING = { concrete: 0, slate: 1, plaster: 2, glass: 3, village: 4, metal: 5, brick: 6 };
export const WINDOWS = { ribbon: 0, punched: 1, curtain: 2, none: 3, village: 4, slots: 5 };
export const ROOFS = ['flat', 'metal-hip', 'metal-gable', 'barrel'];

export const LOOK_OPTIONS = {
  cladding: [['concrete', 'Grey concrete / stone'], ['slate', 'Slate stone (stacked)'], ['brick', 'Red brick over a stone base'], ['plaster', 'Painted plaster'], ['glass', 'Glass curtain wall']],
  windows: [['ribbon', 'Ribbon bands'], ['punched', 'Separate windows + AC units'], ['curtain', 'Full glass'], ['none', 'No windows']],
  roof: [['flat', 'Flat'], ['metal-hip', 'Metal, hipped'], ['metal-gable', 'Metal, gable'], ['barrel', 'Curved (barrel)']],
};

export const DEFAULT_STYLE = { cladding: 'concrete', windows: 'ribbon', roof: 'flat', towers: [], pilotis: false };
// Wall colours measured from our own campus photos (blueprint/findings.json "materials", sunlit walls):
// slate = the granite strips on stair towers (Blocks 3, 6, 7), concrete = speckled granite panels / rough concrete
// (Block 6 wall, Block 9), brick = Block 11 upper floors.
export const COLORS = {
  slate: 0x8b8682, concrete: 0x918d87, brick: 0x9c5248, plaster: 0xd8cdb8, glass: 0x56636d, roof: 0x7d7f80, tower: 0x857f79,
};
export const BRICK_BASE_FLOORS = 2;   // Block 11: grey stone on the bottom two floors, brick above
export const TOWER = { width: 5.5, depth: 3.2, extra: 2.6 };   // m; extra = height above the main roof
export const MIN_RECT_FILL = 0.72;                             // pitched roofs only on roughly rectangular blocks

/** Building style with defaults filled in and unknown values dropped. */
export function resolveStyle(b) {
  const s = { ...DEFAULT_STYLE, ...(b?.style || {}) };
  if (!(s.cladding in CLADDING) || s.cladding === 'village' || s.cladding === 'metal') s.cladding = DEFAULT_STYLE.cladding;
  if (!(s.windows in WINDOWS) || s.windows === 'village' || s.windows === 'slots') s.windows = DEFAULT_STYLE.windows;
  if (!ROOFS.includes(s.roof)) s.roof = 'flat';
  s.towers = Array.isArray(s.towers) ? [...new Set(s.towers.filter(Number.isInteger))] : [];
  s.pilotis = !!s.pilotis;
  return s;
}

/** One float per vertex for the facade shader: cladding + 8*windows + 64*pilotis. */
export function packStyle(clad, win, pilotis = false) {
  return clad + win * 8 + (pilotis ? 64 : 0);
}

export function polygonArea(poly) {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  return a / 2;
}

function convexHull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], hi = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo.at(-2), lo.at(-1), q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.reverse()) { while (hi.length >= 2 && cross(hi.at(-2), hi.at(-1), q) <= 0) hi.pop(); hi.push(q); }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}

/** Smallest rectangle around a polygon (rotating calipers over its hull).
 * u points along the long side; len >= wid. */
export function minAreaRect(poly) {
  const hull = convexHull(poly);
  let best = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l < 1e-9) continue;
    const ux = (b[0] - a[0]) / l, uy = (b[1] - a[1]) / l;
    let s0 = Infinity, s1 = -Infinity, t0 = Infinity, t1 = -Infinity;
    for (const [x, y] of hull) {
      const s = x * ux + y * uy, t = -x * uy + y * ux;
      s0 = Math.min(s0, s); s1 = Math.max(s1, s); t0 = Math.min(t0, t); t1 = Math.max(t1, t);
    }
    const area = (s1 - s0) * (t1 - t0);
    if (!best || area < best.area) {
      const sc = (s0 + s1) / 2, tc = (t0 + t1) / 2;
      best = { area, cx: sc * ux - tc * uy, cy: sc * uy + tc * ux, ux, uy, len: s1 - s0, wid: t1 - t0 };
    }
  }
  if (best.wid > best.len) {   // keep u on the long side
    Object.assign(best, { ux: -best.uy, uy: best.ux, len: best.wid, wid: best.len });
  }
  return best;
}

/**
 * Roof triangles above a building top, in (east, north, up) metres relative to
 * the top surface. Returns null for flat roofs or blocks too irregular for a
 * rectangular roof.
 * @returns {{verts: number[][], along: number[], part: ('roof'|'end')[], rise: number} | null}
 *   verts: three entries per triangle; along: seam coordinate per vertex; part: per triangle
 */
export function roofGeometry(poly, kind, { overhang = 0.45 } = {}) {
  if (!kind || kind === 'flat' || poly.length < 3) return null;
  const r = minAreaRect(poly);
  if (Math.abs(polygonArea(poly)) / (r.len * r.wid) < MIN_RECT_FILL) return null;
  const { cx, cy, ux, uy, len: L, wid: W } = r;
  const vx = -uy, vy = ux;
  const P = (s, t, h) => [cx + ux * s + vx * t, cy + uy * s + vy * t, h];
  const hl = L / 2, hw = W / 2, Lo = hl + overhang, Wo = hw + overhang;
  const verts = [], along = [], part = [];
  const tri = (a, b, c, kindOf = 'roof', seam = 'u') => {
    // wind so the face points away from a point deep under the roof centre
    const n = cross(sub(b, a), sub(c, a));
    const m = [(a[0] + b[0] + c[0]) / 3 - cx, (a[1] + b[1] + c[1]) / 3 - cy, (a[2] + b[2] + c[2]) / 3 + W];
    if (n[0] * m[0] + n[1] * m[1] + n[2] * m[2] < 0) [b, c] = [c, b];
    for (const p of [a, b, c]) {
      verts.push(p);
      const ds = (p[0] - cx) * ux + (p[1] - cy) * uy, dt = (p[0] - cx) * vx + (p[1] - cy) * vy;
      along.push(seam === 'u' ? ds + hl : dt + hw);
    }
    part.push(kindOf);
  };
  const quad = (a, b, c, d, k, seam) => { tri(a, b, c, k, seam); tri(a, c, d, k, seam); };

  if (kind === 'metal-gable') {
    const R = Math.min(0.27 * W, 3.6), k = R / hw, he = -overhang * k;
    for (const sgn of [-1, 1]) quad(P(-Lo, sgn * Wo, he), P(Lo, sgn * Wo, he), P(Lo, 0, R), P(-Lo, 0, R), 'roof', 'u');
    for (const e of [-hl, hl]) tri(P(e, -hw, 0), P(e, hw, 0), P(e, 0, R), 'end', 't');
    return { verts, along, part, rise: R };
  }
  if (kind === 'metal-hip') {
    const R = Math.min(0.27 * W, 3.6), k = R / hw, he = -overhang * k, rr = Math.max(hl - hw, 0);
    for (const sgn of [-1, 1]) quad(P(-Lo, sgn * Wo, he), P(Lo, sgn * Wo, he), P(rr, 0, R), P(-rr, 0, R), 'roof', 'u');
    for (const sgn of [-1, 1]) tri(P(sgn * Lo, -Wo, he), P(sgn * Lo, Wo, he), P(sgn * rr, 0, R), 'roof', 't');
    return { verts, along, part, rise: R };
  }
  if (kind === 'barrel') {
    const R = Math.min(0.22 * W, 6), rho = (hw * hw + R * R) / (2 * R), c0 = R - rho, N = 14;
    const h = (t) => c0 + Math.sqrt(Math.max(rho * rho - t * t, 0));
    const ts = Array.from({ length: N + 1 }, (_, i) => -Wo + (2 * Wo * i) / N);
    for (let i = 0; i < N; i++) {
      quad(P(-Lo, ts[i], h(ts[i])), P(Lo, ts[i], h(ts[i])), P(Lo, ts[i + 1], h(ts[i + 1])), P(-Lo, ts[i + 1], h(ts[i + 1])), 'roof', 'u');
    }
    const te = Array.from({ length: N + 1 }, (_, i) => -hw + (2 * hw * i) / N);
    for (const e of [-hl, hl]) {
      for (let i = 0; i < N; i++) tri(P(e, te[i], 0), P(e, te[i + 1], 0), P(e, te[i + 1], Math.max(h(te[i + 1]), 0)), 'end', 't');
      for (let i = 0; i < N; i++) tri(P(e, te[i], 0), P(e, te[i + 1], Math.max(h(te[i + 1]), 0)), P(e, te[i], Math.max(h(te[i]), 0)), 'end', 't');
    }
    return { verts, along, part, rise: R };
  }
  return null;
}

/**
 * Stair-tower boxes sticking out of the chosen footprint edges (index i = edge
 * from poly[i] to poly[i+1]). Each is a 4-corner footprint plus the local
 * width axis so the shader can place the two dark vertical slots on each face.
 */
export function towerFootprints(poly, edges, { width = TOWER.width, depth = TOWER.depth } = {}) {
  const ccw = polygonArea(poly) > 0;
  const out = [];
  for (const i of edges) {
    if (i < 0 || i >= poly.length) continue;
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l < 2) continue;
    const tx = (b[0] - a[0]) / l, ty = (b[1] - a[1]) / l;
    const nx = ccw ? ty : -ty, ny = ccw ? -tx : tx;            // outward normal
    const w = Math.min(width, l * 0.8), mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
    const in0 = -0.6, out0 = depth - 0.6;                       // sink slightly into the wall
    const c = (s, d) => [mx + tx * s + nx * d, my + ty * s + ny * d];
    out.push({ edge: i, corners: [c(-w / 2, in0), c(w / 2, in0), c(w / 2, out0), c(-w / 2, out0)], width: w, depth });
  }
  return out;
}

/** Index of the footprint edge nearest to a point (for "click a wall to add a tower"). */
export function nearestEdge(poly, [x, y]) {
  let best = -1, bd = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2));
    const d = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
