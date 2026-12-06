"""Fetch OpenStreetMap data for the campus and its surroundings.

Output: .tmp/osm.json (raw Overpass JSON with inline geometry).
Tries each Overpass mirror in turn; Overpass is free but rate-limited.
"""
import json
import sys
import time

import requests

from config import CAMPUS_WAY_ID, CONTEXT_BBOX, OVERPASS_MIRRORS, TMP, USER_AGENT

S, W, N, E = CONTEXT_BBOX
BB = f"({S},{W},{N},{E})"

QUERY = f"""
[out:json][timeout:90];
(
  way({CAMPUS_WAY_ID});
  way["highway"]{BB};
  way["building"]{BB};
  way["landuse"]{BB};
  way["leisure"]{BB};
  way["natural"]{BB};
  way["waterway"]{BB};
  way["amenity"]{BB};
  node["name"]{BB};
  node["amenity"]{BB};
  node["shop"]{BB};
);
out body geom;
"""


def fetch() -> dict:
    last_err = None
    for url in OVERPASS_MIRRORS:
        for attempt in range(2):
            try:
                r = requests.post(url, data={"data": QUERY}, headers={"User-Agent": USER_AGENT}, timeout=120)
                if r.status_code == 200:
                    return r.json()
                last_err = f"{url} -> HTTP {r.status_code}"
            except (requests.RequestException, ValueError) as e:
                last_err = f"{url} -> {e}"
            print(f"  retry: {last_err}", file=sys.stderr)
            time.sleep(3 * (attempt + 1))
    raise SystemExit(f"All Overpass mirrors failed: {last_err}")


def main():
    TMP.mkdir(parents=True, exist_ok=True)
    data = fetch()
    els = data.get("elements", [])
    out = TMP / "osm.json"
    out.write_text(json.dumps(data), encoding="utf-8")

    kinds = {}
    for el in els:
        t = el.get("tags", {})
        k = next((key for key in ("building", "highway", "landuse", "leisure", "natural", "waterway", "amenity", "shop")
                  if key in t), "other")
        kinds[k] = kinds.get(k, 0) + 1
    if not any(el.get("id") == CAMPUS_WAY_ID and el["type"] == "way" for el in els):
        raise SystemExit("Campus boundary way missing from response")
    print(f"OSM: {len(els)} elements -> {out}")
    for k, v in sorted(kinds.items(), key=lambda kv: -kv[1]):
        print(f"  {k:10s} {v}")


if __name__ == "__main__":
    main()
