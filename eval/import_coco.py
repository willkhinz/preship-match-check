"""Turn a COCO export of slab photos into a dataset the eval can use, with BLIND human labeling.

The export marks where label fields are, not what they say. Truth therefore comes from a person
reading each photo in eval/qc/review_server.py without seeing the reader's answer (otherwise the
reader would be grading itself).

    python eval/import_coco.py build  data/private/roboflow     # needs raw/{train,valid,test}/
    python eval/qc/review_server.py --queue data/private/roboflow/queue.json \
        --images data/private/roboflow --out data/private/roboflow/decisions.jsonl
    python eval/import_coco.py apply  data/private/roboflow     # decisions -> truth in labels.json

The queue is in seeded random order, so however many get labeled, they are a random sample.
"""
from __future__ import annotations

import collections
import hashlib
import json
import random
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = "roboflow-ngc"
FRONT_CLASSES = {"cert_no", "grade", "year", "header"}
DENOMS = {"h10c": "$0.05", "2c": "$0.02", "3c": "$0.03", "1c": "$0.01", "5c": "$0.05", "10c": "$0.1", "25c": "$0.25", "50c": "$0.5"}


def canon_grade(s: str) -> str | None:
    m = re.fullmatch(r"\s*(MS|PF|PR|SP|AU|XF|EF|VF|VG|F|AG|G|FR|PO)\s*-?\s*(\d{1,2})\s*\+?\s*\*?\s*", s, re.I)
    if not m:
        return None
    pre = m[1].upper().replace("PR", "PF").replace("EF", "XF")
    return f"{pre} {int(m[2])}" if 1 <= int(m[2]) <= 70 else None


def canon_denom(s: str) -> str | None:
    t = s.strip().lower().replace(" ", "")
    t = re.sub(r"^[sg](?=\$)", "", t)  # NGC prints S$1 / G$10
    if t in DENOMS:
        return DENOMS[t]
    m = re.fullmatch(r"\$?(\d+(?:\.\d+)?)", t)
    if not m:
        return None
    v = float(m[1])
    return f"${v:g}" if v in (0.5, 1, 2.5, 3, 5, 10, 20, 25, 50, 100) else None


def to_truth(edits: dict) -> tuple[dict | None, list[str]]:
    """Normalise what a person typed. Returns (truth, problems); any problem means no truth."""
    bad: list[str] = []
    grader = str(edits.get("grader", "")).strip().upper()
    if grader not in ("NGC", "PCGS"):
        bad.append("grader")
    cert = re.sub(r"[\s-]", "", str(edits.get("cert", "")))
    if not re.fullmatch(r"\d{6,10}", cert):
        bad.append("cert")
    grade = canon_grade(str(edits.get("grade", "")))
    if grade is None:
        bad.append("grade")
    year = str(edits.get("year", "")).strip()
    if not (year.isdigit() and 1700 <= int(year) <= 2100):
        bad.append("year")
    mint = re.sub(r"[\s()\-'\"\u2018\u2019]", "", str(edits.get("mintMark", ""))).upper()  # NGC prints some as (S)
    if mint not in ("", "P", "D", "S", "O", "W", "C", "CC"):
        bad.append("mintMark")
    denom = canon_denom(str(edits.get("denomination", "")))
    if denom is None:
        bad.append("denomination")
    if bad:
        return None, bad
    return {"grader": grader, "cert": cert, "grade": grade, "year": int(year), "mintMark": mint, "denomination": denom}, []


def union_box(boxes: list[list[float]], w: int, h: int, pad: float = 0.04) -> list[int] | None:
    if not boxes:
        return None
    x0 = max(0, min(b[0] for b in boxes) - pad * w)
    y0 = max(0, min(b[1] for b in boxes) - pad * h)
    x1 = min(w, max(b[0] + b[2] for b in boxes) + pad * w)
    y1 = min(h, max(b[1] + b[3] for b in boxes) + pad * h)
    return [int(x0), int(y0), int(x1 - x0), int(y1 - y0)]


def load_coco(base: Path) -> list[dict]:
    rows = []
    for split in ("train", "valid", "test"):
        ann = base / "raw" / split / "_annotations.coco.json"
        if not ann.exists():
            continue
        d = json.loads(ann.read_text())
        names = {c["id"]: c["name"] for c in d["categories"]}
        by_img = collections.defaultdict(list)
        for a in d["annotations"]:
            by_img[a["image_id"]].append((names[a["category_id"]], a["bbox"]))
        for im in d["images"]:
            # the file name comes from a downloaded file: keep only its last part
            name = Path(im["file_name"]).name
            found = by_img[im["id"]]
            classes = {c for c, _ in found}
            view = "front" if classes & FRONT_CLASSES else "back" if "coins_ngc_back" in classes else "unknown"
            box = union_box([b for c, b in found if c not in ("ngc", "coins_ngc_back")], im["width"], im["height"])
            rows.append({"file": f"raw/{split}/{name}", "source": SOURCE, "level": "real", "truth": None,
                         "view_hint": view, "label_box": box, "roboflow_split": split})
    return rows


def build(base: Path, seed: int = 1) -> None:
    import cv2
    sys.path.insert(0, str(ROOT / "worker"))
    from preship.reader import read_barcodes

    rows = load_coco(base)
    seen: dict[str, str] = {}
    for r in rows:
        p = base / r["file"]
        digest = hashlib.sha256(p.read_bytes()).hexdigest()
        # barcodes are used ONLY to avoid asking a person to label the same slab twice, never as truth
        codes = sorted(c for c, _ in read_barcodes(cv2.imread(str(p))))
        keys = [f"sha:{digest}"] + [f"bar:{c}" for c in codes if r["view_hint"] == "front" and len(c) >= 10]
        dup = next((seen[k] for k in keys if k in seen), None)
        if dup:
            r["duplicate_of"] = dup
        for k in keys:
            seen.setdefault(k, dup or r["file"])
        r["has_barcode"] = bool(codes)
    (base / "labels.json").write_text(json.dumps(rows, indent=1))

    todo = [r for r in rows if r["view_hint"] == "front" and "duplicate_of" not in r]
    random.Random(seed).shuffle(todo)
    queue = [{"id": r["file"], "file": r["file"], "blind": True, "crop": r["label_box"],
              "truth": {"grader": "NGC", "cert": "", "grade": "", "year": "", "mintMark": "", "denomination": ""}}
             for r in todo]
    (base / "queue.json").write_text(json.dumps(queue))
    c = collections.Counter(r["view_hint"] for r in rows)
    fronts = [r for r in rows if r["view_hint"] == "front"]
    print(f"images {len(rows)}  views {dict(c)}")
    print(f"front duplicates (same file or same barcode) {sum('duplicate_of' in r for r in fronts)}")
    print(f"fronts with a decodable barcode {sum(r['has_barcode'] for r in fronts)} of {len(fronts)}")
    print(f"to label {len(queue)}")


def apply(base: Path) -> None:
    rows = json.loads((base / "labels.json").read_text())
    by_file = {r["file"]: r for r in rows}
    dec = base / "decisions.jsonl"
    counts: collections.Counter = collections.Counter()
    problems = []
    for line in dec.read_text().splitlines() if dec.exists() else []:
        d = json.loads(line)
        r = by_file.get(d["id"])
        if r is None:
            continue
        if d["decision"] != "fixed":
            r["label_note"] = d["decision"]
            counts[d["decision"]] += 1
            continue
        truth, bad = to_truth(d.get("edits") or {})
        if truth is None:
            problems.append((d["id"], bad))
            counts["needs_fixing"] += 1
            continue
        r["truth"], r["label_status"] = truth, "audited_ok"
        counts["labeled"] += 1
    (base / "labels.json").write_text(json.dumps(rows, indent=1))
    print(dict(counts))
    for f, bad in problems[:20]:
        print("  could not use", f, "-> check", ", ".join(bad))


def agreement(base: Path) -> dict:
    """How often a person's blind labels (decisions.jsonl) match the existing ones (labels_final.json).
    This is the measurement of how much the existing labels can be trusted."""
    final = {r["file"]: r.get("truth") for r in json.loads((base / "labels_final.json").read_text())}
    out = {"compared": 0, "identical": 0, "both_left_unlabeled": 0, "only_one_labeled": [], "differences": []}
    for line in (base / "decisions.jsonl").read_text().splitlines():
        d = json.loads(line)
        if d["id"] not in final or d["decision"] == "skip":
            continue
        theirs = to_truth(d.get("edits") or {})[0] if d["decision"] == "fixed" else None
        mine = final[d["id"]]
        if theirs is None and mine is None:
            out["both_left_unlabeled"] += 1
        elif theirs is None or mine is None:
            out["only_one_labeled"].append((d["id"], "you" if theirs else "existing"))
        else:
            out["compared"] += 1
            diff = [(d["id"], k, mine[k], theirs[k]) for k in mine if mine[k] != theirs[k]]
            out["identical"] += not diff
            out["differences"] += diff
    return out


def apply_model(base: Path, outputs: list[Path]) -> None:
    """Attach labels transcribed by a vision model (not the reader under test) and not yet checked by
    a person. Writes labels_model.json; rows keep label_status "model_unverified" so no report can
    present them as human-checked. The reader's output is never consulted here."""
    rows = json.loads((base / "labels.json").read_text())
    by_file = {r["file"]: r for r in rows}
    idmap = json.loads((base / "gemini_map.json").read_text())
    counts: collections.Counter = collections.Counter()
    missing_fields: collections.Counter = collections.Counter()
    seen: set[str] = set()
    for path in outputs:
        for line in path.read_text().splitlines():
            if not line.strip():
                continue
            d = json.loads(line)
            iid = d.get("id")
            if iid not in idmap or iid in seen:
                counts["unknown_or_repeated_id"] += 1
                continue
            seen.add(iid)
            r = by_file[idmap[iid]]
            truth, bad = to_truth({k: ("" if v is None else v) for k, v in d.items()})
            # an empty mint mark means "none printed"; null means "could not read" and is not a label
            if truth is not None and d.get("mintMark") is None:
                truth, bad = None, ["mintMark"]
            r["model_raw"] = d
            if truth is None:
                counts["unusable"] += 1
                missing_fields.update(bad)
                continue
            r["truth"], r["label_status"] = truth, "model_unverified"
            counts["labeled"] += 1
    counts["not_returned"] = len(set(idmap) - seen)
    (base / "labels_model.json").write_text(json.dumps(rows, indent=1))
    print(dict(counts))
    print("fields that blocked a label:", dict(missing_fields))


if __name__ == "__main__":
    cmd, where = sys.argv[1], Path(sys.argv[2]).resolve()
    if cmd == "agreement":
        r = agreement(where)
        n = r["compared"]
        print(f"labeled by both: {n}, identical on all six fields: {r['identical']}" + (f" ({100 * r['identical'] / n:.1f}%)" if n else ""))
        print(f"left unlabeled by both: {r['both_left_unlabeled']}, labeled by only one: {len(r['only_one_labeled'])}")
        for f, k, was, now in r["differences"]:
            print(f"  {f[-36:]}  {k}: existing {was!r}, yours {now!r}")
        for f, who in r["only_one_labeled"]:
            print(f"  {f[-36:]}  only {who} labeled it")
    elif cmd == "apply-model":
        apply_model(where, [Path(p) for p in sys.argv[3:]])
    else:
        {"build": build, "apply": apply}[cmd](where)
