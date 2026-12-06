// Layout editor (localhost only). Label footprints, draw missing buildings and
// footpaths, place points like the main gate — all stored as overrides on top
// of the generated map, so re-fetching map data never wipes a human's work.
import * as THREE from 'three';
import { KINDS, combinedGraph, emptyOverrides } from './geo.js';
import { LOOK_OPTIONS, COLORS, nearestEdge } from './style.js';
import { LANDMARK_MODELS } from './landmarks.js';

const POI_KINDS = ['gate', 'food', 'atm', 'parking', 'bus', 'medical', 'sports', 'landmark', 'office', 'other'];
const SNAP_M = 4;
const DRAFT_KEY = 'upes-twin-overrides-draft';
const SAT_Z = 18;
const SAT_MARGIN_M = 220;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const list = (s) => s.split(',').map(x => x.trim()).filter(Boolean);
const uid = (p) => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function lonlatToPx(lat, lon, z) {
  const n = 2 ** z * 256, lr = lat * Math.PI / 180;
  return [(lon + 180) / 360 * n, (1 - Math.log(Math.tan(lr) + 1 / Math.cos(lr)) / Math.PI) / 2 * n];
}

export class Editor {
  constructor(deps) {
    Object.assign(this, deps); // app, ctx, ui, labels, terrain, ground0, yAt, rebuild, nearMesh, baseGeo
    this.active = false;
    this.tool = 'select';
    this.undoStack = [];
    this.dirty = false;
    this.draft = [];       // points being drawn
    this.sel = null;       // { type: 'building'|'poi', key }
    this.awaitEntrance = false;
    this.preview = new THREE.Group();
    this.preview.name = 'editor-preview';
    this.app.scene.add(this.preview);
    this.lineMat = new THREE.LineBasicMaterial({ color: 0xd2412f, depthTest: false, transparent: true });
    this.dotMat = new THREE.MeshBasicMaterial({ color: 0xd2412f, depthTest: false });
    this.numbers = this.stableNumbers();
    this.buildBar();
    this.bindPointer();
    this.bindKeys();
  }

  /** Index each generated on-campus footprint once, so "#12" means the same
   * building in the editor, in tools/preview_geo.py's PNG and in conversation. */
  stableNumbers() {
    const m = new Map();
    let n = 0;
    for (const b of this.baseGeo.buildings) if (b.onCampus) m.set(b.id, n++);
    return m;
  }
  numberOf(b) {
    if (this.numbers.has(b.id)) return `#${this.numbers.get(b.id)}`;
    return b.added ? '+new' : '';
  }

  // ---------- chrome ----------
  buildBar() {
    const bar = document.createElement('div');
    bar.className = 'ed-bar';
    bar.hidden = true;
    bar.innerHTML = `
      <button class="mode" data-tool="select" title="Select & label (V)"><span>Select</span></button>
      <button class="mode" data-tool="building" title="Draw a missing building (B)"><span>Building</span></button>
      <button class="mode" data-tool="path" title="Draw a footpath (P)"><span>Path</span></button>
      <button class="mode" data-tool="point" title="Place a point: gate, ATM, canteen… (G)"><span>Point</span></button>
      <div class="sep"></div>
      <button class="mode" data-act="sat" title="Satellite underlay (S)" aria-pressed="false"><span>Satellite</span></button>
      <button class="mode" data-act="undo" title="Undo (Ctrl+Z)"><span>Undo</span></button>
      <button class="mode" data-act="save" title="Save to data/campus.overrides.json (Ctrl+S)"><span>Save</span></button>
      <button class="mode" data-act="done" title="Leave the editor"><span>Done</span></button>`;
    document.body.appendChild(bar);
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.tool) this.setTool(b.dataset.tool);
      else if (b.dataset.act === 'sat') this.toggleSatellite();
      else if (b.dataset.act === 'undo') this.undo();
      else if (b.dataset.act === 'save') this.save();
      else if (b.dataset.act === 'done') this.ui.setMode('orbit');
    });
    this.bar = bar;
    const st = document.createElement('div');
    st.className = 'ed-status glass';
    st.style.cssText = 'padding:8px 12px;border-radius:12px;top:76px';
    st.hidden = true;
    document.body.appendChild(st);
    this.status = st;
  }

  setActive(on) {
    if (on === this.active) return;
    this.active = on;
    this.ui.editing = on;
    this.bar.hidden = !on;
    this.status.hidden = !on;
    this.preview.visible = on;
    if (on) {
      this.savedLabelClick = this.labels.onClick;
      this.labels.onClick = (ref) => this.selectRef(ref);
      this.ui.closePanel(false);
      history.replaceState(null, '', location.pathname + location.search + '#/edit');
      this.offerDraft();
      this.setTool('select');
      this.refresh();
      this.ui.toast('Editor on. Click a numbered building to label it.');
    } else {
      this.labels.onClick = this.savedLabelClick;
      this.clearDraft();
      this.deselect();
      this.labels.clear(it => it.kind === 'idx');
      if (this.satOn) this.toggleSatellite();
      if (location.hash.startsWith('#/edit')) history.replaceState(null, '', location.pathname + location.search);
      if (this.dirty) this.ui.toast('You have unsaved edits; they stay in this browser as a draft.', 4000);
    }
  }

  setTool(t) {
    this.tool = t;
    this.clearDraft();
    this.awaitEntrance = false;
    this.bar.querySelectorAll('[data-tool]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tool === t)));
    this.updateStatus();
  }

  updateStatus() {
    const on = this.ctx.B.list.filter(b => b.onCampus);
    const named = on.filter(b => b.name).length;
    const hint = {
      select: 'Click a building or label to edit it.',
      building: 'Click corners on the ground. Click the first corner or press Enter to finish; Backspace undoes a corner.',
      path: 'Click along a footpath. Ends snap to existing paths. Press Enter or Esc to finish.',
      point: 'Click where the point is: the main gate, an ATM, a canteen…',
    }[this.tool];
    const waiting = this.awaitEntrance ? 'Click the ground where the main entrance of this building is.'
      : this.awaitTower ? 'Click the wall (near its base) that has the stair tower. Click a wall with a tower to remove it. Esc cancels.'
        : this.awaitCopy ? 'Click the building whose look you want to copy. Esc cancels.' : hint;
    this.status.innerHTML = `<b>Editing layout</b> · ${named}/${on.length} campus buildings named · ${this.dirty ? '<span style="color:var(--amber)">unsaved</span>' : 'saved'}<br>${esc(waiting)}${this.draftOffer ? '<br><button class="ghost" data-restore>Restore unsaved draft</button>' : ''}`;
    this.status.querySelector('[data-restore]')?.addEventListener('click', () => this.restoreDraft());
  }

  // ---------- overrides plumbing ----------
  ov() { return { ...emptyOverrides(), ...this.ctx.overrides }; }

  commit(mutate, msg) {
    this.undoStack.push(JSON.stringify(this.ctx.overrides));
    if (this.undoStack.length > 100) this.undoStack.shift();
    const next = structuredClone(this.ov());
    mutate(next);
    this.apply(next);
    if (msg) this.ui.toast(msg, 1600);
  }

  apply(next, { markDirty = true } = {}) {
    this.rebuild(next);
    if (markDirty) {
      this.dirty = true;
      try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ t: Date.now(), ov: next })); } catch { /* storage blocked */ }
    }
    this.refresh();
    if (this.sel) this.reselect();
  }

  undo() {
    const prev = this.undoStack.pop();
    if (!prev) return this.ui.toast('Nothing to undo');
    this.apply(JSON.parse(prev));
    this.ui.toast('Undone', 1200);
  }

  async save() {
    const body = JSON.stringify(this.ctx.overrides, null, 2);
    try {
      const r = await fetch('/api/overrides', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      if (!r.ok) throw new Error(await r.text());
      this.dirty = false;
      try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
      this.draftOffer = null;
      this.updateStatus();
      this.ui.toast('Saved to web/data/campus.overrides.json');
    } catch (e) {
      // no dev server (e.g. opened from a static host): hand the file over instead
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([body], { type: 'application/json' }));
      a.download = 'campus.overrides.json';
      a.click();
      this.ui.toast(`Could not write to disk (${e.message}). Downloaded the file instead.`, 4000);
    }
  }

  offerDraft() {
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
      this.draftOffer = d && JSON.stringify(d.ov) !== JSON.stringify(this.ctx.overrides) ? d : null;
    } catch { this.draftOffer = null; }
  }

  restoreDraft() {
    if (!this.draftOffer) return;
    this.undoStack.push(JSON.stringify(this.ctx.overrides));
    const ov = this.draftOffer.ov;
    this.draftOffer = null;
    this.apply(ov);
    this.ui.toast('Draft restored. Save to keep it.');
  }

  // ---------- visuals ----------
  refresh() {
    this.labels.clear(it => it.kind === 'idx');
    if (!this.active) return;
    for (const b of this.ctx.B.list) {
      if (!b.onCampus) continue;
      const tag = this.numberOf(b);
      const it = this.labels.add({
        text: b.name ? `${tag} ${b.name}` : tag, kind: 'idx', ref: b, key: `idx-${b.editKey}`,
        pos: new THREE.Vector3(b.anchor[0], b.yBase + b.height + 4, -b.anchor[1]),
      });
      if (b.name) it.el.classList.add('named');
    }
    this.labels.update(true);
    this.updateStatus();
  }

  drawDraft(cursor) {
    for (const c of [...this.preview.children]) { c.geometry?.dispose(); this.preview.remove(c); }
    const pts = cursor ? [...this.draft, cursor] : this.draft;
    if (!pts.length) return;
    const v = pts.map(([e, n]) => new THREE.Vector3(e, this.yAt(e, n) + 1.2, -n));
    if (this.tool === 'building' && pts.length > 2) v.push(v[0].clone());
    if (v.length > 1) {
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(v), this.lineMat);
      line.renderOrder = 20;
      this.preview.add(line);
    }
    const dot = new THREE.SphereGeometry(1.1, 10, 8);
    for (const p of v.slice(0, this.draft.length)) {
      const m = new THREE.Mesh(dot, this.dotMat);
      m.position.copy(p);
      m.renderOrder = 21;
      this.preview.add(m);
    }
  }

  clearDraft() { this.draft = []; this.drawDraft(null); }

  // ---------- satellite underlay (live Esri tiles, never stored) ----------
  async toggleSatellite() {
    const btn = this.bar.querySelector('[data-act="sat"]');
    if (this.ctx.sat) {   // the viewer already drapes imagery: just toggle it
      const u = this.ctx.sat.uSatOn;
      u.value = u.value ? 0 : 1;
      btn.setAttribute('aria-pressed', String(!!u.value));
      return;
    }
    if (this.satOn) {
      this.nearMesh.material = this.groundMat;
      this.satOn = false;
      btn.setAttribute('aria-pressed', 'false');
      document.getElementById('attrib').textContent = this.attribText;
      return;
    }
    if (!this.satMat) {
      this.ui.toast('Loading satellite imagery…');
      try { this.satMat = await this.makeSatMaterial(); }
      catch (e) { return this.ui.toast(`Satellite imagery unavailable: ${e.message}`, 4000); }
    }
    this.groundMat = this.nearMesh.material;
    this.nearMesh.material = this.satMat;
    this.satOn = true;
    btn.setAttribute('aria-pressed', 'true');
    const at = document.getElementById('attrib');
    this.attribText = at.textContent;
    at.textContent = 'Imagery © Esri, Maxar, Earthstar Geographics (editor reference only) · ' + this.attribText;
  }

  async makeSatMaterial() {
    const o = this.ctx.geo.meta.origin;
    const bx = this.ctx.geo.boundary.map(p => p[0]), by = this.ctx.geo.boundary.map(p => p[1]);
    const mPerDegLat = 110574, mPerDegLon = 111320 * Math.cos(o.lat * Math.PI / 180);
    const toLL = (e, n) => [o.lat + n / mPerDegLat, o.lon + e / mPerDegLon];
    const [s, w] = toLL(Math.min(...bx) - SAT_MARGIN_M, Math.min(...by) - SAT_MARGIN_M);
    const [nn, ee] = toLL(Math.max(...bx) + SAT_MARGIN_M, Math.max(...by) + SAT_MARGIN_M);
    const [px0, py0] = lonlatToPx(nn, w, SAT_Z), [px1, py1] = lonlatToPx(s, ee, SAT_Z);
    const tx0 = Math.floor(px0 / 256), ty0 = Math.floor(py0 / 256), tx1 = Math.floor(px1 / 256), ty1 = Math.floor(py1 / 256);
    const canvas = document.createElement('canvas');
    canvas.width = (tx1 - tx0 + 1) * 256;
    canvas.height = (ty1 - ty0 + 1) * 256;
    const g = canvas.getContext('2d');
    const jobs = [];
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
      jobs.push(new Promise((res, rej) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => { g.drawImage(img, (tx - tx0) * 256, (ty - ty0) * 256); res(); };
        img.onerror = () => rej(new Error('tile failed'));
        img.src = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${SAT_Z}/${ty}/${tx}`;
      }));
    }
    await Promise.all(jobs);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    // per-vertex UVs into the stitched canvas (exact Web-Mercator, not a linear guess)
    const geo = this.nearMesh.geometry, pos = geo.attributes.position, uv = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      const [lat, lon] = toLL(pos.getX(i), -pos.getZ(i));
      const [px, py] = lonlatToPx(lat, lon, SAT_Z);
      uv[i * 2] = (px - tx0 * 256) / canvas.width;
      uv[i * 2 + 1] = 1 - (py - ty0 * 256) / canvas.height;
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    return new THREE.MeshBasicMaterial({ map: tex });
  }

  // ---------- input ----------
  bindPointer() {
    const dom = this.app.renderer.domElement;
    let down = null;
    dom.addEventListener('pointerdown', (e) => { if (this.active) down = [e.clientX, e.clientY]; });
    dom.addEventListener('pointermove', (e) => {
      if (!this.active || !this.draft.length) return;
      const p = this.ui.groundAt(e.clientX, e.clientY, [this.nearMesh]);
      if (p) this.drawDraft(this.snap(p));
    });
    dom.addEventListener('pointerup', (e) => {
      if (!this.active || !down) return;
      const moved = Math.hypot(e.clientX - down[0], e.clientY - down[1]);
      down = null;
      if (moved > 6) return;
      this.click(e.clientX, e.clientY);
    });
    dom.addEventListener('dblclick', (e) => {
      if (this.active && this.tool === 'building' && this.draft.length >= 3) { e.preventDefault(); this.finishBuilding(); }
    });
  }

  bindKeys() {
    addEventListener('keydown', (e) => {
      if (!this.active) return;
      const typing = e.target.closest('input,textarea,select');
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); return this.save(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); return this.undo(); }
      if (typing) return;
      const t = { KeyV: 'select', KeyB: 'building', KeyP: 'path', KeyG: 'point' }[e.code];
      if (t) return this.setTool(t);
      if (e.code === 'KeyS') return this.toggleSatellite();
      if (e.key === 'Enter') {
        if (this.tool === 'building' && this.draft.length >= 3) this.finishBuilding();
        else if (this.tool === 'path') this.clearDraft();
      } else if (e.key === 'Backspace' && this.draft.length) {
        this.draft.pop(); this.drawDraft(null);
      } else if (e.key === 'Escape') {
        if (this.awaitTower || this.awaitCopy) { this.awaitTower = this.awaitCopy = false; this.updateStatus(); }
        else if (this.draft.length) this.clearDraft();
        else this.deselect();
      }
    });
  }

  snap(p) {
    if (this.tool !== 'path') return p;
    const g = combinedGraph(this.ctx.geo);
    let best = null, bd = SNAP_M;
    for (const q of g.nodes) {
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (d < bd) { bd = d; best = q; }
    }
    return best ? [...best] : p;
  }

  click(x, y) {
    if (this.awaitEntrance && this.sel?.type === 'building') {
      const p = this.ui.groundAt(x, y, [this.nearMesh]);
      if (!p) return;
      this.awaitEntrance = false;
      return this.editBuilding({ entrance: p.map(v => Math.round(v * 10) / 10) }, 'Entrance set');
    }
    if (this.awaitTower && this.sel?.type === 'building') {
      const b = this.current();
      const p = this.ui.groundAt(x, y, [this.ui.B.campus, this.nearMesh].filter(Boolean));
      if (!b || !p) return;
      this.awaitTower = false;
      const i = nearestEdge(b.poly, p);
      const towers = new Set(b.look?.towers || []);
      const had = towers.delete(i);
      if (!had) towers.add(i);
      return this.editBuilding({ style: { ...(b.style || {}), towers: [...towers] } }, had ? 'Stair tower removed' : 'Stair tower added');
    }
    if (this.awaitCopy && this.sel?.type === 'building') {
      const b = this.current(), src = this.ui.pickAt(x, y);
      if (!b || !src || src.bid === b.bid) return;
      this.awaitCopy = false;
      // towers belong to specific walls, so they stay with each building
      return this.editBuilding({ style: { ...(src.style || {}), towers: b.style?.towers || [] } }, `Look copied from ${src.name || this.numberOf(src)}`);
    }
    if (this.tool === 'select') {
      const b = this.ui.pickAt(x, y);
      if (b) this.selectRef(b);
      else this.deselect();
      return;
    }
    const p = this.ui.groundAt(x, y, [this.nearMesh]);
    if (!p) return;
    const pt = this.snap(p).map(v => Math.round(v * 10) / 10);
    if (this.tool === 'point') return this.addPoi(pt);
    if (this.tool === 'building') {
      if (this.draft.length >= 3 && Math.hypot(pt[0] - this.draft[0][0], pt[1] - this.draft[0][1]) < 3) return this.finishBuilding();
      this.draft.push(pt);
      return this.drawDraft(null);
    }
    if (this.tool === 'path') {
      const prev = this.draft.at(-1);
      this.draft.push(pt);
      if (prev) this.addPathSegment(prev, pt);
      this.drawDraft(null);
    }
  }

  // ---------- edits ----------
  finishBuilding() {
    const poly = this.draft.slice();
    this.clearDraft();
    const id = uid('m');
    this.commit(ov => { ov.added.push({ id, poly, onCampus: true, floors: 3, kind: 'other' }); }, 'Building added');
    this.sel = { type: 'building', key: id };
    this.reselect();
  }

  addPathSegment(a, b) {
    this.commit(ov => {
      const osm = this.baseGeo.graph.nodes;
      const ref = (p) => {
        const i = osm.findIndex(q => q[0] === p[0] && q[1] === p[1]);
        if (i >= 0) return `o${i}`;
        let j = ov.paths.nodes.findIndex(q => q[0] === p[0] && q[1] === p[1]);
        if (j < 0) { ov.paths.nodes.push(p); j = ov.paths.nodes.length - 1; }
        return j;
      };
      const len = Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) * 10) / 10;
      ov.paths.edges.push([ref(a), ref(b), len, 'foot']);
    });
  }

  addPoi(at) {
    const id = uid('p');
    const hasGate = this.ctx.geo.pois.some(p => p.manual && p.kind === 'gate');
    const poi = hasGate ? { id, name: 'New point', kind: 'other', at } : { id, name: 'Main Gate', kind: 'gate', at };
    this.commit(ov => { ov.pois.push(poi); }, hasGate ? 'Point placed' : 'Main gate placed. Rename it if this is a different gate.');
    this.sel = { type: 'poi', key: id };
    this.reselect();
  }

  editBuilding(changes, msg) {
    const b = this.current();
    if (!b) return;
    this.commit(ov => {
      if (b.added) {
        const a = ov.added.find(x => x.id === b.id);
        if (a) Object.assign(a, changes);
      } else {
        ov.buildings[b.id] = { ...(ov.buildings[b.id] || {}), ...changes, anchor: b.anchor };
      }
    }, msg);
  }

  editPoi(changes, msg) {
    const p = this.currentPoi();
    if (!p) return;
    this.commit(ov => {
      if (p.manual) Object.assign(ov.pois.find(x => x.id === p.id) || {}, changes);
      else if (changes.deleted) ov.hiddenPois = [...new Set([...(ov.hiddenPois || []), p.id])];
      else ov.poiEdits[p.id] = { ...(ov.poiEdits[p.id] || {}), ...changes };
    }, msg);
  }

  // ---------- selection + forms ----------
  selectRef(ref) {
    if (ref.poly) this.sel = { type: 'building', key: ref.editKey };
    else if (ref.at) this.sel = { type: 'poi', key: ref.id };
    this.reselect();
  }

  current() { return this.sel?.type === 'building' ? this.ctx.B.list.find(b => b.editKey === this.sel.key) : null; }
  currentPoi() { return this.sel?.type === 'poi' ? this.ctx.geo.pois.find(p => p.id === this.sel.key) : null; }

  reselect() {
    if (this.sel?.type === 'building') {
      const b = this.current();
      if (!b) return this.deselect();
      this.ui.B.uniforms.uSel.value = b.bid;
      this.buildingForm(b);
    } else if (this.sel?.type === 'poi') {
      const p = this.currentPoi();
      if (!p) return this.deselect();
      this.ui.B.uniforms.uSel.value = -1;
      this.poiForm(p);
    }
  }

  deselect() {
    this.sel = null;
    this.awaitEntrance = this.awaitTower = this.awaitCopy = false;
    this.ui.B.uniforms.uSel.value = -1;
    document.getElementById('panel').hidden = true;
    document.body.classList.remove('panel-open');
    this.updateStatus();
  }

  showPanel(html, onSubmit, extra = {}) {
    const body = document.getElementById('panel-body');
    body.innerHTML = html;
    const form = body.querySelector('form');
    form.addEventListener('submit', (e) => { e.preventDefault(); onSubmit(new FormData(form)); });
    for (const [sel, fn] of Object.entries(extra)) body.querySelector(sel)?.addEventListener('click', (e) => { e.preventDefault(); fn(); });
    document.getElementById('panel').hidden = false;
    document.body.classList.add('panel-open');
    body.querySelector('input[name="name"]')?.focus();
  }

  buildingForm(b) {
    const kinds = Object.entries(KINDS).filter(([k]) => k !== 'context')
      .map(([k, v]) => `<option value="${k}"${(b.kind || 'other') === k ? ' selected' : ''}>${esc(v.label)}</option>`).join('');
    this.showPanel(`
      <div class="p-kicker">Edit building ${esc(this.numberOf(b))}</div>
      <h2 class="p-title">${esc(b.name || 'Unlabelled')}</h2>
      <p class="p-sub">${Math.round(b.area || 0)} m² · source ${esc(b.src || 'manual')}${b.entrance ? ' · entrance set' : ''}</p>
      <form class="form" autocomplete="off">
        <label>Name<input name="name" value="${esc(b.name || '')}" placeholder="Block 6, Central Library, Mess 2…"></label>
        <div class="row">
          <label>Type<select name="kind">${kinds}</select></label>
          <label>Floors<input name="floors" type="number" min="1" max="30" value="${b.floors}"></label>
        </div>
        <label>Schools (comma separated)<input name="schools" value="${esc((b.schools || []).join(', '))}" placeholder="School of Computer Science"></label>
        <label>Inside (comma separated)<input name="facilities" value="${esc((b.facilities || []).join(', '))}" placeholder="labs, library, cafeteria, ATM"></label>
        <label>Also called<input name="aliases" value="${esc((b.aliases || []).join(', '))}" placeholder="B11, CS block"></label>
        <div class="row">
          <label>Room numbers<select name="floorRule">
            <option value="hundreds"${b.floorRule !== 'first-digit' ? ' selected' : ''}>305 = floor 3</option>
            <option value="first-digit"${b.floorRule === 'first-digit' ? ' selected' : ''}>1204 = floor 1</option>
          </select></label>
          <label>Notes<input name="notes" value="${esc(b.notes || '')}"></label>
        </div>
        <label class="check"><input type="checkbox" name="onCampus"${b.onCampus ? ' checked' : ''}> Part of the campus</label>
        <label class="check"><input type="checkbox" name="verified"${b.verified ? ' checked' : ''}> Checked on the ground</label>
        ${b.onCampus ? this.lookFields(b) : ''}
        <div class="p-actions">
          <button class="btn primary" type="submit">Apply</button>
          <button class="btn" data-entrance>Set entrance</button>
          <button class="btn danger" data-del>Delete footprint</button>
        </div>
      </form>`, (fd) => {
      const look = b.onCampus ? {
        ...(b.style || {}),
        cladding: fd.get('cladding'),
        windows: fd.get('windows'),
        roof: fd.get('roof'),
        roofColor: fd.get('roof') !== 'flat' ? fd.get('roofColor') : undefined,
        tint: fd.get('cladding') === 'plaster' ? fd.get('tint') : undefined,
        pilotis: fd.get('pilotis') === 'on',
      } : b.style;
      this.editBuilding({
        name: fd.get('name').trim() || undefined,
        kind: fd.get('kind'),
        floors: Math.max(1, Math.min(30, Number(fd.get('floors')) || b.floors)),
        schools: list(fd.get('schools')),
        facilities: list(fd.get('facilities')),
        aliases: list(fd.get('aliases')),
        floorRule: fd.get('floorRule'),
        notes: fd.get('notes').trim() || undefined,
        onCampus: fd.get('onCampus') === 'on',
        verified: fd.get('verified') === 'on',
        style: look,
      }, 'Building updated');
    }, {
      '[data-entrance]': () => { this.awaitEntrance = true; this.updateStatus(); this.ui.toast('Now click the ground at the entrance'); },
      '[data-tower]': () => { this.awaitTower = true; this.awaitCopy = false; this.updateStatus(); this.ui.toast('Click the wall that has the stair tower'); },
      '[data-copy]': () => { this.awaitCopy = true; this.awaitTower = false; this.updateStatus(); this.ui.toast('Click the building to copy the look from'); },
      '[data-del]': () => {
        this.editBuilding({ deleted: true }, 'Footprint deleted (Undo restores it)');
        this.deselect();
      },
    });
  }

  /** The "Look" fieldset: walls, windows, roof, colours, columns, towers. */
  lookFields(b) {
    const s = b.look || {};
    const opts = (key, cur) => LOOK_OPTIONS[key].map(([v, l]) => `<option value="${v}"${cur === v ? ' selected' : ''}>${esc(l)}</option>`).join('');
    const hex = (v, d) => `#${(typeof v === 'string' ? v.replace('#', '') : (v ?? d).toString(16)).padStart(6, '0')}`;
    const nT = (s.towers || []).length;
    return `
        <fieldset class="look"><legend>Look</legend>
          <div class="row">
            <label>Walls<select name="cladding">${opts('cladding', s.cladding)}</select></label>
            <label>Windows<select name="windows">${opts('windows', s.windows)}</select></label>
          </div>
          <div class="row">
            <label>Roof<select name="roof">${opts('roof', s.roof)}</select></label>
            <label>Roof colour<input type="color" name="roofColor" value="${hex(s.roofColor, COLORS.roof)}"></label>
          </div>
          <div class="row">
            <label>Wall colour (plaster)<input type="color" name="tint" value="${hex(s.tint, COLORS.plaster)}"></label>
            <label class="check"><input type="checkbox" name="pilotis"${s.pilotis ? ' checked' : ''}> Open ground floor on columns</label>
          </div>
          <p class="p-sub">${nT ? `${nT} stair tower${nT > 1 ? 's' : ''}` : 'No stair towers'}</p>
          <div class="p-actions">
            <button class="btn" data-tower>Add / remove stair tower</button>
            <button class="btn" data-copy>Copy look from…</button>
          </div>
        </fieldset>`;
  }

  poiForm(p) {
    const kinds = POI_KINDS.map(k => `<option value="${k}"${p.kind === k ? ' selected' : ''}>${k}</option>`).join('');
    const known = POI_KINDS.includes(p.kind) ? '' : `<option value="${esc(p.kind)}" selected>${esc(p.kind)}</option>`;
    const models = [['none', 'No model'], ...LANDMARK_MODELS]
      .map(([v, l]) => `<option value="${v}"${(p.model || (p.kind === 'gate' ? 'gate' : 'none')) === v ? ' selected' : ''}>${esc(l)}</option>`).join('');
    this.showPanel(`
      <div class="p-kicker">Edit point${p.manual ? '' : ' · from OpenStreetMap'}</div>
      <h2 class="p-title">${esc(p.name || 'Unnamed')}</h2>
      <form class="form" autocomplete="off">
        <label>Name<input name="name" value="${esc(p.name || '')}"></label>
        <label>Type<select name="kind">${known}${kinds}</select></label>
        <div class="row">
          <label>3D model (gate / landmark)<select name="model">${models}</select></label>
          <label>Facing (compass °, blank = auto)<input name="heading" type="number" min="0" max="359" step="5" value="${p.heading ?? ''}"></label>
        </div>
        <div class="p-actions">
          <button class="btn primary" type="submit">Apply</button>
          <button class="btn danger" data-del>${p.manual ? 'Delete' : 'Hide'}</button>
        </div>
      </form>`, (fd) => {
      const h = fd.get('heading');
      this.editPoi({
        name: fd.get('name').trim(), kind: fd.get('kind'), model: fd.get('model'),
        heading: h === '' ? undefined : ((Number(h) % 360) + 360) % 360,
      }, 'Point updated');
    }, {
      '[data-del]': () => { this.editPoi({ deleted: true }, 'Point removed'); this.deselect(); },
    });
  }
}
