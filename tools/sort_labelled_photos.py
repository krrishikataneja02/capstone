"""Sort inbox photos you have renamed by what they show ("BLOCK7 ENTRANCE.jpg", "main_gate.jpg").

    python tools/sort_labelled_photos.py [--originals E:\\upes-photos\\<batch>] [--dry-run]
    python tools/build_blueprint.py        # afterwards: moves block photos into their folders, redraws maps

How a renamed photo is understood: blueprint/subjects.csv. Each row has
    pattern     a regex matched against the file name (case-insensitive); the first matching row wins
    subject     what the photo shows ("Block 9", "Main Gate")
    target      a block number (001) when we know its footprint, or "place" for things that aren't one building
    type        twin building type for blocks (academic, food, admin...)
    confidence  high / medium / low: how sure the footprint match is (from photo GPS + compass heading)
    evidence    why, shown on the blueprint page and copied into labels.csv notes
Edit subjects.csv to fix a footprint, then run this again (photos already sorted stay where they are; move them back
to inbox/ if a block number was wrong).

What it does:
  1. re-links renamed photos to their GPS rows in inbox/_photos.csv (renaming broke the link) by matching
     thumbnails against the originals;
  2. block photos -> renamed "NNN <your name>.jpg" in the inbox, so build_blueprint.py files them under that block;
  3. place photos -> blueprint/places/<place>/<place>-KK--<your name>.jpg, with a _location.png showing where
     each was taken and which way it faced;
  4. block subjects -> labels.csv name/type/notes (only cells you left empty). These are *proposed*: the twin
     changes only when you run apply_blueprint.py.
"""
from __future__ import annotations

import csv
import gc
import json
import math
import re
import shutil
import sys
from pathlib import Path

from PIL import Image, ImageOps

sys.path.insert(0, str(Path(__file__).parent))
from build_blueprint import BP, INBOX, LABELS, PLACES, draw_base, is_image, load_blocks, say, slugify  # noqa: E402
from config import to_local  # noqa: E402
from import_photos import CSV_PATH, read_rows, write_rows  # noqa: E402

SUBJECTS = BP / "subjects.csv"
RAW = re.compile(r"^(img|dsc|pxl)[_-]?\d+$", re.I)
NUMBERED = re.compile(r"^\s*#?\s*n?\d{1,3}(\s|[-_]|$)")


def thumb_sig(path: Path, big: bool) -> tuple[list[int], bool]:
    with Image.open(path) as im:
        if big:
            im.draft("RGB", (1008, 756))  # decode a reduced JPEG: fast, low memory
        im = ImageOps.exif_transpose(im)
        return list(im.convert("L").resize((24, 24)).getdata()), im.size[0] > im.size[1]


def relink(rows: dict, originals: Path | None) -> int:
    """Point rows whose file was renamed at the new name, by thumbnail match against the originals."""
    present = {p.name for p in INBOX.iterdir()}
    lost = [r for r in rows.values() if r["file"] not in present and not r.get("target")]
    fresh = [p for p in INBOX.iterdir() if is_image(p) and p.name not in rows and not RAW.match(p.stem)]
    if not lost or not fresh:
        return 0
    sigs = {}
    for r in lost:
        src = Path(r["source"]) if r.get("source") else (originals / (Path(r["file"]).stem + ".JPG") if originals else None)
        if src and src.exists():
            sigs[r["file"]] = thumb_sig(src, True)
            gc.collect()
    if not sigs:
        say("  ! renamed photos found, but no originals to match them against (use --originals)")
        return 0
    linked = 0
    for p in fresh:
        s, land = thumb_sig(p, False)
        cands = [(sum(abs(a - b) for a, b in zip(s, o[0])), k) for k, o in sigs.items() if o[1] == land]
        if not cands:
            continue
        score, key = min(cands)
        if score > 400:  # nothing close enough: a photo from somewhere else
            continue
        row = rows.pop(key)
        row["file"], row["label"] = p.name, p.stem
        rows[p.name] = row
        sigs.pop(key)
        linked += 1
    return linked


def load_subjects() -> list[dict]:
    with SUBJECTS.open(encoding="utf-8-sig", newline="") as fh:
        return [r for r in csv.DictReader(fh) if r.get("pattern")]


def subject_for(stem: str, subjects: list[dict]) -> dict | None:
    return next((s for s in subjects if re.search(s["pattern"], stem, re.I)), None)


def next_index(folder: Path, slug: str) -> int:
    used = {int(m.group(1)) for f in folder.iterdir() if (m := re.match(rf"^{re.escape(slug)}-(\d{{2}})", f.name))}
    k = 1
    while k in used:
        k += 1
    return k


def update_labels(proposals: dict[str, dict]) -> int:
    """Fill empty name/type/aliases/evidence cells in labels.csv for blocks identified from photos."""
    if not proposals or not LABELS.exists():
        return 0
    with LABELS.open(encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh)
        cols, rows = list(reader.fieldnames), list(reader)
    if "evidence" not in cols:
        cols.insert(cols.index("notes") + 1, "evidence")
    changed = 0
    for r in rows:
        s = proposals.get(r["number"])
        if not s:
            continue
        before = dict(r)
        r["name"] = r["name"] or s["subject"]
        r["type"] = r["type"] or s.get("type", "")
        if not r.get("evidence"):  # internal reasoning: never applied to the twin
            r["evidence"] = f"From photo labels, footprint match {s.get('confidence') or '?'}: {s.get('evidence', '')}"
        if not r["aliases"] and r.get("map_name") and r["map_name"].lower() != s["subject"].lower():
            r["aliases"] = r["map_name"]  # keep the old map name searchable
        changed += r != before
    try:
        with LABELS.open("w", encoding="utf-8-sig", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=cols)
            w.writeheader()
            w.writerows(rows)
    except PermissionError:
        sys.exit("labels.csv is open in another program (Excel?). Close it and run again.")
    return changed


def draw_place(place: dict, geo, blocks, bounds, out: Path) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    pts = [p for p in place["photos"] if p.get("x") is not None]
    if not pts:
        return
    cx = sum(p["x"] for p in pts) / len(pts)
    cy = sum(p["y"] for p in pts) / len(pts)
    fig, (a1, a2) = plt.subplots(1, 2, figsize=(12, 6), dpi=100)
    for ax, half in ((a1, None), (a2, 70)):
        draw_base(ax, geo, blocks, fontsize=8, names=False, numbers=half is not None)
        for p in pts:
            ax.plot(p["x"], p["y"], "o", ms=5 if half else 4, color="#1565c0", zorder=9)
            if p.get("heading") not in (None, ""):
                t = math.radians(float(p["heading"]))
                ln = 18 if half else 30
                ax.annotate("", xy=(p["x"] + ln * math.sin(t), p["y"] + ln * math.cos(t)), xytext=(p["x"], p["y"]),
                            arrowprops=dict(arrowstyle="->", color="#1565c0", lw=1.2), zorder=9)
        if half:
            ax.set_xlim(cx - half, cx + half)
            ax.set_ylim(cy - half, cy + half)
        else:
            x0, x1, y0, y1 = bounds
            ax.set_xlim(min(x0, cx) - 30, max(x1, cx) + 30)
            ax.set_ylim(min(y0, cy) - 30, max(y1, cy) + 30)
        ax.set_aspect("equal")
        ax.set_xticks([])
        ax.set_yticks([])
    a1.set_title("Whole campus (blue = where the photos were taken)", fontsize=10)
    a2.set_title(f"{place['subject']}  ({len(pts)} photo(s), arrows = facing)", fontsize=11)
    fig.savefig(out, bbox_inches="tight")
    plt.close(fig)


def main() -> None:
    dry = "--dry-run" in sys.argv
    originals = None
    if "--originals" in sys.argv:
        originals = Path(sys.argv[sys.argv.index("--originals") + 1])
    rows = read_rows()
    linked = relink(rows, originals)
    subjects = load_subjects()
    geo, blocks, bounds = load_blocks()
    nums = {b["num"] for b in blocks}

    to_block, to_place, unknown = [], [], []
    for p in sorted(INBOX.iterdir()):
        if not is_image(p) or RAW.match(p.stem) or NUMBERED.match(p.stem):
            continue
        s = subject_for(p.stem, subjects)
        if s is None:
            unknown.append(p.name)
        elif s["target"] != "place" and s["target"] in nums:
            to_block.append((p, s))
        elif s["target"] == "place":
            to_place.append((p, s))
        else:
            unknown.append(f"{p.name} (subjects.csv target '{s['target']}' is not a block number)")

    say(f"Re-linked {linked} renamed photo(s) to their GPS data.")
    say(f"  {len(to_block)} photo(s) -> blocks, {len(to_place)} -> places, {len(unknown)} not understood.")
    for u in unknown:
        say(f"  ? {u}  (add a pattern for it in subjects.csv)")
    if dry:
        for p, s in to_block + to_place:
            say(f"    {p.name}  ->  {s['subject']} [{s['target']}]")
        say("Dry run: nothing moved.")
        return

    proposals = {}
    for p, s in to_block:
        new = INBOX / f"{s['target']} {p.name}"
        p.rename(new)
        row = rows.pop(p.name, None)
        if row:
            row.update(file=new.name, subject=s["subject"], target=s["target"])
            rows[new.name] = row
        proposals[s["target"]] = s

    PLACES.mkdir(exist_ok=True)
    meta_path = PLACES / "_places.json"
    places = {m["slug"]: m for m in json.loads(meta_path.read_text(encoding="utf-8"))} if meta_path.exists() else {}
    for p, s in to_place:
        slug = slugify(s["subject"])
        folder = PLACES / slug
        folder.mkdir(exist_ok=True)
        dest = folder / f"{slug}-{next_index(folder, slug):02d}--{slugify(p.stem, 30)}.jpg"
        shutil.move(str(p), str(dest))
        row = rows.get(p.name) or {}
        place = places.setdefault(slug, {"slug": slug, "subject": s["subject"], "photos": []})
        place["evidence"] = s.get("evidence", "")
        x = y = None
        if row.get("lat"):
            x, y = to_local(float(row["lat"]), float(row["lon"]))
        place["photos"].append({"file": dest.name, "label": p.stem, "x": x, "y": y,
                                "heading": row.get("heading", ""), "lat": row.get("lat", ""), "lon": row.get("lon", "")})
        if row:
            rows.pop(p.name)
            row.update(file=f"places/{slug}/{dest.name}", subject=s["subject"], target="place")
            rows[row["file"]] = row
    for slug, place in places.items():
        draw_place(place, geo, blocks, bounds, PLACES / slug / "_location.png")
    meta_path.write_text(json.dumps(list(places.values()), indent=1, ensure_ascii=False) + "\n", encoding="utf-8")

    labelled = update_labels(proposals)
    write_rows(list(rows.values()))
    say(f"Done: {len(to_block)} block photo(s) marked, {len(to_place)} moved to places/ ({len(places)} places), "
        f"{labelled} block(s) given a proposed name in labels.csv.")
    say("Next: python tools/build_blueprint.py")


if __name__ == "__main__":
    main()
