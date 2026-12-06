"""Render web/data/geo.generated.json to .tmp/preview.png for a visual check.

Campus buildings are orange, context buildings grey, roads by type, the
campus boundary as a dashed outline. Building indices are printed on campus
footprints so they can be referred to while labelling.
"""
import json
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.patches import Polygon as MplPoly  # noqa: E402

from config import TMP, WEB_DATA  # noqa: E402

ROAD_STYLE = {"road": ("#6b6b6b", 2.2), "service": ("#9a9a9a", 1.4), "track": ("#b49a6a", 1.0),
              "foot": ("#c0504d", 0.9), "steps": ("#c0504d", 1.6)}


def main():
    zoom_campus = "--campus" in sys.argv
    doc = json.loads((WEB_DATA / "geo.generated.json").read_text(encoding="utf-8"))
    fig, ax = plt.subplots(figsize=(13, 13), dpi=110)
    ax.set_facecolor("#f4f1ea")

    for a in doc["areas"]:
        ax.add_patch(MplPoly(a["poly"], closed=True, fc="#cfe3c0" if a["green"] else "#e6e0d4", ec="none"))
    for w in doc["water"]:
        xs, ys = zip(*w["pts"])
        ax.plot(xs, ys, color="#6aa7d8", lw=1.5)
    for r in doc["roads"]:
        c, lw = ROAD_STYLE.get(r["kind"], ("#999", 1))
        xs, ys = zip(*r["pts"])
        ax.plot(xs, ys, color=c, lw=lw, solid_capstyle="round", zorder=2)

    campus_i = 0
    for b in doc["buildings"]:
        on = b["onCampus"]
        ax.add_patch(MplPoly(b["poly"], closed=True, fc="#e8833a" if on else "#b9b4ab",
                             ec="#7a3c10" if on else "#8f8a80", lw=0.6, zorder=3))
        if on:
            ax.text(*b["anchor"], str(campus_i), fontsize=7, ha="center", va="center", zorder=5, clip_on=True,
                    color="#2b1405", weight="bold")
            campus_i += 1
        elif b["name"]:
            ax.text(*b["anchor"], b["name"], fontsize=6, ha="center", zorder=5, color="#333", clip_on=True)

    bx, by = zip(*(doc["boundary"] + doc["boundary"][:1]))
    ax.plot(bx, by, color="#1d4f91", lw=2, ls="--", zorder=4)
    for p in doc["pois"]:
        if p["name"]:
            ax.plot(*p["at"], "o", ms=3, color="#1d4f91", zorder=6)
            ax.text(p["at"][0] + 4, p["at"][1] + 4, p["name"], fontsize=6, color="#1d4f91", zorder=6, clip_on=True)

    if zoom_campus:
        ax.set_xlim(min(bx) - 60, max(bx) + 60)
        ax.set_ylim(min(by) - 60, max(by) + 60)
    ax.set_aspect("equal")
    ax.set_title(f"UPES Bidholi - {doc['meta']['counts']['onCampus']} campus buildings "
                 f"(Overture {doc['meta']['overtureRelease']})", fontsize=11)
    ax.set_xlabel("east (m)")
    ax.set_ylabel("north (m)")
    out = TMP / ("preview-campus.png" if zoom_campus else "preview.png")
    fig.savefig(out, bbox_inches="tight")
    print(f"-> {out}")


if __name__ == "__main__":
    main()
