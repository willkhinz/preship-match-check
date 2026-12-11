"""Apple Vision text recognition as an independent second reader (macOS only).

A different engine from Tesseract with different failure modes, so agreement
between the two is real evidence, unlike agreement between Tesseract variants.
On a Linux worker the same slot is filled by a vision-model reader instead
(see reader.read_image's `model_reader`); nothing else changes.
"""
from __future__ import annotations

import sys

import cv2
import numpy as np

try:
    if sys.platform != "darwin":
        raise ImportError
    import Vision
    from Foundation import NSData
    AVAILABLE = True
except Exception:  # pragma: no cover
    AVAILABLE = False


def read_lines(img_bgr: np.ndarray, max_side: int = 3000) -> list[tuple[str, float]]:
    """Recognised text lines top-to-bottom as (text, confidence)."""
    return [(t, c) for t, c, *_ in read_boxes(img_bgr, max_side)]


def read_boxes(img_bgr: np.ndarray, max_side: int = 3000) -> list[tuple[str, float, int, int, int, int]]:
    """Text lines top-to-bottom as (text, confidence, x0, y0, x1, y1) in pixels of `img_bgr`."""
    if not AVAILABLE:
        return []
    h, w = img_bgr.shape[:2]
    H, W = h, w
    s = max_side / max(h, w)
    if s < 1:
        img_bgr = cv2.resize(img_bgr, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".png", img_bgr)
    if not ok:
        return []
    data = NSData.dataWithBytes_length_(buf.tobytes(), len(buf))
    handler = Vision.VNImageRequestHandler.alloc().initWithData_options_(data, None)
    req = Vision.VNRecognizeTextRequest.alloc().init()
    req.setRecognitionLevel_(Vision.VNRequestTextRecognitionLevelAccurate)
    req.setUsesLanguageCorrection_(False)   # serial numbers are not words
    req.setRecognitionLanguages_(["en-US"])  # otherwise digits can pick up accents ("035\u0142")
    handler.performRequests_error_([req], None)
    out = []
    for o in req.results() or []:
        c = o.topCandidates_(1)[0]
        b = o.boundingBox()
        top = 1.0 - (b.origin.y + b.size.height)           # Vision measures from the bottom, 0..1
        out.append((top, str(c.string()), float(c.confidence()), int(b.origin.x * W), int(top * H),
                    int((b.origin.x + b.size.width) * W), int((top + b.size.height) * H)))
    out.sort()
    return [tuple(r[1:]) for r in out]
