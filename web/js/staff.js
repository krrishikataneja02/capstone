// Staff mode: sign in to the campus backend (backend/, through serve.mjs's this-PC-only /backend proxy) and the twin
// turns into the operations view:
//   - every linked building is coloured by energy use per m2 (one-hue blue ramp, light = low, dark = high),
//     unlinked ones fade to grey; a building with an open energy alert pulses red;
//   - a building's panel gains a staff section: current use, a 24 h chart with the 24 h forecast, and its alerts
//     with Acknowledge / Resolve / Dismiss (admin and facility manager; the backend enforces the roles).
// All data is simulated until real meters exist, and the UI says so.

const API = '/backend';
const TOKEN_KEY = 'twin.staff.token';   // sessionStorage: gone when the tab closes; the token itself lasts 60 min
const POLL_MS = 30_000;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ROLE_LABEL = { admin: 'Admin', facility_manager: 'Facility manager', faculty: 'Faculty', student: 'Student' };

export class Staff {
  constructor({ ui, getB }) {
    this.ui = ui;
    this.getB = getB;          // the current buildings object (the editor rebuilds it)
    this.token = sessionStorage.getItem(TOKEN_KEY);
    this.user = null;
    this.state = new Map();    // twin_ref -> building snapshot from /twin/state
    this.timer = null;
    this.bindChip();
    this.bindDialog();
    if (this.token) this.start().catch(() => this.signOut(true));
  }

  get on() { return !!this.user; }
  get canManage() { return this.user && ['admin', 'facility_manager'].includes(this.user.role); }
  /** the energy view (heat colours, energy panel) is for administrators and facility managers only */
  get energy() { return this.canManage; }

  // ---------- network ----------
  async api(path, { method = 'GET', body, form } = {}) {
    const headers = {};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    let payload;
    if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
    else if (body) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const r = await fetch(API + path, { method, headers, body: payload, cache: 'no-store' });
    if (r.status === 401 && this.user) { this.signOut(true); throw new Error('Your session ended. Sign in again.'); }
    const text = await r.text();
    const data = text ? (() => { try { return JSON.parse(text); } catch { return { detail: text }; } })() : null;
    if (!r.ok) {
      const d = data?.detail;
      throw Object.assign(new Error(typeof d === 'string' ? d : `Request failed (${r.status})`), { status: r.status });
    }
    return data;
  }

  // ---------- sign in / out ----------
  async signIn(email, password) {
    const t = await this.api('/auth/login', { method: 'POST', form: { username: email, password } });
    this.token = t.access_token;
    sessionStorage.setItem(TOKEN_KEY, this.token);
    await this.start();
  }

  async start() {
    this.user = await this.api('/auth/me');
    this.renderChip();
    clearInterval(this.timer);
    if (!this.energy) {   // faculty and students: no energy view, just a way to their dashboard
      this.ui.toast?.(`Signed in as ${this.user.name}. Your timetable and attendance are on the dashboard.`);
      return;
    }
    await this.refresh();
    this.timer = setInterval(() => this.refresh().catch(() => {}), POLL_MS);
    this.ui.toast?.(`Signed in as ${this.user.name}. Buildings are coloured by energy use.`);
    this.refreshPanel();
  }

  signOut(expired = false) {
    clearInterval(this.timer);
    this.token = null;
    this.user = null;
    this.state.clear();
    sessionStorage.removeItem(TOKEN_KEY);
    this.getB()?.setHeat?.(null);
    this.renderChip();
    this.refreshPanel();
    if (expired) this.ui.toast?.('Staff session ended. Sign in again to see energy data.');
  }

  // ---------- campus snapshot -> heat ----------
  async refresh() {
    if (!this.on || !this.energy) return;
    const snap = await this.api('/twin/state');
    this.state = new Map(snap.buildings.filter((b) => b.twin_ref).map((b) => [b.twin_ref, b]));
    this.applyHeat();
    this.renderChip();
    this.refreshPanel(false);
  }

  /** energy per 1,000 m2 of floor, scaled to the busiest building right now */
  intensity(b) {
    if (b.latest_energy_kwh == null) return null;
    return b.latest_energy_kwh / Math.max(0.05, (b.floor_area_m2 || 1500) / 1000);
  }

  applyHeat() {
    const B = this.getB();
    if (!B?.setHeat) return;
    if (!this.on) { B.setHeat(null); return; }
    const vals = [...this.state.values()].map((b) => this.intensity(b)).filter((v) => v != null);
    const max = Math.max(1e-6, ...vals);
    const map = new Map();
    for (const [ref, b] of this.state) {
      const v = this.intensity(b);
      map.set(ref, { heat: v == null ? 0 : v / max, alert: b.open_anomaly_count > 0 });
    }
    B.setHeat(map);
  }

  /** called after the editor rebuilds the buildings */
  reapply() { if (this.on) this.applyHeat(); }

  // ---------- HUD chip + legend ----------
  bindChip() {
    this.chip = document.getElementById('staff-chip');
    this.chip.addEventListener('click', (e) => {
      if (e.target.closest('[data-act="signout"]')) return this.signOut();
      if (!this.on) this.openDialog();
    });
    this.renderChip();
  }

  renderChip() {
    if (!this.chip) return;
    if (!this.on) {
      this.chip.classList.remove('on');
      this.chip.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 11V8a4 4 0 018 0v3" fill="none" stroke="currentColor" stroke-width="1.8"/></svg><span>Staff sign-in</span>';
      this.chip.setAttribute('aria-label', 'Staff sign-in');
      return;
    }
    this.chip.classList.add('on');
    if (!this.energy) {
      this.chip.setAttribute('aria-label', 'Signed in');
      this.chip.innerHTML = `<div class="sc-top"><b>${esc(this.user.name)}</b><span>${esc(ROLE_LABEL[this.user.role] || this.user.role)}</span>
          <a class="ghost" href="dashboard.html" style="text-decoration:none">Dashboard</a><button class="ghost" data-act="signout">Sign out</button></div>
        <div class="sc-note">Your timetable, attendance and occupancy forecasts are on the dashboard.</div>`;
      return;
    }
    const alerts = [...this.state.values()].filter((b) => b.open_anomaly_count > 0).length;
    this.chip.setAttribute('aria-label', 'Staff view');
    this.chip.innerHTML = `<div class="sc-top"><b>${esc(this.user.name)}</b><span>${esc(ROLE_LABEL[this.user.role] || this.user.role)}</span>
        <a class="ghost" href="dashboard.html" style="text-decoration:none">Dashboard</a><button class="ghost" data-act="signout">Sign out</button></div>
      <div class="sc-legend" aria-label="Energy use per square metre, low to high">
        <span>Energy / m²</span><i class="sc-ramp" aria-hidden="true"></i><span class="sc-ends"><small>low</small><small>high</small></span>
      </div>
      <div class="sc-alerts">${alerts
        ? `<span class="sc-alert-dot" aria-hidden="true"></span>${alerts} building${alerts > 1 ? 's' : ''} with an open energy alert (pulsing red)`
        : '<span class="sc-ok" aria-hidden="true">✓</span>No open energy alerts'}</div>
      <div class="sc-note">Simulated sensor data · grey = no data</div>`;
  }

  // ---------- sign-in dialog ----------
  bindDialog() {
    this.dlg = document.getElementById('staff-dialog');
    const form = this.dlg.querySelector('form');
    const err = this.dlg.querySelector('.sd-error');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (e.submitter?.value === 'cancel') return this.dlg.close();
      err.hidden = true;
      const btn = form.querySelector('[type=submit][value=go]');
      btn.disabled = true;
      try {
        await this.signIn(form.email.value.trim(), form.password.value);
        form.password.value = '';
        this.dlg.close();
      } catch (ex) {
        err.textContent = ex.status === 429 ? 'Too many tries. Wait a minute and try again.'
          : ex.status === 401 ? 'That email and password don’t match.'
          : ex.message.includes('offline') ? 'The campus backend isn’t running. Start backend/start-backend.cmd.'
          : ex.message;
        err.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });
  }

  openDialog() {
    this.dlg.querySelector('.sd-error').hidden = true;
    this.dlg.showModal();
    this.dlg.querySelector('[name=email]').focus();
  }

  // ---------- building panel ----------
  /** the panel's staff section for a building, or '' when there's nothing to show */
  panelShell(b) {
    if (!this.on || !this.energy || !b) return '';
    const s = this.state.get(b.id) || (b.editKey && this.state.get(b.editKey));
    if (!s) return '<p class="p-note">No backend data for this building yet. Name it in the blueprint and export it.</p>';
    const inten = this.intensity(s);
    return `<h4>Energy <span class="st-sim">simulated</span></h4>
      <div class="st-now"><b>${s.latest_energy_kwh == null ? '–' : s.latest_energy_kwh.toFixed(1)}</b><span>kWh in the last reading</span>
        ${inten == null ? '' : `<span class="st-int">${inten.toFixed(1)} kWh per 1,000 m²</span>`}</div>
      <div class="st-chart" data-bid="${s.building_id}"><p class="p-note">Loading the last 24 hours…</p></div>
      ${this.canManage ? `<div class="st-alerts" data-bid="${s.building_id}"></div>` : ''}`;
  }

  /** fill the panel's staff section for the selected building (chart and alerts load async) */
  async refreshPanel(full = true) {
    const el = document.getElementById('p-staff');
    const b = this.ui.selected?.type === 'building' ? this.ui.selected.b : null;
    if (!el) return;
    const html = this.panelShell(b);
    el.hidden = !html;
    if (!html) { el.innerHTML = ''; return; }
    if (!full && el.dataset.ref === (b.id || '')) {   // a poll: only update the headline number
      const s = this.state.get(b.id) || this.state.get(b.editKey);
      const now = el.querySelector('.st-now b');
      if (s && now) now.textContent = s.latest_energy_kwh == null ? '–' : s.latest_energy_kwh.toFixed(1);
      return;
    }
    el.dataset.ref = b.id || '';
    el.innerHTML = html;
    const chart = el.querySelector('.st-chart');
    if (!chart) return;
    const bid = chart.dataset.bid;
    try {
      const [hist, fc] = await Promise.all([
        this.api(`/telemetry/energy?building_id=${bid}&page_size=500`),
        this.api(`/predictions/energy/${bid}?n_future=24`, { method: 'POST' }).catch(() => []),
      ]);
      if (el.dataset.ref !== (b.id || '')) return;   // the user moved on
      renderEnergyChart(chart, hist.items, fc);
    } catch (ex) {
      chart.innerHTML = `<p class="p-note">Couldn’t load energy history: ${esc(ex.message)}</p>`;
    }
    const al = el.querySelector('.st-alerts');
    if (al) this.loadAlerts(al, b);
  }

  async loadAlerts(el, b) {
    const bid = el.dataset.bid;
    try {
      const res = await this.api(`/anomalies?entity_type=building&entity_id=${bid}&page_size=10`);
      const open = res.items.filter((a) => a.status === 'detected' || a.status === 'acknowledged');
      const recent = res.items.filter((a) => !open.includes(a)).slice(0, 2);
      el.innerHTML = `<h4>Energy alerts</h4>${open.length || recent.length ? '' : '<p class="p-note">No alerts for this building.</p>'}
        ${[...open, ...recent].map((a) => alertRow(a)).join('')}`;
      el.querySelectorAll('[data-anom]').forEach((btn) => btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await this.api(`/anomalies/${btn.dataset.anom}`, { method: 'PATCH', body: { status: btn.dataset.to } });
          this.ui.toast?.(`Alert ${btn.dataset.to}.`);
          await this.refresh();
          this.loadAlerts(el, b);
        } catch (ex) {
          this.ui.toast?.(ex.message);
          btn.disabled = false;
        }
      }));
    } catch (ex) {
      el.innerHTML = ex.status === 403 ? '' : `<p class="p-note">Couldn’t load alerts: ${esc(ex.message)}</p>`;
    }
  }
}

function fmtTime(iso) {
  const d = new Date(iso.endsWith('Z') ? iso : iso + 'Z');
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' });
}

function alertRow(a) {
  const open = a.status === 'detected' || a.status === 'acknowledged';
  const label = { detected: 'New alert', acknowledged: 'Acknowledged', resolved: 'Resolved', dismissed: 'Dismissed' }[a.status] || a.status;
  const acts = a.status === 'detected'
    ? `<button class="btn sm" data-anom="${a.id}" data-to="acknowledged">Acknowledge</button><button class="btn sm ghosted" data-anom="${a.id}" data-to="dismissed">Dismiss</button>`
    : a.status === 'acknowledged'
      ? `<button class="btn sm" data-anom="${a.id}" data-to="resolved">Resolve</button><button class="btn sm ghosted" data-anom="${a.id}" data-to="dismissed">Dismiss</button>` : '';
  return `<div class="st-alert ${open ? 'open' : ''}">
    <div class="st-alert-head"><span class="st-badge ${open ? 'crit' : ''}">${open ? '<span aria-hidden="true">!</span>' : ''}${esc(label)}</span>
      <small>${esc(fmtTime(a.detected_at))}</small></div>
    <p>${a.observed_value.toFixed(1)} kWh against about ${(a.expected_value ?? 0).toFixed(1)} kWh usual for this hour</p>
    ${acts ? `<div class="st-alert-acts">${acts}</div>` : ''}</div>`;
}

/**
 * One series (this building's energy, kWh per reading): the last 24 h as a solid line, the 24 h forecast dashed in
 * the same colour, a "now" rule between them, and a crosshair tooltip. Single series -> no legend; the title names it.
 */
export function renderEnergyChart(el, items, forecast, { valueKey = 'kwh', unit = 'kWh', title } = {}) {
  const now = Date.now();
  const parse = (s) => Date.parse(s.endsWith('Z') ? s : s + 'Z');
  // readings arrive hourly (seed) and every minute (live simulator): average them into hourly points
  const byHour = new Map();
  for (const r of items) {
    const t = parse(r.ts);
    if (now - t > 24 * 3600e3) continue;
    const h = Math.floor(t / 3600e3) * 3600e3;
    const e = byHour.get(h) || { sum: 0, n: 0 };
    e.sum += r[valueKey]; e.n += 1;
    byHour.set(h, e);
  }
  const past = [...byHour].sort((a, b) => a[0] - b[0]).map(([t, e]) => ({ t, v: e.sum / e.n }));
  const fut = (forecast || []).map((p) => ({ t: parse(p.target_ts), v: p.value })).filter((p) => p.t > now - 3600e3);
  if (!past.length && !fut.length) { el.innerHTML = '<p class="p-note">No readings in the last 24 hours.</p>'; return; }
  const all = [...past, ...fut];
  const W = 300, H = 132, L = 34, R = 8, T = 10, Bm = 22;
  const t0 = Math.min(...all.map((p) => p.t)), t1 = Math.max(...all.map((p) => p.t));
  const vmax = Math.max(1, ...all.map((p) => p.v)) * 1.12;
  const x = (t) => L + (t - t0) / Math.max(1, t1 - t0) * (W - L - R);
  const y = (v) => T + (1 - v / vmax) * (H - T - Bm);
  const path = (pts) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const futPts = past.length && fut.length ? [past[past.length - 1], ...fut] : fut;
  const ticks = [0, vmax / 2, vmax].map((v) => Math.round(v));
  const hourTick = (t) => new Date(t).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: true });
  el.innerHTML = `<div class="st-chart-title">${title || `${unit} per hour · last 24 h and next 24 h (dashed, forecast)`}</div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${unit}, last 24 hours and forecast for the next 24 hours">
      ${ticks.map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="st-grid"/><text x="${L - 6}" y="${y(v) + 3}" class="st-ax" text-anchor="end">${v}</text>`).join('')}
      <line x1="${x(now)}" x2="${x(now)}" y1="${T}" y2="${H - Bm}" class="st-now-rule"/>
      <text x="${x(now) + 3}" y="${T + 8}" class="st-ax">now</text>
      <text x="${L}" y="${H - 6}" class="st-ax">${hourTick(t0)}</text>
      <text x="${W - R}" y="${H - 6}" class="st-ax" text-anchor="end">${hourTick(t1)}</text>
      ${past.length > 1 ? `<path d="${path(past)}" class="st-line"/>` : ''}
      ${futPts.length > 1 ? `<path d="${path(futPts)}" class="st-line fc"/>` : ''}
      <g class="st-hover" hidden><line class="st-cross" y1="${T}" y2="${H - Bm}"/><circle r="4" class="st-dot"/></g>
      <rect x="${L}" y="${T}" width="${W - L - R}" height="${H - T - Bm}" fill="transparent" class="st-hit"/>
    </svg>
    <div class="st-tip" hidden></div>
    <details class="st-table"><summary>Show as a table</summary><table><thead><tr><th>Hour</th><th>${unit}</th><th></th></tr></thead><tbody>
      ${all.map((p) => `<tr><td>${new Date(p.t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', day: 'numeric', month: 'short' })}</td><td>${p.v.toFixed(1)}</td><td>${p.t > now ? 'forecast' : ''}</td></tr>`).join('')}
    </tbody></table></details>`;
  const svg = el.querySelector('svg'), hover = svg.querySelector('.st-hover'), tip = el.querySelector('.st-tip');
  const cross = hover.querySelector('line'), dot = hover.querySelector('circle');
  svg.querySelector('.st-hit').addEventListener('pointermove', (e) => {
    const r = svg.getBoundingClientRect();
    const tx = t0 + ((e.clientX - r.left) / r.width * W - L) / (W - L - R) * (t1 - t0);
    const p = all.reduce((a, b) => (Math.abs(b.t - tx) < Math.abs(a.t - tx) ? b : a));
    hover.hidden = false;
    cross.setAttribute('x1', x(p.t)); cross.setAttribute('x2', x(p.t));
    dot.setAttribute('cx', x(p.t)); dot.setAttribute('cy', y(p.v));
    tip.hidden = false;
    tip.innerHTML = `<b>${p.v.toFixed(1)} ${unit}</b> ${p.t > now ? 'forecast · ' : ''}${new Date(p.t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', day: 'numeric', month: 'short' })}`;
    tip.style.left = `${Math.min(r.width - 150, Math.max(0, x(p.t) / W * r.width - 60))}px`;
  });
  svg.querySelector('.st-hit').addEventListener('pointerleave', () => { hover.hidden = true; tip.hidden = true; });
}
