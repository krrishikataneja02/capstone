"""Fetch building footprints from Overture Maps for the context bbox.

Overture merges OSM with Google and Microsoft ML-traced footprints, so it
covers campus buildings OSM never mapped. Public S3, no key.

Output: .tmp/buildings.geojson
"""
import json

from overturemaps import core
from shapely import wkb
from shapely.geometry import mapping

from config import CONTEXT_BBOX, TMP

S, W, N, E = CONTEXT_BBOX


def first_source(sources):
    if not sources:
        return None
    return sources[0].get("dataset")


def main():
    TMP.mkdir(parents=True, exist_ok=True)
    release = core.get_latest_release()
    reader = core.record_batch_reader("building", bbox=(W, S, E, N), release=release)
    if reader is None:
        raise SystemExit("Overture returned no reader (bbox or release problem)")

    features = []
    for batch in reader:
        for row in batch.to_pylist():
            geom = wkb.loads(row["geometry"])
            names = row.get("names") or {}
            features.append({
                "type": "Feature",
                "geometry": mapping(geom),
                "properties": {
                    "id": row["id"],
                    "name": names.get("primary"),
                    "height": row.get("height"),
                    "num_floors": row.get("num_floors"),
                    "class": row.get("class"),
                    "subtype": row.get("subtype"),
                    "source": first_source(row.get("sources")),
                },
            })

    out = TMP / "buildings.geojson"
    out.write_text(json.dumps({"type": "FeatureCollection", "release": release, "features": features}), encoding="utf-8")
    by_src = {}
    for f in features:
        s = f["properties"]["source"] or "?"
        by_src[s] = by_src.get(s, 0) + 1
    print(f"Overture {release}: {len(features)} buildings -> {out}")
    for s, n in sorted(by_src.items(), key=lambda kv: -kv[1]):
        print(f"  {s:30s} {n}")


if __name__ == "__main__":
    main()
