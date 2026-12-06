"""Import a batch of campus photos into blueprint/inbox/ and suggest which block each one shows.

    python tools/import_photos.py <folder of originals>     resize into the inbox + suggestions
    python tools/import_photos.py --apply                   move photos whose `block` cell is filled

Import:
  - each photo is rotated upright, resized to 2048 px on the long side and saved as JPEG in blueprint/inbox/
    (keeps the original file name). Originals stay where they are; keep them OUTSIDE OneDrive (E:\\upes-photos).
  - the copy has no EXIF, so no GPS goes into OneDrive or anywhere it might be shared.
  - from the original's GPS position and compass heading it guesses the block: the first campus footprint
    a 150 m line from the camera, pointing the way the phone faced, runs into. Without a heading, it takes the
    nearest footprint within 40 m. iPhone GPS is often 5-15 m off, so treat it as a suggestion.
  - writes blueprint/inbox/_photos.csv (one row per photo) and maps/photo-positions.png (where each
    photo was taken and which way it faced).

Labelling: in _photos.csv fill the `block` column with a block number (12 or #12), `y` to accept the
suggestion, or `skip` for photos that don't show a block. Then `--apply` renames those photos "012 IMG_5134.jpg";
the next build_blueprint.py run moves them into their block folders and renames them properly.
"""
from __future__ import annotations

import csv
import math
import re
import sys
from pathlib import Path

from PIL import Image, ImageOps
from shapely.geometry import LineString, Point, Polygon

from config import ROOT, to_local

sys.path.insert(0, str(Path(__file__).parent))
from build_blueprint import BP, INBOX, MAPS, load_blocks, say  # noqa: E402

CSV_PATH = INBOX / "_photos.csv"
COLUMNS = ["file", "block", "suggested", "suggested_name", "how", "distance_m", "heading", "gps_error_m",
           "taken", "lat", "lon", "note", "label", "subject", "target", "source"]
MAX_SIDE = 2048
RAY_M = 150
NEAR_M = 40


def ratio(v) -> float:
    try:
        return float(v)
    except TypeError:
        return v[0] / v[1]


def read_exif(img: Image.Image) -> dict:
    exif = img.getexif()
    gps = exif.get_ifd(0x8825)
    sub = exif.get_ifd(0x8769)
    out = {"taken": (sub.get(36867) or exif.get(306) or "").replace(":", "-", 2)}
    try:
        lat = sum(ratio(x) / 60 ** i for i, x in enumerate(gps[2])) * (-1 if gps.get(1) == "S" else 1)
        lon = sum(ratio(x) / 60 ** i for i, x in enumerate(gps[4])) * (-1 if gps.get(3) == "W" else 1)
        out.update(lat=round(lat, 7), lon=round(lon, 7))
    except (KeyError, TypeError, ZeroDivisionError):
        pass
    if 17 in gps:
        out["heading"] = round(ratio(gps[17]) % 360, 1)
    if 31 in gps:
        out["gps_error_m"] = round(ratio(gps[31]), 1)
    return out


def suggest(x: float, y: float, heading: float | None, shapes) -> tuple[dict | None, str, float | None]:
    """(block, how, distance) for a camera at local (x, y) facing `heading` degrees from north."""
    cam = Point(x, y)
    for b, poly in shapes:  # standing inside a footprint: that's the block
        if poly.contains(cam):
            return b, "inside", 0.0
    if heading is not None:
        t = math.radians(heading)
        ray = LineString([(x, y), (x + RAY_M * math.sin(t), y + RAY_M * math.cos(t))])
        best = None
        for b, poly in shapes:
            if ray.intersects(poly):
                d = cam.distance(poly)
                if best is None or d < best[2]:
                    best = (b, "facing", d)
        if best:
            return best[0], best[1], round(best[2], 1)
    near = min(((b, cam.distance(poly)) for b, poly in shapes), key=lambda t: t[1], default=None)
    if near and near[1] <= NEAR_M:
        return near[0], "nearest", round(near[1], 1)
    return None, "none", None


def import_folder(src: Path) -> None:
    _, blocks, _ = load_blocks()
    shapes = [(b, Polygon(b["poly"]).buffer(0)) for b in blocks]
    INBOX.mkdir(parents=True, exist_ok=True)
    old = read_rows()
    rows, made = [], 0
    files = sorted(p for p in src.iterdir() if p.suffix.lower() in {".jpg", ".jpeg", ".png"})
    for p in files:
        dest = INBOX / (p.stem + ".jpg")
        with Image.open(p) as im:
            meta = read_exif(im)
            if not dest.exists():
                im2 = ImageOps.exif_transpose(im).convert("RGB")
                im2.thumbnail((MAX_SIDE, MAX_SIDE), Image.LANCZOS)
                im2.save(dest, "JPEG", quality=85, optimize=True)  # no exif= : GPS is not copied
                made += 1
        row = {c: "" for c in COLUMNS}
        row.update({k: meta.get(k, "") for k in ("taken", "lat", "lon", "heading", "gps_error_m")})
        row["file"] = dest.name
        row["source"] = str(p.resolve())  # lets sort_labelled_photos.py re-link the photo after you rename it
        if "lat" in meta:
            x, y = to_local(meta["lat"], meta["lon"])
            b, how, d = suggest(x, y, meta.get("heading"), shapes)
            row.update(how=how, distance_m=d if d is not None else "")
            if b:
                row.update(suggested=b["num"], suggested_name=b["name"] or "")
            row["_xy"] = (x, y)
        else:
            row["how"] = "no GPS"
        prev = old.get(dest.name) or {}
        row["block"], row["note"] = prev.get("block", ""), prev.get("note", "")  # keep what was typed
        rows.append(row)
    draw_positions(rows, blocks)
    write_rows(rows)
    sugg = sum(1 for r in rows if r["suggested"])
    say(f"Imported {len(files)} photos ({made} new copies) into {INBOX}")
    say(f"  {sugg} have a suggested block; {sum(1 for r in rows if r['how'] == 'no GPS')} have no GPS.")
    say(f"  Fill the `block` column in {CSV_PATH.name}, then run: python tools/import_photos.py --apply")


def draw_positions(rows, blocks) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from build_blueprint import draw_base, load_blocks as lb

    geo, blocks, bounds = lb()
    x0, x1, y0, y1 = bounds
    pts = [r for r in rows if "_xy" in r]
    if pts:
        x0 = min(x0, *(r["_xy"][0] for r in pts))
        x1 = max(x1, *(r["_xy"][0] for r in pts))
        y0 = min(y0, *(r["_xy"][1] for r in pts))
        y1 = max(y1, *(r["_xy"][1] for r in pts))
    fig, ax = plt.subplots(figsize=(18, 18), dpi=120)
    draw_base(ax, geo, blocks, fontsize=7, names=False)
    for r in pts:
        x, y = r["_xy"]
        ax.plot(x, y, "o", ms=4, color="#1565c0", zorder=9)
        if r["heading"] != "":
            t = math.radians(float(r["heading"]))
            ax.annotate("", xy=(x + 14 * math.sin(t), y + 14 * math.cos(t)), xytext=(x, y), zorder=9,
                        arrowprops=dict(arrowstyle="->", color="#1565c0", lw=1))
        ax.text(x + 2, y + 2, re.sub(r"\D", "", r["file"])[-4:], fontsize=6, color="#0d47a1", zorder=10)
    ax.set_xlim(x0 - 40, x1 + 40)
    ax.set_ylim(y0 - 40, y1 + 40)
    ax.set_aspect("equal")
    ax.set_title(f"Where each photo was taken (blue dot = camera, arrow = facing, label = IMG number); "
                 f"{len(pts)} photos with GPS", fontsize=12)
    MAPS.mkdir(parents=True, exist_ok=True)
    fig.savefig(MAPS / "photo-positions.png", bbox_inches="tight")
    plt.close(fig)


def read_rows() -> dict[str, dict]:
    if not CSV_PATH.exists():
        return {}
    with CSV_PATH.open(encoding="utf-8-sig", newline="") as fh:
        return {r["file"]: r for r in csv.DictReader(fh)}


def write_rows(rows) -> None:
    try:
        with CSV_PATH.open("w", encoding="utf-8-sig", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=COLUMNS, extrasaction="ignore")
            w.writeheader()
            w.writerows(rows)
    except PermissionError:
        sys.exit(f"{CSV_PATH.name} is open in another program (Excel?). Close it and run again.")


def apply() -> None:
    rows = read_rows()
    if not rows:
        sys.exit("No inbox/_photos.csv yet. Import a folder first.")
    _, blocks, _ = load_blocks()
    nums = {b["num"] for b in blocks}
    moved, problems = 0, []
    for name, r in rows.items():
        choice = (r.get("block") or "").strip().lower().lstrip("#")
        src = INBOX / name
        if not choice or not src.exists():
            continue
        if choice in ("skip", "-", "none"):
            continue
        if choice in ("y", "yes", "ok"):
            choice = r.get("suggested", "")
            if not choice:
                problems.append(f"{name}: 'y' but there is no suggestion")
                continue
        key = f"n{int(choice[1:]):02d}" if choice.startswith("n") and choice[1:].isdigit() else (
            f"{int(choice):03d}" if choice.isdigit() else None)
        if key not in nums:
            problems.append(f"{name}: block '{r['block']}' doesn't exist")
            continue
        src.rename(INBOX / f"{key} {name}")
        moved += 1
    for p in problems:
        say(f"  ! {p}")
    say(f"Marked {moved} photo(s) with their block. Now run: python tools/build_blueprint.py")


if __name__ == "__main__":
    if "--apply" in sys.argv:
        apply()
    elif len(sys.argv) > 1:
        import_folder(Path(sys.argv[1]))
    else:
        sys.exit(__doc__)
