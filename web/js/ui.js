// Search, info panel, deep links, directions, time-of-day scrubbing, view modes.
import * as THREE from 'three';
import { KINDS } from './geo.js';
import { SearchIndex, slugify, roomFloor } from './search.js';
import { route, dist } from './route.js';
import { buildingTop, buildingRadius, FLOOR_H } from './buildings.js';
import { istMinutesNow } from './scene.js';
import { toV3 } from './world.js';
import { liveSectionHTML } from './live.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

function closestOnPolygon(pt, poly) {
  let best = poly[0], bd = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / L2));
    const q = [a[0] + dx * t, a[1] + dy * t], d = dist(pt, q);
    if (d < bd) { bd = d; best = q; }
  }
  return best;
}

export class UI {
  constructor(ctx) {
    Object.assign(this, ctx); // app, B (buildings), labels, routeLayer, geo, graph, yAt, walker, gate
    this.searchIdx = this.makeIndex();
    this.selected = null;
    this.room = null;
    this.from = null;
    this.bindSearch();
    this.bindPanel();
    this.bindPicking();
    this.bindTime();
    this.bindModes();
    this.live?.onChange(() => this.refreshLive());
    addEventListener('hashchange', () => this.route());
  }

  // ---------- entities ----------
  makeIndex() {
    this.byKey = new Map();
    const items = [];
    const used = new Map();
    for (const b of this.B.list) {
      if (!b.name) continue;
      let key = slugify(b.name);
      const n = (used.get(key) || 0) + 1;
      used.set(key, n);
      if (n > 1) key += `-${n}`;
      b.key = key;
      this.byKey.set(key, { type: 'building', b });
      items.push({ id: key, name: b.name, kind: b.onCampus ? b.kind : 'off-campus', aliases: b.aliases, schools: b.schools,
        facilities: b.facilities, onCampus: b.onCampus, verified: b.verified, ref: { type: 'building', b } });
    }
    for (const b of this.B.list) if (!b.key) { b.key = b.id; this.byKey.set(b.id, { type: 'building', b }); }
    for (const p of this.geo.pois) {
      if (!p.name) continue;
      const key = 'p-' + slugify(p.name);
      if (this.byKey.has(key)) continue;
      p.key = key;
      this.byKey.set(key, { type: 'poi', p });
      items.push({ id: key, name: p.name, kind: p.kind, onCampus: false, ref: { type: 'poi', p } });
    }
    if (this.gate) this.byKey.set('main-gate', { type: 'poi', p: this.gate });
    return new SearchIndex(items);
  }

  // ---------- search ----------
  bindSearch() {
    const q = $('#q'), list = $('#results');
    let results = [], active = -1;
    const render = () => {
      q.setAttribute('aria-expanded', String(!list.hidden));
      list.innerHTML = results.length ? results.map((r, i) => {
        const it = r.item, b = it.ref.b;
        const sub = b ? [b.onCampus ? (KINDS[b.kind] || KINDS.other).label : 'Off campus', ...(b.schools || []).slice(0, 1)].join(' · ') : it.kind;
        const ico = b ? (b.onCampus ? (it.name.match(/\d+/)?.[0] ?? '◆') : 'H') : '●';
        const fl = r.room ? roomFloor(r.room, b?.floorRule) : null;
        return `<li role="option" data-i="${i}" aria-selected="${i === active}">
          <span class="r-ico">${esc(ico)}</span>
          <span class="r-main"><span class="r-name">${esc(it.name)}</span><span class="r-sub">${esc(sub)}</span></span>
          ${r.room ? `<span class="r-room">Room ${esc(r.room)}${fl != null ? ` · floor ${fl}` : ''}</span>` : ''}
        </li>`;
      }).join('') : `<li class="empty">No match yet. Many blocks still need labelling, so try “hostel”, “food” or “Energy”.</li>`;
    };
    const run = () => {
      const v = q.value.trim();
      if (!v) { list.hidden = true; q.setAttribute('aria-expanded', 'false'); return; }
      results = this.searchIdx.search(v);
      active = results.length ? 0 : -1;
      list.hidden = false;
      render();
    };
    const choose = (i) => {
      const r = results[i];
      if (!r) return;
      list.hidden = true;
      q.blur();
      this.room = r.room;
      const ref = r.item.ref;
      const key = ref.type === 'building' ? ref.b.key : ref.p.key;
      this.go(`#/${ref.type === 'building' ? 'b' : 'p'}/${key}${r.room ? `?room=${encodeURIComponent(r.room)}` : ''}`);
    };
    q.addEventListener('input', run);
    q.addEventListener('focus', run);
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { active = Math.min(results.length - 1, active + 1); render(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); render(); e.preventDefault(); }
      else if (e.key === 'Enter') choose(active);
      else if (e.key === 'Escape') { list.hidden = true; q.blur(); }
    });
    list.addEventListener('pointerdown', (e) => {
      const li = e.target.closest('li[data-i]');
      if (li) { e.preventDefault(); choose(Number(li.dataset.i)); }
    });
    q.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 120));
    addEventListener('keydown', (e) => {
      if (e.key === '/' && !e.target.closest('input,textarea,select')) { e.preventDefault(); q.focus(); q.select(); }
    });
  }

  // ---------- routing (hash) ----------
  go(hash) {
    if (location.hash === hash) this.route();
    else location.hash = hash;
  }

  route() {
    const h = decodeURIComponent(location.hash.slice(1));
    const [path, qs] = h.split('?');
    const params = new URLSearchParams(qs || '');
    const parts = path.split('/').filter(Boolean);
    this.room = params.get('room');
    if (parts[0] === 'b' || parts[0] === 'p') {
      const ent = this.byKey.get(parts[1]);
      if (ent) return this.open(ent, { fly: true });
    }
    if (parts[0] === 'route') {
      const from = this.byKey.get(parts[1]);
      const to = this.byKey.get(parts[2]);
      if (to) {
        this.from = from || (this.gate ? { type: 'poi', p: this.gate } : null);
        return this.open(to, { fly: false, directions: true });
      }
    }
    if (parts[0] === 'edit') return; // editor owns this
    this.closePanel(false);
  }

  // ---------- panel ----------
  bindPanel() {
    $('#panel-close').addEventListener('click', () => this.closePanel());
    addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !e.target.closest('input,textarea,select') && !this.walker.active) this.closePanel();
    });
  }

  entPoint(ent) {
    return ent.type === 'building' ? ent.b.anchor : ent.p.at;
  }

  open(ent, { fly = true, directions = false } = {}) {
    this.selected = ent;
    const b = ent.type === 'building' ? ent.b : null;
    this.B.uniforms.uSel.value = b ? b.bid : -1;
    const floor = b && this.room ? roomFloor(this.room, b.floorRule) : null;
    this.B.uniforms.uFloorSel.value.set(b && floor != null ? b.bid : -1, floor ?? -1);
    this.labels.select(b ? b.key : ent.p.key);
    if (this.onSelect) this.onSelect(ent);

    let r = null;
    if (directions) r = this.directions(ent);
    else this.routeLayer.clear();

    if (fly && b) {
      const top = buildingTop(b);
      const radius = buildingRadius(b);
      const target = top.clone().setY(b.yBase + Math.min(b.height * 0.5, floor != null ? (floor + 0.5) * FLOOR_H : b.height * 0.5));
      this.app.flyTo(target, { distance: Math.max(70, radius * 3.2 + b.height * 2), polar: 1.05 });
    } else if (fly) {
      const [e, n] = ent.p.at;
      this.app.flyTo(new THREE.Vector3(e, this.yAt(e, n), -n), { distance: 160, polar: 0.95 });
    }
    this.renderPanel(ent, r, floor);
  }

  directions(ent) {
    const fromEnt = this.from || (this.gate ? { type: 'poi', p: this.gate } : null);
    if (!fromEnt && !this.myPos) return null;
    const from = this.myPos || this.entPoint(fromEnt);
    let to = this.entPoint(ent);
    if (ent.type === 'building') {
      const b = ent.b;
      if (b.entrance) to = b.entrance;
      else {
        const s = this.graph.nearest(b.anchor, 200);
        to = closestOnPolygon(s >= 0 ? this.graph.nodes[s] : from, b.poly);
      }
    }
    const r = route(this.graph, from, to);
    this.routeLayer.show(r.points);
    r.fromName = this.myPos ? 'your location' : fromEnt.type === 'building' ? fromEnt.b.name : fromEnt.p.name;
    this.fitRoute(r.points);
    return r;
  }

  fitRoute(points) {
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    for (const [x, y] of points) { minx = Math.min(minx, x); maxx = Math.max(maxx, x); miny = Math.min(miny, y); maxy = Math.max(maxy, y); }
    const c = [(minx + maxx) / 2, (miny + maxy) / 2];
    const span = Math.max(maxx - minx, maxy - miny, 80);
    this.app.flyTo(new THREE.Vector3(c[0], this.yAt(c[0], c[1]), -c[1]), { distance: span * 1.5 + 60, polar: 0.75 });
  }

  renderPanel(ent, r, floor) {
    const body = $('#panel-body');
    const b = ent.type === 'building' ? ent.b : null;
    const p = ent.type === 'poi' ? ent.p : null;
    const kindLabel = b ? (b.onCampus ? (KINDS[b.kind] || KINDS.other).label : 'Off-campus building') : (p.kind || 'Place').replace(/_/g, ' ');
    const title = b ? (b.name || 'Unlabelled building') : p.name;
    const estimated = b && b.heightSrc === 'default';
    const parts = [];
    parts.push(`<div class="p-kicker">${esc(kindLabel)}${this.room && b ? ` · Room ${esc(this.room)}${floor != null ? `, floor ${floor}` : ''}` : ''}</div>`);
    parts.push(`<h2 class="p-title">${esc(title)}</h2>`);
    if (b && !b.name && b.onCampus) parts.push(`<p class="p-sub">This footprint comes from satellite data, but nobody has named it yet.${location.hostname.match(/^(localhost|127\.0\.0\.1)$/) ? ' Open <b>Edit</b> to label it.' : ''}</p>`);
    else if (b?.notes) parts.push(`<p class="p-sub">${esc(b.notes)}</p>`);
    else if (b && !b.onCampus) parts.push(`<p class="p-sub">Outside the campus wall${b.name ? ', near the Bidholi hostel belt' : ''}.</p>`);
    else parts.push('<div style="height:6px"></div>');
    if (b?.photo) parts.push(`<figure class="p-photo"><img src="${esc(b.photo.src)}" alt="${esc(title)}" loading="lazy"><figcaption>${esc(b.photo.credit || '')}</figcaption></figure>`);
    if (r) {
      parts.push(`<div class="p-route"><b>${r.minutes} min</b><span>${Math.round(r.length)} m walk from ${esc(r.fromName)}${r.approx ? '<br>straight-line estimate, path data incomplete here' : ''}</span></div>`);
    }
    if (b) {
      parts.push(`<div class="p-stats">
        <div class="p-stat"><b>${b.floors}${estimated ? '<small>*</small>' : ''}</b><span>floors</span></div>
        <div class="p-stat"><b>${Math.round(b.area || 0).toLocaleString('en-IN')}</b><span>m² footprint</span></div>
        <div class="p-stat"><b>${Math.round(b.height)} m</b><span>height</span></div>
      </div>`);
      if (b.schools?.length) parts.push(`<div class="p-section"><h4>Schools</h4><div class="tags">${b.schools.map(s => `<span class="tag">${esc(s)}</span>`).join('')}</div></div>`);
      if (b.facilities?.length) parts.push(`<div class="p-section"><h4>Inside</h4><div class="tags">${b.facilities.map(s => `<span class="tag">${esc(s)}</span>`).join('')}</div></div>`);
      const liveHTML = this.live ? liveSectionHTML(this.live.get(b), this.live) : '';
      parts.push(`<div class="p-section p-live" id="p-live"${liveHTML ? '' : ' hidden'}>${liveHTML}</div>`);
      parts.push('<div class="p-section p-staff" id="p-staff" hidden></div>');
    }
    parts.push(`<div class="p-actions">
      <button class="btn primary" data-act="dir"><svg viewBox="0 0 24 24"><path d="M12 2l8 18-8-4-8 4z" fill="currentColor"/></svg>${r ? 'Re-route' : 'Directions'}</button>
      <button class="btn" data-act="me">From my location</button>
      <button class="btn" data-act="walk">Walk here</button>
      <button class="btn" data-act="link">Copy link</button>
    </div>`);
    if (estimated) parts.push('<p class="p-note">* Floor count estimated; the source data has no height for this footprint.</p>');
    if (b?.src) parts.push(`<p class="p-note">Footprint: ${esc(b.src)}${b.verified ? ' · verified on the ground' : ''}</p>`);
    body.innerHTML = parts.join('');
    body.querySelector('[data-act="dir"]').addEventListener('click', () => {
      this.myPos = null;
      const key = b ? b.key : p.key;
      this.go(`#/route/main-gate/${key}${this.room ? `?room=${encodeURIComponent(this.room)}` : ''}`);
    });
    body.querySelector('[data-act="me"]').addEventListener('click', () => this.locateMe(ent));
    body.querySelector('[data-act="walk"]').addEventListener('click', () => {
      const pt = r ? r.points[0] : (b ? closestOnPolygon([b.anchor[0], b.anchor[1] - 60], b.poly) : p.at);
      const target = b ? b.anchor : p.at;
      const start = r ? pt : [pt[0], pt[1] - 6];
      this.setMode('walk', { start, toward: target });
    });
    body.querySelector('[data-act="link"]').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(location.href); this.toast('Link copied. Send it to a fresher.'); }
      catch { this.toast(location.href); }
    });
    $('#panel').hidden = false;
    document.body.classList.add('panel-open');
    this.staff?.refreshPanel();
  }

  /** re-draw just the live section of an open building panel when new data arrives */
  refreshLive() {
    const el = document.getElementById('p-live');
    const b = this.selected?.type === 'building' ? this.selected.b : null;
    if (!el || !b || $('#panel').hidden) return;
    const html = liveSectionHTML(this.live.get(b), this.live);
    el.innerHTML = html;
    el.hidden = !html;
  }

  locateMe(ent) {
    if (!navigator.geolocation) return this.toast('Location is not available in this browser');
    this.toast('Finding you…');
    navigator.geolocation.getCurrentPosition((pos) => {
      const { latitude, longitude } = pos.coords;
      const o = this.geo.meta.origin;
      const e = (longitude - o.lon) * 111320 * Math.cos(o.lat * Math.PI / 180), n = (latitude - o.lat) * 110574;
      if (Math.hypot(e, n) > 3000) return this.toast(`You're ${(Math.hypot(e, n) / 1000).toFixed(1)} km away, so routing from the main gate instead`);
      this.myPos = [e, n];
      this.open(ent, { fly: false, directions: true });
    }, () => this.toast('Location permission denied'), { enableHighAccuracy: true, timeout: 10000 });
  }

  closePanel(updateHash = true) {
    $('#panel').hidden = true;
    document.body.classList.remove('panel-open');
    this.selected = null;
    this.B.uniforms.uSel.value = -1;
    this.B.uniforms.uFloorSel.value.set(-1, -1);
    this.labels.select(null);
    this.routeLayer.clear();
    if (updateHash && location.hash && !location.hash.startsWith('#/edit')) history.replaceState(null, '', location.pathname + location.search);
  }

  toast(msg, ms = 2600) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(this._tt);
    this._tt = setTimeout(() => { t.hidden = true; }, ms);
  }

  // ---------- picking ----------
  bindPicking() {
    const dom = this.app.renderer.domElement;
    const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
    let down = null, hoverPending = null;
    this.pickAt = (x, y) => {
      ndc.set((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1);
      ray.setFromCamera(ndc, this.app.camera);
      // read this.B at call time: the editor rebuilds the meshes after every edit
      const hit = ray.intersectObjects([this.B.campus, this.B.context].filter(Boolean), false)[0];
      return hit ? this.B.pick(hit) : null;
    };
    this.groundAt = (x, y, meshes) => {
      ndc.set((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1);
      ray.setFromCamera(ndc, this.app.camera);
      const hit = ray.intersectObjects(meshes, false)[0];
      return hit ? [hit.point.x, -hit.point.z] : null;
    };
    dom.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
    dom.addEventListener('pointerup', (e) => {
      if (!down || this.walker.active || this.editing) return;
      if (Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
      const b = this.pickAt(e.clientX, e.clientY);
      if (b) { this.room = null; this.go(`#/b/${b.key}`); }
      else if (this.selected) this.closePanel();
    });
    dom.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || this.walker.active) return;
      hoverPending = [e.clientX, e.clientY];
    });
    this.app.onFrame(() => {
      if (!hoverPending) return;
      const b = this.pickAt(...hoverPending);
      hoverPending = null;
      this.B.uniforms.uHover.value = b ? b.bid : -1;
      dom.style.cursor = b ? 'pointer' : '';
    });
  }

  // ---------- time ----------
  bindTime() {
    const slider = $('#time-slider'), label = $('#time-label'), live = $('#time-live');
    const showLive = () => { slider.value = istMinutesNow(); label.textContent = `Live ${fmtTime(istMinutesNow())}`; };
    showLive();
    setInterval(() => { if (live.hidden) showLive(); }, 30000);
    const initial = new URLSearchParams(location.search).get('t');
    if (initial && /^\d{1,2}:\d{2}$/.test(initial)) {
      const [h, m] = initial.split(':').map(Number);
      slider.value = h * 60 + m;
      slider.dispatchEvent(new Event('input'));
    }
    slider.addEventListener('input', () => {
      const v = Number(slider.value);
      this.app.setTime(v);
      label.textContent = `${fmtTime(v)} IST`;
      live.hidden = false;
    });
    if (initial) { this.app.setTime(Number(slider.value)); label.textContent = `${fmtTime(Number(slider.value))} IST`; live.hidden = false; }
    live.addEventListener('click', () => { this.app.setTime(null); live.hidden = true; showLive(); });
  }

  // ---------- modes ----------
  bindModes() {
    const local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
    if (local) document.querySelector('.edit-btn').hidden = false;
    document.querySelectorAll('.mode[data-mode]').forEach(btn => btn.addEventListener('click', () => this.setMode(btn.dataset.mode)));
    addEventListener('keydown', (e) => {
      if (e.target.closest('input,textarea,select') || e.ctrlKey || e.metaKey) return;
      if (this.walker.active && e.code !== 'Escape') return;
      const m = { KeyO: 'orbit', KeyT: 'top', KeyE: local ? 'edit' : null }[e.code];
      if (m) this.setMode(m);
    });
    addEventListener('keydown', (e) => {
      if (e.code === 'Escape' && this.walker.active && document.pointerLockElement == null) this.setMode('orbit');
    });
  }

  setMode(mode, opts = {}) {
    const prev = this.mode;
    if (mode === prev && mode !== 'walk' && mode !== 'top') return;
    if (prev === 'walk') this.walker.exit();
    if (prev === 'edit' && mode !== 'edit') this.onEdit?.(false);
    this.mode = mode;
    document.querySelectorAll('.mode[data-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
    const c = this.app.controls;
    if (mode === 'top') {
      this.app.flyTo(c.target.clone(), { distance: 900, polar: 0.02, azimuth: 0 });
    } else if (mode === 'orbit' && prev === 'top') {
      this.app.flyTo(c.target.clone(), { distance: 700, polar: 1.0 });
    } else if (mode === 'walk') {
      const cam = this.app.camera;
      const start = opts.start || [c.target.x, -c.target.z];
      let heading;
      if (opts.toward) heading = Math.atan2(-(opts.toward[0] - start[0]), opts.toward[1] - start[1]);
      else { const d = c.target.clone().sub(cam.position); heading = Math.atan2(-d.x, -d.z); }
      this.closeResultsOnly();
      this.walker.enter(start[0], start[1], heading);
    } else if (mode === 'edit') {
      this.onEdit?.(true);
    }
  }

  closeResultsOnly() { $('#results').hidden = true; }
}

export { toV3 };
