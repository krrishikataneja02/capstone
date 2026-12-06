"""Apply blueprint/labels.csv to the twin (web/data/campus.overrides.json) and the backend links
(backend/twin_links.json).

For each row with something typed in the user columns:
  name, type, floors, schools, facilities, aliases, notes -> the building's editor override
  backend_code                                           -> twin_links.json (backend code -> footprint id)
Empty cells change nothing, so labels made in the editor survive. To clear a field, use the editor.
The previous overrides file is backed up to .tmp/overrides-backup-<time>.json first.

    python tools/apply_blueprint.py            apply
    python tools/apply_blueprint.py --dry-run  show what would change, write nothing

Afterwards run build_blueprint.py again: folders and photo names pick up the new names.
"""
from __future__ import annotations

import csv
import json
import re
import shutil
import sys
import time

from config import ROOT, TMP, WEB_DATA

LABELS = ROOT / "blueprint" / "labels.csv"
OVERRIDES = WEB_DATA / "campus.overrides.json"
LINKS = ROOT / "backend" / "twin_links.json"

# twin kinds (web/js/geo.js KINDS) and the words people are likely to type for them
KIND_WORDS = {
    "academic": ["academic", "academic block", "block", "classroom", "classrooms", "lab", "labs", "school", "department"],
    "admin": ["admin", "administration", "office", "offices"],
    "hostel": ["hostel", "hostels", "residence", "dorm"],
    "food": ["food", "cafe", "cafeteria", "canteen", "mess", "food court", "restaurant"],
    "library": ["library"],
    "sports": ["sports", "gym", "court", "stadium", "pool"],
    "medical": ["medical", "health", "clinic", "hospital"],
    "hall": ["hall", "auditorium", "seminar hall"],
    "utility": ["utility", "generator", "substation", "pump", "store", "parking", "guard", "security"],
    "other": ["other"],
}
WORD_TO_KIND = {w: k for k, ws in KIND_WORDS.items() for w in ws}


def say(msg: str) -> None:
    print(msg.encode("ascii", "replace").decode("ascii"))


def split_list(cell: str) -> list[str]:
    return [p.strip() for p in re.split(r"[;,|]", cell or "") if p.strip()]


def row_changes(row: dict, problems: list[str]) -> dict:
    tag = f"#{row['number']}"
    ch: dict = {}
    if row.get("name", "").strip():
        ch["name"] = row["name"].strip()
    if row.get("type", "").strip():
        kind = WORD_TO_KIND.get(row["type"].strip().lower())
        if kind:
            ch["kind"] = kind
        else:
            problems.append(f"{tag}: type '{row['type']}' not understood (use: {', '.join(KIND_WORDS)})")
    if row.get("floors", "").strip():
        try:
            floors = int(float(row["floors"]))
            if not 1 <= floors <= 40:
                raise ValueError
            ch["floors"] = floors
        except ValueError:
            problems.append(f"{tag}: floors '{row['floors']}' should be a whole number 1-40")
    for col in ("schools", "facilities", "aliases"):
        if row.get(col, "").strip():
            ch[col] = split_list(row[col])
    if row.get("notes", "").strip():
        ch["notes"] = row["notes"].strip()
    return ch


def main():
    dry = "--dry-run" in sys.argv
    if not LABELS.exists():
        sys.exit("No blueprint/labels.csv yet. Run tools/build_blueprint.py first.")
    with LABELS.open(encoding="utf-8-sig", newline="") as fh:
        rows = list(csv.DictReader(fh))

    geo = json.loads((WEB_DATA / "geo.generated.json").read_text(encoding="utf-8"))
    anchors = {b["id"]: b["anchor"] for b in geo["buildings"]}
    ov = json.loads(OVERRIDES.read_text(encoding="utf-8"))
    ov.setdefault("buildings", {})
    added = {a["id"]: a for a in ov.get("added") or [] if a.get("id")}
    links_doc = json.loads(LINKS.read_text(encoding="utf-8")) if LINKS.exists() else {"links": {}}
    links = links_doc.setdefault("links", {})

    problems: list[str] = []
    edited, linked = 0, 0
    for row in rows:
        fid = row.get("footprint_id", "").strip()
        if not fid:
            continue
        ch = row_changes(row, problems)
        if ch:
            if fid in added:  # an editor-drawn block keeps its fields on the "added" entry
                before = {k: added[fid].get(k) for k in ch}
                target = added[fid]
            elif fid in anchors:
                before = {k: ov["buildings"].get(fid, {}).get(k) for k in ch}
                target = ov["buildings"].setdefault(fid, {})
                target["anchor"] = anchors[fid]  # lets the label re-attach after a data refresh
            else:
                problems.append(f"#{row['number']}: footprint {fid} no longer exists (rebuild the blueprint)")
                continue
            diff = {k: v for k, v in ch.items() if before.get(k) != v}
            if diff:
                edited += 1
                say(f"  #{row['number']}: " + ", ".join(f"{k}={v}" for k, v in diff.items()))
                target.update(diff)
        code = row.get("backend_code", "").strip().upper()
        if code:
            if not re.fullmatch(r"[A-Z0-9_-]{1,50}", code):
                problems.append(f"#{row['number']}: backend_code '{code}' should be letters/digits only")
            elif links.get(code) != fid:
                other = next((c for c, f in links.items() if f == fid and c != code), None)
                if other:
                    problems.append(f"#{row['number']}: footprint already linked to backend code {other}")
                else:
                    links[code] = fid
                    linked += 1
                    say(f"  #{row['number']}: backend {code} -> {fid}")

    for p in problems:
        say(f"  ! {p}")
    if dry:
        say(f"Dry run: {edited} block(s) and {linked} link(s) would change. Nothing written.")
        return
    if edited:
        TMP.mkdir(exist_ok=True)
        shutil.copy2(OVERRIDES, TMP / f"overrides-backup-{time.strftime('%Y%m%d-%H%M%S')}.json")
        tmp = OVERRIDES.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(ov, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        tmp.replace(OVERRIDES)
    if linked:
        LINKS.write_text(json.dumps(links_doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    say(f"Applied: {edited} block(s) labelled, {linked} backend link(s). "
        "Reload the twin; restart the backend for new links; run build_blueprint.py to rename folders.")


if __name__ == "__main__":
    main()
