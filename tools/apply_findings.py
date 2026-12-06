"""Apply blueprint/findings.json (looks, floor counts and map points worked out from photos) to the twin.

    python tools/apply_findings.py [--dry-run]

- looks:  web/data/campus.overrides.json buildings[<footprint id>].style (merged over what is there) and floors
- points: overrides "pois" with ids "photo-<slug>". These are rebuilt on every run, so editing findings.json
  and re-running moves them. Points placed by hand in the editor are never touched.
Backs up the overrides file to .tmp/ first. Names come from labels.csv via apply_blueprint.py, not from here.
"""
from __future__ import annotations

import csv
import json
import math
import shutil
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from build_blueprint import BP, PLACES, load_blocks, say, slugify  # noqa: E402
from config import TMP, WEB_DATA, to_local  # noqa: E402

FINDINGS = BP / "findings.json"
OVERRIDES = WEB_DATA / "campus.overrides.json"
PHOTOS_CSV = BP / "inbox" / "_photos.csv"


def photo_positions() -> dict[str, tuple[float, float, float | None]]:
    """photo file (as in _photos.csv, e.g. 'places/x/y.jpg' or 'IMG_5122.jpg') -> (x, y, heading)."""
    out = {}
    with PHOTOS_CSV.open(encoding="utf-8-sig", newline="") as fh:
        for r in csv.DictReader(fh):
            if r.get("lat"):
                x, y = to_local(float(r["lat"]), float(r["lon"]))
                v = (x, y, float(r["heading"]) if r.get("heading") else None)
                out[r["file"]] = v
                if r.get("label"):
                    out.setdefault(r["label"], v)  # renamed photos can be named by your label too
    return out


def place_point(spec: dict, pos: dict) -> list[float] | None:
    if spec.get("photo"):
        files = [spec["photo"]]
    else:
        folder = PLACES / spec["place"]
        files = [f"places/{spec['place']}/{f.name}" for f in sorted(folder.glob("*.jpg"))] if folder.exists() else []
    pts = []
    for f in files:
        if f not in pos:
            continue
        x, y, h = pos[f]
        d = float(spec.get("ahead_m", 0))
        if h is not None and d:
            x, y = x + d * math.sin(math.radians(h)), y + d * math.cos(math.radians(h))
        pts.append((x, y))
    if not pts:
        return None
    return [round(sum(p[0] for p in pts) / len(pts), 1), round(sum(p[1] for p in pts) / len(pts), 1)]


def facing_edge(poly, cam) -> int | None:
    """Index of the footprint wall the camera was looking at: outward normal most opposite the heading."""
    x, y, h = cam
    if h is None:
        return None
    ccw = sum(poly[i - 1][0] * poly[i][1] - poly[i][0] * poly[i - 1][1] for i in range(len(poly))) > 0
    want = (math.radians(h) + math.pi) % (2 * math.pi)
    best, bd = None, 9.0
    for i in range(len(poly)):
        a, b = poly[i], poly[(i + 1) % len(poly)]
        l = math.hypot(b[0] - a[0], b[1] - a[1])
        if l < 6:
            continue
        tx, ty = (b[0] - a[0]) / l, (b[1] - a[1]) / l
        nx, ny = (ty, -tx) if ccw else (-ty, tx)
        az = math.atan2(nx, ny) % (2 * math.pi)            # compass azimuth of the outward normal
        d = abs((az - want + math.pi) % (2 * math.pi) - math.pi)
        mx, my = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
        if (mx - x) * math.sin(math.radians(h)) + (my - y) * math.cos(math.radians(h)) < 0:
            continue                                         # behind the camera
        if d < bd:
            best, bd = i, d
    return best


def _ray_hit(cam, ang_deg, a, b):
    """Distance along wall a->b where a ray from the camera at compass angle ang_deg meets it, or None."""
    x, y = cam[0], cam[1]
    dx, dy = math.sin(math.radians(ang_deg)), math.cos(math.radians(ang_deg))
    ex, ey = b[0] - a[0], b[1] - a[1]
    den = dx * ey - dy * ex
    if abs(den) < 1e-9:
        return None
    t = ((a[0] - x) * ey - (a[1] - y) * ex) / den           # along the ray
    u = ((a[0] - x) * dy - (a[1] - y) * dx) / den           # along the wall, 0..1
    if t <= 0:
        return None
    return u * math.hypot(ex, ey)


def block_height(block) -> float:
    """Wall height used for scaling: the floors set in the overrides (or the data's estimate) x 3.4 m."""
    return float(block.get("floors") or 3) * 3.4


def place_decal(d: dict, block: dict, cam) -> dict | None:
    """Crop the photo into web/textures/decals/ and work out where on the facing wall it goes."""
    from PIL import Image

    edge = facing_edge(block["poly"], cam)
    if edge is None:
        return None
    im = Image.open(BP / d["photo"]).convert("RGB")
    w, h = im.size
    x0, y0, x1, y1 = d["box"]
    crop = im.crop((int(x0 * w), int(y0 * h), int(x1 * w), int(y1 * h)))
    crop.thumbnail((1024, 1024))
    out_dir = WEB_DATA.parent / "textures" / "decals"
    out_dir.mkdir(parents=True, exist_ok=True)
    # feather the edges so the cut-out fades into the wall instead of showing a hard rectangle
    import numpy as np

    cw, ch = crop.size
    fx, fy = max(1, int(cw * 0.07)), max(1, int(ch * 0.07))
    ax = np.clip(np.minimum(np.arange(cw), np.arange(cw)[::-1]) / fx, 0, 1)
    ay = np.clip(np.minimum(np.arange(ch), np.arange(ch)[::-1]) / fy, 0, 1)
    alpha = (np.outer(ay, ax) * 255).astype(np.uint8)
    rgba = crop.copy()
    rgba.putalpha(Image.fromarray(alpha))
    rgba.save(out_dir / f"{d['name']}.png", optimize=True)
    old = out_dir / f"{d['name']}.jpg"
    if old.exists():
        old.unlink()
    # the wall colour around the art, from the crop's outer ring: used to tint the wall to match
    arr = np.asarray(crop, dtype=np.float32)
    ring = np.concatenate([arr[:fy].reshape(-1, 3), arr[-fy:].reshape(-1, 3), arr[:, :fx].reshape(-1, 3), arr[:, -fx:].reshape(-1, 3)])
    border = "#%02x%02x%02x" % tuple(int(v) for v in np.median(ring, axis=0))
    half = (17.3 if w >= h else 12.98) / float(d["f35"])     # tan(hfov/2): 4:3 frame, 35 mm-equivalent
    a, b = block["poly"][edge], block["poly"][(edge + 1) % len(block["poly"])]
    hits = [_ray_hit(cam, cam[2] + math.degrees(math.atan((2 * u - 1) * half)), a, b) for u in (x0, x1)]
    wall_len = math.hypot(b[0] - a[0], b[1] - a[1])
    fr = d.get("frontal")
    if fr:
        # photo taken straight at the wall: scale from the wall's known height (floors) and where its
        # top and bottom sit in the frame, so GPS error doesn't shrink or grow the cut-out
        wall_h = block_height(block)
        m_per_y = wall_h / (fr["ground_y"] - fr["top_y"])
        m_per_x = m_per_y * w / h
        left = fr["wall_left_x"]
        # which end of the wall is on the left of the picture (camera faces the wall's outward normal reversed)
        rx, ry = math.sin(math.radians(cam[2] + 90)), math.cos(math.radians(cam[2] + 90))
        a_left = (b[0] - a[0]) * rx + (b[1] - a[1]) * ry > 0
        def to_along(u):
            dist = (u - left) * m_per_x
            return dist if a_left else wall_len - dist
        width = (x1 - x0) * m_per_x
        along = (to_along(x0) + to_along(x1)) / 2
        bottom = (fr["ground_y"] - y1) * m_per_y
        height = (y1 - y0) * m_per_y
        return {"tex": f"textures/decals/{d['name']}.png", "edge": edge, "along": round(along, 2),
                "bottom": round(max(0.0, bottom), 2), "width": round(width, 2), "height": round(height, 2), "_border": border}
    if None in hits:
        width = d.get("width_m", 6.0)
        along = wall_len / 2
    else:
        width = abs(hits[1] - hits[0])
        along = (hits[0] + hits[1]) / 2
    width = max(1.0, min(width, wall_len * 0.95))
    along = max(width / 2, min(along, wall_len - width / 2))
    height = width * crop.height / crop.width
    return {"tex": f"textures/decals/{d['name']}.png", "edge": edge, "along": round(along, 2),
            "bottom": float(d.get("bottom_m", 2.0)), "width": round(width, 2), "height": round(height, 2), "_border": border}


def main() -> None:
    dry = "--dry-run" in sys.argv
    findings = json.loads(FINDINGS.read_text(encoding="utf-8"))
    ov = json.loads(OVERRIDES.read_text(encoding="utf-8"))
    ov.setdefault("buildings", {})
    ov.setdefault("pois", [])
    _, blocks, _ = load_blocks()
    by_num = {b["num"]: b for b in blocks}
    by_id_num = {b["id"]: b["num"] for b in blocks}

    pos = photo_positions()
    looks = 0
    for num, spec in (findings.get("looks") or {}).items():
        b = by_num.get(num)
        if b is None:
            say(f"  ! look for #{num}: no such block")
            continue
        e = ov["buildings"].setdefault(b["id"], {})
        e["anchor"] = b["anchor"]
        e["style"] = {**(e.get("style") or {}), **spec.get("style", {})}
        if spec.get("towers_from_photos"):
            towers = []
            for ph in spec["towers_from_photos"]:
                cam = pos.get(ph)
                edge = facing_edge(b["poly"], cam) if cam else None
                if edge is None:
                    say(f"  ! #{num}: no wall found facing photo '{ph}'")
                else:
                    towers.append(edge)
            e["style"]["towers"] = sorted(set(towers))
        if spec.get("floors"):
            e["floors"] = int(spec["floors"])
        if spec.get("blank_walls_from_photos"):
            e["style"]["blank"] = sorted({facing_edge(b["poly"], pos[ph]) for ph in spec["blank_walls_from_photos"]
                                          if ph in pos} - {None})
        looks += 1
        say(f"  #{num} {b['name'] or ''}: {spec.get('style')}{' floors=' + str(spec['floors']) if spec.get('floors') else ''}")

    removed = 0
    for num, why in (findings.get("remove") or {}).items():
        if num.startswith("_"):
            continue
        b = by_num.get(num)
        if b is None:
            continue
        ov["buildings"].setdefault(b["id"], {}).update(deleted=True, anchor=b["anchor"], note=why)
        removed += 1
        say(f"  removed #{num}: {why}")

    decals_by_block: dict[str, list] = {}
    for d in findings.get("decals") or []:
        if "name" not in d:
            continue
        b = by_num.get(d["block"])
        cam = pos.get(d.get("label") or d["photo"])
        placed_d = place_decal(d, b, cam) if b and cam else None
        if placed_d is None:
            say(f"  ! decal {d['name']}: could not place it")
            continue
        placed_d["_tint"] = bool(d.get("tint_wall"))
        decals_by_block.setdefault(b["id"], []).append(placed_d)
        say(f"  decal {d['name']} on #{d['block']} wall {placed_d['edge']}: {placed_d['width']} x {placed_d['height']} m")
    for bid, ds in decals_by_block.items():
        e = ov["buildings"].setdefault(bid, {})
        tints = [x.pop("_border") for x in ds if x.pop("_tint", False)]
        for x in ds:
            x.pop("_border", None)
        e["decals"] = ds
        if tints:   # wall colour = the plain wall seen around the art (only where the crop's border is plain wall)
            e.setdefault("style", {})["tint"] = tints[0]
            say(f"  #{by_id_num.get(bid, '?')} wall tint {tints[0]} (from the photo around its cut-out)")
        else:
            e.get("style", {}).pop("tint", None)

    ov["pois"] = [p for p in ov["pois"] if not str(p.get("id", "")).startswith("photo-")]
    placed = 0
    for spec in findings.get("points") or []:
        at = place_point(spec, pos)
        if at is None:
            say(f"  ! {spec['name']}: no photo position found")
            continue
        poi = {"id": f"photo-{slugify(spec['name'])}", "name": spec["name"], "kind": spec.get("kind", "other"), "at": at}
        if spec.get("model"):
            poi["model"] = spec["model"]
        if spec.get("heading") is not None:
            poi["heading"] = spec["heading"]
        ov["pois"].append(poi)
        placed += 1
        say(f"  point {spec['name']} ({poi['kind']}) at {at}")

    if dry:
        say(f"Dry run: {looks} look(s), {placed} point(s), {removed} removal(s). Nothing written.")
        return
    TMP.mkdir(exist_ok=True)
    shutil.copy2(OVERRIDES, TMP / f"overrides-backup-{time.strftime('%Y%m%d-%H%M%S')}.json")
    tmp = OVERRIDES.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(ov, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(OVERRIDES)
    say(f"Applied {looks} look(s) and {placed} point(s). Reload the twin.")


if __name__ == "__main__":
    main()
