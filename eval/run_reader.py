"""Run the reader over labeled datasets and write raw readings.

    worker/.venv/bin/python eval/run_reader.py \
        --dataset data/commons --dataset data/synthetic --limit-synth 240

Each dataset dir holds labels.json: [{file, source, level, truth|null, note?}].
Output: eval/out/readings.json. Scoring is separate (eval/score.ts) so the
verdicts come from the real matcher, not a re-implementation.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

os.environ.setdefault("OMP_THREAD_LIMIT", "1")  # tesseract: one thread per worker process
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "worker"))

from preship.reader import read_image  # noqa: E402


def _work(job: tuple[str, dict]) -> dict:
    ds, rec = job
    path = ROOT / ds / rec["file"]
    size = None
    try:
        from PIL import Image
        with Image.open(path) as im:  # header only: lets the report slice results by photo resolution
            size = list(im.size)
    except Exception:
        pass
    try:
        res = read_image(path)
    except Exception as e:  # a crash must show up in the report, not vanish
        res = {"ok": False, "error": f"{type(e).__name__}: {e}"}
    return {"dataset": ds, **rec, "image_size": size, "result": res}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dataset", action="append", required=True, help="dir (relative to repo root) with labels.json")
    ap.add_argument("--limit-synth", type=int, default=0, help="cap synthetic images, balanced across levels")
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    ap.add_argument("--out", default="eval/out/readings.json")
    a = ap.parse_args()

    jobs: list[tuple[str, dict]] = []
    for ds in a.dataset:
        recs = json.loads((ROOT / ds / "labels.json").read_text())
        if a.limit_synth and recs and recs[0].get("source") == "synthetic":
            per = max(1, a.limit_synth // 4)
            by: dict[str, list] = {}
            for r in recs:
                by.setdefault(r["level"], []).append(r)
            recs = [r for lv in sorted(by) for r in by[lv][:per]]
        jobs += [(ds, r) for r in recs]

    print(f"reading {len(jobs)} images with {a.workers} workers", flush=True)
    out = []
    with ProcessPoolExecutor(a.workers) as ex:
        for i, r in enumerate(ex.map(_work, jobs, chunksize=2), 1):
            out.append(r)
            if i % 20 == 0:
                print(f"  {i}/{len(jobs)}", flush=True)
    dest = ROOT / a.out
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(out))
    print("wrote", dest, f"({len(out)} readings)")


if __name__ == "__main__":
    main()
