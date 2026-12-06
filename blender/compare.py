"""Side-by-side sheet: the real photo (left) and the Blender render from the same camera (right).

    python blender/compare.py <render.jpg> [<photo name>] [<out.jpg>]
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageOps

render = Path(sys.argv[1])
photo = sys.argv[2] if len(sys.argv) > 2 else "IMG_5119.JPG"
out = Path(sys.argv[3]) if len(sys.argv) > 3 else render.with_name(render.stem + "_vs_photo.jpg")
p = ImageOps.exif_transpose(Image.open(Path(r"E:\upes-photos\2026-12-01-campus-drive") / photo)).convert("RGB")
r = Image.open(render).convert("RGB")
h = 900
p = p.resize((round(p.width * h / p.height), h), Image.LANCZOS)
r = r.resize((round(r.width * h / r.height), h), Image.LANCZOS)
s = Image.new("RGB", (p.width + r.width + 12, h + 40), "white")
s.paste(p, (0, 40))
s.paste(r, (p.width + 12, 40))
d = ImageDraw.Draw(s)
d.text((10, 12), "PHOTO (iPhone, 1 Dec 12:40)", fill="black")
d.text((p.width + 22, 12), "BLENDER (same camera pose, lens and sun)", fill="black")
s.save(out, quality=90)
print(out)
