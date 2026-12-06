// Dashboard screens. Each view: { sub(user) -> subtitle, render(el, user) -> optional cleanup fn }.
// Data comes from the backend (simulated campus data); ids are turned into names via lookups().
import { api, all, esc, lookups, onLive, toast, ROLE_LABEL } from './app.js';
import { renderEnergyChart } from '../staff.js';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const HOURS = [8, 9, 10, 11, 12, 13, 14, 15, 16];
const fmt1 = (v) => (v == null ? '–' : Number(v).toFixed(1));
const parse = (s) => new Date(s.endsWith('Z') ? s : s + 'Z');
const when = (s) => parse(s).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const twinLink = (b) => (b?.twin_ref ? `<a class="d-link" href="./#/b/${slug(b.name)}">3D ↗</a>` : '');

/** status badge: icon + label, never colour alone */
function badge(kind, label) {
  const icon = { crit: '!', warn: '•', good: '✓' }[kind] || '–';
  return `<span class="d-badge ${kind || ''}"><i aria-hidden="true">${icon}</i>${esc(label)}</span>`;
}
const ANOM = { detected: ['crit', 'New'], acknowledged: ['warn', 'Acknowledged'], resolved: ['good', 'Resolved'], dismissed: ['', 'Dismissed'] };

function table(cols, rows, empty = 'Nothing here yet.') {
  if (!rows.length) return `<p class="d-empty">${esc(empty)}</p>`;
  return `<div class="d-table-wrap"><table class="d-table"><thead><tr>${cols.map((c) => `<th class="${c.num ? 'num' : ''}">${esc(c.label)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td class="${c.num ? 'num' : ''}">${c.html ? c.html(r) : esc(c.get(r))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
const card = (title, body, note = '') => `<section class="d-card"><h2>${title}${note ? ` <small>${note}</small>` : ''}</h2>${body}</section>`;
const tiles = (xs) => `<div class="d-tiles">${xs.map(([v, l]) => `<div class="d-tile"><b>${v}</b><span>${esc(l)}</span></div>`).join('')}</div>`;
const opts = (xs, get = (x) => [x.id, x.name], sel) => xs.map((x) => { const [v, l] = get(x); return `<option value="${esc(v)}"${String(v) === String(sel) ? ' selected' : ''}>${esc(l)}</option>`; }).join('');
const roomLabel = (L, id) => { const r = L.room.get(id); if (!r) return `#${id}`; const b = L.building.get(r.building_id); return `${r.name}${b ? ` (${b.name})` : ''}`; };
const courseLabel = (L, id) => { const c = L.course.get(id); return c ? `${c.code} ${c.name}` : `#${id}`; };

// =============================================================== live overview (FR-08, FR-16)
const overview = {
  sub: () => 'Every linked block right now: energy, alerts and room use. Updates live as the simulator ticks. Simulated data.',
  async render(el) {
    const draw = async () => {
      const st = await api('/twin/state');
      const bs = st.buildings;
      const kwh = bs.reduce((s, b) => s + (b.latest_energy_kwh || 0), 0);
      const alerts = bs.filter((b) => b.open_anomaly_count > 0);
      const spaces = bs.flatMap((b) => b.spaces).filter((s) => s.utilization != null);
      const util = spaces.length ? spaces.reduce((s, x) => s + x.utilization, 0) / spaces.length : null;
      const max = Math.max(1e-6, ...bs.map((b) => (b.latest_energy_kwh || 0) / Math.max(0.05, (b.floor_area_m2 || 1500) / 1000)));
      const sorted = [...bs].sort((a, b) => (b.open_anomaly_count - a.open_anomaly_count) || ((b.latest_energy_kwh || 0) - (a.latest_energy_kwh || 0)));
      el.innerHTML = tiles([
        [fmt1(kwh), 'kWh across campus, last reading'],
        [bs.length, 'blocks in the twin'],
        [alerts.length, alerts.length === 1 ? 'block with an open energy alert' : 'blocks with open energy alerts'],
        [util == null ? '–' : `${Math.round(util)}%`, 'average room use right now'],
      ]) + card('Blocks', `<div class="d-grid">${sorted.map((b) => {
        const inten = (b.latest_energy_kwh || 0) / Math.max(0.05, (b.floor_area_m2 || 1500) / 1000);
        const busy = b.spaces.filter((s) => (s.latest_occupancy || 0) > 0).length;
        return `<article class="d-bcard ${b.open_anomaly_count ? 'alert' : ''}">
          <header><b>${esc(b.name)}</b><small>${esc(b.building_type)} ${twinLink(b)}</small></header>
          <div class="d-kwh">${fmt1(b.latest_energy_kwh)}<small>kWh</small></div>
          <div class="d-bar" title="Energy per 1,000 m², relative to the busiest block"><i style="width:${Math.round(inten / max * 100)}%"></i></div>
          <small class="d-faint">${fmt1(inten)} kWh per 1,000 m² · ${busy}/${b.spaces.length} rooms in use</small>
          ${b.open_anomaly_count ? badge('crit', `${b.open_anomaly_count} open alert${b.open_anomaly_count > 1 ? 's' : ''}`) : ''}
        </article>`;
      }).join('')}</div>`, `updated ${when(st.timestamp)}`);
    };
    await draw();
    let pending = null;
    const off = onLive((m) => { if (m.type === 'tick' && !pending) pending = setTimeout(() => { pending = null; draw().catch(() => {}); }, 800); });
    const timer = setInterval(() => draw().catch(() => {}), 60_000);
    return () => { off(); clearInterval(timer); clearTimeout(pending); };
  },
};

// =============================================================== energy alerts (FR-11, FR-12)
const alerts = {
  sub: () => 'Raised when Isolation Forest and the z-score test both flag a reading. Move each one through its lifecycle.',
  async render(el) {
    const L = await lookups();
    let status = 'open', page = 1;
    const draw = async () => {
      const q = status === 'open' ? '' : `&status=${status}`;
      let res = await api(`/anomalies?page=${page}&page_size=25${q}`);
      let items = res.items;
      if (status === 'open') items = items.filter((a) => a.status === 'detected' || a.status === 'acknowledged');
      el.innerHTML = card('Alerts', `<div class="d-row" style="margin-bottom:12px"><label class="d-form">Show
          <select id="a-status">${opts(['open', 'detected', 'acknowledged', 'resolved', 'dismissed'], (s) => [s, s === 'open' ? 'Open (new + acknowledged)' : ANOM[s][1]], status)}</select></label></div>
        ${table([
          { label: 'Status', html: (a) => badge(...ANOM[a.status]) },
          { label: 'Building', html: (a) => esc(L.building.get(a.entity_id)?.name || `#${a.entity_id}`) },
          { label: 'Reading', num: true, get: (a) => `${fmt1(a.observed_value)} kWh` },
          { label: 'Usual for the hour', num: true, get: (a) => `${fmt1(a.expected_value)} kWh` },
          { label: 'Detected', get: (a) => when(a.detected_at) },
          { label: '', html: (a) => a.status === 'detected'
            ? `<button class="btn sm" data-a="${a.id}" data-to="acknowledged">Acknowledge</button> <button class="btn sm" data-a="${a.id}" data-to="dismissed">Dismiss</button>`
            : a.status === 'acknowledged' ? `<button class="btn sm" data-a="${a.id}" data-to="resolved">Resolve</button> <button class="btn sm" data-a="${a.id}" data-to="dismissed">Dismiss</button>` : '' },
        ], items, 'No alerts with this status.')}
        <div class="d-pager">${page > 1 ? '<button class="btn sm" data-p="-1">Newer</button>' : ''}<span>page ${page} of ${Math.max(1, Math.ceil(res.total / 25))}</span>${page * 25 < res.total ? '<button class="btn sm" data-p="1">Older</button>' : ''}</div>`);
      el.querySelector('#a-status').onchange = (e) => { status = e.target.value; page = 1; draw(); };
      el.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => { page += Number(b.dataset.p); draw(); }; });
      el.querySelectorAll('[data-a]').forEach((b) => { b.onclick = async () => {
        b.disabled = true;
        try { await api(`/anomalies/${b.dataset.a}`, { method: 'PATCH', body: { status: b.dataset.to } }); toast(`Alert ${b.dataset.to}.`); draw(); }
        catch (ex) { toast(ex.message); b.disabled = false; }
      }; });
    };
    await draw();
    return onLive((m) => { if (m.type === 'tick' && m.data.anomalies_detected) draw().catch(() => {}); });
  },
};

// =============================================================== forecasts (FR-09, FR-10)
const forecasts = {
  sub: (u) => (u.role === 'student' ? 'Predicted library and hostel occupancy for the next 24 hours.'
    : u.role === 'faculty' ? '24-hour Random Forest forecasts of room occupancy, with the model’s hold-out error (MAE).'
    : '24-hour Random Forest forecasts of building energy and room occupancy, with the model’s hold-out error (MAE).'),
  async render(el, user) {
    const L = await lookups();
    const student = user.role === 'student';
    const pubRooms = L.rooms.filter((r) => r.kind === 'library' || r.kind === 'hostel');
    const staff = user.role === 'admin' || user.role === 'facility_manager';   // energy is for them only
    const modes = staff ? [['energy', 'Building energy'], ['occupancy', 'Room occupancy']] : [['occupancy', 'Room occupancy']];
    let mode = modes[0][0];
    const pick = () => (mode === 'energy' ? L.buildings.map((b) => [b.id, b.name]) : (student ? pubRooms : L.rooms).map((r) => [r.id, roomLabel(L, r.id)]));
    el.innerHTML = card('Forecast', `<form class="d-form" id="f-form">
        <label>What<select name="mode">${opts(modes, (m) => m)}</select></label>
        <label class="grow">For<select name="id"></select></label>
        <button class="btn primary" type="submit">Forecast the next 24 h</button></form>
      <div id="f-out" style="margin-top:16px"></div>`);
    const form = el.querySelector('#f-form'), out = el.querySelector('#f-out');
    const fill = () => {
      const xs = pick();
      form.id.innerHTML = xs.length ? opts(xs, (x) => x) : '';
      form.querySelector('button').disabled = !xs.length;
      if (!xs.length) out.innerHTML = '<p class="d-empty">No library or hostel is in the twin yet. Name the Library footprint in the blueprint and export it to the backend.</p>';
      else out.innerHTML = '';
    };
    form.mode.onchange = () => { mode = form.mode.value; fill(); };
    fill();
    form.onsubmit = async (e) => {
      e.preventDefault();
      const id = form.id.value, btn = form.querySelector('button');
      btn.disabled = true;
      out.innerHTML = '<p class="d-faint">Training on the history and forecasting…</p>';
      try {
        const [hist, fc] = await Promise.all([
          api(mode === 'energy' ? `/telemetry/energy?building_id=${id}&page_size=500` : `/telemetry/occupancy?classroom_id=${id}&page_size=500`),
          api(`/predictions/${mode}/${id}?n_future=24`, { method: 'POST' }),
        ]);
        const unit = mode === 'energy' ? 'kWh' : 'people';
        out.innerHTML = `<div class="st-chart"></div><p class="d-faint" style="margin-top:8px">Model: ${esc(fc[0]?.model_name || '–')} · hold-out MAE ${fmt1(fc[0]?.mae)} ${unit} (lower is better) · simulated data</p>`;
        renderEnergyChart(out.querySelector('.st-chart'), hist.items, fc, mode === 'energy' ? {} : { valueKey: 'count', unit, title: 'People per hour · last 24 h and next 24 h (dashed, forecast)' });
      } catch (ex) {
        out.innerHTML = `<p class="d-error">${esc(ex.message)}</p>`;
      } finally { btn.disabled = false; }
    };
  },
};

// =============================================================== room optimisation (FR-14)
const optimize = {
  sub: () => 'Hungarian-algorithm reallocation of timetabled classes to the room that wastes the fewest seats. Never double-books, labs stay in labs.',
  async render(el, user) {
    const L = await lookups();
    el.innerHTML = card('Classroom allocation', `<p class="d-muted" style="margin-bottom:12px">Analyse the current timetable. Nothing changes until an administrator applies the result.</p>
      <button class="btn primary" id="o-run">Analyse allocation</button><div id="o-out" style="margin-top:16px"></div>`);
    const out = el.querySelector('#o-out');
    const run = async (apply = false) => {
      out.innerHTML = '<p class="d-faint">Solving…</p>';
      const r = await api(`/optimization/classrooms${apply ? '?apply=true' : ''}`, { method: 'POST' });
      out.innerHTML = tiles([[r.before_total_waste, 'empty seats now'], [r.after_total_waste, 'empty seats after'], [`${r.improvement_pct}%`, 'fewer wasted seats'], [r.changes.length, 'classes to move']])
        + `<div style="margin-top:16px">${table([
          { label: 'Course', get: (c) => courseLabel(L, c.course_id) },
          { label: 'From', get: (c) => roomLabel(L, c.old_classroom_id) },
          { label: 'To', get: (c) => roomLabel(L, c.new_classroom_id) },
          { label: 'Empty seats before', num: true, get: (c) => c.wasted_before },
          { label: 'After', num: true, get: (c) => c.wasted_after },
        ], r.changes, 'The current allocation is already the best one.')}</div>`
        + (apply ? `<p style="margin-top:12px">${badge('good', 'Applied to the timetable')}</p>`
          : user.role === 'admin' && r.changes.length ? '<button class="btn" id="o-apply" style="margin-top:12px">Apply these changes to the timetable</button>' : '');
      const ap = out.querySelector('#o-apply');
      if (ap) ap.onclick = async () => { if (confirm(`Move ${r.changes.length} classes to new rooms?`)) { await run(true); toast('Timetable updated.'); } };
    };
    el.querySelector('#o-run').onclick = () => run().catch((ex) => { out.innerHTML = `<p class="d-error">${esc(ex.message)}</p>`; });
  },
};

// =============================================================== what-if simulations (FR-13)
function simResult(sc, res) {
  const label = (k) => k.replace(/_/g, ' ');
  return `<div class="d-row" style="margin-bottom:10px">${res.feasible ? badge('good', 'Feasible') : badge('crit', 'Not feasible')}
      <span class="d-faint">${esc(sc.name)} · ${esc(sc.simulation_type.replace('_', ' '))} · ${esc(JSON.stringify(sc.parameters))}</span></div>
    <div class="d-compare">
      ${card('Today', table([{ label: 'Metric', get: (k) => label(k) }, { label: 'Value', num: true, get: (k) => res.baseline_metrics[k] ?? '–' }], Object.keys(res.baseline_metrics)))}
      ${card('In the scenario', table([{ label: 'Metric', get: (k) => label(k) }, { label: 'Value', num: true, get: (k) => res.scenario_metrics[k] ?? '–' }], Object.keys(res.scenario_metrics)))}
      ${card('Change', table([{ label: 'Metric', get: (k) => label(k) }, { label: 'Δ', num: true, get: (k) => res.deltas[k] }], Object.keys(res.deltas)))}
    </div>${(res.warnings || []).length ? `<h3 class="d-faint" style="margin:12px 0 4px">Warnings</h3><ul class="d-warnings">${res.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}`;
}
const simulate = {
  sub: () => 'Copy the twin, change it, compare. The live campus is never touched.',
  async render(el) {
    const L = await lookups();
    el.innerHTML = card('New scenario', `<form class="d-form" id="s-form">
        <label>Scenario<select name="type"><option value="enrollment_growth">Enrollment grows</option><option value="close_building">Close a building</option></select></label>
        <label class="s-g">Growth (%)<input name="percent" type="number" min="1" max="1000" value="20"></label>
        <label class="s-g">Department<select name="dept"><option value="">All departments</option>${opts(L.departments)}</select></label>
        <label class="s-c" hidden>Building<select name="building">${opts(L.buildings)}</select></label>
        <label class="grow">Name<input name="name" value="What if enrollment grows 20%?" required></label>
        <button class="btn primary" type="submit">Run</button></form><div id="s-out" style="margin-top:16px"></div>`)
      + card('Earlier scenarios', '<div id="s-list"></div>');
    const f = el.querySelector('#s-form'), out = el.querySelector('#s-out'), list = el.querySelector('#s-list');
    const sync = () => {
      const g = f.type.value === 'enrollment_growth';
      f.querySelectorAll('.s-g').forEach((x) => { x.hidden = !g; });
      f.querySelectorAll('.s-c').forEach((x) => { x.hidden = g; });
      f.name.value = g ? `What if enrollment grows ${f.percent.value}%?` : `What if ${L.building.get(Number(f.building.value))?.name || 'a building'} closes?`;
    };
    f.type.onchange = sync; f.percent.oninput = sync; f.building.onchange = sync;
    const loadList = async () => {
      const r = await api('/simulations?page_size=20');
      list.innerHTML = table([
        { label: 'Scenario', get: (s) => s.name },
        { label: 'Type', get: (s) => s.simulation_type.replace('_', ' ') },
        { label: 'Run', get: (s) => when(s.created_at) },
        { label: '', html: (s) => `<button class="btn sm" data-s="${s.id}">View</button>` },
      ], r.items, 'No scenarios run yet.');
      list.querySelectorAll('[data-s]').forEach((b) => { b.onclick = async () => {
        const d = await api(`/simulations/${b.dataset.s}`);
        out.innerHTML = simResult(d.scenario, d.results[0]);
        out.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }; });
    };
    f.onsubmit = async (e) => {
      e.preventDefault();
      const growth = f.type.value === 'enrollment_growth';
      const parameters = growth ? { percent: Number(f.percent.value), ...(f.dept.value ? { department_id: Number(f.dept.value) } : {}) } : { building_id: Number(f.building.value) };
      out.innerHTML = '<p class="d-faint">Simulating…</p>';
      try {
        const d = await api('/simulations', { method: 'POST', body: { name: f.name.value, simulation_type: f.type.value, parameters } });
        out.innerHTML = simResult(d.scenario, d.results[0]);
        loadList();
      } catch (ex) { out.innerHTML = `<p class="d-error">${esc(ex.message)}</p>`; }
    };
    await loadList();
  },
};

// =============================================================== free classrooms (faculty: classroom availability)
const rooms = {
  sub: () => 'Classrooms and labs with no class at a given time, from the live timetable.',
  async render(el) {
    const L = await lookups();
    const tt = await all('/timetable');
    const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
    const day0 = (now.getDay() + 6) % 7, hour0 = Math.min(16, Math.max(8, now.getHours()));
    el.innerHTML = card('Find a free room', `<form class="d-form" id="r-form">
        <label>Day<select name="day">${opts(DAYS.slice(0, 6).map((d, i) => [i, d]), (x) => x, day0)}</select></label>
        <label>From<select name="hour">${opts(HOURS.map((h) => [h, `${h}:00`]), (x) => x, hour0)}</select></label>
        <label>Building<select name="b"><option value="">Any</option>${opts(L.buildings)}</select></label>
        <label>At least<input name="cap" type="number" min="0" value="0" style="width:90px"> seats</label></form><div id="r-out" style="margin-top:12px"></div>`);
    const f = el.querySelector('#r-form'), out = el.querySelector('#r-out');
    const draw = () => {
      const day = Number(f.day.value), hour = Number(f.hour.value);
      const busy = new Set(tt.filter((s) => s.day_of_week === day && s.start_hour <= hour && hour < s.end_hour).map((s) => s.classroom_id));
      const free = L.rooms.filter((r) => (r.kind === 'classroom' || r.kind === 'lab') && !busy.has(r.id)
        && (!f.b.value || String(r.building_id) === f.b.value) && r.capacity >= Number(f.cap.value || 0))
        .sort((a, b) => a.building_id - b.building_id || a.name.localeCompare(b.name));
      out.innerHTML = `<p class="d-muted" style="margin-bottom:8px">${free.length} free at ${DAYS[day]} ${hour}:00 (${busy.size} rooms in use)</p>` + table([
        { label: 'Room', get: (r) => r.name }, { label: 'Building', html: (r) => `${esc(L.building.get(r.building_id)?.name)} ${twinLink(L.building.get(r.building_id))}` },
        { label: 'Type', get: (r) => r.kind }, { label: 'Floor', num: true, get: (r) => r.floor }, { label: 'Seats', num: true, get: (r) => r.capacity },
      ], free, 'No free room matches.');
    };
    f.oninput = draw;
    draw();
  },
};

// =============================================================== my timetable (FR-15)
const mytimetable = {
  sub: (u) => (u.role === 'faculty' ? 'The classes you teach this week.' : 'Your classes this week.'),
  async render(el) {
    const [L, slots] = await Promise.all([lookups(), api('/me/timetable')]);
    const at = new Map();   // "day-hour" -> every slot then (two means a clash: show both, never hide one)
    for (const s of slots) for (let h = s.start_hour; h < s.end_hour; h++) {
      const k = `${s.day_of_week}-${h}`;
      at.set(k, [...(at.get(k) || []), s]);
    }
    const clashes = [...at.values()].filter((xs) => xs.length > 1).length;
    let grid = '<div class="h"></div>' + DAYS.slice(0, 6).map((d) => `<div class="h">${d}</div>`).join('');
    for (const h of HOURS) {
      grid += `<div class="h">${h}:00</div>`;
      for (let d = 0; d < 6; d++) {
        const xs = at.get(`${d}-${h}`) || [];
        grid += xs.length ? `<div class="slot on${xs.length > 1 ? ' clash' : ''}">${xs.length > 1 ? badge('crit', 'Clash') : ''}${xs.map((x) =>
          `<b>${esc(L.course.get(x.course_id)?.code || '')}</b><span>${esc(L.room.get(x.classroom_id)?.name || '')}</span>`).join('')}</div>` : '<div class="slot"></div>';
      }
    }
    el.innerHTML = (clashes ? `<p class="d-error">${clashes} time slot${clashes > 1 ? 's have' : ' has'} two classes at once. Tell the timetable office.</p>` : '')
      + card('This week', slots.length ? `<div class="d-tt">${grid}</div>` : '<p class="d-empty">No classes in your timetable.</p>', `${slots.length} classes`)
      + card('Classes', table([
        { label: 'Course', get: (s) => courseLabel(L, s.course_id) }, { label: 'Day', get: (s) => DAYS[s.day_of_week] },
        { label: 'Time', get: (s) => `${s.start_hour}:00–${s.end_hour}:00` }, { label: 'Room', get: (s) => roomLabel(L, s.classroom_id) },
        { label: 'Teacher', get: (s) => L.fac.get(s.faculty_id)?.name || '' },
        { label: '', html: (s) => twinLink(L.building.get(L.room.get(s.classroom_id)?.building_id)) },
      ], [...slots].sort((a, b) => a.day_of_week - b.day_of_week || a.start_hour - b.start_hour)));
  },
};

// =============================================================== attendance (FR-15 + faculty course view)
const LOW = 75;   // flag students below 75% (a common attendance requirement)
const pctBadge = (p) => (p < LOW ? badge('crit', `${p}% low`) : badge('good', `${p}%`));
const attendance = {
  sub: (u) => (u.role === 'student' ? `Your attendance per course over the last 30 days. Below ${LOW}% is flagged.` : `Attendance per student for a course. Below ${LOW}% is flagged.`),
  async render(el, user) {
    if (user.role === 'student') {
      const rows = await api('/me/attendance');
      el.innerHTML = card('My attendance', table([
        { label: 'Course', get: (r) => `${r.course_code} ${r.course_name}` },
        { label: 'Present', num: true, get: (r) => `${r.present_count} / ${r.total_classes}` },
        { label: 'Attendance', html: (r) => pctBadge(r.percentage) },
      ], rows, 'No attendance recorded yet.'));
      return;
    }
    const L = await lookups();
    let courses = L.courses;
    if (user.role === 'faculty') {
      const mine = new Set((await api('/me/timetable')).map((s) => s.course_id));
      courses = courses.filter((c) => mine.has(c.id));
    }
    el.innerHTML = card('Course attendance', courses.length ? `<form class="d-form"><label class="grow">Course<select id="c-sel">${opts(courses, (c) => [c.id, `${c.code} ${c.name}`])}</select></label></form><div id="c-out" style="margin-top:12px"></div>` : '<p class="d-empty">You don’t teach any course in the timetable.</p>');
    const sel = el.querySelector('#c-sel'), out = el.querySelector('#c-out');
    if (!sel) return;
    const draw = async () => {
      const rows = await api(`/courses/${sel.value}/attendance`);
      const low = rows.filter((r) => r.percentage < LOW).length;
      out.innerHTML = `<p class="d-muted" style="margin-bottom:8px">${rows.length} students · ${low} below ${LOW}%</p>` + table([
        { label: 'Student', get: (r) => r.name || '' }, { label: 'Roll no.', get: (r) => r.roll_number },
        { label: 'Present', num: true, get: (r) => `${r.present_count} / ${r.total_classes}` }, { label: 'Attendance', html: (r) => pctBadge(r.percentage) },
      ], rows, 'No students enrolled.');
    };
    sel.onchange = draw;
    await draw();
  },
};

// =============================================================== students (admin, faculty)
const students = {
  sub: () => 'Student records by department.',
  async render(el) {
    const L = await lookups();
    let dept = '', page = 1;
    const draw = async () => {
      const r = await api(`/students?page=${page}&page_size=50${dept ? `&department_id=${dept}` : ''}`);
      el.innerHTML = card('Students', `<form class="d-form" style="margin-bottom:12px"><label>Department<select id="st-d"><option value="">All</option>${opts(L.departments, undefined, dept)}</select></label></form>`
        + table([
          { label: 'Name', get: (s) => s.name || '' }, { label: 'Roll no.', get: (s) => s.roll_number },
          { label: 'Department', get: (s) => L.dept.get(s.department_id)?.name || '' }, { label: 'Semester', num: true, get: (s) => s.semester },
        ], r.items)
        + `<div class="d-pager">${page > 1 ? '<button class="btn sm" data-p="-1">Previous</button>' : ''}<span>${r.total} students · page ${page}</span>${page * 50 < r.total ? '<button class="btn sm" data-p="1">Next</button>' : ''}</div>`, '');
      el.querySelector('#st-d').onchange = (e) => { dept = e.target.value; page = 1; draw(); };
      el.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => { page += Number(b.dataset.p); draw(); }; });
    };
    await draw();
  },
};

// =============================================================== campus data (admin, FR-04/05)
const KINDS = ['classroom', 'lab', 'library', 'hostel'];
const BTYPES = ['academic', 'lab', 'library', 'hostel', 'admin', 'food', 'sports', 'other'];
const campus = {
  sub: () => 'Departments, buildings, rooms, courses and the timetable. Buildings linked to the 3D twin come from the blueprint labels.',
  async render(el) {
    let tab = 'buildings';
    const draw = async () => {
      const L = await lookups(true);
      const tabs = [['buildings', 'Buildings'], ['rooms', 'Rooms'], ['departments', 'Departments'], ['courses', 'Courses'], ['timetable', 'Timetable']];
      const head = `<div class="d-row" style="margin-bottom:4px">${tabs.map(([k, l]) => `<button class="btn sm${k === tab ? ' primary' : ''}" data-t="${k}">${l}</button>`).join('')}</div>`;
      const uni = L.buildings[0]?.university_id || L.departments[0]?.university_id || 1;
      let body = '', form = '';
      if (tab === 'buildings') {
        body = table([{ label: 'Name', get: (b) => b.name }, { label: 'Code', get: (b) => b.code }, { label: 'Type', get: (b) => b.building_type },
          { label: 'Floors', num: true, get: (b) => b.floors }, { label: 'Floor area (m²)', num: true, get: (b) => b.floor_area_m2 ?? '–' },
          { label: 'Rooms', num: true, get: (b) => L.rooms.filter((r) => r.building_id === b.id).length },
          { label: '3D twin', html: (b) => (b.twin_ref ? `${badge('good', 'Linked')} ${twinLink(b)}` : badge('', 'Not linked')) }], L.buildings);
        form = `<label>Name<input name="name" required></label><label>Code<input name="code" required style="width:90px"></label>
          <label>Type<select name="building_type">${opts(BTYPES, (x) => [x, x])}</select></label><label>Floors<input name="floors" type="number" min="1" value="3" style="width:80px"></label>`;
      } else if (tab === 'rooms') {
        body = table([{ label: 'Room', get: (r) => r.name }, { label: 'Building', get: (r) => L.building.get(r.building_id)?.name || '' }, { label: 'Type', get: (r) => r.kind },
          { label: 'Floor', num: true, get: (r) => r.floor }, { label: 'Seats', num: true, get: (r) => r.capacity }], L.rooms);
        form = `<label>Name<input name="name" required></label><label>Code<input name="code" required style="width:90px"></label>
          <label>Building<select name="building_id">${opts(L.buildings)}</select></label><label>Type<select name="kind">${opts(KINDS, (x) => [x, x])}</select></label>
          <label>Floor<input name="floor" type="number" value="0" style="width:70px"></label><label>Seats<input name="capacity" type="number" min="1" value="60" style="width:80px"></label>`;
      } else if (tab === 'departments') {
        body = table([{ label: 'Department', get: (d) => d.name }, { label: 'Code', get: (d) => d.code },
          { label: 'Courses', num: true, get: (d) => L.courses.filter((c) => c.department_id === d.id).length }], L.departments);
        form = '<label>Name<input name="name" required></label><label>Code<input name="code" required style="width:90px"></label>';
      } else if (tab === 'courses') {
        body = table([{ label: 'Code', get: (c) => c.code }, { label: 'Course', get: (c) => c.name }, { label: 'Department', get: (c) => L.dept.get(c.department_id)?.name || '' },
          { label: 'Credits', num: true, get: (c) => c.credits }, { label: 'Semester', num: true, get: (c) => c.semester }], L.courses);
        form = `<label>Name<input name="name" required></label><label>Code<input name="code" required style="width:100px"></label>
          <label>Department<select name="department_id">${opts(L.departments)}</select></label><label>Credits<input name="credits" type="number" min="1" value="3" style="width:70px"></label>
          <label>Semester<input name="semester" type="number" min="1" value="1" style="width:70px"></label>`;
      } else {
        const tt = await all('/timetable');
        body = table([{ label: 'Course', get: (s) => courseLabel(L, s.course_id) }, { label: 'Day', get: (s) => DAYS[s.day_of_week] },
          { label: 'Time', get: (s) => `${s.start_hour}:00–${s.end_hour}:00` }, { label: 'Room', get: (s) => roomLabel(L, s.classroom_id) },
          { label: 'Teacher', get: (s) => L.fac.get(s.faculty_id)?.name || '' }], tt.sort((a, b) => a.day_of_week - b.day_of_week || a.start_hour - b.start_hour));
        form = `<label>Course<select name="course_id">${opts(L.courses, (c) => [c.id, c.code])}</select></label>
          <label>Room<select name="classroom_id">${opts(L.rooms.filter((r) => r.kind === 'classroom' || r.kind === 'lab'), (r) => [r.id, roomLabel(L, r.id)])}</select></label>
          <label>Teacher<select name="faculty_id">${opts(L.faculty, (f) => [f.id, f.name || f.employee_id])}</select></label>
          <label>Day<select name="day_of_week">${opts(DAYS.slice(0, 6).map((d, i) => [i, d]), (x) => x)}</select></label>
          <label>Start<select name="start_hour">${opts(HOURS.map((h) => [h, `${h}:00`]), (x) => x)}</select></label>
          <label>End<select name="end_hour">${opts(HOURS.map((h) => [h + 1, `${h + 1}:00`]), (x) => x)}</select></label>`;
      }
      el.innerHTML = head + card(tabs.find((t) => t[0] === tab)[1], body) + card('Add', `<form class="d-form" id="c-form">${form}<button class="btn primary" type="submit">Add</button></form><p class="d-error" id="c-err" hidden style="margin-top:10px"></p>`);
      el.querySelectorAll('[data-t]').forEach((b) => { b.onclick = () => { tab = b.dataset.t; draw(); }; });
      el.querySelector('#c-form').onsubmit = async (e) => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(e.target));
        for (const k of ['floors', 'floor', 'capacity', 'credits', 'semester', 'building_id', 'department_id', 'course_id', 'classroom_id', 'faculty_id', 'day_of_week', 'start_hour', 'end_hour']) if (k in data) data[k] = Number(data[k]);
        if (tab === 'buildings' || tab === 'departments') data.university_id = uni;
        const path = { buildings: '/buildings', rooms: '/classrooms', departments: '/departments', courses: '/courses', timetable: '/timetable' }[tab];
        try { await api(path, { method: 'POST', body: data }); toast('Added.'); draw(); }
        catch (ex) { const err = el.querySelector('#c-err'); err.textContent = ex.message; err.hidden = false; }
      };
    };
    await draw();
  },
};

// =============================================================== CSV import (FR-06)
const importView = {
  sub: () => 'Import students, courses or energy readings from a CSV export. Each row is checked on its own.',
  async render(el) {
    const COLS = { students: 'roll_number, name, email, department_code, semester', courses: 'code, name, department_code, credits, semester', energy: 'building_code, timestamp, kwh' };
    el.innerHTML = card('Upload', `<form class="d-form" id="i-form">
        <label>Import<select name="entity_type"><option value="students">Students</option><option value="courses">Courses</option><option value="energy">Energy readings</option></select></label>
        <label class="grow">CSV file (UTF-8, up to 5 MB)<input name="file" type="file" accept=".csv,text/csv" required></label>
        <button class="btn primary" type="submit">Import</button></form>
      <p class="d-faint" id="i-cols" style="margin-top:8px"></p><div id="i-out" style="margin-top:16px"></div>`);
    const f = el.querySelector('#i-form'), out = el.querySelector('#i-out'), cols = el.querySelector('#i-cols');
    const sync = () => { cols.textContent = `Required columns: ${COLS[f.entity_type.value]}`; };
    f.entity_type.onchange = sync; sync();
    f.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData();
      fd.append('file', f.file.files[0]);
      out.innerHTML = '<p class="d-faint">Importing…</p>';
      try {
        const r = await api(`/ingestion/csv?entity_type=${f.entity_type.value}`, { method: 'POST', file: fd });
        out.innerHTML = tiles([[r.total_rows, 'rows in the file'], [r.imported, 'imported'], [r.errors.length, 'rejected']])
          + (r.errors.length ? card('Rejected rows', table([{ label: 'Row', num: true, get: (x) => x.row }, { label: 'Why', get: (x) => x.error }], r.errors)) : '')
          + (r.credentials?.length ? card('New student logins', `<p class="d-error" style="margin-bottom:10px">Shown once: copy these now and hand them out. Each student should change it under My account.</p>`
            + table([{ label: 'Email', get: (x) => x.email }, { label: 'Temporary password', html: (x) => `<span class="d-cred">${esc(x.temporary_password)}</span>` }], r.credentials)) : '');
      } catch (ex) { out.innerHTML = `<p class="d-error">${esc(ex.message)}</p>`; }
    };
  },
};

// =============================================================== users (FR-03)
const users = {
  sub: () => 'Accounts and roles. Deactivated users can’t sign in.',
  async render(el, me) {
    const draw = async () => {
      const list = await all('/auth/users');
      el.innerHTML = card('Users', table([
        { label: 'Name', get: (u) => u.name }, { label: 'Email', get: (u) => u.email },
        { label: 'Role', html: (u) => `<select data-role="${u.id}"${u.id === me.id ? ' disabled' : ''}>${opts(Object.entries(ROLE_LABEL), (x) => x, u.role)}</select>` },
        { label: 'Status', html: (u) => (u.is_active ? badge('good', 'Active') : badge('', 'Deactivated')) },
        { label: '', html: (u) => (u.id === me.id ? '<span class="d-faint">you</span>' : `<button class="btn sm" data-act="${u.id}" data-on="${!u.is_active}">${u.is_active ? 'Deactivate' : 'Reactivate'}</button>`) },
      ], list), `${list.length} accounts`)
        + card('Add a user', `<form class="d-form" id="u-form"><label>Name<input name="name" required></label><label>Email<input name="email" type="email" required></label>
          <label>Role<select name="role">${opts(Object.entries(ROLE_LABEL), (x) => x)}</select></label><label>Password<input name="password" type="password" minlength="8" required></label>
          <button class="btn primary" type="submit">Add</button></form><p class="d-error" id="u-err" hidden style="margin-top:10px"></p>`);
      const patch = async (id, body) => { try { await api(`/auth/users/${id}`, { method: 'PATCH', body }); toast('Saved.'); draw(); } catch (ex) { toast(ex.message); } };
      el.querySelectorAll('[data-role]').forEach((s) => { s.onchange = () => patch(s.dataset.role, { role: s.value }); });
      el.querySelectorAll('[data-act]').forEach((b) => { b.onclick = () => patch(b.dataset.act, { is_active: b.dataset.on === 'true' }); });
      el.querySelector('#u-form').onsubmit = async (e) => {
        e.preventDefault();
        try { await api('/auth/users', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); toast('User added.'); draw(); }
        catch (ex) { const err = el.querySelector('#u-err'); err.textContent = ex.message; err.hidden = false; }
      };
    };
    await draw();
  },
};

// =============================================================== my account
const account = {
  sub: () => 'Your details and password.',
  async render(el, me) {
    el.innerHTML = card('You', `<p><b>${esc(me.name)}</b> · ${esc(me.email)} · ${esc(ROLE_LABEL[me.role] || me.role)}</p>`)
      + card('Change password', `<form class="d-form" id="p-form"><label>Current password<input name="current_password" type="password" required></label>
        <label>New password (8+ characters)<input name="new_password" type="password" minlength="8" required></label>
        <button class="btn primary" type="submit">Change</button></form><p class="d-error" id="p-err" hidden style="margin-top:10px"></p>`);
    el.querySelector('#p-form').onsubmit = async (e) => {
      e.preventDefault();
      const err = el.querySelector('#p-err');
      try { await api('/auth/change-password', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); e.target.reset(); err.hidden = true; toast('Password changed.'); }
      catch (ex) { err.textContent = ex.message; err.hidden = false; }
    };
  },
};

export const VIEWS = { overview, alerts, forecasts, optimize, simulate, rooms, mytimetable, attendance, students, campus, import: importView, users, account };
