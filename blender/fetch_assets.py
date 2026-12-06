"""Download the free CC0 assets the Blender scenes use, from Poly Haven, into E:\\upes-blender\\assets.

    python blender/fetch_assets.py            (skips files already there with the right checksum)

Poly Haven assets are CC0 (no attribution needed; we credit them anyway in blender/README.md).
Models come as .blend + their texture files; textures as 2k JPGs (colour, OpenGL normal, roughness).
"""
from __future__ import annotations

import hashlib
import json
import sys
import urllib.request
from pathlib import Path

ROOT = Path(r"E:\upes-blender\assets")
API = "https://api.polyhaven.com/files/"
UA = {"User-Agent": "upes-twin-asset-fetch/1.0"}

MODELS = ["planter_pot_clay", "island_tree_01", "shrub_02"]
TEXTURES = ["stone_wall", "patterned_paving", "concrete_floor_worn_001", "brushed_concrete"]
RES = "2k"


def get(url: str) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as r:
        return r.read()


def save(url: str, md5: str | None, out: Path) -> None:
    if out.exists() and (md5 is None or hashlib.md5(out.read_bytes()).hexdigest() == md5):
        return
    data = get(url)
    if md5 and hashlib.md5(data).hexdigest() != md5:
        sys.exit(f"checksum mismatch: {url}")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(data)
    print(f"  {out.relative_to(ROOT)}  ({len(data) // 1024} KB)")


def main() -> None:
    for mid in MODELS:
        print(mid)
        f = json.loads(get(API + mid))["blend"][RES]["blend"]
        save(f["url"], f.get("md5"), ROOT / mid / Path(f["url"]).name)
        for rel, inc in f.get("include", {}).items():
            save(inc["url"], inc.get("md5"), ROOT / mid / rel)
    for tid in TEXTURES:
        print(tid)
        d = json.loads(get(API + tid))
        for kind in ("Diffuse", "nor_gl", "Rough"):
            f = d[kind][RES]["jpg"]
            save(f["url"], f.get("md5"), ROOT / tid / Path(f["url"]).name)


if __name__ == "__main__":
    main()
