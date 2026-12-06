import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  minAreaRect, roofGeometry, resolveStyle, towerFootprints, nearestEdge, packStyle, polygonArea, TOWER,
} from '../web/js/style.js';
import { mergeOverrides } from '../web/js/geo.js';

// a 40 x 16 m block rotated 30 degrees, centred on (100, 50)
function rotatedRect(L = 40, W = 16, deg = 30, cx = 100, cy = 50) {
  const a = (deg * Math.PI) / 180, u = [Math.cos(a), Math.sin(a)], v = [-u[1], u[0]];
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, t]) => [cx + u[0] * s * L / 2 + v[0] * t * W / 2, cy + u[1] * s * L / 2 + v[1] * t * W / 2]);
}
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

test('minAreaRect finds the long axis and size of a rotated block', () => {
  const r = minAreaRect(rotatedRect());
  assert.ok(near(r.len, 40) && near(r.wid, 16));
  assert.ok(near(Math.abs(r.ux * Math.cos(Math.PI / 6) + r.uy * Math.sin(Math.PI / 6)), 1), 'u along the 30-degree side');
  assert.ok(near(r.cx, 100) && near(r.cy, 50));
});

test('pitched roofs stay over the block (plus overhang) and rise to a sane height', () => {
  const poly = rotatedRect();
  for (const kind of ['metal-hip', 'metal-gable', 'barrel']) {
    const g = roofGeometry(poly, kind, { overhang: 0.5 });
    assert.ok(g, kind);
    assert.equal(g.verts.length % 3, 0);
    assert.equal(g.part.length, g.verts.length / 3);
    const r = minAreaRect(poly);
    for (const [e, n, h] of g.verts) {
      const s = Math.abs((e - r.cx) * r.ux + (n - r.cy) * r.uy), t = Math.abs(-(e - r.cx) * r.uy + (n - r.cy) * r.ux);
      assert.ok(s <= r.len / 2 + 0.5 + 1e-6 && t <= r.wid / 2 + 0.5 + 1e-6, `${kind} vertex outside the overhang`);
      assert.ok(h <= g.rise + 1e-6 && h > -1, `${kind} height ${h}`);
    }
    assert.ok(g.rise > 1 && g.rise <= 6, `${kind} rise ${g.rise}`);
  }
  // hip ridge is shorter than the block; gable ridge runs the full length
  const ridge = (g) => g.verts.filter(v => near(v[2], g.rise)).map(v => v);
  const span = (pts) => Math.max(...pts.map(p => Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1])));
  assert.ok(span(ridge(roofGeometry(poly, 'metal-hip'))) < span(ridge(roofGeometry(poly, 'metal-gable'))));
});

test('irregular footprints and flat roofs get no pitched roof', () => {
  const L = [[0, 0], [40, 0], [40, 10], [10, 10], [10, 40], [0, 40]];
  assert.equal(roofGeometry(L, 'metal-hip'), null);
  assert.equal(roofGeometry(rotatedRect(), 'flat'), null);
});

test('resolveStyle fills defaults and drops unknown or internal values', () => {
  assert.deepEqual(resolveStyle({}), { cladding: 'concrete', windows: 'ribbon', roof: 'flat', towers: [], pilotis: false });
  const s = resolveStyle({ style: { cladding: 'village', windows: 'slots', roof: 'dome', towers: [2, 2, 'x', 5], pilotis: 1 } });
  assert.deepEqual([s.cladding, s.windows, s.roof, s.towers, s.pilotis], ['concrete', 'ribbon', 'flat', [2, 5], true]);
  assert.equal(packStyle(1, 5, true), 1 + 40 + 64);
});

test('stair towers stick out of the chosen wall, whichever way the footprint winds', () => {
  for (const poly of [rotatedRect(), rotatedRect().reverse()]) {
    const [t] = towerFootprints(poly, [0]);
    const a = poly[0], b = poly[1];
    const cx = t.corners.reduce((s, c) => s + c[0], 0) / 4, cy = t.corners.reduce((s, c) => s + c[1], 0) / 4;
    // tower centre must be outside the block: on the far side of edge 0 from the block centre
    const side = (p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const centre = [100, 50];
    assert.ok(Math.sign(side([cx, cy])) !== Math.sign(side(centre)), 'tower outside');
    assert.ok(near(t.width, TOWER.width));
    assert.ok(Math.abs(polygonArea(t.corners)) > 10);
  }
  assert.deepEqual(towerFootprints(rotatedRect(), [99]), []);
});

test('nearestEdge picks the clicked wall', () => {
  const sq = [[0, 0], [10, 0], [10, 10], [0, 10]];
  assert.equal(nearestEdge(sq, [5, -0.5]), 0);
  assert.equal(nearestEdge(sq, [10.3, 6]), 1);
  assert.equal(nearestEdge(sq, [4, 9]), 2);
});

test('a building look survives the overrides merge', () => {
  const geo = { buildings: [{ id: 'b1', poly: [[0, 0], [10, 0], [10, 10], [0, 10]], anchor: [5, 5], onCampus: true, floors: 3, height: 10.2 }], pois: [] };
  const out = mergeOverrides(geo, { version: 1, buildings: { b1: { style: { cladding: 'slate', towers: [1] }, anchor: [5, 5] } } });
  assert.equal(out.buildings[0].style.cladding, 'slate');
  assert.deepEqual(out.buildings[0].style.towers, [1]);
});
