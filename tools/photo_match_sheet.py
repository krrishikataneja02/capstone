"""Put each photo next to the twin rendered from the same spot (tools/photo_match.mjs) -> one comparison sheet.

    python tools/photo_match_sheet.py <jobs.json> <out.jpg>
"""
import json
import re
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
jobs = json.loads(Path(sys.argv[1]).read_text())
H = 420
font = ImageFont.truetype("arial.ttf", 16)
rows = []
for j in jobs:
    photo = Image.open(ROOT / j["photo"]).convert("RGB")
    rend = Image.open(ROOT / ".tmp" / f"match-{re.sub(r'[^a-z0-9]+', '-', j['label'].lower())}.png").convert("RGB")
    for im in (photo, rend):
        im.thumbnail((10_000, H))
    row = Image.new("RGB", (photo.width + rend.width + 10, H + 24), "white")
    row.paste(photo, (0, 24))
    row.paste(rend, (photo.width + 10, 24))
    ImageDraw.Draw(row).text((4, 3), f"{j['label']}: photo (left) vs twin from the same GPS spot, heading {j['heading']:.0f} deg, "
                                       f"{j['f35']} mm lens, {j['time']} IST", fill="black", font=font)
    rows.append(row)
W = max(r.width for r in rows)
sheet = Image.new("RGB", (W, sum(r.height for r in rows) + 8 * len(rows)), "white")
y = 0
for r in rows:
    sheet.paste(r, (0, y))
    y += r.height + 8
sheet.save(sys.argv[2], quality=85)
print(sys.argv[2], sheet.size)
