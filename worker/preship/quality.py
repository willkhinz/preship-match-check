"""Photo quality gate: blur, glare, resolution.

Thresholds are deliberately loose defaults. They are tuned on the dev split
by eval/run_eval.py, not guessed (see PLAN.md). Each failure returns a hint a
seller can act on.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np

MIN_SHORT_SIDE = 600
BLUR_VAR_MIN = 60.0       # 90th-percentile tile variance of Laplacian on a 1024px-wide grayscale
GLARE_FRAC_MAX = 0.10     # share of fully saturated pixels (white label stock reaches 250, glare hits 255)
GLARE_LEVEL = 254


@dataclass
class QualityResult:
    ok: bool
    score: float                       # 0..1, higher is better
    blur_var: float
    glare_frac: float
    width: int
    height: int
    hints: list[str] = field(default_factory=list)


def assess(img_bgr: np.ndarray) -> QualityResult:
    h, w = img_bgr.shape[:2]
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)

    # Normalise scale so blur numbers are comparable across resolutions.
    scale = 1024 / max(w, 1)
    small = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1 else gray
    # Slabs are mostly flat card, so whole-image variance reads sharp photos as blurry.
    # Take a high percentile of per-tile variance: sharp text anywhere makes it high.
    lap = cv2.Laplacian(small, cv2.CV_64F)
    th, tw = lap.shape[0] // 8, lap.shape[1] // 8
    tiles = [lap[i * th:(i + 1) * th, j * tw:(j + 1) * tw].var() for i in range(8) for j in range(8)] if th and tw else [lap.var()]
    blur_var = float(np.percentile(tiles, 90))
    glare_frac = float((gray >= GLARE_LEVEL).mean())

    hints: list[str] = []
    if min(w, h) < MIN_SHORT_SIDE:
        hints.append("Photo is too small. Move closer or use the rear camera at full resolution.")
    if blur_var < BLUR_VAR_MIN:
        hints.append("Label is blurry. Hold steady and tap the screen to focus.")
    if glare_frac > GLARE_FRAC_MAX:
        hints.append("Too much glare. Tilt the slab slightly or move away from the light.")

    blur_score = min(blur_var / (BLUR_VAR_MIN * 3), 1.0)
    glare_score = max(0.0, 1.0 - glare_frac / (GLARE_FRAC_MAX * 3))
    res_score = min(min(w, h) / (MIN_SHORT_SIDE * 2), 1.0)
    return QualityResult(
        ok=not hints,
        score=round(float(min(blur_score, glare_score, res_score)), 3),
        blur_var=round(blur_var, 1),
        glare_frac=round(glare_frac, 4),
        width=w, height=h, hints=hints,
    )
