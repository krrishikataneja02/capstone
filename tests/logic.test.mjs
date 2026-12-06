import { test } from 'node:test';
import assert from 'node:assert/strict';

import { PathGraph, route, dist } from '../web/js/route.js';
import { SearchIndex, parseQuery, roomFloor, blockAliases } from '../web/js/search.js';
import { mergeOverrides, pointInPolygon, combinedGraph } from '../web/js/geo.js';
import { sunPosition } from '../web/js/sun.js';

// --- route ---------------------------------------------------------------
// A 3x3 grid, 100 m spacing, with the middle node removed: shortest path from
// corner to corner must go round the edge (400 m), never through the hole.
function grid() {
  const nodes = [];
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) nodes.push([i * 100, j * 100]);
  const edges = [];
  const id = (i, j) => j * 3 + i;
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
    if (i < 2) edges.push([id(i, j), id(i + 1, j)]);
    if (j < 2) edges.push([id(i, j), id(i, j + 1)]);
  }
  return new PathGraph(nodes, edges.filter(([a, b]) => a !== 4 && b !== 4));
}

test('astar finds the shortest path around a hole', () => {
  const g = grid();
  const p = g.astar(0, 8);
  assert.equal(p[0], 0);
  assert.equal(p.at(-1), 8);
  assert.ok(!p.includes(4));
  let len = 0;
  for (let i = 1; i < p.length; i++) len += dist(g.nodes[p[i - 1]], g.nodes[p[i]]);
  assert.equal(len, 400);
});

test('route snaps endpoints and reports walking minutes', () => {
  const r = route(grid(), [-5, -5], [205, 205]);
  assert.equal(r.approx, false);
  assert.ok(r.length > 400 && r.length < 420);
  assert.equal(r.minutes, Math.round(r.length / 1.3 / 60));
});

test('route falls back to a straight line when the graph is disconnected', () => {
  const g = new PathGraph([[0, 0], [10, 0], [500, 500], [510, 500]], [[0, 1], [2, 3]]);
  const r = route(g, [0, 0], [510, 500]);
  assert.equal(r.approx, true);
  assert.equal(r.points.length, 2);
});

// --- search --------------------------------------------------------------
test('parseQuery separates room numbers without eating block numbers', () => {
  assert.deepEqual(parseQuery('b11 305'), { text: 'b11', room: '305' });
  assert.deepEqual(parseQuery('Block 11'), { text: 'block 11', room: null });
  assert.deepEqual(parseQuery('block 6 room 1204'), { text: 'block 6', room: '1204' });
  assert.deepEqual(parseQuery('library'), { text: 'library', room: null });
  assert.deepEqual(parseQuery('305'), { text: '305', room: null });
});

test('roomFloor follows the hundreds rule by default', () => {
  assert.equal(roomFloor('305'), 3);
  assert.equal(roomFloor('1204'), 12);
  assert.equal(roomFloor('g12'), 0);
  assert.equal(roomFloor('1204', 'first-digit'), 1);
  assert.equal(roomFloor(null), null);
});

test('block aliases cover the ways students actually type it', () => {
  assert.ok(blockAliases('Block 11').includes('b11'));
  assert.ok(blockAliases('Block 11').includes('blk 11'));
  assert.deepEqual(blockAliases('Library'), []);
});

test('search ranks exact aliases first and fuzzy-matches typos', () => {
  const idx = new SearchIndex([
    { id: 'a', name: 'Block 11', schools: ['School of Computer Science'], onCampus: true },
    { id: 'b', name: 'Block 1', onCampus: true },
    { id: 'c', name: 'Central Library', facilities: ['library', 'reading hall'], onCampus: true },
    { id: 'd', name: 'Sai Hostel', kind: 'hostel', onCampus: false },
  ]);
  assert.equal(idx.search('b11')[0].item.id, 'a');
  assert.equal(idx.search('b11 305')[0].room, '305');
  assert.equal(idx.search('libary')[0].item.id, 'c');
  assert.equal(idx.search('computer science')[0].item.id, 'a');
  assert.equal(idx.search('hostel')[0].item.id, 'd');
  assert.deepEqual(idx.search(''), []);
});

// --- overrides merge -----------------------------------------------------
const sq = (x, y, s = 10) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
const geo = () => ({
  buildings: [
    { id: 'ovt1', onCampus: true, floors: 3, height: 10.2, poly: sq(0, 0), anchor: [5, 5] },
    { id: 'ovt2', onCampus: true, floors: 3, height: 10.2, poly: sq(50, 0), anchor: [55, 5] },
  ],
  pois: [], graph: { nodes: [[0, 0], [10, 0]], edges: [[0, 1, 10, 'foot']] },
});

test('overrides apply by id, set height from floors, and delete', () => {
  const m = mergeOverrides(geo(), { version: 1, buildings: {
    ovt1: { name: 'Block 6', kind: 'academic', floors: 5 },
    ovt2: { deleted: true },
  } });
  assert.equal(m.buildings.length, 1);
  assert.equal(m.buildings[0].name, 'Block 6');
  assert.equal(m.buildings[0].height, 17);
});

test('overrides re-attach by anchor when the source id changes', () => {
  const g = geo();
  g.buildings[0].id = 'ovt1-new-release';
  const m = mergeOverrides(g, { version: 1, buildings: { ovt1: { name: 'Block 6', anchor: [5, 5] } } });
  assert.equal(m.buildings.find(b => b.id === 'ovt1-new-release').name, 'Block 6');
});

test('editor paths join the OSM graph through "o<i>" references', () => {
  const m = mergeOverrides(geo(), { version: 1, paths: { nodes: [[20, 0]], edges: [['o1', 0, 10]] } });
  const g = combinedGraph(m);
  assert.equal(g.nodes.length, 3);
  assert.deepEqual(g.edges.at(-1).slice(0, 2), [1, 2]);
});

test('pointInPolygon', () => {
  assert.ok(pointInPolygon([5, 5], sq(0, 0)));
  assert.ok(!pointInPolygon([15, 5], sq(0, 0)));
});

// --- sun -----------------------------------------------------------------
test('sun is high at local noon and below the horizon at midnight in Dehradun', () => {
  // IST = UTC+5:30; solar noon in Dehradun is ~12:15 IST
  const noon = sunPosition(new Date('2026-06-21T06:45:00Z'), 30.417, 77.968);
  const midnight = sunPosition(new Date('2026-06-21T18:45:00Z'), 30.417, 77.968);
  const deg = (r) => r * 180 / Math.PI;
  assert.ok(deg(noon.altitude) > 80, `noon altitude ${deg(noon.altitude)}`);
  assert.ok(deg(midnight.altitude) < -30);
});
