"""
Link backend buildings to their 3D footprints in upes-twin.

The twin identifies each block by a footprint id (web/data/geo.generated.json, or "add-..." for
blocks drawn in the editor). twin_links.json maps backend building codes to those ids:

    { "links": { "ACA": "22d260b4-a282-45d7-a9eb-654894c4592d", ... } }

Usage (from backend/):
    python -m scripts.link_twin            apply twin_links.json to the database
    python -m scripts.link_twin --list     list the named footprints you can link to

A code that isn't in the database, or an id that isn't a footprint, is reported and skipped.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, ".")

BACKEND = Path(__file__).resolve().parent.parent
WEB_DATA = BACKEND.parent / "web" / "data"
LINKS_FILE = BACKEND / "twin_links.json"


def twin_footprints() -> dict[str, dict]:
    """id -> {name, onCampus} for every footprint, with editor names and added blocks applied."""
    geo = json.loads((WEB_DATA / "geo.generated.json").read_text(encoding="utf-8"))
    ov_path = WEB_DATA / "campus.overrides.json"
    ov = json.loads(ov_path.read_text(encoding="utf-8")) if ov_path.exists() else {}
    out = {b["id"]: {"name": b.get("name"), "onCampus": b.get("onCampus", False)} for b in geo["buildings"]}
    for bid, edit in (ov.get("buildings") or {}).items():
        if bid in out and isinstance(edit, dict):
            if edit.get("deleted"):
                out.pop(bid)
            elif edit.get("name"):
                out[bid]["name"] = edit["name"]
    for added in ov.get("added") or []:
        if isinstance(added, dict) and added.get("id") and not added.get("deleted"):
            out[added["id"]] = {"name": added.get("name"), "onCampus": True}
    return out


def load_links() -> dict[str, str]:
    if not LINKS_FILE.exists():
        return {}
    return dict(json.loads(LINKS_FILE.read_text(encoding="utf-8")).get("links") or {})


def apply_links(db) -> int:
    """Set buildings.twin_ref from twin_links.json. Returns how many buildings are linked."""
    from app.models import Building

    links = load_links()
    if not links:
        return 0
    try:
        known = twin_footprints()
    except FileNotFoundError:
        print("  (twin data not found next to backend/; skipping footprint links)")
        return 0
    linked = 0
    for code, ref in links.items():
        b = db.query(Building).filter(Building.code == code).first()
        if b is None:
            print(f"  skip {code}: no building with that code")
            continue
        if ref not in known:
            print(f"  skip {code}: {ref} is not a footprint in the twin")
            continue
        clash = db.query(Building).filter(Building.twin_ref == ref, Building.id != b.id).first()
        if clash is not None:
            print(f"  skip {code}: {ref} is already linked to {clash.code}")
            continue
        b.twin_ref = ref
        linked += 1
    db.flush()
    return linked


def main() -> None:
    parser = argparse.ArgumentParser(description="Link backend buildings to upes-twin footprints")
    parser.add_argument("--list", action="store_true", help="List named footprints and exit")
    args = parser.parse_args()

    if args.list:
        named = sorted(
            ((v["name"], k, v["onCampus"]) for k, v in twin_footprints().items() if v["name"]),
            key=lambda t: (not t[2], t[0].lower()),
        )
        for name, ref, on_campus in named:
            print(f"{ref}  {'campus ' if on_campus else 'outside'}  {name}")
        print(f"\n{len(named)} named footprints. Unnamed ones: label them in the twin editor first.")
        return

    from app.database import SessionLocal

    db = SessionLocal()
    try:
        n = apply_links(db)
        db.commit()
        print(f"Linked {n} building(s). Restart not needed; the twin picks it up within 15 s.")
    finally:
        db.close()


if __name__ == "__main__":
    main()
