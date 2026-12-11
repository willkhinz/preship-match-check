"""Quality-control library for the scraped test set.

Rule that governs it (docs/scrape/PLAN.md): QC must not be circular. The reader is the thing under
test, so nothing here DROPS a record because the reader disagrees with its label. The reader
cross-check only CLASSIFIES records; disagreements go to an independent adjudicator.
"""
from __future__ import annotations

import hashlib
import math
import random
from collections import defaultdict
from dataclasses import dataclass, field

import numpy as np

FIELDS = ["grader", "cert", "grade", "year", "mintMark", "denomination"]
CONFIDENT = 0.95

# ---------------------------------------------------------------- duplicates


def dhash(gray: np.ndarray) -> int:
    """64-bit difference hash of a grayscale image (rows of 9 compared left-to-right)."""
    import cv2
    small = cv2.resize(gray, (9, 8), interpolation=cv2.INTER_AREA)
    bits = (small[:, 1:] > small[:, :-1]).flatten()
    return int("".join("1" if b else "0" for b in bits), 2)


def hamming_matrix_pairs(hashes: list[int], max_dist: int = 5) -> list[tuple[int, int, int]]:
    """All index pairs (i<j) whose hashes differ by <= max_dist bits. Chunked, so 10k images is fine."""
    if len(hashes) < 2:
        return []
    arr = np.array(hashes, dtype=np.uint64)
    out: list[tuple[int, int, int]] = []
    chunk = 512
    for s in range(0, len(arr), chunk):
        block = arr[s:s + chunk]
        x = np.bitwise_xor(block[:, None], arr[None, :])
        d = np.unpackbits(x.view(np.uint8), axis=-1).reshape(x.shape[0], x.shape[1], 64).sum(axis=-1)   # popcount
        ii, jj = np.nonzero(d <= max_dist)
        for a, b in zip(ii, jj):
            i, j = s + int(a), int(b)
            if i < j:
                out.append((i, j, int(d[a, b])))
    return out


def slab_groups(records: list[dict]) -> dict[tuple[str, str], list[dict]]:
    """Photos grouped by physical slab: one grader+cert is one coin, however many photos show it."""
    g: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for r in records:
        t = r["truth"]
        g[(t["grader"], str(t["cert"]))].append(r)
    return g


def conflicting_slabs(groups: dict[tuple[str, str], list[dict]]) -> dict[tuple[str, str], list[str]]:
    """Slabs whose records disagree about grade/year/mint/denomination: one of them is wrong."""
    bad: dict[tuple[str, str], list[str]] = {}
    for key, rs in groups.items():
        diff = [f for f in ("grade", "year", "mintMark", "denomination")
                if len({str(r["truth"][f]) for r in rs}) > 1]
        if diff:
            bad[key] = diff
    return bad


# ---------------------------------------------------------------- label sanity (flags, never deletes)


def plausibility_flags(t: dict) -> list[str]:
    flags: list[str] = []
    g, cert = t["grader"], str(t["cert"])
    if g == "PCGS" and not (cert.isdigit() and 7 <= len(cert) <= 8):
        flags.append("cert_format")
    if g == "NGC" and not (cert.isdigit() and 6 <= len(cert) <= 10):
        flags.append("cert_format")
    if g not in ("PCGS", "NGC"):
        flags.append("grader")
    try:
        pre, num = t["grade"].split()
        n = int(num)
        ok = (pre in ("MS", "PF") and 60 <= n <= 70) or (pre == "AU" and 50 <= n <= 58) or (pre == "XF" and 40 <= n <= 45)
        if not ok:
            flags.append("grade_range")
    except Exception:
        flags.append("grade_format")
    y, m = int(t["year"]), t["mintMark"]
    if not 1792 <= y <= 2026:
        flags.append("year_range")
    if m not in ("", "P", "D", "S", "O", "W", "C", "CC"):
        flags.append("mint_unknown")
    elif m == "CC" and not 1870 <= y <= 1893:
        flags.append("mint_year")
    elif m == "O" and not (1838 <= y <= 1909):
        flags.append("mint_year")
    elif m == "W" and y < 1984:
        flags.append("mint_year")
    elif m == "C" and not 1838 <= y <= 1861:
        flags.append("mint_year")
    elif m == "S" and y < 1854:
        flags.append("mint_year")
    if t["denomination"] not in ("$1", "$5", "$10", "$25", "$50", "$0.5", "$0.25", "$0.1", "$0.01", "$0.05", "$2.5", "$3", "$20"):
        flags.append("denomination")
    return flags


# ---------------------------------------------------------------- reader cross-check: classification only


@dataclass
class CrossCheck:
    status: str                       # corroborated | disputed | unconfirmed
    disputed_fields: list[str] = field(default_factory=list)
    unsure_fields: list[str] = field(default_factory=list)


def _norm(f: str, v) -> str:
    if v is None:
        return "\x00"
    s = str(v).strip().upper()
    if f == "cert":
        return "".join(c for c in s if c.isdigit())
    if f == "grade":
        return s.replace("PR ", "PF ")
    return s


def cross_check(truth: dict, reading: dict[str, dict]) -> CrossCheck:
    """reading: {field: {value, confidence}} as produced by the reader. NEVER used to drop a record."""
    disputed, unsure = [], []
    for f in FIELDS:
        r = reading.get(f) or {}
        v, c = r.get("value"), r.get("confidence", 0) or 0
        if v is None or c < CONFIDENT:
            unsure.append(f)
        elif _norm(f, v) != _norm(f, truth[f]):
            disputed.append(f)
    if disputed:
        return CrossCheck("disputed", disputed, unsure)
    return CrossCheck("unconfirmed" if unsure else "corroborated", [], unsure)


# ---------------------------------------------------------------- split


def split_of(grader: str, cert: str, test_pct: int = 20) -> str:
    """Deterministic dev/test assignment by slab, so a coin never straddles both and reruns agree."""
    h = int(hashlib.sha256(f"{grader}:{cert}".encode()).hexdigest()[:8], 16) % 100
    return "test" if h < test_pct else "dev"


# ---------------------------------------------------------------- audit sample + estimator


def audit_sample(records: list[dict], n: int, seed: int = 1, min_per_stratum: int = 10) -> list[dict]:
    """Uniform-within-stratum random sample over ALL records (not just agreed ones).
    Strata: (cross-check status, grader). Proportional allocation with a floor so small strata appear."""
    strata: dict[tuple, list[dict]] = defaultdict(list)
    for r in records:
        strata[(r["qc"]["status"], r["truth"]["grader"])].append(r)
    total = len(records)
    rng = random.Random(seed)
    alloc = {k: min(len(v), max(min_per_stratum, round(n * len(v) / total))) for k, v in strata.items()}
    out = []
    for k, rs in sorted(strata.items()):
        pick = rng.sample(rs, alloc[k])
        for r in pick:
            r2 = dict(r)
            r2["audit_stratum"] = "|".join(k)
            r2["audit_weight"] = len(rs) / alloc[k]       # how many records this one stands for
            out.append(r2)
    return out


def wilson(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    if n == 0:
        return (0.0, 1.0)
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return (max(0.0, c - h), min(1.0, c + h))


def label_error_estimate(audits: list[dict]) -> dict:
    """audits: records from audit_sample, each with `label_correct` (bool). Returns the population
    label-error rate using stratum weights, with a normal-approx CI on the stratified estimator."""
    by: dict[str, list[dict]] = defaultdict(list)
    for a in audits:
        by[a["audit_stratum"]].append(a)
    N = sum(rs[0]["audit_weight"] * len(rs) for rs in by.values())
    est, var = 0.0, 0.0
    for rs in by.values():
        n_h = len(rs)
        N_h = rs[0]["audit_weight"] * n_h
        p = sum(1 for a in rs if not a["label_correct"]) / n_h
        est += (N_h / N) * p
        var += (N_h / N) ** 2 * (p * (1 - p) / max(n_h - 1, 1))
    se = math.sqrt(var)
    raw_k = sum(1 for a in audits if not a["label_correct"])
    return {
        "estimated_label_error_rate": est, "ci95": (max(0.0, est - 1.96 * se), min(1.0, est + 1.96 * se)),
        "audited": len(audits), "errors_found": raw_k,
        "note": "stratified estimate; when zero errors are found the 95% upper bound is about 3/n",
        "zero_error_upper_bound": (3 / len(audits)) if raw_k == 0 and audits else None,
    }
