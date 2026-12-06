// Walking routes over the campus path graph. Pure — no three.js — so it runs
// under `node --test`. Points are [east, north] metres.
export const WALK_SPEED_MS = 1.3;
const STEPS_PENALTY = 1.25; // steps feel longer than their length

export class PathGraph {
  /** @param {[number,number][]} nodes  @param {[number,number,number?,string?][]} edges [a, b, len?, kind?] */
  constructor(nodes, edges) {
    this.nodes = nodes;
    this.adj = nodes.map(() => []);
    for (const [a, b, len, kind] of edges) {
      if (a === b || !nodes[a] || !nodes[b]) continue;
      const d = (len ?? dist(nodes[a], nodes[b])) * (kind === 'steps' ? STEPS_PENALTY : 1);
      this.adj[a].push([b, d]);
      this.adj[b].push([a, d]);
    }
  }

  nearest(pt, maxDist = Infinity) {
    let best = -1, bd = maxDist;
    for (let i = 0; i < this.nodes.length; i++) {
      if (!this.adj[i].length) continue; // isolated nodes can't route anywhere
      const d = dist(pt, this.nodes[i]);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  /** A* from node index s to node index t. Returns node indices or null. */
  astar(s, t) {
    if (s === t) return [s];
    const n = this.nodes.length;
    const g = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const closed = new Uint8Array(n);
    const heap = new MinHeap();
    g[s] = 0;
    heap.push(dist(this.nodes[s], this.nodes[t]), s);
    while (heap.size) {
      const u = heap.pop();
      if (u === t) break;
      if (closed[u]) continue;
      closed[u] = 1;
      for (const [v, w] of this.adj[u]) {
        const ng = g[u] + w;
        if (ng < g[v]) {
          g[v] = ng;
          prev[v] = u;
          heap.push(ng + dist(this.nodes[v], this.nodes[t]), v);
        }
      }
    }
    if (g[t] === Infinity) return null;
    const path = [];
    for (let u = t; u !== -1; u = prev[u]) path.push(u);
    return path.reverse();
  }
}

/**
 * Route between two arbitrary points: walk straight to the nearest graph node,
 * follow the graph, walk straight to the destination. Falls back to a straight
 * line (approx: true) when the graph can't connect them or is too far away.
 */
export function route(graph, from, to, { snapMax = 150 } = {}) {
  const straight = { points: [from, to], length: dist(from, to), approx: true };
  if (!graph || !graph.nodes.length) return withTime(straight);
  const s = graph.nearest(from, snapMax);
  const t = graph.nearest(to, snapMax);
  if (s < 0 || t < 0) return withTime(straight);
  const ids = graph.astar(s, t);
  if (!ids) return withTime(straight);
  const points = [from, ...ids.map(i => graph.nodes[i]), to];
  const length = polylineLength(points);
  // graph detours that are absurdly longer than walking straight usually mean
  // a missing path segment — prefer honesty over a 3 km loop
  if (length > 4 * straight.length + 200) return withTime(straight);
  return withTime({ points, length, approx: false });
}

function withTime(r) {
  return { ...r, minutes: Math.max(1, Math.round(r.length / WALK_SPEED_MS / 60)) };
}

export function polylineLength(pts) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1], pts[i]);
  return s;
}

export function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

class MinHeap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= k[i]) break;
      [k[p], k[i]] = [k[i], k[p]];
      [v[p], v[i]] = [v[i], v[p]];
      i = p;
    }
  }
  pop() {
    const k = this.k, v = this.v;
    const top = v[0];
    const lk = k.pop(), lv = v.pop();
    if (k.length) {
      k[0] = lk; v[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < k.length && k[l] < k[m]) m = l;
        if (r < k.length && k[r] < k[m]) m = r;
        if (m === i) break;
        [k[m], k[i]] = [k[i], k[m]];
        [v[m], v[i]] = [v[i], v[m]];
        i = m;
      }
    }
    return top;
  }
}
