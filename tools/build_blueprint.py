"""Build (or refresh) the campus blueprint folder: upes-twin/blueprint/.

The blueprint is where block photos and labels are collected before they go into the twin:

    blueprint/
      README.md            how to use it
      labels.csv           one row per campus building: fill in name, type, floors, ...
      index.html           every block on one page: location, photos, labels (open by double-click)
      maps/                numbered campus map + one zoomed map per zone (A1, A2, B1, B2)
      blocks/NNN-name/     one folder per building, numbered like the editor's #n tags
        _location.png      where this block is
        _info.txt          footprint id, size, zone, map coordinates
        NNN-name-01.jpg    your photos, renamed automatically to carry the label
      inbox/               drop photos here named with the block number ("12.jpg", "#12 front.jpg")
      reference/           the reference photos we already had, renamed by what they show

Safe to run any time:
  - user columns in labels.csv are never overwritten, only the auto columns are refreshed;
  - photos are only renamed (never deleted), and a folder is renamed when its block gets a name;
  - maps and _location.png are regenerated only when missing, unless --redraw.

    python tools/build_blueprint.py [--redraw]
"""
from __future__ import annotations

import csv
import hashlib
import html
import json
import math
import re
import shutil
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.patches import Polygon as MplPoly, Rectangle  # noqa: E402

from config import M_PER_DEG_LAT, M_PER_DEG_LON, ORIGIN_LAT, ORIGIN_LON, REFERENCE, ROOT, TMP, WEB_DATA  # noqa: E402

BP = ROOT / "blueprint"
BLOCKS = BP / "blocks"
PLACES = BP / "places"
INBOX = BP / "inbox"
MAPS = BP / "maps"
REF_OUT = BP / "reference"
LABELS = BP / "labels.csv"

IMG_EXT = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif"}
ZONE_ROWS, ZONE_COLS = ["A", "B"], ["1", "2"]  # A = north half, 1 = west half

# auto columns are rewritten on every run; user columns are kept as typed
AUTO_COLS = ["number", "zone", "footprint_id", "map_name", "est_floors", "area_m2", "photos"]
USER_COLS = ["name", "type", "floors", "schools", "facilities", "aliases", "backend_code", "notes", "evidence"]
COLUMNS = AUTO_COLS[:4] + USER_COLS + AUTO_COLS[4:]

ROAD_STYLE = {"road": ("#8a8a8a", 2.0), "service": ("#a8a8a8", 1.2), "track": ("#c2ad85", 0.9),
              "foot": ("#d0807c", 0.8), "steps": ("#d0807c", 1.2)}

# What each existing reference photo shows (source: reference/ATTRIBUTION.md captions).
REFERENCE_LABELS = {
    "Upes_dehradun_main_entrance.jpg": ("gate", "main-entrance"),
    "MIG-23_at_UPES.jpg": ("landmark", "mig-23-aircraft"),
    "Vijayant_Battle_Tank.jpg": ("landmark", "vijayant-tank"),
    "Upesdehraduncampus.jpg": ("food", "cafeteria"),
    "UPES_Beautiful_Campus.jpg": ("campus-view", "campus-1"),
    "UPES_Campus.jpg": ("campus-view", "campus-2"),
    "Upes_dehradun_campus2.jpg": ("campus-view", "campus-3"),
    "Upesdehraduncampus.gif": ("campus-view", "campus-4"),
    "Upes_in_Pondha_valley_Dehradun.jpg": ("campus-view", "pondha-valley"),
    "UUrja_13.jpg": ("event", "uurja-fest-1"),
    "Uurja_13_Upes.jpg": ("event", "uurja-fest-2"),
    "Shri._Pranab_Mukherjee_at_10th_Convocation_UPES.jpg": ("event", "convocation"),
    "Logo_of_University_of_Petroleum_and_Energy_Studies.jpg": ("logo", "upes-logo-1"),
    "UPES-New-Logo.png": ("logo", "upes-logo-2"),
    "UPES_Logo.jpg": ("logo", "upes-logo-3"),
    "UPES_Logo_without_Tagline.jpg": ("logo", "upes-logo-4"),
}


def say(msg: str) -> None:
    print(msg.encode("ascii", "replace").decode("ascii"))  # Windows consoles choke on unicode


def slugify(s: str | None, limit: int = 40) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", (s or "").lower()).strip("-")
    return s[:limit].strip("-") or "unlabelled"


def to_latlon(x: float, y: float) -> tuple[float, float]:
    return ORIGIN_LAT + y / M_PER_DEG_LAT, ORIGIN_LON + x / M_PER_DEG_LON


def centroid(poly):
    return [sum(p[0] for p in poly) / len(poly), sum(p[1] for p in poly) / len(poly)]


# ---------------------------------------------------------------- data

def load_blocks():
    """Campus buildings with stable numbers (same order as the editor's #n) plus editor-added ones."""
    geo = json.loads((WEB_DATA / "geo.generated.json").read_text(encoding="utf-8"))
    ov_path = WEB_DATA / "campus.overrides.json"
    ov = json.loads(ov_path.read_text(encoding="utf-8")) if ov_path.exists() else {}
    edits = ov.get("buildings") or {}
    bx = [p[0] for p in geo["boundary"]]
    by = [p[1] for p in geo["boundary"]]
    bounds = (min(bx), max(bx), min(by), max(by))

    blocks, n = [], 0
    for b in geo["buildings"]:
        if not b["onCampus"]:
            continue
        e = edits.get(b["id"]) or {}
        blocks.append({
            "num": f"{n:03d}", "id": b["id"], "poly": b["poly"], "anchor": b["anchor"],
            "name": e.get("name") or b.get("name"), "kind": e.get("kind"),
            "floors": e.get("floors") or b["floors"], "floors_est": not e.get("floors") and b["heightSrc"] == "default",
            "area": round(b.get("area") or 0), "deleted": bool(e.get("deleted")),
        })
        n += 1
    for i, a in enumerate(ov.get("added") or [], 1):
        if a.get("deleted") or not a.get("poly"):
            continue
        blocks.append({
            "num": f"n{i:02d}", "id": a["id"], "poly": a["poly"], "anchor": centroid(a["poly"]),
            "name": a.get("name"), "kind": a.get("kind"), "floors": a.get("floors") or 3,
            "floors_est": not a.get("floors"), "area": 0, "deleted": False,
        })
    # a name typed in labels.csv but not yet applied to the twin is shown as "proposed"
    proposed = {}
    if LABELS.exists():
        with LABELS.open(encoding="utf-8-sig", newline="") as fh:
            proposed = {r["footprint_id"]: r["name"].strip() for r in csv.DictReader(fh) if r.get("name", "").strip()}
    for b in blocks:
        b["twin_name"] = b["name"]
        p = proposed.get(b["id"])
        b["proposed"] = bool(p and p != b["name"])
        if p:
            b["name"] = p
        b["zone"] = zone_of(b["anchor"], bounds)
        b["slug"] = slugify(b["name"])
        b["folder"] = f"{b['num']}-{b['slug']}"
    return geo, blocks, bounds


def zone_of(pt, bounds):
    x0, x1, y0, y1 = bounds
    col = 0 if pt[0] < (x0 + x1) / 2 else 1
    row = 0 if pt[1] >= (y0 + y1) / 2 else 1
    return ZONE_ROWS[row] + ZONE_COLS[col]


def zone_box(zone, bounds, pad=35):
    x0, x1, y0, y1 = bounds
    xm, ym = (x0 + x1) / 2, (y0 + y1) / 2
    r, c = ZONE_ROWS.index(zone[0]), ZONE_COLS.index(zone[1])
    xs = (x0, xm) if c == 0 else (xm, x1)
    ys = (ym, y1) if r == 0 else (y0, ym)
    return xs[0] - pad, xs[1] + pad, ys[0] - pad, ys[1] + pad


# ---------------------------------------------------------------- drawing

def draw_base(ax, geo, blocks, highlight=None, numbers=True, fontsize=7, names=True):
    ax.set_facecolor("#f4f1ea")
    for a in geo["areas"]:
        ax.add_patch(MplPoly(a["poly"], closed=True, fc="#d6e8c8" if a["green"] else "#e8e2d6", ec="none"))
    for r in geo["roads"]:
        c, lw = ROAD_STYLE.get(r["kind"], ("#aaa", 1))
        xs, ys = zip(*r["pts"])
        ax.plot(xs, ys, color=c, lw=lw, solid_capstyle="round", zorder=2)
    for b in geo["buildings"]:
        if not b["onCampus"]:
            ax.add_patch(MplPoly(b["poly"], closed=True, fc="#c9c4bb", ec="#9a958c", lw=0.4, zorder=3))
    bx, by = zip(*(geo["boundary"] + geo["boundary"][:1]))
    ax.plot(bx, by, color="#1d4f91", lw=1.6, ls="--", zorder=4)
    for b in blocks:
        hot = highlight is not None and b["id"] == highlight
        named = bool(b["name"])
        fc = "#e0412f" if hot else ("#3b6fb6" if b.get("proposed") else "#3f8f5a" if named else "#e8a15e")
        ax.add_patch(MplPoly(b["poly"], closed=True, fc=fc, ec="#4a2a12", lw=1.4 if hot else 0.6,
                             zorder=6 if hot else 5, alpha=1 if (hot or highlight is None) else 0.85))
        if numbers:
            label = b["num"].lstrip("0") or "0"
            if names and named:
                label += "\n" + (b["name"][:22])
            ax.text(*b["anchor"], label, fontsize=fontsize, ha="center", va="center", zorder=7, clip_on=True,
                    color="white" if (hot or named) else "#2b1405", weight="bold")


def draw_campus_map(geo, blocks, bounds, out):
    x0, x1, y0, y1 = bounds
    fig, ax = plt.subplots(figsize=(16, 16), dpi=130)
    draw_base(ax, geo, blocks, fontsize=7, names=False)
    xm, ym = (x0 + x1) / 2, (y0 + y1) / 2
    ax.axvline(xm, color="#1d4f91", lw=0.8, alpha=0.35, zorder=1)
    ax.axhline(ym, color="#1d4f91", lw=0.8, alpha=0.35, zorder=1)
    # zone names in the outer corners, where they can't sit under a building
    corners = {"A1": (x0 - 34, y1 + 34, "left", "top"), "A2": (x1 + 34, y1 + 34, "right", "top"),
               "B1": (x0 - 34, y0 - 34, "left", "bottom"), "B2": (x1 + 34, y0 - 34, "right", "bottom")}
    for z, (tx, ty, ha, va) in corners.items():
        ax.text(tx, ty, z, fontsize=26, color="#1d4f91", alpha=0.45, weight="bold", ha=ha, va=va, zorder=8)
    ax.set_xlim(x0 - 40, x1 + 40)
    ax.set_ylim(y0 - 40, y1 + 40)
    ax.set_aspect("equal")
    named = sum(1 for b in blocks if b["name"] and not b.get("proposed"))
    prop = sum(1 for b in blocks if b.get("proposed"))
    ax.set_title(f"UPES Bidholi blueprint: {len(blocks)} campus buildings - {named} named in the twin (green), "
                 f"{prop} proposed from photos (blue), the rest need a name (orange). Numbers = editor #n", fontsize=12)
    ax.set_xlabel("east (m)  ->  north is up")
    fig.savefig(out, bbox_inches="tight")
    plt.close(fig)


def draw_zone_map(geo, blocks, bounds, zone, out):
    zx0, zx1, zy0, zy1 = zone_box(zone, bounds)
    fig, ax = plt.subplots(figsize=(14, 14), dpi=120)
    draw_base(ax, geo, blocks, fontsize=10)
    ax.set_xlim(zx0, zx1)
    ax.set_ylim(zy0, zy1)
    ax.set_aspect("equal")
    ax.set_title(f"Zone {zone} (north is up)", fontsize=14)
    fig.savefig(out, bbox_inches="tight")
    plt.close(fig)


def draw_location(geo, blocks, bounds, block, out):
    x0, x1, y0, y1 = bounds
    fig, (a1, a2) = plt.subplots(1, 2, figsize=(12, 6), dpi=100)
    draw_base(a1, geo, blocks, highlight=block["id"], numbers=False)
    a1.set_xlim(x0 - 30, x1 + 30)
    a1.set_ylim(y0 - 30, y1 + 30)
    a1.set_aspect("equal")
    a1.set_title("Whole campus (red = this block)", fontsize=10)
    cx, cy = block["anchor"]
    a1.add_patch(Rectangle((cx - 90, cy - 90), 180, 180, fill=False, ec="#e0412f", lw=1, ls=":", zorder=8))
    draw_base(a2, geo, blocks, highlight=block["id"], fontsize=9, names=False)
    a2.set_xlim(cx - 90, cx + 90)
    a2.set_ylim(cy - 90, cy + 90)
    a2.set_aspect("equal")
    a2.set_title(f"#{block['num'].lstrip('0') or '0'}  {block['name'] or 'unlabelled'}  (zone {block['zone']})", fontsize=11)
    for a in (a1, a2):
        a.set_xticks([])
        a.set_yticks([])
    fig.savefig(out, bbox_inches="tight")
    plt.close(fig)


# ---------------------------------------------------------------- folders & photos

def is_image(p: Path) -> bool:
    return p.is_file() and p.suffix.lower() in IMG_EXT and not p.name.startswith("_")


def sync_block_folder(block) -> Path:
    """Find this block's folder by number (it may have an old name) and rename it to the current label."""
    want = BLOCKS / block["folder"]
    for d in BLOCKS.glob(f"{block['num']}-*"):
        if d.is_dir() and d != want:
            if want.exists():  # both exist: merge the old one in
                for f in d.iterdir():
                    target = want / f.name
                    if not target.exists():
                        f.rename(target)
                if not any(d.iterdir()):
                    d.rmdir()
            else:
                d.rename(want)
    want.mkdir(parents=True, exist_ok=True)
    return want


def photo_desc(stem: str) -> str:
    """What a raw file name says about the photo, minus its block number ("012 front door" -> "front-door")."""
    stem = re.sub(r"^\s*#?\s*n?\d{1,3}(?:\s+|[-_]|$)", "", stem)
    return "" if re.fullmatch(r"(img|dsc|pxl)[_-]?\d+.*", stem, re.I) or not stem.strip() else slugify(stem, 30)


def label_photos(block, folder: Path) -> int:
    """Rename photos to NNN-slug-KK[--desc].ext so every file carries its block label (and what it shows)."""
    pat = re.compile(rf"^{re.escape(block['num'])}-.+?-(\d{{2}})(?:--(.*))?$")
    photos = sorted((p for p in folder.iterdir() if is_image(p)), key=lambda p: p.name.lower())
    taken = set()
    for p in photos:
        m = pat.match(p.stem)
        if m:
            taken.add(int(m.group(1)))
    nxt = 1
    for p in photos:
        m = pat.match(p.stem)
        if m:
            k, desc = int(m.group(1)), m.group(2) or ""
        else:
            while nxt in taken:
                nxt += 1
            k, desc = nxt, photo_desc(p.stem)
            taken.add(k)
        new = folder / f"{block['num']}-{block['slug']}-{k:02d}{'--' + desc if desc else ''}{p.suffix.lower()}"
        if new != p and not new.exists():
            p.rename(new)
    return sum(1 for p in folder.iterdir() if is_image(p))


def sort_inbox(blocks_by_num) -> list[str]:
    """Move inbox photos whose name starts with a block number into that block's folder."""
    left = []
    for p in sorted(INBOX.iterdir()) if INBOX.exists() else []:
        if not is_image(p):
            continue
        m = re.match(r"^\s*#?\s*(n?\d{1,3})(?:\D|$)", p.stem, re.I)
        key = None
        if m:
            raw = m.group(1).lower()
            key = raw if raw.startswith("n") else f"{int(raw):03d}"
            if raw.startswith("n"):
                key = f"n{int(raw[1:]):02d}"
        block = blocks_by_num.get(key)
        if block is None:
            left.append(p.name)
            continue
        dest = BLOCKS / block["folder"]
        target = dest / p.name
        i = 2
        while target.exists():
            target = dest / f"{p.stem}-{i}{p.suffix}"
            i += 1
        shutil.move(str(p), str(target))
    return left


def copy_reference() -> list[dict]:
    """Copy the reference photos we already have, renamed category--label--original."""
    src_dir = REFERENCE / "commons"
    REF_OUT.mkdir(parents=True, exist_ok=True)
    credits = {}
    attr = REFERENCE / "ATTRIBUTION.md"
    if attr.exists():
        for line in attr.read_text(encoding="utf-8").splitlines():
            m = re.match(r"- \*\*(.+?)\*\* — (.+?)\. \[source\]\((.+?)\)(?: — (.*))?", line)
            if m:
                credits[m.group(1)] = {"credit": m.group(2), "source": m.group(3), "caption": m.group(4) or ""}
    out = []
    for p in sorted(src_dir.iterdir()) if src_dir.exists() else []:
        if not p.is_file():
            continue
        cat, label = REFERENCE_LABELS.get(p.name, ("unsorted", slugify(p.stem)))
        name = f"{cat}--{label}{p.suffix.lower()}"
        dest = REF_OUT / name
        if not dest.exists():
            shutil.copy2(p, dest)
        out.append({"file": name, "category": cat, "label": label, "original": p.name, **credits.get(p.name, {})})
    drone = TMP / "drone" / "flight-plan.png"
    if drone.exists():
        shutil.copy2(drone, MAPS / "drone-flight-plan.png")
    (REF_OUT / "_reference.json").write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return out


# ---------------------------------------------------------------- labels.csv

def read_labels() -> dict[str, dict]:
    if not LABELS.exists():
        return {}
    with LABELS.open(encoding="utf-8-sig", newline="") as fh:
        return {row["footprint_id"]: row for row in csv.DictReader(fh) if row.get("footprint_id")}


def write_labels(blocks, photo_counts) -> None:
    old = read_labels()
    rows = []
    for b in blocks:
        row = {c: (old.get(b["id"]) or {}).get(c, "") for c in USER_COLS}
        row.update({
            "number": b["num"], "zone": b["zone"], "footprint_id": b["id"], "map_name": b["twin_name"] or "",
            "est_floors": f"{b['floors']}{'?' if b['floors_est'] else ''}", "area_m2": b["area"],
            "photos": photo_counts.get(b["id"], 0),
        })
        rows.append(row)
    try:
        with LABELS.open("w", encoding="utf-8-sig", newline="") as fh:  # BOM so Excel reads UTF-8
            w = csv.DictWriter(fh, fieldnames=COLUMNS)
            w.writeheader()
            w.writerows(rows)
    except PermissionError:
        sys.exit(f"labels.csv is open in another program (Excel?). Close it and run again: {LABELS}")


def info_name(folder: Path) -> str | None:
    """The block name the existing _location.png was drawn with (from the last _info.txt)."""
    info = folder / "_info.txt"
    if not info.exists():
        return None
    for line in info.read_text(encoding="utf-8").splitlines():
        for prefix in ("Name: ", "Name in the twin: "):
            if line.startswith(prefix):
                return line[len(prefix):]
    return None


def write_info(block, folder: Path) -> None:
    lat, lon = to_latlon(*block["anchor"])
    (folder / "_info.txt").write_text(
        f"Block #{block['num'].lstrip('0') or '0'} ({block['num']})\n"
        f"Name: {block['name'] or '(none yet)'}\n"
        + (f"  (proposed in labels.csv, not applied to the twin yet"
           f"{'; the twin calls it ' + block['twin_name'] if block['twin_name'] else ''})\n"
           if block.get("proposed") else "")
        + f"Zone: {block['zone']}   (see ../../maps/zone-{block['zone']}.png)\n"
        f"Footprint id: {block['id']}\n"
        f"Footprint area: {block['area']} m2   Floors: {block['floors']}{' (estimated)' if block['floors_est'] else ''}\n"
        f"Centre: {lat:.6f}, {lon:.6f}\n"
        f"Google Maps: https://www.google.com/maps?q={lat:.6f},{lon:.6f}\n\n"
        "Drop this block's photos in this folder (any file name). The next build renames them\n"
        f"{block['num']}-<name>-01.jpg, -02.jpg ... Label the block in ../../labels.csv.\n",
        encoding="utf-8",
    )


# ---------------------------------------------------------------- index.html

def inbox_cards(e) -> tuple[str, int]:
    """Thumbnails of unsorted inbox photos with import_photos.py's suggestion, if any."""
    rows = {}
    csv_path = INBOX / "_photos.csv"
    if csv_path.exists():
        with csv_path.open(encoding="utf-8-sig", newline="") as fh:
            rows = {r["file"]: r for r in csv.DictReader(fh)}
    photos = sorted(p for p in INBOX.iterdir() if is_image(p)) if INBOX.exists() else []
    out = []
    for p in photos:
        r = rows.get(p.name, {})
        if r.get("suggested"):
            how = {"facing": "camera faces it", "inside": "taken inside it", "nearest": "nearest block"}.get(r["how"], r["how"])
            sug = f'suggests <b>#{e(r["suggested"].lstrip("0") or "0")}</b> {e(r.get("suggested_name", ""))} <small>({e(how)}, {e(r.get("distance_m", ""))} m)</small>'
        elif r.get("how"):
            sug = f'<small>{e("no GPS in the photo" if r["how"] == "no GPS" else "no block nearby")}</small>'
        else:
            sug = ""
        chosen = f' · block: <b>{e(r["block"])}</b>' if r.get("block") else ""
        out.append(f'<figure><a href="inbox/{e(p.name)}"><img loading="lazy" src="inbox/{e(p.name)}" alt=""></a>'
                   f'<figcaption><b>{e(p.stem)}</b>{chosen}<br>{sug}</figcaption></figure>')
    return "".join(out), len(photos)


def place_cards(e) -> tuple[str, int]:
    """Non-building places (ground, gate, kiosks, bridges...) sorted by tools/sort_labelled_photos.py."""
    meta = {}
    if (PLACES / "_places.json").exists():
        meta = {p["slug"]: p for p in json.loads((PLACES / "_places.json").read_text(encoding="utf-8"))}
    out = []
    for d in sorted(p for p in PLACES.iterdir() if p.is_dir()) if PLACES.exists() else []:
        photos = sorted(f for f in d.iterdir() if is_image(f))
        m = meta.get(d.name, {})
        thumbs = "".join(f'<a href="places/{e(d.name)}/{e(f.name)}"><img loading="lazy" src="places/{e(d.name)}/{e(f.name)}" alt=""></a>'
                         for f in photos[:6])
        loc = (f'<a class="loc" href="places/{e(d.name)}/_location.png"><img loading="lazy" src="places/{e(d.name)}/_location.png" alt=""></a>'
               if (d / "_location.png").exists() else "")
        note = f'<small>{e(m.get("evidence", ""))}</small>' if m.get("evidence") else ""
        out.append(f'<article class="card place">{loc}<div class="meta"><b>{e(m.get("subject", d.name))}</b>'
                   f'<small>{len(photos)} photo(s) · <a href="places/{e(d.name)}/">open folder</a></small>{note}</div>'
                   f'<div class="thumbs">{thumbs}</div></article>')
    return "".join(out), len(out)


def write_index(blocks, refs, photo_files, inbox_left):
    e = html.escape
    inbox_html, inbox_n = inbox_cards(e)
    places_html, places_n = place_cards(e)
    named = sum(1 for b in blocks if b["name"] and not b.get("proposed"))
    proposed_n = sum(1 for b in blocks if b.get("proposed"))
    with_photos = sum(1 for b in blocks if photo_files.get(b["id"]))
    cards = []
    for b in blocks:
        photos = photo_files.get(b["id"], [])
        thumbs = "".join(f'<a href="{e(p)}"><img loading="lazy" src="{e(p)}" alt=""></a>' for p in photos[:6])
        more = f'<span class="more">+{len(photos) - 6}</span>' if len(photos) > 6 else ""
        cls = "card" + (" proposed" if b.get("proposed") else " named" if b["name"] else "") + (" has-photos" if photos else "")
        cards.append(f"""<article class="{cls}" data-zone="{b['zone']}" data-search="{e((b['num'] + ' ' + (b['name'] or '')).lower())}">
  <a class="loc" href="blocks/{e(b['folder'])}/_location.png"><img loading="lazy" src="blocks/{e(b['folder'])}/_location.png" alt="location of #{e(b['num'])}"></a>
  <div class="meta"><b>#{e(b['num'].lstrip('0') or '0')}</b> <span>{e(b['name'] or 'needs a name')}</span>{' <span class="prop">proposed' + (f' (twin says: {e(b["twin_name"])})' if b["twin_name"] else '') + '</span>' if b.get("proposed") else ''}
  <small>zone {b['zone']} · {b['area']} m² · {b['floors']}{'?' if b['floors_est'] else ''} floors · {len(photos)} photo(s) ·
  <a href="blocks/{e(b['folder'])}/">open folder</a></small></div>
  <div class="thumbs">{thumbs}{more}</div>
</article>""")
    ref_cards = "".join(
        f'<figure><a href="reference/{e(r["file"])}"><img loading="lazy" src="reference/{e(r["file"])}" alt=""></a>'
        f'<figcaption><b>{e(r["category"])}</b> {e(r["label"])}<br><small>{e(r.get("caption", ""))} · {e(r.get("credit", ""))}</small></figcaption></figure>'
        for r in refs
    )
    inbox_note = (f'<p class="warn">{len(inbox_left)} photo(s) in inbox/ have no block number in their name: '
                  f'{e(", ".join(inbox_left[:8]))}{"…" if len(inbox_left) > 8 else ""}</p>') if inbox_left else ""
    page = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>UPES Bidholi blueprint</title>
<style>
:root {{ color-scheme: light dark; --bg:#f6f4ef; --fg:#1d1b18; --muted:#6c675f; --card:#fff; --line:#e3ded4; --ok:#3f8f5a; --todo:#e8a15e; }}
@media (prefers-color-scheme: dark) {{ :root {{ --bg:#15171a; --fg:#ece8e1; --muted:#9a948a; --card:#1e2125; --line:#2d3136; }} }}
* {{ box-sizing: border-box; }}
body {{ margin:0; font:14px/1.45 system-ui, sans-serif; background:var(--bg); color:var(--fg); }}
header {{ position:sticky; top:0; z-index:2; background:var(--bg); border-bottom:1px solid var(--line); padding:12px 20px; display:flex; gap:16px; flex-wrap:wrap; align-items:center; }}
h1 {{ font-size:18px; margin:0 12px 0 0; }} h2 {{ font-size:16px; margin:28px 20px 10px; }}
.stat {{ color:var(--muted); }} .stat b {{ color:var(--fg); }}
input, select {{ font:inherit; padding:6px 10px; border-radius:8px; border:1px solid var(--line); background:var(--card); color:var(--fg); }}
.maps {{ display:grid; grid-template-columns:2fr 1fr 1fr; gap:10px; padding:0 20px; }}
.maps img {{ width:100%; border-radius:8px; border:1px solid var(--line); background:#fff; }}
.grid {{ display:grid; grid-template-columns:repeat(auto-fill,minmax(330px,1fr)); gap:12px; padding:0 20px 20px; }}
.card {{ background:var(--card); border:1px solid var(--line); border-left:4px solid var(--todo); border-radius:10px; padding:10px; }}
.card.named {{ border-left-color:var(--ok); }}
.card.proposed {{ border-left-color:#3b6fb6; }} .card.place {{ border-left-color:#8e44ad; }}
.prop {{ color:#3b6fb6; font-size:12px; }}
.loc img {{ width:100%; border-radius:6px; display:block; background:#fff; }}
.meta {{ margin:8px 0 6px; }} .meta b {{ font-size:16px; margin-right:4px; }} .meta small {{ display:block; color:var(--muted); }}
.thumbs {{ display:flex; gap:6px; flex-wrap:wrap; align-items:center; }}
.thumbs img {{ width:72px; height:72px; object-fit:cover; border-radius:6px; }}
.more {{ color:var(--muted); }}
.refs {{ display:grid; grid-template-columns:repeat(auto-fill,minmax(220px,1fr)); gap:12px; padding:0 20px 40px; }}
.refs img {{ width:100%; height:150px; object-fit:cover; border-radius:8px; }}
.refs figure {{ margin:0; }} .refs small {{ color:var(--muted); }}
.hint {{ margin:0 20px 12px; color:var(--muted); }}
.warn {{ margin:12px 20px; padding:10px 12px; border-radius:8px; background:#f7e3c4; color:#5b3a07; }}
.hide {{ display:none; }}
</style></head><body>
<header><h1>UPES Bidholi blueprint</h1>
<span class="stat"><b>{len(blocks)}</b> buildings · <b>{named}</b> named · <b>{proposed_n}</b> proposed · <b>{with_photos}</b> with photos</span>
<input id="q" placeholder="Find #12 or a name" aria-label="Find a block">
<select id="z" aria-label="Zone"><option value="">All zones</option><option>A1</option><option>A2</option><option>B1</option><option>B2</option></select>
<select id="f" aria-label="Filter"><option value="">All</option><option value="todo">Needs a name</option><option value="nophoto">No photos yet</option></select>
</header>
{inbox_note}
{f'<h2>Inbox: {inbox_n} photo(s) to sort</h2><p class="hint">Either rename a photo by what it shows (<code>block 9 front.jpg</code>, <code>main gate.jpg</code>) and run <code>python tools/sort_labelled_photos.py</code>, or fill the <code>block</code> column in <code>inbox/_photos.csv</code> and run <code>python tools/import_photos.py --apply</code>. Then <code>python tools/build_blueprint.py</code>. Where each photo was taken: <a href="maps/photo-positions.png">maps/photo-positions.png</a>.</p><div class="refs">{inbox_html}</div>' if inbox_n else ''}
<h2>Maps</h2>
<div class="maps"><a href="maps/campus-map.png"><img src="maps/campus-map.png" alt="numbered campus map"></a>
<div><a href="maps/zone-A1.png"><img src="maps/zone-A1.png" alt="zone A1"></a><a href="maps/zone-B1.png"><img src="maps/zone-B1.png" alt="zone B1"></a></div>
<div><a href="maps/zone-A2.png"><img src="maps/zone-A2.png" alt="zone A2"></a><a href="maps/zone-B2.png"><img src="maps/zone-B2.png" alt="zone B2"></a></div></div>
<h2>Blocks</h2>
<div class="grid" id="grid">{"".join(cards)}</div>
{f'<h2>Places ({places_n})</h2><p class="hint">Spots that are not one building: the gate, ground, kiosks, bridges and paths. Blue dots on each map = where the photos were taken.</p><div class="grid">{places_html}</div>' if places_n else ''}
<h2>Reference photos we already have</h2>
<div class="refs">{ref_cards}</div>
<script>
const q = document.getElementById('q'), z = document.getElementById('z'), f = document.getElementById('f');
function run() {{
  const t = q.value.trim().toLowerCase().replace('#', '');
  for (const c of document.querySelectorAll('.card')) {{
    const ok = (!t || c.dataset.search.includes(t) || c.dataset.search.startsWith(t.padStart(3, '0')))
      && (!z.value || c.dataset.zone === z.value)
      && (f.value !== 'todo' || !c.classList.contains('named'))
      && (f.value !== 'nophoto' || !c.classList.contains('has-photos'));
    c.classList.toggle('hide', !ok);
  }}
}}
for (const el of [q, z, f]) el.addEventListener('input', run);
</script></body></html>
"""
    (BP / "index.html").write_text(page, encoding="utf-8")


# ---------------------------------------------------------------- main

def main():
    redraw = "--redraw" in sys.argv
    geo, blocks, bounds = load_blocks()
    for d in (BP, BLOCKS, INBOX, MAPS, REF_OUT):
        d.mkdir(parents=True, exist_ok=True)

    # the overview maps colour and name every block, so redraw them whenever any label changes
    sig = hashlib.sha1(json.dumps([(b["num"], b["name"]) for b in blocks]).encode()).hexdigest()
    sig_file = MAPS / ".labels-signature"
    if not sig_file.exists() or sig_file.read_text().strip() != sig:
        redraw_maps = True
    else:
        redraw_maps = redraw
    if redraw_maps or not (MAPS / "campus-map.png").exists():
        draw_campus_map(geo, blocks, bounds, MAPS / "campus-map.png")
        say("  drew maps/campus-map.png")
    for z in ("A1", "A2", "B1", "B2"):
        if redraw_maps or not (MAPS / f"zone-{z}.png").exists():
            draw_zone_map(geo, blocks, bounds, z, MAPS / f"zone-{z}.png")
    sig_file.write_text(sig)
    by_num = {b["num"]: b for b in blocks}

    # folders first (renames follow labels), then inbox, then photo names
    for b in blocks:
        sync_block_folder(b)
    inbox_left = sort_inbox(by_num)

    photo_counts, photo_files, drawn = {}, {}, 0
    for b in blocks:
        folder = BLOCKS / b["folder"]
        loc = folder / "_location.png"
        if redraw or not loc.exists() or info_name(folder) != (b["name"] or "(none yet)"):
            draw_location(geo, blocks, bounds, b, loc)
            drawn += 1
        write_info(b, folder)
        photo_counts[b["id"]] = label_photos(b, folder)
        photo_files[b["id"]] = sorted(f"blocks/{b['folder']}/{p.name}" for p in folder.iterdir() if is_image(p))

    refs = copy_reference()
    write_labels(blocks, photo_counts)
    write_index(blocks, refs, photo_files, inbox_left)
    named = sum(1 for b in blocks if b["name"])
    say(f"Blueprint: {len(blocks)} blocks ({named} named), {sum(photo_counts.values())} photos, "
        f"{len(refs)} reference images, {drawn} location maps drawn.")
    if inbox_left:
        say(f"  {len(inbox_left)} inbox photo(s) have no block number in the name and were left in inbox/.")
    say(f"  Open {BP / 'index.html'}")


if __name__ == "__main__":
    main()
