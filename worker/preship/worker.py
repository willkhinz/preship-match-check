"""Vision worker: claims 'read' jobs, reads the three photos, stores the extraction, queues 'match'.

    python -m preship.worker --once      # drain the queue and exit
    python -m preship.worker             # poll forever

The matcher is TypeScript (db/src/match-worker.ts), so this worker never decides a verdict.
Photos come from STORAGE_DIR by storage_key (local dev); swap fetch_image() for S3/R2 in production.
"""
from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path

import psycopg
from psycopg.rows import dict_row

from .reader import FIELDS, read_image

DSN = os.environ.get("DATABASE_URL", "postgres://preship@localhost:54329/preship")
STORAGE_DIR = Path(os.environ.get("STORAGE_DIR", "storage"))
MODEL_VERSION = "0.1"

CLAIM = """
update jobs set status = 'running', locked_at = now(), attempts = attempts + 1
 where id = (select id from jobs where status = 'queued' and run_after <= now() and kind = 'read'
              order by run_after, id for update skip locked limit 1)
returning id, payload, attempts, max_attempts
"""


def merge_photos(results: list[dict]) -> tuple[dict, dict, list[str]]:
    """Combine readings from the front/back/label photos.

    All photos that read a field must agree. Agreement keeps the best confidence; a conflict
    (two different values) drops the field to review rather than choosing one.
    """
    fields: dict[str, str | None] = {}
    conf: dict[str, float] = {}
    readers: set[str] = set()
    for res in results:
        readers.update(res.get("readers", []))
    for f in FIELDS:
        got = [(r["fields"][f]["value"], r["fields"][f]["confidence"]) for r in results
               if r.get("ok") and r["fields"][f]["value"] is not None]
        if not got:
            fields[f], conf[f] = None, 0.0
            continue
        values = {str(v) for v, _ in got}
        best = max(got, key=lambda x: x[1])
        fields[f] = best[0]
        conf[f] = round(min(best[1], 0.40) if len(values) > 1 else best[1], 3)
    return fields, conf, sorted(readers)


def process(conn: psycopg.Connection, scan_id: str) -> None:
    imgs = conn.execute(
        "select role, storage_key from scan_images where scan_id = %s order by role", (scan_id,)).fetchall()
    if not imgs:
        raise RuntimeError("scan has no images")
    t0 = time.perf_counter()
    results, raw, quality = [], [], {}
    for im in imgs:
        res = read_image(STORAGE_DIR / im["storage_key"])
        results.append(res)
        if res.get("ok"):
            raw.append(f"== {im['role']}\n{res['raw_ocr']}")
            quality[im["role"]] = res["quality"]
        else:
            quality[im["role"]] = {"ok": False, "score": 0, "hints": ["Photo could not be read. Retake it."]}
    fields, conf, readers = merge_photos(results)
    conn.execute(
        """insert into extractions (scan_id, model, model_version, fields, field_confidence, raw_ocr, latency_ms, quality)
           values (%s, %s, %s, %s, %s, %s, %s, %s)""",
        (scan_id, "+".join(readers) or "none", MODEL_VERSION, json.dumps(fields), json.dumps(conf),
         "\n".join(raw), round((time.perf_counter() - t0) * 1000), json.dumps(quality)))
    conn.execute("update scans set status = 'processing' where id = %s and status = 'uploading'", (scan_id,))
    conn.execute("insert into jobs (kind, payload) values ('match', %s)", (json.dumps({"scanId": scan_id}),))


def run(once: bool) -> int:
    done = 0
    with psycopg.connect(DSN, row_factory=dict_row, autocommit=True) as conn:
        while True:
            conn.execute("update jobs set status='queued', locked_at=null where status='running' and kind='read' "
                         "and locked_at < now() - interval '5 minutes'")
            job = conn.execute(CLAIM).fetchone()
            if not job:
                if once:
                    return done
                time.sleep(1.0)
                continue
            try:
                with conn.transaction():
                    process(conn, job["payload"]["scanId"])
                    conn.execute("update jobs set status='done', locked_at=null where id=%s", (job["id"],))
                done += 1
                print(f"read job {job['id']} done", flush=True)
            except Exception as e:  # noqa: BLE001 - record and retry, never crash the loop
                final = job["attempts"] >= job["max_attempts"]
                conn.execute(
                    "update jobs set status=%s, locked_at=null, last_error=%s, run_after=now()+make_interval(secs=>%s) where id=%s",
                    ("failed" if final else "queued", str(e)[:2000], 2 ** job["attempts"] * 5, job["id"]))
                print(f"read job {job['id']} failed: {e}", flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--once", action="store_true")
    run(ap.parse_args().once)
