"""Shared constants for the UPES twin data pipeline.

Every tool imports from here so the bbox, origin and output paths can only
drift in one place.
"""
from math import cos, radians
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TMP = ROOT / ".tmp"
WEB_DATA = ROOT / "web" / "data"
REFERENCE = ROOT / "reference"

# OSM way for the Bidholi campus ("Energy Acres") boundary.
CAMPUS_WAY_ID = 321638232

# Scene origin: centre of the campus boundary bbox.
ORIGIN_LAT = 30.41717
ORIGIN_LON = 77.96819

# Context bbox (S, W, N, E): campus plus the hostel/PG belt to the south.
CONTEXT_BBOX = (30.4020, 77.9580, 30.4240, 77.9780)

# Horizon ring half-width in metres (foothills and the Mussoorie ridge).
HORIZON_HALF_M = 14000

USER_AGENT = "upes-twin/0.1 (unofficial student campus digital twin)"

OVERPASS_MIRRORS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
]

M_PER_DEG_LAT = 110574.0
M_PER_DEG_LON = 111320.0 * cos(radians(ORIGIN_LAT))


def to_local(lat: float, lon: float) -> tuple[float, float]:
    """lat/lon -> (east, north) metres from ORIGIN. Equirectangular is
    accurate to well under 1 m across a few km at this latitude."""
    return ((lon - ORIGIN_LON) * M_PER_DEG_LON, (lat - ORIGIN_LAT) * M_PER_DEG_LAT)


def to_latlon(east: float, north: float) -> tuple[float, float]:
    return (ORIGIN_LAT + north / M_PER_DEG_LAT, ORIGIN_LON + east / M_PER_DEG_LON)
