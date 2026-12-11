"""Slab label reader: barcode + multi-variant OCR + reconcile.

Pipeline (see PLAN.md):
  quality gate -> barcode decode -> OCR on several image variants -> per-field
  voting -> reconcile into {field: {value, confidence}} for the TS matcher.

Independence matters. Several OCR variants share one engine and one set of
failure modes, so OCR-only agreement is capped below "certain". Only an
independent reader (barcode for the cert; a vision model for everything) can
lift a field to high confidence, and an independent disagreement drops it to
review. The costly error is a false match, so disagreement is never resolved
by picking a winner.
"""
from __future__ import annotations

import os
import re
import sys
import time
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np
import pytesseract

from . import apple_vision
from .quality import assess

if sys.platform == "darwin":
    os.environ.setdefault("DYLD_FALLBACK_LIBRARY_PATH", "/opt/homebrew/lib")
try:  # zbar is a system library; keep the reader usable without it
    from pyzbar import pyzbar
except Exception:  # pragma: no cover
    pyzbar = None

FIELDS = ["grader", "cert", "grade", "year", "mintMark", "denomination"]
OCR_ONLY_CAP = 0.90          # several variants of one engine are not independent
INDEPENDENT_AGREE = 0.97
INDEPENDENT_DISAGREE = 0.40

# ---------------------------------------------------------------- image variants


def _gray(img: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if img.ndim == 3 else img


def _resize_long(img: np.ndarray, target: int) -> np.ndarray:
    h, w = img.shape[:2]
    s = target / max(h, w)
    return cv2.resize(img, None, fx=s, fy=s, interpolation=cv2.INTER_AREA if s < 1 else cv2.INTER_CUBIC)


def _resize_w(img: np.ndarray, target: int) -> np.ndarray:
    s = target / img.shape[1]
    return cv2.resize(img, None, fx=s, fy=s, interpolation=cv2.INTER_AREA if s < 1 else cv2.INTER_CUBIC)


def label_crop(img: np.ndarray, rect: tuple[int, int, int, int]) -> np.ndarray | None:
    """The label text sits directly above its barcode: crop that block."""
    H, W = img.shape[:2]
    x, y, w, h = rect
    x0, x1 = max(0, int(x - 0.30 * w)), min(W, int(x + 1.30 * w))
    y0, y1 = max(0, int(y - 0.80 * w)), min(H, int(y + h + 0.08 * w))
    if x1 - x0 < 100 or y1 - y0 < 60:
        return None
    return img[y0:y1, x0:x1]


def locate_label(boxes: list[tuple], shape: tuple) -> tuple[int, int, int, int] | None:
    """Where the label is, from the other engine's text boxes: (x, y, w, h), generously padded.

    This only chooses which pixels Tesseract looks at. Tesseract still recognises the characters
    itself, so agreement between the engines remains evidence. Needs two label-like lines."""
    hits = []
    for text, _, x0, y0, x1, y1 in boxes:
        t = text.upper()
        if GRADE_RE.search(t) or LOW_GRADE_RE.match(t) or CERT_NGC_RE.search(t) or (YEAR_RE.search(t) and DENOM_RE.search(t)):
            hits.append((x0, y0, x1, y1))
    if len(hits) < 2:
        return None
    H, W = shape[:2]
    x0, y0 = min(h[0] for h in hits), min(h[1] for h in hits)
    x1, y1 = max(h[2] for h in hits), max(h[3] for h in hits)
    line = max(h[3] - h[1] for h in hits)
    px, py = int(0.30 * (x1 - x0)), int(1.8 * line)      # wide margins: a mint letter must not be cut off
    x0, y0, x1, y1 = max(0, x0 - px), max(0, y0 - py), min(W, x1 + px), min(H, y1 + py)
    return (x0, y0, x1 - x0, y1 - y0) if x1 - x0 >= 100 and y1 - y0 >= 40 else None


def located_variants(img: np.ndarray, located) -> dict[str, tuple[np.ndarray, int]]:
    if not located:
        return {}
    x, y, w, h = located
    g = _gray(_resize_w(img[y: y + h, x: x + w], 1800))
    _, otsu = cv2.threshold(cv2.GaussianBlur(g, (0, 0), 1.0), 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    return {"located_gray": (g, 6), "located_otsu": (otsu, 6)}


def make_variants(img: np.ndarray, barcode_rect=None) -> dict[str, tuple[np.ndarray, int]]:
    """name -> (grayscale image, tesseract psm)."""
    h = img.shape[0]
    full = _gray(_resize_long(img, 2000))
    sharp = cv2.addWeighted(full, 1.6, cv2.GaussianBlur(full, (0, 0), 3), -0.6, 0)
    crop = label_crop(img, barcode_rect) if barcode_rect else None
    if crop is not None:
        g = _gray(_resize_w(crop, 2200))
        clahe = cv2.createCLAHE(2.0, (8, 8)).apply(g)
        blur = cv2.GaussianBlur(g, (0, 0), 1.5)
        _, otsu = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        ink = np.where(blur < min(110, float(np.percentile(blur, 25)) + 20), 0, 255).astype(np.uint8)
        return {
            "label_gray": (g, 6),
            "label_clahe": (clahe, 6),
            "label_otsu": (otsu, 6),
            "label_ink": (ink, 6),
            "full_sharp": (sharp, 6),
        }
    top = _gray(_resize_w(img[: int(h * 0.5)], 2200))
    clahe = cv2.createCLAHE(2.0, (8, 8)).apply(top)
    binar = cv2.adaptiveThreshold(top, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 41, 15)
    return {
        "full": (full, 11),
        "top_clahe": (clahe, 6),
        "top_bin": (binar, 11),
        "full_sharp": (sharp, 6),
    }


# ---------------------------------------------------------------- barcode


def read_barcodes(img: np.ndarray) -> list[tuple[str, tuple[int, int, int, int] | None]]:
    """Decoded 1D barcodes as (digits, rect in original pixel coords or None)."""
    if pyzbar is None:
        return []
    h, w = img.shape[:2]
    found: list[tuple[str, tuple[int, int, int, int] | None]] = []
    # (image, scale back to original, y offset in original)
    tries = [(_gray(img), 1.0, 0), (_gray(_resize_long(img, 2400)), max(h, w) / 2400, 0),
             (_gray(img[: int(h * 0.55)]), 1.0, 0)]
    for g, k, _ in tries:
        for r in pyzbar.decode(g):
            try:
                d = re.sub(r"\D", "", r.data.decode("ascii"))
            except Exception:
                continue
            if 5 <= len(d) <= 24:
                rc = r.rect
                found.append((d, (int(rc.left * k), int(rc.top * k), int(rc.width * k), int(rc.height * k))))
        if found:
            return found
    for rot in (cv2.ROTATE_90_CLOCKWISE, cv2.ROTATE_90_COUNTERCLOCKWISE):
        for r in pyzbar.decode(cv2.rotate(_gray(img), rot)):
            try:
                d = re.sub(r"\D", "", r.data.decode("ascii"))
            except Exception:
                continue
            if 5 <= len(d) <= 24:
                found.append((d, None))
    return found or _located_barcodes(img)


def _located_barcodes(img: np.ndarray) -> list[tuple[str, tuple[int, int, int, int] | None]]:
    """Second chance for a barcode that is visible but too small or soft to decode: find where it is,
    then enlarge and binarise that strip. Only complete NGC layouts are accepted from this path,
    because interleaved barcodes can decode partially and a partial read must not pass for a cert."""
    if pyzbar is None or not hasattr(cv2, "barcode"):
        return []
    g = _gray(img)
    ok, quads = cv2.barcode.BarcodeDetector().detectMulti(g)
    if not ok:
        return []
    for q in quads:
        x, y, w, h = cv2.boundingRect(q.astype(np.int32))
        crop = g[max(0, y): y + h, max(0, x - w // 10): min(g.shape[1], x + w + w // 10)]
        if crop.size == 0 or w < 40:
            continue
        big = cv2.resize(crop, None, fx=2, fy=2, interpolation=cv2.INTER_LINEAR)
        for cand in (cv2.threshold(big, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)[1],
                     cv2.resize(crop, None, fx=3, fy=3, interpolation=cv2.INTER_CUBIC)):
            for r in pyzbar.decode(cand):
                d = re.sub(r"\D", "", r.data.decode("ascii", "ignore"))
                if parse_ngc_barcode(d):
                    return [(d, (x, y, w, h))]
    return []


def parse_ngc_barcode(d: str) -> tuple[set[str], int] | None:
    """(cert strings the barcode stands for, grade number), or None if it is not an NGC layout.

    Three layouts seen on real labels, all `lead(2) + item(4) + grade(2) + cert field`:
      18 digits: a 10-digit cert; with lead 01 also a short hoard cert between two padding pairs
      20 digits: "00" then the 10-digit cert field (a 9-digit cert has a further leading 0)
      16 digits: serial(6) + coin number(2); the label prints it as serial-0NN
    The lead pair is often not 01, so it is only required for the short hoard form.
    """
    if len(d) == 18:
        certs = {d[8:]} | ({d[10:16]} if d.startswith("01") else set())
    elif len(d) == 20 and d[8:10] == "00":
        certs = {d[10:]} | ({d[11:]} if d[10] == "0" else set())
    elif len(d) == 16:
        certs = {d[8:14] + "0" + d[14:]}
    else:
        return None
    return certs, int(d[6:8])


def ngc_barcode_grade(barcodes: list[tuple[str, object]]) -> set[int]:
    """Grade numbers encoded in NGC-layout barcodes. Agreement lifts confidence; disagreement sends
    the field to review. It never supplies a value on its own."""
    return {p[1] for d, _ in barcodes if (p := parse_ngc_barcode(d))}


def barcode_cert_candidates(barcodes: list[tuple[str, object]]) -> set[str]:
    """Exact cert strings a barcode can stand for. Never substrings: a truncated OCR cert
    ('143467155' for '1434671555') is a substring of the barcode and must NOT count as confirmed.

    NGC layouts: see parse_ngc_barcode. Anything else: the barcode digits are the cert (PCGS
    assumption, to be validated on real PCGS slabs).
    """
    out: set[str] = set()
    for d, _ in barcodes:
        p = parse_ngc_barcode(d)
        out |= p[0] if p else {d}
    return out


def barcode_supports(cert: str, barcodes: list[tuple[str, object]]) -> bool:
    return len(cert) >= 6 and cert in barcode_cert_candidates(barcodes)


# ---------------------------------------------------------------- OCR + parsing


def ocr_lines(gray: np.ndarray, psm: int) -> list[tuple[str, float]]:
    d = pytesseract.image_to_data(gray, config=f"--oem 1 --psm {psm}", output_type=pytesseract.Output.DICT)
    words = []
    for i, t in enumerate(d["text"]):
        t = t.strip()
        try:
            c = float(d["conf"][i])
        except ValueError:
            continue
        if not t or c < 0:
            continue
        words.append((t, c / 100.0, d["left"][i], d["top"][i] + d["height"][i] / 2, d["height"][i]))
    words.sort(key=lambda a: a[3])
    lines: list[dict] = []
    for wd in words:
        if lines and abs(wd[3] - lines[-1]["y"]) < 0.6 * max(wd[4], lines[-1]["h"], 1):
            ln = lines[-1]
            ln["w"].append(wd)
            ln["y"] = float(np.mean([a[3] for a in ln["w"]]))
            ln["h"] = max(ln["h"], wd[4])
        else:
            lines.append({"w": [wd], "y": wd[3], "h": wd[4]})
    out = []
    for ln in lines:
        ln["w"].sort(key=lambda a: a[2])
        out.append((" ".join(a[0] for a in ln["w"]), float(np.mean([a[1] for a in ln["w"]]))))
    return out


_DIGIT_FIX = str.maketrans({"O": "0", "o": "0", "I": "1", "l": "1", "|": "1", "S": "5", "B": "8", "Z": "2"})
GRADE_RE = re.compile(r"(?<![A-Z])(MS|PF|PR|AU|XF|EF|SP)\s*-?\s*([0-9OIlSBZ]{2})(?![0-9])")
# Circulated grades below XF use fixed numbers, so require the exact scale and the start of a line.
LOW_SCALE = {"PO": {1}, "FR": {2}, "AG": {3}, "G": {4, 6}, "VG": {8, 10}, "F": {12, 15}, "VF": {20, 25, 30, 35}}
LOW_GRADE_RE = re.compile(r"^\W*(VF|VG|AG|FR|PO|F|G)\s?-?\s?(\d{1,2})(?![\w$])")
CERT_NGC_SPACED_RE = re.compile(r"(?<![\d$])(\d(?: ?\d){6})\s?[-–—]\s?(\d{3})(?!\d)")
CERT_NGC_RE = re.compile(r"(?<!\d)(\d{5,7})\s*[-–—]\s*(\d{1,3})(?!\d)")
CERT_PCGS_RE = re.compile(r"(?<![\dA-Z])([0-9OIlSB]{7,8})(?![\dA-Z])")
YEAR_RE = re.compile(r"(?<!\d)(1[7-9]\d\d|20[0-2]\d)(?!\d)")
DENOM_RE = re.compile(r"(?<![A-Z])([A-Z]?\$\s*\d+(?:\.\d+)?)|(?<!\d)(\d{1,2})\s?C(?![A-Za-z])")
HALF_DIME_RE = re.compile(r"(?<![A-Z0-9])H\s?10\s?C(?![A-Z])")
CENTS = {"50": "$0.5", "3": "$0.03", "2": "$0.02", "25": "$0.25", "10": "$0.1", "5": "$0.05", "1": "$0.01"}


def _canon_denom(m: re.Match) -> str | None:
    if m.group(1):
        n = re.search(r"\$\s*(\d+(?:\.\d+)?)", m.group(1))
        return f"${float(n.group(1)):g}" if n else None
    return CENTS.get(m.group(2))


# NGC-style "S$1" is often OCR'd as "SS1" or "S51", and the mint "O" as "0": parse leniently,
# but only with the metal-letter + dollar structure so noise can't invent a mint mark.
# NGC prints the metal letter touching the dollar sign (S$1). A SPACE before the $ (PCGS: "1986-S $1")
# means the letter is the mint mark, so no whitespace is allowed between metal and $ here.
LENIENT_DENOM_RE = re.compile(r"^[\s\-–]*(?P<mint>CC|[PDSOWC0])?\s*(?P<metal>[SG])(?P<d>[S$5§])\s?(?P<n>[0-9OIl]{1,2})(?![0-9])")


# a mint letter standing alone, possibly in quotes or brackets: "S", "(S)", "'CC'"
MINT_TOKEN_RE = re.compile(r"""^[(\['"\u2018\u2019]{0,2}(CC|[PDSOWC])[)\]'"\u2018\u2019]{0,2}(?=\s|$)""")


def _mint_from_gap(gap: str) -> str | None:
    """Mint mark from the text between the year and the denomination. NGC prints the mark first and
    any series name after it ("2021 S Morgan $1"). "" means the label shows none; None means unclear,
    which must never be turned into either answer."""
    if gap == "":
        return ""
    if m := MINT_TOKEN_RE.match(gap):
        return m.group(1)
    if gap == "0":
        return "O"
    # A series word first means no mark was printed, but only if the rest reads like words: a lone
    # mint letter further along, or punctuation noise, means the OCR cannot be trusted here.
    if (re.match(r"[A-Z]{3,}(?![A-Z])", gap) and re.fullmatch(r"[A-Z0-9 .'\-]+", gap)
            and not re.search(r"(?<![A-Z.])(CC|[PDSOW])(?![A-Z.])", gap)):
        return ""
    return None


def _after_year(rest: str) -> tuple[str | None, str] | None:
    """Text after the year -> (mint mark or None if unknown, canonical denomination)."""
    m = LENIENT_DENOM_RE.match(rest)           # most specific structure first: [mint] metal$N
    if m:
        n = m.group("n").translate(_DIGIT_FIX)
        if n.isdigit():
            return (m.group("mint") or "").replace("0", "O"), f"${int(n)}"
    dm = DENOM_RE.search(rest)
    if dm:
        dv = _canon_denom(dm)
        if dv:
            gap = re.sub(r"^[\s\-–]+|[\s\-–]+$", "", rest[:dm.start()])
            return _mint_from_gap(gap), dv
    return None


def parse_lines(lines: list[tuple[str, float]]) -> dict[str, tuple[str | None, float]]:
    """One variant's reading: field -> (value, line_confidence). Absent = not found."""
    res: dict[str, tuple[str | None, float]] = {}
    text_all = " ".join(t for t, _ in lines).upper()
    up = [(t.upper(), c) for t, c in lines]

    if re.search(r"P\s?C\s?G\s?S", text_all):
        res["grader"] = ("PCGS", 0.9)
    elif re.search(r"\bN\s?G\s?C\b|NUMISMATIC|GUARANTY", text_all):
        res["grader"] = ("NGC", 0.9)

    cert_line = -1
    for i, (t, c) in enumerate(up):
        if "grade" not in res and (low := LOW_GRADE_RE.match(t)) and int(low.group(2)) in LOW_SCALE[low.group(1)]:
            res["grade"] = (f"{low.group(1)} {int(low.group(2))}", c)
        m = GRADE_RE.search(t)
        if m and "grade" not in res:
            n = int(m.group(2).translate(_DIGIT_FIX)) if m.group(2).translate(_DIGIT_FIX).isdigit() else -1
            pre = {"PR": "PF", "EF": "XF"}.get(m.group(1), m.group(1))
            ok = (pre in ("MS", "PF") and 50 <= n <= 70) or (pre in ("AU", "XF") and 40 <= n <= 58) or (pre == "SP" and 60 <= n <= 70)
            if ok:
                res["grade"] = (f"{pre} {n}", c)
        m = CERT_NGC_RE.search(t)
        if m and "cert" not in res:
            res["cert"] = (m.group(1) + m.group(2), c)
            res.setdefault("grader", ("NGC", 0.85))  # the serial-dash-number form is NGC-specific
            cert_line = i

    for i, (t, c) in enumerate(up):    # "439 1664-002": OCR put a space inside the 7-digit serial
        m = CERT_NGC_SPACED_RE.search(t)
        # but never glue a year onto what follows it ("1896 361-023")
        if m and " " in m.group(1) and (cert_line in (-1, i)) and not re.match(r"(1[7-9]\d\d|20[0-2]\d) ", m.group(1)):
            res["cert"] = (m.group(1).replace(" ", "") + m.group(2), c)
            res.setdefault("grader", ("NGC", 0.85))
            cert_line = i
            break

    if "cert" not in res:
        for i, (t, c) in enumerate(up):
            for m in CERT_PCGS_RE.finditer(t):
                tok = m.group(1).translate(_DIGIT_FIX)
                if tok.isdigit() and sum(ch.isdigit() for ch in m.group(1)) >= len(m.group(1)) - 1:
                    res["cert"] = (tok, c)
                    res["cert_bare"] = (True, c)   # a digit run with no dash: PCGS style, or an NGC fragment
                    cert_line = i
                    break
            if "cert" in res:
                break

    # year line: prefer a line with a year AND a denomination
    best = None
    for i, (t, c) in enumerate(up):
        if i == cert_line:
            continue
        ym = YEAR_RE.search(t)
        if not ym:
            continue
        got = _after_year(t[ym.end():])
        score = 2 if got else 1
        if best is None or score > best[0]:
            best = (score, got, ym, c)
    if best:
        _, got, ym, c = best
        res["year"] = (ym.group(1), c)
        if got:
            mint, dv = got
            res["denomination"] = (dv, c)
            if mint is not None:
                res["mintMark"] = (mint, c)
    if any(HALF_DIME_RE.search(t) for t, _ in up):     # "H10C" is a half dime, not a dime
        c = next(c for t, c in up if HALF_DIME_RE.search(t))
        res["denomination"] = ("$0.05", c)
    if "denomination" not in res:
        for t, c in up:
            dm = DENOM_RE.search(t)
            if dm:
                dv = _canon_denom(dm)
                if dv:
                    res["denomination"] = (dv, c)
                    break
    return res


# ---------------------------------------------------------------- reconcile


def _vote(cands: list[tuple[str, float]], n_variants: int) -> tuple[str | None, float, int]:
    """OCR-only vote -> (value, confidence, n_agreeing)."""
    if not cands:
        return None, 0.0, 0
    tally: dict[str, list[float]] = defaultdict(list)
    for v, c in cands:
        tally[v].append(c)
    top, confs = max(tally.items(), key=lambda kv: (len(kv[1]), float(np.mean(kv[1]))))
    n_top, n_present = len(confs), len(cands)
    conf = 0.30 + 0.35 * (n_top / n_variants) + 0.25 * (n_top / n_present) + 0.10 * float(np.mean(confs))
    return top, min(conf, OCR_ONLY_CAP), n_top


def _confirmed_cert(cands: list[tuple[str, float]], independents: list[dict], barcodes: list) -> str | None:
    """A full cert that some reader read and the barcode confirms, when every other reading is just
    that number with digits cut off one end. A cut-off read is missing information, not a competing
    claim; any differing digit is a real disagreement and returns None (so it goes to review)."""
    readings = {v for v, _ in cands} | {i["values"]["cert"] for i in independents if i["values"].get("cert")}
    if any("cert" in i.get("conflicts", ()) for i in independents):
        return None
    full = {r for r in readings if len(r) >= 9 and barcode_supports(r, barcodes)}
    if len(full) != 1:
        return None
    s = full.pop()
    return s if all(s.startswith(r) or s.endswith(r) for r in readings) else None


def reconcile(
    variants: list[dict],
    barcodes: list[tuple[str, object]],
    independents: list[dict] | None = None,
) -> dict[str, dict]:
    """independents: [{"name", "values": {field: value|None}, "conflicts": {field}}], each a reader
    that fails differently from Tesseract (Apple Vision, a vision model). Agreement lifts a field,
    disagreement sends it to review. Disagreement is never resolved by picking a winner."""
    n = max(len(variants), 1)
    out: dict[str, dict] = {}
    bg = ngc_barcode_grade(barcodes) if barcodes else set()
    # NGC certs are printed with a dash, so on an NGC slab a bare digit run is a fragment, not a cert
    ngc = bool(bg) or any(v.get("grader", (None,))[0] == "NGC" for v in variants) or any(
        ind["values"].get("grader") == "NGC" for ind in independents or [])
    if ngc:
        variants = [{k: x for k, x in v.items() if not (k == "cert" and "cert_bare" in v)} for v in variants]
    for f in FIELDS:
        cands = [(v[f][0], v[f][1]) for v in variants if f in v and v[f][0] is not None]
        value, conf, n_top = _vote(cands, n)
        sources = ["ocr"] if value is not None else []

        if f == "cert" and barcodes:
            if value is not None and barcode_supports(value, barcodes):
                conf = 0.99                       # independent reader agrees
                sources.append("barcode")
            elif value is not None and n_top >= 3:
                conf = INDEPENDENT_DISAGREE       # barcode present, strong OCR vote, no agreement
                sources.append("barcode")
            else:
                direct = [] if ngc else [d for d, _ in barcodes if 7 <= len(d) <= 10]
                if direct:                        # short barcode = the cert itself (checksummed)
                    value, conf = max(set(direct), key=direct.count), 0.95
                    sources.append("barcode")

        if barcodes:
            if f == "grade" and value and bg:
                if int(value.split()[1]) in bg:
                    conf = max(conf, 0.97)
                else:
                    conf = INDEPENDENT_DISAGREE   # independent reader disagrees on the grade number
                sources.append("barcode")
            if f == "grader" and value == "NGC" and bg:
                conf = max(conf, 0.97)
                sources.append("barcode")

        if f == "cert" and barcodes and (full := _confirmed_cert(cands, independents or [], barcodes)):
            out[f] = {"value": full, "confidence": INDEPENDENT_AGREE, "sources": ["reader", "barcode"]}
            continue

        disagreed = conf == INDEPENDENT_DISAGREE
        for ind in independents or []:
            iv = ind["values"].get(f)
            if f == "cert" and ngc and ind.get("bare_cert"):
                continue
            if f in ind.get("conflicts", ()):
                conf, disagreed = INDEPENDENT_DISAGREE, True
                sources.append(ind["name"])
            elif iv is not None:
                if value is None:
                    value, conf = iv, min(conf or 0.80, 0.80)
                elif str(iv) == str(value):
                    if not disagreed:
                        conf = max(conf, INDEPENDENT_AGREE)
                else:
                    conf, disagreed = INDEPENDENT_DISAGREE, True
                sources.append(ind["name"])

        # A value only the independent reader saw can still be backed by the barcode: two different
        # mechanisms agreeing, which is what the thresholds ask for.
        if barcodes and not disagreed and value is not None and "barcode" not in sources:
            if f == "cert" and barcode_supports(value, barcodes):
                conf = max(conf, INDEPENDENT_AGREE)
                sources.append("barcode")
            elif f == "grader" and value == "NGC" and bg:
                conf = max(conf, INDEPENDENT_AGREE)
                sources.append("barcode")
            elif f == "grade" and bg:
                if int(value.split()[1]) in bg:
                    conf = max(conf, 0.90)      # the barcode vouches for the number, not the MS/PF prefix
                else:
                    conf = INDEPENDENT_DISAGREE
                sources.append("barcode")

        out[f] = {"value": value, "confidence": round(conf, 3), "sources": sources}
    return out


def apple_reader(img: np.ndarray, rect, boxes=None) -> dict | None:
    """Independent reader #2: Apple Vision on the whole photo and on the label crop. Two passes of
    one engine, so a disagreement between them is a conflict (no value), not a vote."""
    if not apple_vision.AVAILABLE:
        return None
    if boxes is None:
        boxes = apple_vision.read_boxes(img)
    passes = [parse_lines([(t, c) for t, c, *_ in boxes])]
    crop = label_crop(img, rect) if rect else None
    if crop is not None:
        passes.append(parse_lines(apple_vision.read_lines(crop)))
    return combine_passes(passes)


def combine_passes(passes: list[dict]) -> dict:
    """One engine run on the photo and on the label crop. A disagreement between the two is a conflict
    (no value), not a vote. A dashed cert from either pass outranks a bare digit run from the other."""
    if any("cert" in p and "cert_bare" not in p for p in passes):
        passes = [{k: x for k, x in p.items() if not (k == "cert" and "cert_bare" in p)} for p in passes]
    values: dict[str, str | None] = {}
    conflicts: set[str] = set()
    for f in FIELDS:
        got = {p[f][0] for p in passes if f in p and p[f][0] is not None}
        if len(got) == 1:
            values[f] = got.pop()
        elif len(got) > 1:
            conflicts.add(f)
    bare = any("cert" in p and "cert_bare" in p for p in passes)
    return {"name": "apple_vision", "values": values, "conflicts": conflicts, "bare_cert": bare}


# ---------------------------------------------------------------- entry point


def read_image(path: str | Path, model_reader=None) -> dict:
    t0 = time.perf_counter()
    img = cv2.imread(str(path))
    if img is None:
        return {"ok": False, "error": "unreadable image"}
    q = assess(img)
    barcodes = read_barcodes(img)
    rect = next((r for _, r in barcodes if r), None)
    parsed, raw = [], []
    boxes = apple_vision.read_boxes(img) if apple_vision.AVAILABLE else []
    variants = {**make_variants(img, rect), **located_variants(img, locate_label(boxes, img.shape))}
    for name, (g, psm) in variants.items():
        lines = ocr_lines(g, psm)
        parsed.append(parse_lines(lines))
        raw.append(f"[{name}] " + " | ".join(t for t, _ in lines))
    independents = []
    av = apple_reader(img, rect, boxes)
    if av:
        independents.append(av)
    if model_reader:
        independents.append({"name": "model", "values": model_reader(str(path)), "conflicts": set()})
    fields = reconcile(parsed, barcodes, independents)
    return {
        "ok": True,
        "quality": {"ok": q.ok, "score": q.score, "blur_var": q.blur_var, "glare_frac": q.glare_frac, "hints": q.hints},
        "fields": fields,
        "barcodes": [d for d, _ in barcodes],
        "raw_ocr": "\n".join(raw),
        "latency_ms": round((time.perf_counter() - t0) * 1000),
        "readers": ["ocr"] + (["barcode"] if barcodes else []) + [i["name"] for i in independents],
    }
