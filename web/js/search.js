// Campus search: "b11 305", "library", "cse", "food court", "sai hostel".
// Pure module (no DOM/three) so it is unit-tested under node.

export function norm(s) {
  return (s || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

export function slugify(s) {
  return norm(s).replace(/\s/g, '-') || 'x';
}

/** "Block 11" -> ["block 11", "block11", "b11", "blk 11", "blk11", "b 11"] */
export function blockAliases(name) {
  const m = norm(name).match(/^(?:block|blk|b)\s*(\d+[a-z]?)$/);
  if (!m) return [];
  const n = m[1];
  return [`block ${n}`, `block${n}`, `b${n}`, `b ${n}`, `blk ${n}`, `blk${n}`];
}

/**
 * Split a trailing room number off a query: "b11 305" -> {text:"b11", room:"305"}.
 * Rooms are 3–4 digits, optionally with a letter ("305a") or floor prefix "g12".
 */
export function parseQuery(q) {
  const n = norm(q);
  // 3–4 digits so "block 11" stays a building name, never "block" + room 11
  const m = n.match(/^(.*?)\s*(?:\b(?:room|rm)\s*)?\b(g\d{1,3}[a-z]?|\d{3,4}[a-z]?)$/);
  if (m && m[1].trim()) return { text: m[1].trim(), room: m[2] };
  return { text: n, room: null };
}

/**
 * Room -> floor. Default rule: hundreds digit ("305" -> 3, "1204" -> 12,
 * "g12"/"012" -> 0). A building can override with {floorRule: "first-digit"}
 * for schemes like "3-05" written as "305" in 4-floor buildings.
 */
export function roomFloor(room, rule = 'hundreds') {
  if (!room) return null;
  const r = room.toLowerCase();
  if (r.startsWith('g')) return 0;
  const digits = r.replace(/\D/g, '');
  if (!digits) return null;
  if (rule === 'first-digit') return Number(digits[0]);
  return Math.floor(Number(digits) / 100);
}

function lev1(a, b) {
  // true when edit distance <= 1 (cheap check, no matrix)
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (a.length < b.length) j++;
    else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

export class SearchIndex {
  /** items: [{id, name, kind, aliases?, schools?, facilities?, ref}] */
  constructor(items) {
    this.items = items.map(it => {
      const primary = norm(it.name);
      const alts = [...(it.aliases || []).map(norm), ...blockAliases(it.name)];
      const extra = [...(it.schools || []), ...(it.facilities || []), it.kind || ''].map(norm).filter(Boolean);
      return { it, primary, alts, extra, tokens: new Set([primary, ...alts, ...extra].join(' ').split(' ').filter(Boolean)) };
    });
  }

  search(q, limit = 8) {
    const { text, room } = parseQuery(q);
    if (!text) return [];
    const qTokens = text.split(' ');
    const scored = [];
    for (const e of this.items) {
      let s = 0;
      if (e.primary === text || e.alts.includes(text)) s = 100;
      else if (e.primary.startsWith(text) || e.alts.some(a => a.startsWith(text))) s = 70;
      else if (e.extra.some(x => x === text)) s = 60;
      else if (e.primary.includes(text) || e.extra.some(x => x.includes(text))) s = 45;
      else {
        let hit = 0;
        for (const t of qTokens) {
          if (e.tokens.has(t)) hit += 1;
          else if ([...e.tokens].some(k => k.startsWith(t) && t.length >= 2)) hit += 0.7;
          else if (t.length >= 4 && [...e.tokens].some(k => lev1(k, t))) hit += 0.5;
        }
        if (hit) s = 30 * (hit / qTokens.length);
      }
      if (s > 0) {
        if (e.it.onCampus) s += 5;
        if (e.it.verified) s += 2;
        scored.push({ score: s, item: e.it });
      }
    }
    scored.sort((a, b) => b.score - a.score || (a.item.name || '').localeCompare(b.item.name || ''));
    return scored.slice(0, limit).map(r => ({ ...r, room }));
  }
}
