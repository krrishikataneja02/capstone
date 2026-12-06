// Campus landmarks built from primitives (no downloaded models): the main gate
// arch with its sign, the MIG-23 jet and the Vijayant tank on display. Placed
// from points: any gate point gets the arch; a "landmark" point gets the model
// named in its `model` field. `heading` (compass degrees) turns it; for a gate
// without one, the arch spans the nearest road.
import * as THREE from 'three';

export const LANDMARK_MODELS = [['gate', 'Gate arch'], ['mig23', 'MIG-23 jet'], ['tank', 'Vijayant tank']];

const mat = {
  slate: new THREE.MeshStandardMaterial({ color: 0x5e6468, roughness: 0.9 }),
  beam: new THREE.MeshStandardMaterial({ color: 0x474c50, roughness: 0.8 }),
  plinth: new THREE.MeshStandardMaterial({ color: 0x8e8b84, roughness: 0.95 }),
  jet: new THREE.MeshStandardMaterial({ color: 0x7a8270, roughness: 0.6, metalness: 0.3 }),
  canopy: new THREE.MeshStandardMaterial({ color: 0x24323d, roughness: 0.15, metalness: 0.6 }),
  dark: new THREE.MeshStandardMaterial({ color: 0x2b2d2e, roughness: 0.7, metalness: 0.4 }),
  olive: new THREE.MeshStandardMaterial({ color: 0x5d6146, roughness: 0.75, metalness: 0.15 }),
  track: new THREE.MeshStandardMaterial({ color: 0x302f2b, roughness: 0.95 }),
};

function box(w, h, d, m, x = 0, y = 0, z = 0) {
  const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
  o.position.set(x, y, z);
  return o;
}

/** Flat triangle-ish shape in the XZ plane (points as [x, z]), given thickness. */
function plate(points, thick, m) {
  const s = new THREE.Shape(points.map(([x, z]) => new THREE.Vector2(x, z)));
  const g = new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: false });
  g.rotateX(Math.PI / 2);
  g.translate(0, thick / 2, 0);
  return new THREE.Mesh(g, m);
}

function signTexture(text) {
  const c = document.createElement('canvas');
  c.width = 2048; c.height = 128;
  const x = c.getContext('2d');
  x.fillStyle = '#16191b';
  x.font = '600 84px "Instrument Sans", Arial, sans-serif';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillText(text, 1024, 68, 2000);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

let signMat = null;
function gateArch() {
  const g = new THREE.Group();
  const span = 16, pillarH = 7.6;
  for (const sx of [-1, 1]) g.add(box(1.8, pillarH, 1.8, mat.slate, sx * span / 2, pillarH / 2, 0));
  g.add(box(span + 3, 1.3, 1.6, mat.beam, 0, pillarH - 0.4, 0));
  // low gate panels and a guard booth
  for (const sx of [-1, 1]) g.add(box(span / 2 - 1.4, 1.6, 0.12, mat.dark, sx * (span / 4), 0.8, 0));
  g.add(box(2.6, 2.6, 2.6, mat.plinth, span / 2 + 3, 1.3, 1.5));
  signMat ??= new THREE.MeshBasicMaterial({ map: signTexture('UNIVERSITY OF PETROLEUM & ENERGY STUDIES'), transparent: true, depthWrite: false });
  for (const [z, ry] of [[0.85, 0], [-0.85, Math.PI]]) {
    const p = new THREE.Mesh(new THREE.PlaneGeometry(span + 2, 1.05), signMat);
    p.position.set(0, pillarH + 0.85, z);
    p.rotation.y = ry;
    p.castShadow = false;
    g.add(p);
  }
  return g;
}

function mig23() {
  const g = new THREE.Group();
  const jet = new THREE.Group();
  const fus = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.9, 11.5, 12), mat.jet);
  fus.rotation.x = Math.PI / 2;
  jet.add(fus);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.72, 3.4, 12), mat.jet);
  nose.rotation.x = Math.PI / 2;
  nose.position.z = 7.4;
  jet.add(nose);
  const exhaust = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.8, 12), mat.dark);
  exhaust.rotation.x = Math.PI / 2;
  exhaust.position.z = -6.1;
  jet.add(exhaust);
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(0.62, 12, 8), mat.canopy);
  canopy.scale.set(0.9, 0.8, 2.6);
  canopy.position.set(0, 0.62, 4.2);
  jet.add(canopy);
  for (const sx of [-1, 1]) {
    jet.add(box(0.7, 1.0, 3.6, mat.jet, sx * 0.95, -0.05, 2.3));                         // intakes
    const wing = plate([[0, 1.6], [sx * 6.9, -2.4], [sx * 6.9, -3.3], [0, -3.4]], 0.16, mat.jet);
    wing.position.y = 0.15;
    jet.add(wing);
    const stab = plate([[0, -3.6], [sx * 3.0, -6.2], [sx * 3.0, -6.8], [0, -6.6]], 0.12, mat.jet);
    jet.add(stab);
  }
  const fin = plate([[0, -2.8], [3.6, -6.0], [3.6, -6.9], [0, -6.6]], 0.14, mat.jet);
  fin.rotation.z = Math.PI / 2;      // stand it up
  fin.position.y = 0.7;
  jet.add(fin);
  jet.rotation.x = -0.21;            // nose up, as displayed
  jet.position.y = 3.4;
  g.add(jet);
  g.add(box(4.5, 1.2, 4.5, mat.plinth, 0, 0.6, -0.5));
  g.add(box(0.5, 2.6, 0.5, mat.dark, 0, 2.2, -0.5));
  return g;
}

function tank() {
  const g = new THREE.Group();
  g.add(box(7.4, 0.7, 4.4, mat.plinth, 0, 0.35, 0).rotateY(Math.PI / 2));
  const t = new THREE.Group();
  t.position.y = 0.7;
  for (const sx of [-1, 1]) t.add(box(0.62, 1.05, 6.6, mat.track, sx * 1.42, 0.52, 0));
  t.add(box(2.4, 0.95, 6.2, mat.olive, 0, 1.25, 0));
  const glacis = plate([[-1.6, 3.1], [1.6, 3.1], [1.6, 4.0], [-1.6, 4.0]], 0.9, mat.olive);
  glacis.position.y = 1.2;
  t.add(glacis);
  const turret = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.5, 0.85, 14), mat.olive);
  turret.position.set(0, 2.15, -0.4);
  t.add(turret);
  const gun = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 5.2, 8), mat.dark);
  gun.rotation.x = Math.PI / 2 - 0.06;
  gun.position.set(0, 2.25, 2.6);
  t.add(gun);
  g.add(t);
  return g;
}

const BUILDERS = { gate: gateArch, mig23, tank };

/** Compass heading (deg) of the path-graph edge nearest to a point. */
export function roadHeading(graph, [x, y]) {
  let best = null, bd = Infinity;
  for (const [a, b] of graph.edges) {
    const p = graph.nodes[a], q = graph.nodes[b];
    if (!p || !q) continue;
    const dx = q[0] - p[0], dy = q[1] - p[1], l2 = dx * dx + dy * dy;
    if (l2 < 1e-6) continue;
    const t = Math.max(0, Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / l2));
    const d = Math.hypot(x - p[0] - t * dx, y - p[1] - t * dy);
    if (d < bd) { bd = d; best = [dx, dy]; }
  }
  return best && bd < 40 ? ((Math.atan2(best[0], best[1]) * 180) / Math.PI + 360) % 360 : 0;
}

export class Landmarks {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.name = 'landmarks';
    scene.add(this.group);
  }

  /** Rebuild from the merged points; `gate` is the resolved main gate (maybe estimated). */
  update(geo, gate, graph, yAt) {
    for (const o of [...this.group.children]) {
      this.group.remove(o);
      o.traverse(m => { if (m.geometry) m.geometry.dispose(); });
    }
    const items = geo.pois
      .filter(p => p.model !== 'none' && (p.kind === 'gate' || (p.kind === 'landmark' && BUILDERS[p.model])))
      .map(p => ({ at: p.at, model: p.kind === 'gate' ? 'gate' : p.model, heading: p.heading }));
    if (gate?.estimated) items.push({ at: gate.at, model: 'gate' });
    for (const it of items) {
      const o = BUILDERS[it.model]();
      const h = (((it.heading ?? (it.model === 'gate' ? roadHeading(graph, it.at) : 0)) * Math.PI) / 180);
      o.rotation.y = Math.atan2(Math.sin(h), -Math.cos(h));   // local +z -> compass heading
      o.position.set(it.at[0], yAt(it.at[0], it.at[1]) - 0.05, -it.at[1]);
      o.traverse(m => { if (m.isMesh && m.material !== signMat) { m.castShadow = true; m.receiveShadow = true; } });
      this.group.add(o);
    }
    return items.length;
  }
}
