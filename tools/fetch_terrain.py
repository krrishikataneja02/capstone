"""Fetch elevation for the campus and a wide horizon ring.

Source: AWS Terrain Tiles (Terrarium PNG encoding, public, no key).
  elevation_m = R*256 + G + B/256 - 32768

Output: web/data/terrain.json with two grids:
  near: ~10 m cells over CONTEXT_BBOX (campus slope)
  far:  ~220 m cells over +-HORIZON_HALF_M (foothills on the skyline)
Heights are int16 decimetres, little-endian, base64 — compact and exact enough.
"""
import base64
import io
import json
import math
import struct

import requests
from PIL import Image

from config import CONTEXT_BBOX, HORIZON_HALF_M, TMP, USER_AGENT, WEB_DATA, to_local, to_latlon

TILE_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"


def lonlat_to_pixel(lat, lon, z):
    n = 2 ** z
    x = (lon + 180.0) / 360.0 * n * 256
    lr = math.radians(lat)
    y = (1.0 - math.log(math.tan(lr) + 1 / math.cos(lr)) / math.pi) / 2.0 * n * 256
    return x, y


def get_tile(z, x, y):
    cache = TMP / "tiles" / f"{z}_{x}_{y}.png"
    if cache.exists():
        return Image.open(cache).convert("RGB")
    cache.parent.mkdir(parents=True, exist_ok=True)
    r = requests.get(TILE_URL.format(z=z, x=x, y=y), headers={"User-Agent": USER_AGENT}, timeout=30)
    r.raise_for_status()
    cache.write_bytes(r.content)
    return Image.open(io.BytesIO(r.content)).convert("RGB")


class Mosaic:
    """Decoded elevation over the tiles covering a lat/lon box at zoom z."""

    def __init__(self, s, w, n, e, z):
        self.z = z
        x0, y0 = lonlat_to_pixel(n, w, z)
        x1, y1 = lonlat_to_pixel(s, e, z)
        self.tx0, self.ty0 = int(x0 // 256), int(y0 // 256)
        tx1, ty1 = int(x1 // 256), int(y1 // 256)
        self.w = (tx1 - self.tx0 + 1) * 256
        self.h = (ty1 - self.ty0 + 1) * 256
        self.elev = [0.0] * (self.w * self.h)
        for ty in range(self.ty0, ty1 + 1):
            for tx in range(self.tx0, tx1 + 1):
                px = get_tile(z, tx, ty).load()
                ox, oy = (tx - self.tx0) * 256, (ty - self.ty0) * 256
                for j in range(256):
                    row = (oy + j) * self.w + ox
                    for i in range(256):
                        r, g, b = px[i, j]
                        self.elev[row + i] = r * 256 + g + b / 256 - 32768

    def sample(self, lat, lon):
        x, y = lonlat_to_pixel(lat, lon, self.z)
        x -= self.tx0 * 256 + 0.5
        y -= self.ty0 * 256 + 0.5
        x = min(max(x, 0), self.w - 1.001)
        y = min(max(y, 0), self.h - 1.001)
        i, j = int(x), int(y)
        fx, fy = x - i, y - j
        e = self.elev
        a = e[j * self.w + i]
        b = e[j * self.w + i + 1]
        c = e[(j + 1) * self.w + i]
        d = e[(j + 1) * self.w + i + 1]
        return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def grid(mosaic, e0, n0, e1, n1, cell):
    w = int(round((e1 - e0) / cell)) + 1
    h = int(round((n1 - n0) / cell)) + 1
    vals = []
    lo, hi = 1e9, -1e9
    for j in range(h):  # row 0 = south edge
        n = n0 + j * cell
        for i in range(w):
            lat, lon = to_latlon(e0 + i * cell, n)
            v = mosaic.sample(lat, lon)
            lo, hi = min(lo, v), max(hi, v)
            vals.append(int(round(v * 10)))
    raw = struct.pack(f"<{len(vals)}h", *vals)
    return {
        "e0": e0, "n0": n0, "cell": cell, "w": w, "h": h,
        "min": round(lo, 1), "max": round(hi, 1),
        "dm_b64": base64.b64encode(raw).decode("ascii"),
    }


def main():
    S, W, N, E = CONTEXT_BBOX
    e0, n0 = to_local(S, W)
    e1, n1 = to_local(N, E)
    near_m = Mosaic(S, W, N, E, 15)
    near = grid(near_m, e0, n0, e1, n1, 10.0)
    print(f"near: {near['w']}x{near['h']} @10m, elev {near['min']}..{near['max']} m")

    H = HORIZON_HALF_M
    fs, fw = to_latlon(-H, -H)
    fn, fe = to_latlon(H, H)
    far_m = Mosaic(fs, fw, fn, fe, 11)
    far = grid(far_m, -H, -H, H, H, 220.0)
    print(f"far:  {far['w']}x{far['h']} @220m, elev {far['min']}..{far['max']} m")

    WEB_DATA.mkdir(parents=True, exist_ok=True)
    out = WEB_DATA / "terrain.json"
    out.write_text(json.dumps({"source": "AWS Terrain Tiles (Terrarium) - SRTM and others", "near": near, "far": far}),
                   encoding="utf-8")
    print(f"-> {out} ({out.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
