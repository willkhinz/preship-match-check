"""Synthetic slab-photo generator with ground truth.

Renders made-up slab labels (random year, grade, mint mark, cert) in two
layouts, composites them onto a generic slab, then degrades the image like a
real phone photo (perspective, blur, glare, shadow, low light, noise, JPEG).

Deliberately unbranded: grader names appear only as plain text tokens, there are
no logos or holograms that copy a real design, and every image carries a small
"SYNTHETIC" mark. The point is volume with exact labels, not realism: report
synthetic and real results separately (see eval/).

Usage:  python -m preship.synth --n 400 --out ../data/synthetic --seed 1
"""
from __future__ import annotations

import argparse
import json
import random
from pathlib import Path

import barcode
import cv2
import numpy as np
from barcode.writer import ImageWriter
from PIL import Image, ImageDraw, ImageFont

FONT_DIR = Path("/System/Library/Fonts/Supplemental")
SERIF = ["Times New Roman Bold.ttf", "Georgia Bold.ttf", "Times New Roman.ttf", "Georgia.ttf"]
SANS = ["Arial Bold.ttf", "Verdana Bold.ttf", "Tahoma Bold.ttf", "Trebuchet MS Bold.ttf", "Arial.ttf"]
MONO = ["Courier New Bold.ttf", "Courier New.ttf"]

# canonical denomination -> label spellings
DENOMS: dict[str, list[str]] = {
    "$1": ["S$1", "$1"],
    "$5": ["G$5", "$5"],
    "$10": ["G$10", "$10"],
    "$25": ["G$25", "$25"],
    "$50": ["G$50", "$50"],
    "$0.5": ["50C"],
    "$0.25": ["25C"],
    "$0.1": ["10C"],
    "$0.01": ["1C"],
}
MINTS = ["", "", "P", "D", "S", "O", "W", "CC", "C"]
DESIGNATIONS = ["", "", "", "DCAM", "CAM", "PL", "DMPL", "FS", "FB", "ULTRA CAMEO"]
DISTRACTORS = ["", "", "AMERICAN EAGLE", "FITZGERALD HOARD", "FIRST STRIKE", "EARLY RELEASES", "MORGAN", "PEACE"]


def font(names: list[str], size: int, rng: random.Random) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(str(FONT_DIR / rng.choice(names)), size)


def random_truth(rng: random.Random) -> dict:
    grader = rng.choice(["PCGS", "NGC"])
    r = rng.random()
    if r < 0.5:
        prefix, num = "MS", rng.randint(60, 70)
    elif r < 0.8:
        prefix, num = "PF", rng.randint(60, 70)
    else:
        prefix, num = rng.choice(["AU", "XF"]), rng.choice([40, 45, 50, 53, 55, 58])
    if grader == "PCGS":
        cert = str(rng.randint(10_000_000, 99_999_999)) if rng.random() < 0.8 else str(rng.randint(1_000_000, 9_999_999))
    else:
        if rng.random() < 0.85:
            cert = f"{rng.randint(1_000_000, 7_999_999)}{rng.randint(1, 999):03d}"
        else:
            cert = f"{rng.randint(10_000, 99_999)}{rng.randint(1, 9)}"  # hoard-style 37986-1
    denom = rng.choice(list(DENOMS))
    return {
        "grader": grader, "cert": cert, "grade": f"{prefix} {num}",
        "year": rng.randint(1850, 2026), "mintMark": rng.choice(MINTS), "denomination": denom,
    }


def fmt_cert(grader: str, cert: str) -> str:
    if grader == "NGC":
        return f"{cert[:-3]}-{cert[-3:]}" if len(cert) == 10 else f"{cert[:-1]}-{cert[-1:]}"
    return cert


def ngc_barcode_digits(t: dict, rng: random.Random) -> str:
    """Mimic the structure seen on real NGC labels: 01 + 4-digit item id + 2-digit grade + 10 digits
    carrying the cert (padded with unrelated digits when the cert is short). 18 digits total."""
    grade = t["grade"].split()[1]
    tail = t["cert"] if len(t["cert"]) == 10 else (
        (lambda pad: f"{pad[:2]}{t['cert']}{pad[2:]}"[:10].ljust(10, "0"))(f"{rng.randint(10, 99)}{rng.randint(10, 99)}"))
    return f"01{rng.randint(1000, 9999)}{int(grade):02d}{tail}"


def barcode_img(digits: str, width: int, height: int) -> Image.Image:
    code = barcode.get("code128", digits, writer=ImageWriter())
    im = code.render({"write_text": False, "module_height": 12.0, "quiet_zone": 2.0, "dpi": 300})
    return im.convert("RGB").resize((width, height), Image.LANCZOS)


def center_text(d: ImageDraw.ImageDraw, text: str, y: int, f, w: int, fill) -> int:
    bb = d.textbbox((0, 0), text, font=f)
    d.text(((w - (bb[2] - bb[0])) // 2 - bb[0], y), text, font=f, fill=fill)
    return bb[3]


def render_label(t: dict, rng: random.Random) -> Image.Image:
    W, H = 1000, 360
    grader = t["grader"]
    denom_txt = rng.choice(DENOMS[t["denomination"]])
    mint = t["mintMark"]
    designation = rng.choice(DESIGNATIONS)
    distractor = rng.choice(DISTRACTORS)
    grade_txt = t["grade"] if grader == "NGC" else t["grade"].replace(" ", rng.choice(["", " "]))
    if designation and rng.random() < 0.5 and t["grade"].startswith(("PF", "MS")):
        grade_txt += f" {designation}"
    cert_txt = fmt_cert(grader, t["cert"])
    ink = (rng.randint(5, 40),) * 3

    if grader == "NGC":
        im = Image.new("RGB", (W, H), (rng.randint(170, 200), rng.randint(150, 175), rng.randint(120, 150)))
        d = ImageDraw.Draw(im)
        d.rounded_rectangle((22, 22, W - 22, H - 52), 22, fill=(rng.randint(235, 252),) * 3)
        f1 = font(SERIF, 44, rng)
        line1 = " ".join(p for p in [str(t["year"]), mint, denom_txt] if p)
        y = 34
        y += center_text(d, line1, y, f1, W, ink) + 14
        if distractor:
            y += center_text(d, distractor, y, font(SERIF, 30, rng), W, ink) + 12
        y += center_text(d, grade_txt, y, font(SERIF, 46, rng), W, ink) + 10
        y += center_text(d, cert_txt, y, font(SANS, 34, rng), W, ink) + 8
        bh = max(30, H - 52 - 14 - y)
        im.paste(barcode_img(ngc_barcode_digits(t, rng), 760, bh), (120, y))
        center_text(d, "NGC  GRADING SERVICE", H - 44, font(SANS, 26, rng), W, (235, 235, 235))
    else:
        im = Image.new("RGB", (W, H), (rng.randint(238, 255),) * 3)
        d = ImageDraw.Draw(im)
        d.rectangle((0, 0, W, 78), fill=(rng.randint(10, 40), rng.randint(40, 80), rng.randint(110, 160)))
        d.text((28, 12), "PCGS", font=font(SANS, 52, rng), fill=(255, 255, 255))
        d.ellipse((W - 150, 6, W - 22, 134), fill=(rng.randint(150, 200), rng.randint(180, 220), 225))
        sep = rng.choice(["-", " ", ""])
        line1 = f"{t['year']}{sep}{mint}" if mint else str(t["year"])
        f2 = font(SERIF + SANS, 46, rng)
        d.text((36, 96), f"{line1} {denom_txt}".strip(), font=f2, fill=ink)
        if distractor:
            d.text((36, 150), distractor, font=font(SANS, 28, rng), fill=ink)
        d.text((36, 190), grade_txt, font=font(SERIF + SANS, 52, rng), fill=ink)
        d.text((36, 258), cert_txt, font=font(MONO + SANS, 40, rng), fill=ink)
        im.paste(barcode_img(t["cert"], 380, 64), (W - 420, 266))
    return im


def render_slab(label: Image.Image, rng: random.Random) -> Image.Image:
    W, H = 1100, 1560
    bg_kind = rng.random()
    bg = (rng.randint(20, 70),) * 3 if bg_kind < 0.4 else (
        (rng.randint(150, 230),) * 3 if bg_kind < 0.7 else (rng.randint(90, 150), rng.randint(60, 100), rng.randint(30, 70)))
    im = Image.new("RGB", (W, H), bg)
    d = ImageDraw.Draw(im)
    pad = 60
    edge = rng.randint(70, 130)
    d.rounded_rectangle((pad, pad, W - pad, H - pad), 70, fill=(edge, edge, edge + 10))
    card = rng.randint(225, 252)
    d.rounded_rectangle((pad + 40, pad + 40, W - pad - 40, H - pad - 40), 50, fill=(card, card, card))
    im.paste(label.resize((900, 324), Image.LANCZOS), (100, 160))
    d.line((pad + 40, 560, W - pad - 40, 560), fill=(edge + 60,) * 3, width=4)
    cx, cy, r = W // 2, 1070, rng.randint(330, 400)
    metal = rng.choice([(190, 190, 195), (205, 175, 70), (176, 120, 80)])
    for i in range(r, 0, -6):
        k = 0.65 + 0.35 * (i / r)
        d.ellipse((cx - i, cy - i, cx + i, cy + i), fill=tuple(int(c * k) for c in metal))
    d.text((cx - 90, cy + r - 70), "SYNTHETIC", font=font(SANS, 34, rng), fill=(70, 70, 70))
    d.text((W - 330, H - 120), "SYNTHETIC", font=font(SANS, 30, rng), fill=(255, 255, 255))
    return im


# ---------- degradations ----------

def _perspective(img: np.ndarray, rng: random.Random, amt: float) -> np.ndarray:
    h, w = img.shape[:2]
    src = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
    j = lambda s: rng.uniform(-s, s)
    dst = np.float32([[j(amt) * w, j(amt) * h], [w + j(amt) * w, j(amt) * h],
                      [w + j(amt) * w, h + j(amt) * h], [j(amt) * w, h + j(amt) * h]])
    M = cv2.getPerspectiveTransform(src, dst)
    return cv2.warpPerspective(img, M, (w, h), borderMode=cv2.BORDER_REPLICATE)


def _rotate(img: np.ndarray, deg: float) -> np.ndarray:
    h, w = img.shape[:2]
    M = cv2.getRotationMatrix2D((w / 2, h / 2), deg, 1.0)
    return cv2.warpAffine(img, M, (w, h), borderMode=cv2.BORDER_REPLICATE)


def _glare(img: np.ndarray, rng: random.Random, strength: float) -> np.ndarray:
    h, w = img.shape[:2]
    cx, cy = rng.uniform(0.15, 0.85) * w, rng.uniform(0.05, 0.5) * h
    sx, sy = rng.uniform(0.08, 0.3) * w, rng.uniform(0.04, 0.18) * h
    ys, xs = np.mgrid[0:h, 0:w].astype(np.float32)
    ang = rng.uniform(-0.8, 0.8)
    xr = (xs - cx) * np.cos(ang) + (ys - cy) * np.sin(ang)
    yr = -(xs - cx) * np.sin(ang) + (ys - cy) * np.cos(ang)
    m = np.exp(-((xr / sx) ** 2 + (yr / sy) ** 2))[..., None] * strength
    return np.clip(img * (1 - m) + 255 * m, 0, 255)


def _motion_blur(img: np.ndarray, rng: random.Random, k: int) -> np.ndarray:
    kern = np.zeros((k, k), np.float32)
    kern[k // 2, :] = 1.0 / k
    M = cv2.getRotationMatrix2D((k / 2 - 0.5, k / 2 - 0.5), rng.uniform(0, 180), 1)
    kern = cv2.warpAffine(kern, M, (k, k))
    kern /= max(kern.sum(), 1e-6)
    return cv2.filter2D(img, -1, kern)


LEVELS = {
    #        persp  rot  blur  motion glare  shadow gamma noise jpeg
    "clean":  (0.00, 0.0, 0.0,  0,     0.0,   0.0,   1.0,  0.0,  95),
    "easy":   (0.02, 2.0, 0.8,  0,     0.0,   0.15,  1.0,  3.0,  85),
    "medium": (0.05, 5.0, 1.8,  5,     0.45,  0.30,  1.3,  6.0,  60),
    "hard":   (0.10, 9.0, 3.2,  11,    0.80,  0.45,  1.9,  10.0, 35),
}


def degrade(pil: Image.Image, rng: random.Random, level: str) -> Image.Image:
    persp, rot, blur, motion, glare, shadow, gamma, noise, jq = LEVELS[level]
    img = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR).astype(np.float32)
    if persp:
        img = _perspective(img, rng, persp)
    if rot:
        img = _rotate(img, rng.uniform(-rot, rot))
    h, w = img.shape[:2]
    if shadow:
        ys = np.linspace(0, 1, h, dtype=np.float32)[:, None, None]
        xs = np.linspace(0, 1, w, dtype=np.float32)[None, :, None]
        a, b = rng.uniform(-1, 1), rng.uniform(-1, 1)
        img *= 1 - shadow * np.clip(0.5 + a * (xs - 0.5) + b * (ys - 0.5), 0, 1)
    if glare and rng.random() < 0.85:
        img = _glare(img, rng, rng.uniform(0.3, 1.0) * glare)
    if gamma != 1.0:
        g = rng.uniform(1.0, gamma)
        img = 255 * (np.clip(img, 0, 255) / 255) ** g
    if blur:
        s = rng.uniform(0.3, 1.0) * blur
        img = cv2.GaussianBlur(img, (0, 0), s)
    if motion and rng.random() < 0.6:
        img = _motion_blur(img, rng, motion)
    if noise:
        img = img + np.random.default_rng(rng.randint(0, 2**31)).normal(0, noise, img.shape)
    img = np.clip(img, 0, 255).astype(np.uint8)
    # phone-ish resolution
    short = rng.choice([900, 1200, 1600, 2000]) if level != "clean" else 1560
    s = short / min(h, w)
    img = cv2.resize(img, None, fx=s, fy=s, interpolation=cv2.INTER_AREA if s < 1 else cv2.INTER_CUBIC)
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, int(jq)])
    return Image.fromarray(cv2.cvtColor(cv2.imdecode(buf, 1), cv2.COLOR_BGR2RGB))


def generate(n: int, out: Path, seed: int = 1, levels: tuple[str, ...] = ("clean", "easy", "medium", "hard")) -> list[dict]:
    out.mkdir(parents=True, exist_ok=True)
    records = []
    for i in range(n):
        rng = random.Random(seed * 1_000_003 + i)
        truth = random_truth(rng)
        level = levels[i % len(levels)]
        slab = render_slab(render_label(truth, rng), rng)
        photo = degrade(slab, rng, level)
        name = f"syn_{seed}_{i:05d}.jpg"
        photo.save(out / name, quality=95)
        records.append({"file": name, "source": "synthetic", "level": level, "truth": truth})
    (out / "labels.json").write_text(json.dumps(records, indent=1))
    return records


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=400)
    ap.add_argument("--out", default="../data/synthetic")
    ap.add_argument("--seed", type=int, default=1)
    a = ap.parse_args()
    recs = generate(a.n, Path(a.out), a.seed)
    print(f"wrote {len(recs)} images to {a.out}")


if __name__ == "__main__":
    main()
