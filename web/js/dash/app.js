// Role-based campus dashboard (web/dashboard.html). Talks to the FastAPI backend through serve.mjs's /backend proxy
// (this PC only) and shares the sign-in with the 3D twin's staff mode (same sessionStorage token, same tab).
// The backend enforces every role rule; this menu only hides screens a role can't use.
import { VIEWS } from './views.js';

const API = '/backend';
const TOKEN_KEY = 'twin.staff.token';
export const ROLE_LABEL = { admin: 'Administrator', facility_manager: 'Facility manager', faculty: 'Faculty', student: 'Student' };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (s) => document.querySelector(s);

// menu: [group, id, label, roles]
const NAV = [
  ['Campus', 'overview', 'Live overview', ['admin', 'facility_manager']],   // energy: admin + facility manager only
  ['Campus', 'alerts', 'Energy alerts', ['admin', 'facility_manager']],
  ['Campus', 'forecasts', 'Forecasts', ['admin', 'facility_manager', 'faculty', 'student']],
  ['Planning', 'optimize', 'Room optimisation', ['admin', 'facility_manager']],
  ['Planning', 'simulate', 'What-if simulations', ['admin']],
  ['Planning', 'rooms', 'Free classrooms', ['admin', 'faculty']],
  ['Teaching', 'mytimetable', 'My timetable', ['faculty', 'student']],
  ['Teaching', 'attendance', 'Attendance', ['admin', 'faculty', 'student']],
  ['Teaching', 'students', 'Students', ['admin', 'faculty']],
  ['Admin', 'campus', 'Campus data', ['admin']],
  ['Admin', 'import', 'CSV import', ['admin']],
  ['Admin', 'users', 'Users', ['admin']],
  ['You', 'account', 'My account', ['admin', 'facility_manager', 'faculty', 'student']],
];
const HOME = { admin: 'overview', facility_manager: 'overview', faculty: 'mytimetable', student: 'mytimetable' };

export const session = { token: sessionStorage.getItem(TOKEN_KEY), user: null };

/** fetch the backend; throws Error(message) with .status on failure */
export async function api(path, { method = 'GET', body, form, file } = {}) {
  const headers = {};
  if (session.token) headers.Authorization = `Bearer ${session.token}`;
  let payload;
  if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams(form).toString(); }
  else if (file) { payload = file; }   // FormData: the browser sets the multipart boundary
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const r = await fetch(API + path, { method, headers, body: payload, cache: 'no-store' });
  if (r.status === 401 && session.user) { signOut('Your session ended. Sign in again.'); throw Object.assign(new Error('Session ended'), { status: 401 }); }
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { detail: text }; }
  if (!r.ok) {
    const d = data?.detail;
    const msg = typeof d === 'string' ? d : Array.isArray(d) ? d.map((x) => `${(x.loc || []).slice(1).join('.')}: ${x.msg}`).join('; ') : `Request failed (${r.status})`;
    throw Object.assign(new Error(msg.includes('backend offline') ? 'The campus backend isn’t running. Start backend/start-backend.cmd.' : msg), { status: r.status });
  }
  return data;
}

/** every page of a paginated list (page_size 100: the smallest cap any list endpoint has) */
export async function all(path) {
  const sep = path.includes('?') ? '&' : '?';
  let page = 1, items = [];
  for (;;) {
    const r = await api(`${path}${sep}page=${page}&page_size=100`);
    items = items.concat(r.items);
    if (items.length >= r.total || !r.items.length) return items;
    page += 1;
  }
}

// cached reference data (buildings, rooms, courses, faculty, departments) for turning ids into names
let lookupCache = null;
export async function lookups(fresh = false) {
  if (lookupCache && !fresh) return lookupCache;
  const [buildings, rooms, courses, faculty, departments] = await Promise.all([
    all('/buildings'), all('/classrooms'), all('/courses'), all('/faculty'), all('/departments'),
  ]);
  const by = (xs) => new Map(xs.map((x) => [x.id, x]));
  lookupCache = { buildings, rooms, courses, faculty, departments,
    building: by(buildings), room: by(rooms), course: by(courses), fac: by(faculty), dept: by(departments) };
  return lookupCache;
}

export function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { t.hidden = true; }, 3800);
}

// ---------- live updates over the backend WebSocket (FR-16) ----------
let ws = null;
const liveListeners = new Set();
export const onLive = (fn) => { liveListeners.add(fn); return () => liveListeners.delete(fn); };
function connectLive() {
  try { ws?.close(); } catch {}
  ws = new WebSocket(`ws://${location.hostname === 'localhost' ? '127.0.0.1' : location.hostname}:8000/ws/live?token=${encodeURIComponent(session.token)}`);
  ws.onopen = () => { $('#live').hidden = false; };
  ws.onclose = () => { $('#live').hidden = true; if (session.user) setTimeout(connectLive, 10_000); };
  ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } for (const fn of liveListeners) fn(m); };
}

// ---------- sign in / out ----------
async function start() {
  session.user = await api('/auth/me');
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#who').innerHTML = `<b>${esc(session.user.name)}</b> · ${esc(ROLE_LABEL[session.user.role] || session.user.role)}`;
  renderNav();
  connectLive();
  route();
}

function signOut(message) {
  session.token = null;
  session.user = null;
  lookupCache = null;
  sessionStorage.removeItem(TOKEN_KEY);
  try { ws?.close(); } catch {}
  $('#app').hidden = true;
  showLogin(message);
}

function showLogin(message) {
  $('#login').hidden = false;
  const err = $('#login .d-error');
  err.hidden = !message;
  err.textContent = message || '';
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, err = f.querySelector('.d-error'), btn = f.querySelector('button[type=submit]');
  err.hidden = true;
  btn.disabled = true;
  try {
    const t = await api('/auth/login', { method: 'POST', form: { username: f.email.value.trim(), password: f.password.value } });
    session.token = t.access_token;
    sessionStorage.setItem(TOKEN_KEY, session.token);
    f.password.value = '';
    await start();
  } catch (ex) {
    err.textContent = ex.status === 429 ? 'Too many tries. Wait a minute and try again.'
      : ex.status === 401 ? 'That email and password don’t match.' : ex.message;
    err.hidden = false;
  } finally {
    btn.disabled = false;
  }
});
$('#signout').addEventListener('click', () => signOut());

// ---------- navigation ----------
function allowed() { return NAV.filter((n) => n[3].includes(session.user.role)); }

function renderNav() {
  let html = '', grp = '';
  for (const [g, id, label] of allowed()) {
    if (g !== grp) { html += `<div class="grp">${esc(g)}</div>`; grp = g; }
    html += `<a href="#/${id}" data-id="${id}">${esc(label)}</a>`;
  }
  $('#nav').innerHTML = html;
}

let cleanup = null;
async function route() {
  if (!session.user) return;
  const id = location.hash.replace(/^#\/?/, '').split('?')[0];
  const item = allowed().find((n) => n[1] === id);
  if (!item) { location.replace(`#/${HOME[session.user.role]}`); return; }
  document.querySelectorAll('#nav a').forEach((a) => a.setAttribute('aria-current', a.dataset.id === id ? 'page' : 'false'));
  const view = VIEWS[id];
  $('#view-title').textContent = item[2];
  $('#view-sub').textContent = view.sub?.(session.user) || '';
  if (cleanup) { cleanup(); cleanup = null; }
  const el = $('#view');
  el.innerHTML = '<p class="d-faint">Loading…</p>';
  try {
    cleanup = (await view.render(el, session.user)) || null;
  } catch (ex) {
    if (ex.status !== 401) el.innerHTML = `<div class="d-card"><p class="d-error">${esc(ex.message)}</p></div>`;
  }
  el.focus({ preventScroll: true });
}
addEventListener('hashchange', route);

if (session.token) start().catch(() => signOut());
else showLogin();
