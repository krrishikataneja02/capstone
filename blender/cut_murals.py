"""Cut the Block 6 murals out of the rectified wall photo (calibrate_photo.py output) as transparent PNGs, with their
position on the wall in metres.

    python blender/cut_murals.py

Mask: the murals' solid parts are traced as exact shapes (SHAPES, rectified preview px); the free-hanging wires
are found as long, thin, dark strokes. Writes E:\\upes-blender\\textures\\mural_*.png and murals.json (x0, x1 from the wall's west corner,
y0, y1 above the wall base, metres).
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage as ndi

CAL = Path(r"E:\upes-blender\calib")
OUT = Path(r"E:\upes-blender\textures")

# wall corner, wall base and scale on the rectified image's preview, measured (blender/block6.json "photo")
_P = json.loads((Path(__file__).with_name("block6.json")).read_text(encoding="utf-8"))["photo"]
PREVIEW, CORNER_X, BASE_Y, PX_PER_M = _P["rect_preview_w"], _P["corner_x"], _P["base_y"], _P["px_per_m"]
CROPS = {                                                   # preview px boxes around each mural
    "mural_panels": (325, 600, 690, 1060),
    "mural_circle": (880, 630, 1195, 915),
}


# the murals' solid parts, traced on the rectified preview (px): rectangles (frame included), circles, triangles
SHAPES = {
    "mural_panels": [
        ("rect", (391.7, 624.0, 470.4, 925.8)),                       # left panel
        ("rect", (517.5, 667.5, 593.3, 1035.0)),                      # right panel
        ("circle", (596.7, 966.7, 38.0, 38.0)),                       # small disc on the right panel
        ("poly", [(377.9, 645.8), (382.1, 689.6), (431.3, 712.5)]),   # dark triangle
        ("poly", [(355.0, 721.7), (425.8, 710.4), (396.7, 732.5), (355.8, 761.7)]),  # red + orange triangles
    ],
    "mural_circle": [
        ("circle", (1009.8, 794.6, 110.3, 106.8)),                    # big disc with the aeroplane
        ("circle", (1075.7, 868.2, 30.4, 30.4)),                      # small disc
        ("poly", [(922.1, 887.9), (1017.5, 831.1), (955.0, 897.9)]),  # yellow / teal triangle
    ],
}


def mask_for(rgb: np.ndarray, shapes, box, k: float) -> np.ndarray:
    """Traced shapes, plus the free-hanging wires: long, thin, dark strokes (speckle chips are tiny)."""
    from PIL import ImageDraw
    x0, y0 = box[0], box[1]
    img = Image.new("L", (rgb.shape[1], rgb.shape[0]), 0)
    d = ImageDraw.Draw(img)
    P = lambda x, y: ((x - x0) * k, (y - y0) * k)
    for kind, v in shapes:
        if kind == "rect":
            d.rectangle([P(v[0], v[1]), P(v[2], v[3])], fill=255)
        elif kind == "circle":
            cx, cy = P(v[0], v[1])
            d.ellipse([cx - v[2] * k, cy - v[3] * k, cx + v[2] * k, cy + v[3] * k], fill=255)
        else:
            d.polygon([P(*q) for q in v], fill=255)
    solid = np.asarray(img) > 0
    lum = rgb.mean(2)
    sat = rgb.max(2) - rgb.min(2)
    dark = (ndi.median_filter(lum, 5) < 0.2) & (sat < 0.15)
    lab, n = ndi.label(ndi.binary_closing(dark, iterations=2))
    keep = [i + 1 for i, sl in enumerate(ndi.find_objects(lab))
            if sl and max(sl[0].stop - sl[0].start, sl[1].stop - sl[1].start) > 150]
    wires = ndi.binary_dilation(np.isin(lab, keep), iterations=2)
    return solid | wires


def main() -> None:
    rect = Image.open(CAL / "block6_side_rect.jpg").convert("RGB")
    k = rect.width / PREVIEW
    meta = {}
    for name, (x0, y0, x1, y1) in CROPS.items():
        box = tuple(int(v * k) for v in (x0, y0, x1, y1))
        rgb = np.asarray(rect.crop(box), np.float32) / 255
        m = mask_for(rgb, SHAPES[name], (x0, y0), k)
        alpha = Image.fromarray((m * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1.2))
        out = rect.crop(box).convert("RGBA")
        out.putalpha(alpha)
        OUT.mkdir(parents=True, exist_ok=True)
        out.save(OUT / f"{name}.png")
        meta[name] = {"x0": (x0 - CORNER_X) / PX_PER_M, "x1": (x1 - CORNER_X) / PX_PER_M,
                      "y0": (BASE_Y - y1) / PX_PER_M, "y1": (BASE_Y - y0) / PX_PER_M,
                      "px": [out.width, out.height], "coverage": round(float(m.mean()), 3)}
        print(name, meta[name])
    (OUT / "murals.json").write_text(json.dumps(meta, indent=1))


if __name__ == "__main__":
    main()
