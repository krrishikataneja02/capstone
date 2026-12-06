"""Plan a mapping flight over the Bidholi campus for photogrammetry.

    python plan_drone_flight.py --drone mini4pro [--agl 70] [--takeoff E,N]

Writes to .tmp/drone/:
  grid.kml / grid-litchi.csv   back-and-forth straight-down lines (orthophoto + surface heights)
  orbits.kml / orbit-NN-litchi.csv   45-degree circles around each building cluster (facades)
  flight-plan.png              the plan drawn over the footprint map
  summary.txt                  photos, distance, minutes, batteries, heights

Heights come from web/data/terrain.json using the same triangle sampling as
HeightGrid.at in web/js/geo.js, so they match the ground in the 3D view.
Consumer drones hold a fixed height above the take-off point, so the tool picks
one flight altitude that keeps the drone 60-120 m above the sloping ground.
"""
import argparse
import base64
import json
import math
from array import array

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.patches import Polygon as MplPoly  # noqa: E402
from shapely.geometry import LineString, Point, Polygon  # noqa: E402
from shapely.ops import unary_union  # noqa: E402

from config import TMP, WEB_DATA, to_latlon  # noqa: E402

# sensor width/height (mm), focal length (mm), image width (px, 12 MP mode), practical minutes per battery
DRONES = {
    "mini4pro": dict(name="DJI Mini 4 Pro", sw=9.6, sh=7.2, f=6.72, px=4032, battery=22),
    "mini3": dict(name="DJI Mini 3 / 3 Pro", sw=9.6, sh=7.2, f=6.72, px=4032, battery=22),
    "mini2": dict(name="DJI Mini 2 / SE", sw=6.17, sh=4.55, f=4.49, px=4000, battery=18),
    "air3": dict(name="DJI Air 3", sw=9.6, sh=7.2, f=6.72, px=4032, battery=30),
}
LEGAL_MAX_AGL = 120.0   # India: 400 ft above ground in a green zone
MIN_AGL = 60.0          # keeps clear of trees, masts and the tallest blocks
FRONT, SIDE = 0.75, 0.70
MARGIN = 40.0           # fly past the wall so edge buildings get full overlap
SHOT_GAP_S = 2.5        # slowest interval timed shots can manage at 12 MP
ORBIT_SPEED = 4.0       # m/s; a photo every 10 deg is still >3 s apart on a 90 m circle


# ---------- terrain (port of HeightGrid.at) ----------
class Grid:
    def __init__(self, g):
        self.e0, self.n0, self.cell, self.w, self.h = g["e0"], g["n0"], g["cell"], g["w"], g["h"]
        dm = array("h")
        dm.frombytes(base64.b64decode(g["dm_b64"]))
        self.v = [x / 10 for x in dm]

    def at(self, e, n):
        x = min(max((e - self.e0) / self.cell, 0), self.w - 1.001)
        y = min(max((n - self.n0) / self.cell, 0), self.h - 1.001)
        i, j = int(x), int(y)
        fx, fy, w, v = x - i, y - j, self.w, self.v
        a, b, c, d = v[j * w + i], v[j * w + i + 1], v[(j + 1) * w + i], v[(j + 1) * w + i + 1]
        if fx + fy <= 1:
            return a + (b - a) * fx + (c - a) * fy
        return d + (c - d) * (1 - fx) + (b - d) * (1 - fy)


def ground_range(grid, poly, step=10.0):
    x0, y0, x1, y1 = poly.bounds
    hs = []
    y = y0
    while y <= y1:
        x = x0
        while x <= x1:
            if poly.contains(Point(x, y)):
                hs.append(grid.at(x, y))
            x += step
        y += step
    return min(hs), max(hs)


# ---------- grid ----------
def lawnmower(area, spacing):
    """Parallel lines across `area`, aligned with its long axis, alternating direction."""
    rect = area.minimum_rotated_rectangle
    c = list(rect.exterior.coords)[:4]
    edges = [(c[i], c[(i + 1) % 4]) for i in range(4)]
    (ax, ay), (bx, by) = max(edges, key=lambda e: math.dist(*e))
    ang = math.atan2(by - ay, bx - ax)
    ux, uy = math.cos(ang), math.sin(ang)          # along-track
    vx, vy = -uy, ux                                # across-track
    cx, cy = area.centroid.x, area.centroid.y
    pts = list(area.exterior.coords)
    vs = [(x - cx) * vx + (y - cy) * vy for x, y in pts]
    us = [(x - cx) * ux + (y - cy) * uy for x, y in pts]
    reach = max(map(abs, us)) + 50
    lines = []
    k = 0
    off = min(vs) + spacing / 2
    while off < max(vs):
        p, q = (cx + vx * off - ux * reach, cy + vy * off - uy * reach), (cx + vx * off + ux * reach, cy + vy * off + uy * reach)
        seg = LineString([p, q]).intersection(area)
        if not seg.is_empty:
            parts = [seg] if seg.geom_type == "LineString" else list(seg.geoms)
            coords = [pt for part in parts for pt in part.coords]
            coords.sort(key=lambda pt: (pt[0] - cx) * ux + (pt[1] - cy) * uy)
            a, b = coords[0], coords[-1]
            lines.append((a, b) if k % 2 == 0 else (b, a))
            k += 1
        off += spacing
    return lines, math.degrees(ang)


# ---------- orbits ----------
def kmeans(points, k, iters=25):
    cs = points[:: max(1, len(points) // k)][:k]
    for _ in range(iters):
        groups = [[] for _ in cs]
        for p in points:
            groups[min(range(len(cs)), key=lambda i: math.dist(p, cs[i]))].append(p)
        cs = [(sum(x for x, _ in g) / len(g), sum(y for _, y in g) / len(g)) if g else cs[i] for i, g in enumerate(groups)]
    return groups


def _extent(members):
    pts = [tuple(pt) for b in members for pt in b["poly"]]
    cx, cy = sum(x for x, _ in pts) / len(pts), sum(y for _, y in pts) / len(pts)
    return (cx, cy), max(math.dist((cx, cy), p) for p in pts)


def building_clusters(buildings, max_radius=75.0):
    """Groups of whole buildings, each fitting in a circle of max_radius, so every
    orbit stays close enough to read facades. Splits big groups in two until they fit."""
    polys = [Polygon(b["poly"]).buffer(0) for b in buildings]
    merged = unary_union([p.buffer(15) for p in polys])
    blobs = [merged] if merged.geom_type == "Polygon" else list(merged.geoms)
    todo = []
    for blob in blobs:
        members = [b for b, p in zip(buildings, polys) if blob.contains(p.representative_point())]
        if members:
            todo.append(members)
    out = []
    while todo:
        members = todo.pop()
        center, r = _extent(members)
        if r <= max_radius or len(members) == 1:
            out.append(dict(center=center, radius=r))
            continue
        anchors = [tuple(b["anchor"]) for b in members]
        halves = kmeans(anchors, 2)
        split = [[b for b in members if tuple(b["anchor"]) in set(h)] for h in halves]
        if not split[0] or not split[1]:   # degenerate split: accept as is
            out.append(dict(center=center, radius=r))
            continue
        todo += split
    out.sort(key=lambda c: (-c["center"][1], c["center"][0]))   # north to south, then west to east
    return out


# ---------- writers ----------
def kml_doc(folders):
    body = []
    for name, items in folders:
        body.append(f"<Folder><name>{name}</name>")
        for title, coords, desc in items:
            cs = " ".join(f"{lon:.7f},{lat:.7f},{alt:.1f}" for lat, lon, alt in coords)
            body.append(f"<Placemark><name>{title}</name><description>{desc}</description>"
                        f"<styleUrl>#{'orbit' if 'Orbit' in name else 'line'}</styleUrl>"
                        f"<LineString><altitudeMode>absolute</altitudeMode><coordinates>{cs}</coordinates></LineString></Placemark>")
        body.append("</Folder>")
    style = ('<Style id="line"><LineStyle><color>ff3ba9f2</color><width>2</width></LineStyle></Style>'
             '<Style id="orbit"><LineStyle><color>ffd28a2f</color><width>2</width></LineStyle></Style>')
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document>'
            f"<name>UPES Bidholi drone plan</name>{style}{''.join(body)}</Document></kml>\n")


LITCHI_HEAD = ("latitude,longitude,altitude(m),heading(deg),curvesize(m),rotationdir,gimbalmode,gimbalpitchangle,"
               "actiontype1,actionparam1,altitudemode,speed(m/s),poi_latitude,poi_longitude,poi_altitude(m),"
               "poi_altitudemode,photo_timeinterval,photo_distinterval")


def litchi_rows(points, rel_alt, pitch, speed, dist_interval=-1, photo_each=False, poi=None):
    rows = [LITCHI_HEAD]
    for i, (e, n, heading) in enumerate(points):
        lat, lon = to_latlon(e, n)
        act, param = (1, 0) if photo_each else (-1, 0)
        plat, plon = to_latlon(*poi) if poi else (0, 0)
        rows.append(f"{lat:.7f},{lon:.7f},{rel_alt:.1f},{heading:.0f},0,0,2,{pitch:.0f},{act},{param},0,{speed:.1f},"
                    f"{plat:.7f},{plon:.7f},0,0,-1,{dist_interval if dist_interval > 0 else -1:.1f}")
    return "\n".join(rows) + "\n"


def heading_deg(a, b):
    """compass heading from local (east, north) a to b"""
    return (math.degrees(math.atan2(b[0] - a[0], b[1] - a[1])) + 360) % 360


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--drone", default="mini4pro", choices=sorted(DRONES))
    ap.add_argument("--agl", type=float, default=70.0, help="target height above the highest ground (m)")
    ap.add_argument("--takeoff", help="take-off point as E,N metres (default: estimated main gate)")
    a = ap.parse_args()
    cam = DRONES[a.drone]
    out = TMP / "drone"
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("orbit-*-litchi.csv"):   # orbit count changes between runs
        old.unlink()

    geo = json.loads((WEB_DATA / "geo.generated.json").read_text(encoding="utf-8"))
    grid = Grid(json.loads((WEB_DATA / "terrain.json").read_text(encoding="utf-8"))["near"])
    boundary = Polygon(geo["boundary"])
    area = boundary.buffer(MARGIN, join_style=2)
    g_lo, g_hi = ground_range(grid, area)

    # one fixed altitude: target AGL over the highest ground, never over 120 m above the lowest
    alt_msl = g_hi + max(a.agl, MIN_AGL)
    warn = []
    if alt_msl - g_lo > LEGAL_MAX_AGL:
        alt_msl = g_lo + LEGAL_MAX_AGL
        warn.append(f"Ground drops {g_hi - g_lo:.0f} m across the area, so the height above the highest ground is "
                    f"only {alt_msl - g_hi:.0f} m. Fly the lower half as a second mission if that is too low.")
    agl_min, agl_max = alt_msl - g_hi, alt_msl - g_lo

    # footprint at the *lowest* clearance is the smallest, so spacing from it keeps overlap everywhere
    hfov = 2 * math.atan(cam["sw"] / (2 * cam["f"]))
    vfov = 2 * math.atan(cam["sh"] / (2 * cam["f"]))
    across = 2 * agl_min * math.tan(hfov / 2)
    along = 2 * agl_min * math.tan(vfov / 2)
    spacing = across * (1 - SIDE)
    interval = along * (1 - FRONT)
    speed = min(8.0, interval / SHOT_GAP_S)
    gsd_cm = lambda agl: agl * cam["sw"] / (cam["f"] * cam["px"]) * 100  # noqa: E731

    lines, axis = lawnmower(area, spacing)
    grid_len = sum(math.dist(p, q) for p, q in lines) + sum(math.dist(lines[i][1], lines[i + 1][0]) for i in range(len(lines) - 1))
    grid_photos = sum(int(math.dist(p, q) // interval) + 1 for p, q in lines)
    grid_min = grid_len / speed / 60 + len(lines) * 0.25

    # take-off: the estimated gate unless given
    if a.takeoff:
        te, tn = map(float, a.takeoff.split(","))
    else:
        te, tn = geo["gateCandidates"][0]["at"] if geo.get("gateCandidates") else (0.0, 0.0)
    g_take = grid.at(te, tn)
    rel = alt_msl - g_take

    # orbits around building clusters
    campus = [b for b in geo["buildings"] if b["onCampus"] and len(b["poly"]) >= 3]
    clusters = building_clusters(campus)
    orbits = []
    for c in clusters:
        r = c["radius"] + 30
        gc = grid.at(*c["center"])
        h = min(max(r * 0.75, 35.0), 90.0)                       # height above the cluster's ground
        pitch = -math.degrees(math.atan2(h - 8, r))               # aim at mid-facade (~8 m up)
        ring = []
        for k in range(36):
            t = 2 * math.pi * k / 36
            e, n = c["center"][0] + r * math.sin(t), c["center"][1] + r * math.cos(t)
            ring.append((e, n, heading_deg((e, n), c["center"])))
        orbits.append(dict(center=c["center"], r=r, h=h, pitch=pitch, ring=ring, ground=gc, rel=gc + h - g_take))
    orbit_photos = 36 * len(orbits)
    orbit_min = sum(2 * math.pi * o["r"] / ORBIT_SPEED / 60 + 0.75 for o in orbits)  # plus transit/climb

    total_min = grid_min + orbit_min
    batteries = math.ceil(total_min / cam["battery"])

    # ---- KML (absolute heights, for Google Earth) ----
    grid_items = []
    for i, (p, q) in enumerate(lines):
        coords = [(*to_latlon(*p), alt_msl), (*to_latlon(*q), alt_msl)]
        grid_items.append((f"Line {i + 1}", coords, f"{alt_msl:.0f} m above sea level, camera straight down"))
    orbit_items = []
    for i, o in enumerate(orbits):
        coords = [(*to_latlon(e, n), o["ground"] + o["h"]) for e, n, _ in o["ring"] + o["ring"][:1]]
        orbit_items.append((f"Orbit {i + 1:02d}", coords,
                            f"radius {o['r']:.0f} m, {o['h']:.0f} m above ground, gimbal {o['pitch']:.0f} deg, photo every 10 deg"))
    (out / "grid.kml").write_text(kml_doc([("Grid", grid_items)]), encoding="utf-8")
    (out / "orbits.kml").write_text(kml_doc([("Orbits", orbit_items)]), encoding="utf-8")

    # ---- Litchi CSV (heights relative to take-off) ----
    pts = []
    for p, q in lines:
        hd = heading_deg(p, q)
        pts += [(p[0], p[1], hd), (q[0], q[1], hd)]
    (out / "grid-litchi.csv").write_text(litchi_rows(pts, rel, -90, speed, dist_interval=interval), encoding="utf-8")
    for i, o in enumerate(orbits):
        (out / f"orbit-{i + 1:02d}-litchi.csv").write_text(
            litchi_rows(o["ring"], o["rel"], o["pitch"], ORBIT_SPEED, photo_each=True, poi=o["center"]), encoding="utf-8")

    # ---- PNG ----
    fig, ax = plt.subplots(figsize=(12, 12), dpi=110)
    ax.set_facecolor("#f4f1ea")
    for r in geo["roads"]:
        xs, ys = zip(*r["pts"])
        ax.plot(xs, ys, color="#a9a39a", lw=1, zorder=1)
    for b in geo["buildings"]:
        ax.add_patch(MplPoly(b["poly"], closed=True, fc="#e8833a" if b["onCampus"] else "#c9c3b9", ec="none", zorder=2))
    bx, by = zip(*(geo["boundary"] + geo["boundary"][:1]))
    ax.plot(bx, by, color="#1d4f91", lw=1.6, ls="--", zorder=3)
    for i, (p, q) in enumerate(lines):
        ax.annotate("", xy=q, xytext=p, arrowprops=dict(arrowstyle="->", color="#c0392b", lw=1.1), zorder=4)
        if i + 1 < len(lines):
            n = lines[i + 1][0]
            ax.plot([q[0], n[0]], [q[1], n[1]], color="#c0392b", lw=0.6, ls=":", zorder=4)
    for i, o in enumerate(orbits):
        ring = o["ring"] + o["ring"][:1]
        ax.plot([e for e, _, _ in ring], [n for _, n, _ in ring], color="#2f8ad2", lw=1.1, zorder=5)
        ax.text(*o["center"], f"O{i + 1}", color="#14466e", fontsize=8, ha="center", va="center", weight="bold", zorder=6)
    ax.plot(te, tn, marker="*", ms=16, color="#111", zorder=7)
    ax.text(te + 8, tn - 14, "take-off", fontsize=8, zorder=7)
    ax.set_aspect("equal")
    x0, y0, x1, y1 = area.buffer(80).bounds
    ax.set_xlim(x0, x1)
    ax.set_ylim(y0, y1)
    ax.set_title(f"UPES Bidholi drone plan - {cam['name']} - {len(lines)} lines, {len(orbits)} orbits, "
                 f"~{total_min:.0f} min, {batteries} batteries", fontsize=11)
    ax.set_xlabel("east (m)")
    ax.set_ylabel("north (m)")
    fig.savefig(out / "flight-plan.png", bbox_inches="tight")

    # ---- summary ----
    s = [
        f"UPES Bidholi drone plan - {cam['name']}",
        "",
        f"Ground under the flight area : {g_lo:.0f}-{g_hi:.0f} m above sea level ({g_hi - g_lo:.0f} m drop)",
        f"Flight altitude              : {alt_msl:.0f} m above sea level",
        f"  above take-off point       : {rel:.0f} m   <- set this in the drone app",
        f"  above the ground           : {agl_min:.0f}-{agl_max:.0f} m (legal max {LEGAL_MAX_AGL:.0f} m)",
        f"Detail (ground pixel size)   : {gsd_cm(agl_min):.1f}-{gsd_cm(agl_max):.1f} cm",
        "",
        f"GRID  {len(lines)} lines along {axis % 180:.0f} deg, {spacing:.0f} m apart, photo every {interval:.0f} m",
        f"      {grid_len / 1000:.1f} km at {speed:.1f} m/s, ~{grid_photos} photos, ~{grid_min:.0f} min, camera straight down",
        f"ORBITS {len(orbits)} circles, 36 photos each (every 10 deg) at {ORBIT_SPEED:.0f} m/s, ~{orbit_photos} photos, "
        f"~{orbit_min:.0f} min",
        "",
        f"TOTAL ~{grid_photos + orbit_photos} photos, ~{total_min:.0f} min of flying = {batteries} batteries "
        f"at ~{cam['battery']} usable min each (+1 spare)",
        f"Take-off point               : E {te:.0f}, N {tn:.0f} (lat/lon {to_latlon(te, tn)[0]:.6f}, {to_latlon(te, tn)[1]:.6f})",
    ]
    s += [""] + [f"WARNING: {w}" for w in warn] if warn else []
    s += ["", "Orbits (height is above the ground at each circle's centre):"]
    for i, o in enumerate(orbits):
        lat, lon = to_latlon(*o["center"])
        s.append(f"  O{i + 1:02d}  centre {lat:.6f},{lon:.6f}  radius {o['r']:.0f} m  height {o['h']:.0f} m "
                 f"(take-off +{o['rel']:.0f} m)  gimbal {o['pitch']:.0f} deg")
    text = "\n".join(s) + "\n"
    (out / "summary.txt").write_text(text, encoding="utf-8")
    print(text)
    print(f"-> {out}")


if __name__ == "__main__":
    main()
