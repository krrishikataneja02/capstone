// Live campus data from the FastAPI backend (backend/), read through serve.mjs's
// /backend/public/ proxy. Optional: if the backend isn't running, the twin works as before
// and the panel simply shows no live section.
//
// The backend links its buildings to footprints by id (buildings.twin_ref). Editor labels
// can re-attach to a new footprint id after a data refresh, so a building matches on
// either its footprint id or its editor key.

const FEED = '/backend/public/twin';
const POLL_MS = 30_000;

export class LiveFeed {
  constructor() {
    this.byRef = new Map();
    this.simulated = true;
    this.online = false;
    this.listeners = new Set();
    this.timer = null;
  }

  start() {
    const tick = async () => {
      await this.refresh();
      this.timer = setTimeout(tick, document.hidden ? POLL_MS * 4 : POLL_MS);
    };
    tick();
  }

  async refresh() {
    try {
      const r = await fetch(FEED, { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      const feed = await r.json();
      this.byRef = new Map(feed.buildings.map((b) => [b.twin_ref, b]));
      this.simulated = feed.simulated !== false;
      this.online = true;
    } catch {
      this.online = false; // keep the last good data; the panel says how old it is
    }
    for (const fn of this.listeners) fn(this);
  }

  /** live entry for a twin building, or null */
  get(b) {
    if (!b) return null;
    return this.byRef.get(b.id) || (b.editKey && this.byRef.get(b.editKey)) || null;
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function ago(iso) {
  if (!iso) return null;
  const mins = Math.round((Date.now() - Date.parse(iso + (iso.endsWith('Z') ? '' : 'Z'))) / 60000);
  if (!Number.isFinite(mins)) return null;
  return mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
}

/** Inner HTML for the panel's live section; '' when there's nothing to show. */
export function liveSectionHTML(entry, feed) {
  if (!entry) return '';
  const rows = [];
  rows.push(`<div class="live-row"><span>Classes running now</span><b>${entry.classes_now}</b></div>`);
  for (const s of entry.public_spaces) {
    const pct = s.utilization;
    const level = pct == null ? '' : pct >= 85 ? 'full' : pct >= 50 ? 'busy' : 'quiet';
    const value = s.occupancy == null ? 'no reading'
      : `${s.occupancy} / ${s.capacity}${pct != null ? ` · ${Math.round(pct)}%` : ''}`;
    rows.push(`<div class="live-row ${level}"><span>${esc(s.name)} <small>${esc(s.kind)}</small></span><b>${esc(value)}</b>`
      + (pct != null ? `<i class="live-bar"><i style="width:${Math.min(100, pct)}%"></i></i>` : '') + '</div>');
  }
  const when = ago(entry.updated);
  const note = [
    feed.simulated ? 'Simulated sensor data (demo), not real readings' : 'Sensor data',
    when ? `updated ${when}` : null,
    feed.online ? null : 'backend offline, showing last data',
  ].filter(Boolean).join(' · ');
  return `<h4><span class="live-dot${feed.online ? '' : ' off'}"></span>Live now</h4>${rows.join('')}<p class="p-note">${esc(note)}</p>`;
}
