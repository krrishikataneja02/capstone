// HTML labels pinned to buildings/POIs, decluttered every few frames so the
// view never turns into a pile of overlapping pills.
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

const PRIORITY = { selected: 0, pin: 1, campus: 2, poi: 3, ctx: 4, idx: 2 };
const MAX_DIST = { selected: Infinity, pin: Infinity, campus: 2600, poi: 900, ctx: 700, idx: 1400 };

export class Labels {
  constructor(scene, camera, onClick) {
    this.scene = scene;
    this.camera = camera;
    this.onClick = onClick;
    this.items = [];
    this.group = new THREE.Group();
    this.group.name = 'labels';
    scene.add(this.group);
    this.tick = 0;
    this.v = new THREE.Vector3();
  }

  clear(filter = () => true) {
    this.items = this.items.filter(it => {
      if (!filter(it)) return true;
      this.group.remove(it.obj);
      it.obj.element.remove();
      return false;
    });
  }

  add({ text, pos, kind = 'campus', ref = null, key }) {
    const wrap = document.createElement('div');
    const el = document.createElement('div');
    el.className = `label ${kind}`;
    el.textContent = text;
    el.title = text;
    wrap.appendChild(el);
    if (ref && this.onClick) {
      el.addEventListener('click', (e) => { e.stopPropagation(); this.onClick(ref); });
    }
    const obj = new CSS2DObject(wrap);
    obj.position.copy(pos);
    this.group.add(obj);
    const it = { obj, el, kind, ref, key, w: Math.max(40, text.length * 7 + 20), visible: true };
    this.items.push(it);
    return it;
  }

  select(key) {
    for (const it of this.items) it.el.classList.toggle('selected', key != null && it.key === key);
    this.selectedKey = key;
    this.tick = 0;
  }

  update(force = false) {
    if (!force && (this.tick++ % 6)) return;
    const cam = this.camera, v = this.v;
    const W = innerWidth, H = innerHeight;
    const order = [...this.items].sort((a, b) => {
      const pa = a.key === this.selectedKey ? -1 : PRIORITY[a.kind] ?? 9;
      const pb = b.key === this.selectedKey ? -1 : PRIORITY[b.kind] ?? 9;
      return pa - pb;
    });
    const placed = [];
    for (const it of order) {
      v.copy(it.obj.position);
      const d = v.distanceTo(cam.position);
      v.project(cam);
      let show = v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
      const selected = it.key === this.selectedKey;
      if (show && !selected && d > (MAX_DIST[it.kind] ?? 1500)) show = false;
      if (show) {
        const x = (v.x * 0.5 + 0.5) * W, y = (-v.y * 0.5 + 0.5) * H - 14;
        const box = [x - it.w / 2, y - 12, x + it.w / 2, y + 12];
        if (!selected && placed.some(b => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) show = false;
        else placed.push(box);
      }
      if (show !== it.visible) {
        it.el.classList.toggle('hidden', !show);
        it.visible = show;
      }
    }
  }
}
