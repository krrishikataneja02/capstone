"""Download freely-licensed UPES photos from Wikimedia Commons.

Pulls every file in Category:UPES plus a few known titles, saves 1600px
versions to reference/commons/ and writes reference/ATTRIBUTION.md with the
author and licence of each (required by CC BY / CC BY-SA).
"""
import html
import re
import time

import requests

from config import REFERENCE, USER_AGENT

API = "https://commons.wikimedia.org/w/api.php"
KNOWN = [
    "File:Upes dehradun main entrance.jpg",
    "File:Upes dehradun campus2.jpg",
    "File:UPES Campus.jpg",
    "File:Upesdehraduncampus.jpg",
    "File:UPES Beautiful Campus.jpg",
    "File:Upes in Pondha valley Dehradun.jpg",
    "File:MIG-23 at UPES.jpg",
    "File:Vijayant Battle Tank.jpg",
    "File:UPES-New-Logo.png",
]
S = requests.Session()
S.headers["User-Agent"] = USER_AGENT


def strip_tags(s):
    return html.unescape(re.sub(r"<[^>]+>", "", s or "")).strip()


def category_files():
    titles, cont = [], {}
    while True:
        r = S.get(API, params={"action": "query", "list": "categorymembers", "cmtitle": "Category:UPES",
                               "cmtype": "file", "cmlimit": 100, "format": "json", **cont}, timeout=30).json()
        titles += [m["title"] for m in r["query"]["categorymembers"]]
        if "continue" not in r:
            return titles
        cont = r["continue"]


def info(titles):
    out = []
    for i in range(0, len(titles), 40):
        r = S.get(API, params={"action": "query", "titles": "|".join(titles[i:i + 40]), "prop": "imageinfo",
                               "iiprop": "url|extmetadata|mime", "iiurlwidth": 1600, "format": "json"},
                  timeout=30).json()
        for page in r["query"]["pages"].values():
            if "imageinfo" not in page:
                continue
            ii = page["imageinfo"][0]
            md = ii.get("extmetadata", {})
            out.append({
                "title": page["title"],
                "page": ii.get("descriptionurl"),
                "url": ii.get("thumburl") or ii["url"],
                "mime": ii.get("mime"),
                "artist": strip_tags(md.get("Artist", {}).get("value")),
                "license": md.get("LicenseShortName", {}).get("value", "?"),
                "desc": strip_tags(md.get("ImageDescription", {}).get("value"))[:200],
            })
    return out


def main():
    dest = REFERENCE / "commons"
    dest.mkdir(parents=True, exist_ok=True)
    titles = sorted(set(KNOWN) | set(category_files()))
    items = [it for it in info(titles) if it["mime"] and it["mime"].startswith("image/")]
    lines = ["# Reference image attribution", "",
             "Downloaded from Wikimedia Commons by `tools/fetch_reference_images.py`.",
             "Each image keeps its own licence; credit the author when shown in the app.", ""]
    for it in items:
        name = re.sub(r"[^\w.-]+", "_", it["title"].removeprefix("File:"))
        if it["url"].lower().endswith((".jpg", ".jpeg")) and not name.lower().endswith((".jpg", ".jpeg")):
            name += ".jpg"
        path = dest / name
        if not path.exists():
            for attempt in range(5):
                r = S.get(it["url"], timeout=60)
                if r.status_code != 429:
                    break
                time.sleep(10 * (attempt + 1))  # upload.wikimedia.org rate-limits bursts
            r.raise_for_status()
            path.write_bytes(r.content)
            time.sleep(2)
        lines.append(f"- **{name}** — {it['artist'] or 'unknown author'}, {it['license']}. "
                     f"[source]({it['page']}){' — ' + it['desc'] if it['desc'] else ''}")
        print(f"  {name}  ({it['license']})")
    (REFERENCE / "ATTRIBUTION.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"{len(items)} images -> {dest}")


if __name__ == "__main__":
    main()
