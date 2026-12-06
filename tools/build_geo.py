"""Merge OSM + Overture + terrain into the scene dataset the web app loads.

Inputs:  .tmp/osm.json, .tmp/buildings.geojson, web/data/terrain.json
Output:  web/data/geo.generated.json   (regenerable — human edits live in
         web/data/campus.overrides.json and are never touched here)

All coordinates are local metres [east, north] from config.ORIGIN, rounded
to 0.1 m.
"""
import base64
import json
import math
import struct
from datetime import datetime, timezone

from shapely.geometry import LineString, Point, Polygon, shape
from shapely.ops import unary_union

from config import (CAMPUS_WAY_ID, ORIGIN_LAT, ORIGIN_LON, TMP, WEB_DATA, to_local)

FLOOR_M = 3.4
MIN_AREA_M2 = 12.0
SIMPLIFY_M = 0.25
ON_CAMPUS_FRACTION = 0.5
DEFAULT_FLOORS = {True: 3, False: 2}

# OSM highway types worth walking on / drawing. Motorways etc. don't exist here.
ROAD_KINDS = {
    "primary": "road", "secondary": "road", "tertiary": "road", "unclassified": "road",
    "residential": "road", "service": "service", "living_street": "road", "track": "track",
    "footway": "foot", "path": "foot", "pedestrian": "foot", "steps": "steps", "cycleway": "foot",
}
GREEN = {"grass", "park", "garden", "forest", "wood", "scrub", "meadow", "pitch", "recreation_ground",
         "farmland", "orchard", "grassland", "village_green", "track"}


def r1(v):
    return round(v, 1)


def ring(coords):
    pts = [to_local(lat, lon) for lon, lat in coords]
    return [[r1(e), r1(n)] for e, n in pts]


def way_ring(geom):
    return [[r1(e), r1(n)] for e, n in (to_local(p["lat"], p["lon"]) for p in geom)]


class Terrain:
    def __init__(self, g):
        self.g = g
        raw = base64.b64decode(g["dm_b64"])
        self.v = struct.unpack(f"<{g['w'] * g['h']}h", raw)

    def at(self, e, n):
        g = self.g
        x = min(max((e - g["e0"]) / g["cell"], 0), g["w"] - 1.001)
        y = min(max((n - g["n0"]) / g["cell"], 0), g["h"] - 1.001)
        i, j = int(x), int(y)
        fx, fy = x - i, y - j
        w, v = g["w"], self.v
        a, b = v[j * w + i], v[j * w + i + 1]
        c, d = v[(j + 1) * w + i], v[(j + 1) * w + i + 1]
        return ((a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy) / 10.0


def load_osm():
    data = json.loads((TMP / "osm.json").read_text(encoding="utf-8"))
    return data["elements"]


def build_boundary(els):
    way = next(el for el in els if el["type"] == "way" and el["id"] == CAMPUS_WAY_ID)
    pts = way_ring(way["geometry"])
    return pts, Polygon(pts)


def build_buildings(boundary_poly, terrain, osm_name_points):
    fc = json.loads((TMP / "buildings.geojson").read_text(encoding="utf-8"))
    out = []
    dropped = 0
    for f in fc["features"]:
        p = f["properties"]
        geom = shape(f["geometry"])
        polys = list(geom.geoms) if geom.geom_type == "MultiPolygon" else [geom]
        for k, poly in enumerate(polys):
            local = Polygon(ring(poly.exterior.coords), [ring(h.coords) for h in poly.interiors])
            local = local.simplify(SIMPLIFY_M, preserve_topology=True)
            if local.is_empty or local.area < MIN_AREA_M2:
                dropped += 1
                continue
            inside = local.intersection(boundary_poly).area / local.area
            on_campus = inside >= ON_CAMPUS_FRACTION

            floors = p.get("num_floors")
            height = p.get("height")
            if height:
                floors = floors or max(1, round(height / FLOOR_M))
                hsrc = "data"
            elif floors:
                height = floors * FLOOR_M
                hsrc = "floors"
            else:
                floors = DEFAULT_FLOORS[on_campus]
                height = floors * FLOOR_M
                hsrc = "default"

            ext = [[r1(x), r1(y)] for x, y in local.exterior.coords[:-1]]
            base = min(terrain.at(x, y) for x, y in ext)
            name = p.get("name")
            if not name:
                for nm, pt in osm_name_points:
                    if local.contains(pt):
                        name = nm
                        break
            c = local.representative_point()
            out.append({
                "id": p["id"] if len(polys) == 1 else f"{p['id']}#{k}",
                "name": name,
                "onCampus": on_campus,
                "floors": int(floors),
                "height": r1(height),
                "heightSrc": hsrc,
                "base": r1(base),
                "src": p.get("source"),
                "area": round(local.area),
                "anchor": [r1(c.x), r1(c.y)],
                "poly": ext,
                "holes": [[[r1(x), r1(y)] for x, y in h.coords[:-1]] for h in local.interiors],
            })
    return out, fc.get("release"), dropped


def build_roads(els):
    roads, node_pos, edges = [], {}, {}
    for el in els:
        if el["type"] != "way":
            continue
        t = el.get("tags", {})
        kind = ROAD_KINDS.get(t.get("highway"))
        if not kind or "geometry" not in el:
            continue
        pts = way_ring(el["geometry"])
        roads.append({"id": el["id"], "kind": kind, "name": t.get("name"), "pts": pts})
        ids = el.get("nodes") or []
        if len(ids) != len(pts):
            continue
        for nid, pt in zip(ids, pts):
            node_pos[nid] = pt
        for a, b in zip(ids, ids[1:]):
            if a == b:
                continue
            key = (min(a, b), max(a, b))
            pa, pb = node_pos[a], node_pos[b]
            edges[key] = (kind, math.dist(pa, pb))
    index = {nid: i for i, nid in enumerate(node_pos)}
    graph = {
        "nodes": list(node_pos.values()),
        "edges": [[index[a], index[b], r1(d), k] for (a, b), (k, d) in edges.items()],
    }
    return roads, graph


def build_pois_and_areas(els):
    pois, areas, water, name_points = [], [], [], []
    for el in els:
        t = el.get("tags", {})
        if el["type"] == "node":
            kind = t.get("amenity") or t.get("shop") or t.get("tourism") or t.get("place") or "poi"
            e, n = to_local(el["lat"], el["lon"])
            if t.get("name") or t.get("amenity") or t.get("shop"):
                pois.append({"id": f"n{el['id']}", "name": t.get("name"), "kind": kind, "at": [r1(e), r1(n)]})
                if t.get("name"):
                    name_points.append((t["name"], Point(e, n)))
            continue
        if el["type"] != "way" or "geometry" not in el or el["id"] == CAMPUS_WAY_ID:
            continue
        pts = way_ring(el["geometry"])
        if "waterway" in t:
            water.append({"kind": t["waterway"], "pts": pts})
            continue
        if "building" in t or "highway" in t:
            continue
        cls = t.get("leisure") or t.get("landuse") or t.get("natural") or t.get("amenity")
        if cls and len(pts) >= 4 and pts[0] == pts[-1]:
            areas.append({"kind": cls, "green": cls in GREEN, "name": t.get("name"), "poly": pts[:-1]})
        if t.get("amenity") and t.get("name") and len(pts) >= 3:
            c = Polygon(pts).representative_point() if pts[0] == pts[-1] else LineString(pts).interpolate(0.5, True)
            pois.append({"id": f"w{el['id']}", "name": t["name"], "kind": t["amenity"], "at": [r1(c.x), r1(c.y)]})
    return pois, areas, water, name_points


def main():
    els = load_osm()
    terrain_doc = json.loads((WEB_DATA / "terrain.json").read_text(encoding="utf-8"))
    terrain = Terrain(terrain_doc["near"])

    boundary, boundary_poly = build_boundary(els)
    pois, areas, water, name_points = build_pois_and_areas(els)
    buildings, release, dropped = build_buildings(boundary_poly, terrain, name_points)
    roads, graph = build_roads(els)

    # Buildings that overlap almost entirely are duplicate traces; keep the larger one.
    buildings.sort(key=lambda b: -b["area"])
    kept, shapes = [], []
    for b in buildings:
        poly = Polygon(b["poly"])
        if any(poly.intersection(s).area > 0.8 * poly.area for s in shapes):
            dropped += 1
            continue
        kept.append(b)
        shapes.append(poly)
    buildings = kept

    # Gate candidates: where a road crosses the campus wall. The road that runs
    # furthest inside the campus is the best guess for the main entrance until
    # someone places the real gate in the editor.
    gates = []
    for r in roads:
        line = LineString(r["pts"])
        cross = line.intersection(boundary_poly.exterior)
        if cross.is_empty:
            continue
        inside = line.intersection(boundary_poly).length
        for p in getattr(cross, "geoms", [cross]):
            if p.geom_type == "Point":
                gates.append({"at": [r1(p.x), r1(p.y)], "roadKind": r["kind"], "insideLen": round(inside)})
    gates.sort(key=lambda g: -g["insideLen"])

    # Per-vertex ground zone for the near terrain grid (0 open land, 1 campus,
    # 2 mapped forest/green). Done here with prepared shapely geometry so the
    # browser never runs millions of point-in-polygon tests at load.
    from shapely import prepared
    g = terrain.g
    campus_p = prepared.prep(boundary_poly)
    greens = [Polygon(a["poly"]) for a in areas if a["green"] and len(a["poly"]) >= 3]
    green_p = prepared.prep(unary_union([p.buffer(0) for p in greens])) if greens else None
    zones = bytearray(g["w"] * g["h"])
    for j in range(g["h"]):
        n = g["n0"] + j * g["cell"]
        for i in range(g["w"]):
            pt = Point(g["e0"] + i * g["cell"], n)
            if campus_p.contains(pt):
                zones[j * g["w"] + i] = 1
            elif green_p is not None and green_p.contains(pt):
                zones[j * g["w"] + i] = 2
    zone_doc = {"w": g["w"], "h": g["h"], "b64": base64.b64encode(bytes(zones)).decode("ascii")}

    on = [b for b in buildings if b["onCampus"]]
    campus_ground = terrain.at(0, 0)
    doc = {
        "meta": {
            "origin": {"lat": ORIGIN_LAT, "lon": ORIGIN_LON},
            "groundAtOrigin": r1(campus_ground),
            "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "overtureRelease": release,
            "counts": {"buildings": len(buildings), "onCampus": len(on), "roads": len(roads),
                       "graphNodes": len(graph["nodes"]), "graphEdges": len(graph["edges"]),
                       "pois": len(pois), "areas": len(areas), "droppedFootprints": dropped},
            "attribution": [
                "Map data (c) OpenStreetMap contributors, ODbL",
                "Buildings: Overture Maps Foundation (OSM, Google Open Buildings, Microsoft ML Buildings)",
                "Elevation: AWS Terrain Tiles (Mapzen Terrarium)",
            ],
        },
        "boundary": boundary[:-1] if boundary[0] == boundary[-1] else boundary,
        "buildings": buildings,
        "roads": roads,
        "graph": graph,
        "gateCandidates": gates,
        "pois": pois,
        "areas": areas,
        "water": water,
        "nearZones": zone_doc,
    }
    out = WEB_DATA / "geo.generated.json"
    out.write_text(json.dumps(doc, separators=(",", ":")), encoding="utf-8")

    campus_area = unary_union([Polygon(b["poly"]) for b in on]).area if on else 0
    print(f"-> {out} ({out.stat().st_size // 1024} KB)")
    for k, v in doc["meta"]["counts"].items():
        print(f"  {k:18s} {v}")
    print(f"  campus boundary    {boundary_poly.area / 4046.86:.1f} acres")
    print(f"  campus footprint   {campus_area:.0f} m2 built")
    hs = {}
    for b in on:
        hs[b["heightSrc"]] = hs.get(b["heightSrc"], 0) + 1
    print(f"  on-campus heights  {hs}")
    named = [b["name"] for b in buildings if b["name"]]
    print(f"  named buildings    {named[:15]}")


if __name__ == "__main__":
    main()
