"""Fetch openly licensed coin-slab photos from Wikimedia Commons.

Why Commons: every file carries a machine-readable license and author, so the
manifest can attribute correctly and the images can be redistributed (unlike
auction or grading-site photos). Be polite: serial requests, honour Retry-After.

Usage: python3 -I worker/scripts/fetch_commons.py [--out data/commons]
"""
import argparse
import json
import re
import sys
import time
import urllib.parse
import urllib.request
import urllib.error
from pathlib import Path

API = "https://commons.wikimedia.org/w/api.php"
UA = "pre-ship-check-dev/0.1 (open-source coin slab reader prototype)"
SEED_CATEGORIES = [
    "Category:PCGS coin slabs",
    "Category:NGC coin slabs",
    "Category:Coin slabs",
    "Category:Coin grading",
    "Category:ANACS",
    "Category:Independent Coin Grading",
    "Category:Professional Coin Grading Service",
    "Category:Numismatic Guaranty Corporation",
]
EXTRA_SEARCHES = [
    "PCGS certified", "PCGS slab", "NGC graded slab", "NGC slabbed", "graded coin slab",
    "slabbed coin", "ANACS slab", "ICG graded", "PCGS MS", "NGC MS", "NGC PF", "PCGS PR",
    "coin holder certified", "encapsulated coin graded", "American Silver Eagle graded",
    "Morgan dollar graded NGC", "Morgan dollar graded PCGS", "Saddle Ridge Hoard slab",
    "Redfield Hoard slabbed", "Peace dollar graded", "graded gold eagle slab",
]
# Only keep files whose NAME suggests a slab. Search hits are noisy (banknotes, pages).
NAME_FILTER = re.compile(
    r"slab|pcgs|ngc|graded|holder|certif|anacs|icg|encapsul|paramount|hoard|cac", re.I)
OK_LICENSES = re.compile(r"^(cc0|cc[- ]by|cc[- ]by[- ]sa|public domain|pd)", re.I)
IMG_EXT = (".jpg", ".jpeg", ".png")


def get(url: str, retries: int = 6) -> bytes:
    for attempt in range(retries):
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code in (429, 503):
                wait = int(e.headers.get("Retry-After", "30")) + 2 + attempt * 5
                print(f"  rate limited, sleeping {wait}s", file=sys.stderr)
                time.sleep(wait)
                continue
            raise
    raise RuntimeError(f"gave up on {url}")


def api(**params) -> dict:
    params["format"] = "json"
    url = API + "?" + urllib.parse.urlencode(params)
    time.sleep(1.5)
    return json.loads(get(url))


def category_files(cat: str, depth: int = 2) -> list[str]:
    titles, subcats = [], []
    cont = {}
    while True:
        d = api(action="query", list="categorymembers", cmtitle=cat,
                cmtype="file|subcat", cmlimit=200, **cont)
        for m in d.get("query", {}).get("categorymembers", []):
            (subcats if m["title"].startswith("Category:") else titles).append(m["title"])
        if "continue" in d:
            cont = d["continue"]
        else:
            break
    if depth > 0:
        for sc in subcats:
            titles += category_files(sc, depth - 1)
    return titles


def search_files(q: str) -> list[str]:
    d = api(action="query", list="search", srsearch=q, srnamespace=6, srlimit=30)
    return [x["title"] for x in d.get("query", {}).get("search", [])]


def info(titles: list[str]) -> list[dict]:
    out = []
    for i in range(0, len(titles), 20):
        chunk = titles[i:i + 20]
        d = api(action="query", titles="|".join(chunk), prop="imageinfo",
                iiprop="url|size|extmetadata|mime", iiurlwidth=1600)
        for p in d.get("query", {}).get("pages", {}).values():
            ii = (p.get("imageinfo") or [None])[0]
            if not ii:
                continue
            md = ii.get("extmetadata", {})
            strip = lambda k: re.sub(r"<[^>]+>", "", md.get(k, {}).get("value", "")).strip()
            out.append({
                "title": p["title"],
                "page_url": "https://commons.wikimedia.org/wiki/" + urllib.parse.quote(p["title"].replace(" ", "_")),
                "download_url": ii["url"] if ii.get("size", 0) < 9_000_000 else (ii.get("thumburl") or ii["url"]),
                "width": ii.get("thumbwidth") or ii["width"],
                "orig_width": ii["width"], "orig_height": ii["height"],
                "license": strip("LicenseShortName"),
                "license_url": strip("LicenseUrl"),
                "author": strip("Artist"),
                "description": strip("ImageDescription")[:300],
            })
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="data/commons")
    args = ap.parse_args()
    out = Path(args.out)
    (out / "images").mkdir(parents=True, exist_ok=True)

    titles: list[str] = []
    for c in SEED_CATEGORIES:
        print("category", c)
        titles += category_files(c)
    for q in EXTRA_SEARCHES:
        print("search", q)
        titles += search_files(q)
    titles = sorted({t for t in titles if t.lower().endswith(IMG_EXT) and NAME_FILTER.search(t)})
    print(len(titles), "candidate files")

    manifest = []
    for rec in info(titles):
        if not OK_LICENSES.match(rec["license"]):
            print("  skip (license)", rec["title"], rec["license"])
            continue
        if min(rec["orig_width"], rec["orig_height"]) < 400:
            print("  skip (small)", rec["title"])
            continue
        name = re.sub(r"[^A-Za-z0-9._-]+", "_", rec["title"].removeprefix("File:"))
        dest = out / "images" / name
        if not dest.exists():
            time.sleep(1.5)
            dest.write_bytes(get(rec["download_url"]))
        rec["file"] = f"images/{name}"
        manifest.append(rec)
        print("  ok", name, rec["license"], flush=True)
        (out / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False))

    (out / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False))
    print("wrote", len(manifest), "images to", out)


if __name__ == "__main__":
    main()
