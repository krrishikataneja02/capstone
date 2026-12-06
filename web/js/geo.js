// Data loading, terrain sampling and the overrides merge. No three.js here so
// the merge logic is testable under node.

/** Decoded height grid; heights in metres above sea level. */
export class HeightGrid {
  constructor(g) {
    Object.assign(this, { e0: g.e0, n0: g.n0, cell: g.cell, w: g.w, h: g.h, min: g.min, max: g.max });
    const bin = typeof atob === 'function'
      ? Uint8Array.from(atob(g.dm_b64), c => c.charCodeAt(0))
      : Uint8Array.from(Buffer.from(g.dm_b64, 'base64'));
    const dm = new Int16Array(bin.buffer, bin.byteOffset, g.w * g.h);
    this.v = Float32Array.from(dm, x => x / 10);
  }
  /** Separable box blur (radius r cells, `passes` times): the free 30 m elevation data carries metre-scale
   * noise that shows as lumps under the campus; the hills keep their shape. */
  smooth(r = 2, passes = 2) {
    const { w, h } = this;
    let a = this.v, b = new Float32Array(a.length);
    for (let p = 0; p < passes; p++) {
      for (const horiz of [true, false]) {
        for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
          let s = 0, n = 0;
          for (let k = -r; k <= r; k++) {
            const x = horiz ? i + k : i, y = horiz ? j : j + k;
            if (x < 0 || y < 0 || x >= w || y >= h) continue;
            s += a[y * w + x]; n++;
          }
          b[j * w + i] = s / n;
        }
        [a, b] = [b, a];
      }
    }
    this.v = a;
    return this;
  }
  get e1() { return this.e0 + (this.w - 1) * this.cell; }
  get n1() { return this.n0 + (this.h - 1) * this.cell; }
  contains(e, n) { return e >= this.e0 && e <= this.e1 && n >= this.n0 && n <= this.n1; }
  /** Height on the same two-triangles-per-cell surface the terrain mesh draws,
   * so roads, labels and the walker sit exactly on the visible ground. */
  at(e, n) {
    const x = Math.min(Math.max((e - this.e0) / this.cell, 0), this.w - 1.001);
    const y = Math.min(Math.max((n - this.n0) / this.cell, 0), this.h - 1.001);
    const i = x | 0, j = y | 0, fx = x - i, fy = y - j, w = this.w, v = this.v;
    const a = v[j * w + i], b = v[j * w + i + 1], c = v[(j + 1) * w + i], d = v[(j + 1) * w + i + 1];
    // mesh splits each cell into (a, b, c) and (b, d, c)
    return fx + fy <= 1 ? a + (b - a) * fx + (c - a) * fy : d + (c - d) * (1 - fx) + (b - d) * (1 - fy);
  }
}

/** Near grid where it covers, far grid elsewhere. */
export class Terrain {
  constructor(doc) {
    this.near = new HeightGrid(doc.near);
    this.far = new HeightGrid(doc.far);
  }
  at(e, n) {
    return this.near.contains(e, n) ? this.near.at(e, n) : this.far.at(e, n);
  }
}

export function pointInPolygon([x, y], poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function centroid(poly) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const f = poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
    a += f; cx += (poly[j][0] + poly[i][0]) * f; cy += (poly[j][1] + poly[i][1]) * f;
  }
  if (Math.abs(a) < 1e-9) return poly[0];
  return [cx / (3 * a), cy / (3 * a)];
}

export const KINDS = {
  academic: { label: 'Academic block', color: 0x7f8283 },
  admin:    { label: 'Administration', color: 0x76797c },
  hostel:   { label: 'Hostel', color: 0x9a8f80 },
  food:     { label: 'Food & cafe', color: 0xa07c5c },
  library:  { label: 'Library', color: 0x7b827d },
  sports:   { label: 'Sports', color: 0x8b917b },
  medical:  { label: 'Medical', color: 0xa9a29c },
  hall:     { label: 'Auditorium / hall', color: 0x8a857b },
  utility:  { label: 'Utility', color: 0x7a7570 },
  other:    { label: 'Building', color: 0x86888a },
  context:  { label: 'Off-campus building', color: 0xa39b8f },
};

export function emptyOverrides() {
  return { version: 1, buildings: {}, added: [], pois: [], poiEdits: {}, hiddenPois: [], paths: { nodes: [], edges: [] } };
}

/**
 * Merge human edits onto generated geometry. Overrides are keyed by building
 * id; if an id disappears after a data refresh, the stored anchor point
 * re-attaches the edit to whichever new footprint contains it.
 */
export function mergeOverrides(geo, ov) {
  ov = { ...emptyOverrides(), ...(ov || {}) };
  const byId = new Map(geo.buildings.map(b => [b.id, b]));
  const out = [];
  const claimed = new Set();
  const edits = new Map();
  for (const [id, e] of Object.entries(ov.buildings || {})) {
    let target = byId.get(id);
    if (!target && e.anchor) target = geo.buildings.find(b => !claimed.has(b.id) && pointInPolygon(e.anchor, b.poly));
    if (target) { edits.set(target.id, { ...e, _key: id }); claimed.add(target.id); }
  }
  for (const b of geo.buildings) {
    const e = edits.get(b.id);
    if (e?.deleted) continue;
    out.push(applyEdit({ ...b, kind: b.onCampus ? 'other' : 'context', editKey: b.id }, e));
  }
  for (const a of ov.added || []) {
    if (a.deleted) continue;
    out.push(applyEdit({
      id: a.id, onCampus: a.onCampus ?? true, floors: 3, height: 10.2, heightSrc: 'manual', base: null,
      src: 'manual', area: 0, anchor: centroid(a.poly), poly: a.poly, holes: [], kind: 'other', editKey: a.id, added: true,
    }, a));
  }
  const hidden = new Set(ov.hiddenPois || []);
  return {
    ...geo,
    buildings: out,
    pois: [
      ...geo.pois.filter(p => !hidden.has(p.id)).map(p => ({ ...p, ...(ov.poiEdits?.[p.id] || {}) })),
      ...(ov.pois || []).filter(p => !p.deleted).map(p => ({ ...p, manual: true })),
    ],
    extraPaths: ov.paths || { nodes: [], edges: [] },
  };
}

function applyEdit(b, e) {
  if (!e) return b;
  const r = { ...b };
  for (const k of ['name', 'kind', 'schools', 'facilities', 'aliases', 'notes', 'verified', 'floorRule', 'photo', 'onCampus', 'entrance', 'style', 'decals']) {
    if (e[k] !== undefined) r[k] = e[k];
  }
  if (e.floors) { r.floors = e.floors; r.height = e.height ?? e.floors * 3.4; r.heightSrc = 'manual'; }
  return r;
}

/** Combine OSM graph + editor-drawn paths into one node/edge list. */
export function combinedGraph(geo) {
  const nodes = [...geo.graph.nodes];
  const edges = [...geo.graph.edges];
  const extra = geo.extraPaths || { nodes: [], edges: [] };
  const off = nodes.length;
  nodes.push(...extra.nodes);
  for (const [a, b, len, kind] of extra.edges) {
    // editor edges reference extra nodes as positive ints and OSM nodes as "o<i>"
    const ia = typeof a === 'string' ? Number(a.slice(1)) : a + off;
    const ib = typeof b === 'string' ? Number(b.slice(1)) : b + off;
    edges.push([ia, ib, len, kind || 'foot']);
  }
  return { nodes, edges };
}

export async function loadAll(base = 'data/') {
  const get = async (f, fallback) => {
    try {
      const r = await fetch(base + f, { cache: 'no-cache' });
      if (!r.ok) throw new Error(r.status);
      return await r.json();
    } catch (e) {
      if (fallback !== undefined) return fallback;
      throw new Error(`failed to load ${f}: ${e.message}`);
    }
  };
  const [geo, terrain, overrides, events] = await Promise.all([
    get('geo.generated.json'), get('terrain.json'), get('campus.overrides.json', emptyOverrides()), get('events.json', []),
  ]);
  return { geo, terrainDoc: terrain, overrides, events };
}
