"""Cut wall textures out of our own photos (blueprint/findings.json "materials") -> web/textures/.

    python tools/make_textures.py

Each crop has its lighting evened out (divided by a heavy blur, so a sunlit corner doesn't repeat as a stripe),
is resized to 1024 px and saved as JPEG. The twin tiles it with mirrored repeats, at tile_m metres per tile.
A "*_color" entry only measures the crop's average colour. Writes web/textures/materials.json for the renderer.
Only crops of walls go in web/ (no people): check each new crop before shipping.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter, ImageStat

sys.path.insert(0, str(Path(__file__).parent))
from build_blueprint import BP, say  # noqa: E402
from config import WEB_DATA  # noqa: E402

OUT = WEB_DATA.parent / "textures"


def even_light(im: Image.Image) -> Image.Image:
    """Divide out large-scale lighting (a heavy blur), keeping the crop's mean colour."""
    a = np.asarray(im, dtype=np.float32)
    blur = np.asarray(im.filter(ImageFilter.GaussianBlur(max(im.size) / 6)), dtype=np.float32)
    out = a / np.maximum(blur, 1.0) * a.reshape(-1, 3).mean(axis=0)
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8))


def main() -> None:
    mats = json.loads((BP / "findings.json").read_text(encoding="utf-8")).get("materials", {})
    OUT.mkdir(exist_ok=True)
    meta = {}
    for name, m in mats.items():
        if name.startswith("_"):
            continue
        im = Image.open(BP / m["photo"]).convert("RGB")
        w, h = im.size
        x0, y0, x1, y1 = m["box"]
        crop = im.crop((int(x0 * w), int(y0 * h), int(x1 * w), int(y1 * h)))
        if name.endswith("_color"):
            px = np.asarray(crop, dtype=np.int32).reshape(-1, 3)
            if m.get("mask") == "red":   # only clearly reddish pixels (brick), so sky and shade don't mix in
                px = px[(px[:, 0] > px[:, 1] + 45) & (px[:, 0] > px[:, 2] + 40)]
            r, g, b = (int(v) for v in np.median(px, axis=0))
            meta[name] = f"#{r:02x}{g:02x}{b:02x}"
            say(f"  {name}: {meta[name]}")
            continue
        tex = even_light(crop)
        tex.thumbnail((1024, 1024), Image.LANCZOS)
        tex.save(OUT / f"{name}.jpg", "JPEG", quality=85, optimize=True)
        meta[name] = {"file": f"textures/{name}.jpg", "tile_m": m.get("tile_m", [2, 2])}
        say(f"  {name}: {tex.size[0]}x{tex.size[1]} -> web/textures/{name}.jpg")
    (OUT / "materials.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    say("Wrote web/textures/materials.json")


if __name__ == "__main__":
    main()
