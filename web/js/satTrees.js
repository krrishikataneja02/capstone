// Trees where the satellite image shows real tree canopy. The zoom-18 campus layer is ~0.5 m per pixel, enough
// to see individual crowns: dark, saturated green blobs (lawns are lighter and yellower, building shadows are
// grey-blue). Each crown becomes an instanced tree at its real position, sized by the blob and tinted with the
// crown's own colour from the image. Nothing is stored: the pixels come from the live tile canvas.
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { pointInPolygon } from './geo.js';

const CELL_PX = 3;          // analysis cell (~1.5 m)

/**
 * @param {{tex: THREE.CanvasTexture, xf: THREE.Vector4}} layer  the 'Hi' layer from loadSatellite
 * @param {{buildings: {poly: number[][]}[], roads: {pts: number[][]}[]}} geo
 * @param {(e: number, n: number) => number} yAt  ground height (scene y) at east/north metres
 */
export function buildSatTrees(layer, geo, yAt, { max = 6000 } = {}) {
  const canvas = layer.tex.image;
  const W = canvas.width, H = canvas.height, xf = layer.xf;
  let px;
  try { px = canvas.getContext('2d').getImageData(0, 0, W, H).data; } catch (e) {
    console.warn('satellite trees: pixels not readable', e.message);
    return null;
  }
  const cw = Math.floor(W / CELL_PX), ch = Math.floor(H / CELL_PX);
  // pixel (x, y) <-> scene east/north (the shader samples uv = xf * scene (x, z), with v up and z = -north)
  const toEN = (x, y) => {
    const u = x / W, v = 1 - y / H;
    return [(u - xf.y) / xf.x, -((v - xf.w) / xf.z)];
  };
  const mPerCell = Math.abs(CELL_PX / (xf.x * W));

  // 1. per-cell mean colour and a canopy score
  const R = new Float32Array(cw * ch), G = new Float32Array(cw * ch), B = new Float32Array(cw * ch);
  const score = new Float32Array(cw * ch);
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      let r = 0, g = 0, b = 0;
      for (let j = 0; j < CELL_PX; j++) {
        let o = ((cy * CELL_PX + j) * W + cx * CELL_PX) * 4;
        for (let i = 0; i < CELL_PX; i++, o += 4) { r += px[o]; g += px[o + 1]; b += px[o + 2]; }
      }
      const n = CELL_PX * CELL_PX * 255;
      r /= n; g /= n; b /= n;
      const k = cy * cw + cx;
      R[k] = r; G[k] = g; B[k] = b;
      const sum = r + g + b + 1e-3, luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const exg = (2 * g - r - b) / sum;               // excess green
      // crowns: clearly green and fairly dark; lawns are light, dry grass is yellow (r close to g)
      const s = (exg - 0.05) * 6 * (1 - Math.max(0, luma - 0.3) * 4) * (g > r * 1.04 ? 1 : 0) * (luma > 0.05 ? 1 : 0);
      score[k] = Math.max(0, s);
    }
  }

  // 2. no trees on buildings (their roofs can be green-tinted) or on the main roads
  const blocked = new Uint8Array(cw * ch);
  const toCell = (e, n) => {
    // inverse of toEN
    const u = xf.x * e + xf.y, v = xf.z * -n + xf.w;
    return [Math.floor((u * W) / CELL_PX), Math.floor(((1 - v) * H) / CELL_PX)];
  };
  for (const b of geo.buildings || []) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [e, n] of b.poly) {
      const [cx, cy] = toCell(e, n);
      x0 = Math.min(x0, cx); x1 = Math.max(x1, cx); y0 = Math.min(y0, cy); y1 = Math.max(y1, cy);
    }
    if (x1 < 0 || y1 < 0 || x0 >= cw || y0 >= ch) continue;
    for (let cy = Math.max(0, y0 - 1); cy <= Math.min(ch - 1, y1 + 1); cy++)
      for (let cx = Math.max(0, x0 - 1); cx <= Math.min(cw - 1, x1 + 1); cx++) {
        const [e, n] = toEN((cx + 0.5) * CELL_PX, (cy + 0.5) * CELL_PX);
        if (pointInPolygon([e, n], b.poly)) blocked[cy * cw + cx] = 1;
      }
  }

  // 3. crowns = local peaks of the smoothed score, at least ~3.5 m apart
  const sm = new Float32Array(cw * ch);
  for (let cy = 2; cy < ch - 2; cy++)
    for (let cx = 2; cx < cw - 2; cx++) {
      let s = 0, c = 0;
      for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
        const k = (cy + j) * cw + cx + i;
        if (!blocked[k]) { s += score[k]; c += score[k] > 0.15 ? 1 : 0; }
      }
      sm[cy * cw + cx] = blocked[cy * cw + cx] ? 0 : (s / 25) * (c >= 6 ? 1 : 0);
    }
  const cand = [];
  for (let k = 0; k < sm.length; k++) if (sm[k] > 0.22) cand.push(k);
  // campus first: a crown near the centre outranks a slightly stronger one on the far hills
  const prio = (k) => {
    const [e, n] = toEN(((k % cw) + 0.5) * CELL_PX, (((k / cw) | 0) + 0.5) * CELL_PX);
    return sm[k] * (1 + 1.5 * Math.max(0, 1 - Math.hypot(e, n) / 380));
  };
  const pr = new Float32Array(sm.length);
  for (const k of cand) pr[k] = prio(k);
  cand.sort((a, b) => pr[b] - pr[a]);
  const minD = Math.max(2, Math.round(3.6 / mPerCell));
  const taken = new Uint8Array(cw * ch);
  const trees = [];
  for (const k of cand) {
    if (trees.length >= max) break;
    if (taken[k]) continue;
    const cx = k % cw, cy = (k / cw) | 0;
    // crown size: how many canopy cells around it
    let area = 0;
    for (let j = -4; j <= 4; j++) for (let i = -4; i <= 4; i++) {
      const x = cx + i, y = cy + j;
      if (x >= 0 && y >= 0 && x < cw && y < ch && score[y * cw + x] > 0.15 && !blocked[y * cw + x]) area++;
    }
    for (let j = -minD; j <= minD; j++) for (let i = -minD; i <= minD; i++) {
      const x = cx + i, y = cy + j;
      if (x >= 0 && y >= 0 && x < cw && y < ch && i * i + j * j <= minD * minD) taken[y * cw + x] = 1;
    }
    const [e, n] = toEN((cx + 0.5) * CELL_PX, (cy + 0.5) * CELL_PX);
    trees.push({ e, n, area, r: R[k], g: G[k], b: B[k] });
  }
  if (!trees.length) return null;

  // 4. instanced trees: a lumpy two-lobe crown on a trunk
  // smooth-shaded lobes (welded vertices), lumpy, darker underneath where the crown shades itself
  const lobe = (r, x, y, z) => {
    const g = mergeVertices(new THREE.IcosahedronGeometry(r, 2).deleteAttribute('normal').deleteAttribute('uv'));
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const a = p.getX(i), b = p.getY(i), c = p.getZ(i);
      const k = 1 + 0.12 * Math.sin(a * 2.3 + c * 1.9 + x) * Math.cos(b * 2.1 + a + z);
      p.setXYZ(i, a * k + x, b * k * 0.9 + y, c * k + z);
    }
    return g;
  };
  const crownGeo = mergeGeometries([lobe(2.6, 0, 5.4, 0), lobe(2.0, 1.3, 6.5, 0.7), lobe(1.9, -1.1, 6.1, -0.9)]);
  crownGeo.computeVertexNormals();
  const pos = crownGeo.attributes.position, shade = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const v = THREE.MathUtils.clamp(0.55 + (pos.getY(i) - 3.2) / 5.5 * 0.6, 0.55, 1.15);
    shade[i * 3] = shade[i * 3 + 1] = shade[i * 3 + 2] = v;
  }
  crownGeo.setAttribute('color', new THREE.BufferAttribute(shade, 3));
  const trunkGeo = new THREE.CylinderGeometry(0.18, 0.3, 4.2, 6);
  trunkGeo.translate(0, 2.1, 0);
  const crowns = new THREE.InstancedMesh(crownGeo, new THREE.MeshStandardMaterial({ roughness: 0.88, vertexColors: true }), trees.length);
  const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: 0x4d3c2e, roughness: 1 }), trees.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  trees.forEach((t, i) => {
    const size = THREE.MathUtils.clamp(0.55 + Math.sqrt(t.area) * 0.11, 0.6, 1.35) * (0.9 + 0.2 * rnd());
    q.setFromAxisAngle(up, rnd() * Math.PI * 2);
    s.set(size, size * (0.85 + 0.3 * rnd()), size);
    p.set(t.e, yAt(t.e, t.n) - 0.25, -t.n);
    m.compose(p, q, s);
    crowns.setMatrixAt(i, m);
    trunks.setMatrixAt(i, m);
    // the crown's own colour from the image (sRGB), a little deeper and greener: seen from above, crowns are lit
    c.setRGB(t.r * 0.95, t.g * 1.08, t.b * 0.75, THREE.SRGBColorSpace);
    crowns.setColorAt(i, c);
  });
  crowns.castShadow = trunks.castShadow = true;
  crowns.receiveShadow = true;
  crowns.name = 'sat-trees';
  const group = new THREE.Group();
  group.name = 'sat-trees';
  group.add(crowns, trunks);
  group.userData.count = trees.length;
  return group;
}
