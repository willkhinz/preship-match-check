"""Make clean slab photos look like what a seller's phone actually takes.

Studio and dealer photos are the easy case: slab filling the frame, even light, sharp. A seller
packing an order holds a phone over a desk. This module turns any slab photo into a plausible phone
shot, deterministically, and records every parameter it drew so a failure can be explained.

What it models (each independently drawn, in ranges that grow with the preset):
  framing     slab smaller than the frame, off-centre, on a desk/cloth/felt background, with a shadow
  geometry    in-plane rotation and perspective tilt
  reflection  soft glare blob plus a window-reflection stripe across the plastic
  light       exposure/gamma, uneven lighting, vignette, white-balance cast, saturation
  optics      defocus (sometimes only one side of the frame), motion blur
  sensor/ISP  signal-dependent noise, noise-smoothing that smears fine text, over-sharpening halos
  delivery    downscale to a phone-ish size, JPEG, and optionally a messaging-app recompress

What it does NOT prove: this is a guess at phone photos, not a measurement of them. Real phone
photos of real slabs are the check on whether the presets are about right. Report
results from degraded photos under their own source name (`<source>+phone`), never pooled with real.

    python -m preship.phone --dataset data/commons --out data/commons_phone --variants 4
"""
from __future__ import annotations

import argparse
import hashlib
import json
import random
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from .synth import _glare, _motion_blur

MAX_CANVAS_LONG = 2400  # keeps float working arrays small (memory), well above what the reader needs

# (low, high) ranges unless noted. `p_*` are probabilities.
PRESETS: dict[str, dict] = {
    "mild": dict(
        fill=(0.80, 0.95), rot=3.0, tilt=0.03, glare=(0.0, 0.25), p_stripe=0.10, stripe=0.25,
        defocus=(0.0, 0.8), p_motion=0.0, motion=(3, 5), p_focus_ramp=0.0,
        gamma=(1.0, 1.15), exposure=(0.9, 1.05), uneven=0.10, vignette=0.10, cast=0.04, sat=(0.9, 1.05),
        noise=(0.5, 2.0), p_smear=0.0, sharpen=(0.0, 0.4),
        short=(1500, 2400), jpeg=(82, 93), p_messenger=0.0,
    ),
    "typical": dict(
        fill=(0.60, 0.90), rot=7.0, tilt=0.06, glare=(0.1, 0.5), p_stripe=0.35, stripe=0.40,
        defocus=(0.4, 1.6), p_motion=0.25, motion=(5, 9), p_focus_ramp=0.25,
        gamma=(1.0, 1.35), exposure=(0.75, 1.05), uneven=0.25, vignette=0.20, cast=0.08, sat=(0.8, 1.1),
        noise=(1.5, 5.0), p_smear=0.2, sharpen=(0.0, 0.7),
        short=(1100, 2000), jpeg=(65, 90), p_messenger=0.15,
    ),
    "rough": dict(
        fill=(0.40, 0.80), rot=12.0, tilt=0.10, glare=(0.3, 0.8), p_stripe=0.55, stripe=0.60,
        defocus=(1.0, 2.8), p_motion=0.45, motion=(7, 13), p_focus_ramp=0.45,
        gamma=(1.2, 1.8), exposure=(0.55, 0.95), uneven=0.40, vignette=0.30, cast=0.12, sat=(0.7, 1.15),
        noise=(4.0, 9.0), p_smear=0.45, sharpen=(0.2, 0.9),
        short=(800, 1500), jpeg=(45, 80), p_messenger=0.35,
    ),
    "awful": dict(
        fill=(0.28, 0.60), rot=20.0, tilt=0.16, glare=(0.5, 1.0), p_stripe=0.75, stripe=0.85,
        defocus=(2.0, 4.0), p_motion=0.65, motion=(11, 19), p_focus_ramp=0.6,
        gamma=(1.4, 2.0), exposure=(0.50, 0.85), uneven=0.55, vignette=0.45, cast=0.18, sat=(0.55, 1.2),
        noise=(7.0, 14.0), p_smear=0.65, sharpen=(0.4, 1.2),
        short=(600, 1100), jpeg=(30, 65), p_messenger=0.5,
    ),
}
LEVELS = tuple(PRESETS)

# desk surfaces as BGR base colours
_SURFACES = {
    "wood": (60, 100, 150), "felt": (45, 60, 45), "paper": (225, 225, 220),
    "desk": (150, 150, 145), "cloth": (110, 70, 60), "mat": (40, 45, 40),
}


def _u(rng: random.Random, lohi: tuple[float, float]) -> float:
    return rng.uniform(lohi[0], lohi[1])


def _background(h: int, w: int, rng: random.Random) -> tuple[np.ndarray, str]:
    nrng = np.random.default_rng(rng.randint(0, 2**31))
    kind = rng.choice(list(_SURFACES))
    base = np.array(_SURFACES[kind], np.float32)
    low = cv2.resize(nrng.normal(0, 1, (h // 96 + 2, w // 96 + 2)).astype(np.float32), (w, h), interpolation=cv2.INTER_CUBIC)
    mid = cv2.resize(nrng.normal(0, 1, (h // 12 + 2, w // 12 + 2)).astype(np.float32), (w, h), interpolation=cv2.INTER_CUBIC)
    tex = 9.0 * low + 4.0 * mid
    if kind == "wood":
        streak = cv2.resize(nrng.normal(0, 1, (h // 3 + 2, 6)).astype(np.float32), (w, h), interpolation=cv2.INTER_CUBIC)
        tex += 10.0 * streak
    elif kind in ("cloth", "felt"):
        tex += 3.0 * nrng.normal(0, 1, (h, w)).astype(np.float32)
    bg = np.clip(base[None, None, :] + tex[..., None], 0, 255)
    return bg.astype(np.float32), kind


def _compose(obj_bgr: np.ndarray, obj_a: np.ndarray, rng: random.Random, p: dict, par: dict) -> np.ndarray:
    """Place the slab (with alpha) on a surface, rotated and tilted, with glare on the plastic and a shadow."""
    oh, ow = obj_bgr.shape[:2]
    fill = _u(rng, p["fill"])
    aspect = rng.choice([3 / 4, 3 / 4, 4 / 3, 1.0])
    cw = max(ow, oh * aspect) / fill
    ch = cw / aspect
    scale = min(1.0, MAX_CANVAS_LONG / max(cw, ch))  # never upsample the slab; only shrink when the canvas gets big
    cw, ch = int(round(cw * scale)), int(round(ch * scale))
    if scale < 1.0:
        sw, sh = max(1, int(ow * scale)), max(1, int(oh * scale))
        obj_bgr = cv2.resize(obj_bgr, (sw, sh), interpolation=cv2.INTER_AREA)
        obj_a = cv2.resize(obj_a, (sw, sh), interpolation=cv2.INTER_AREA)
        oh, ow = sh, sw
    par.update(fill=round(fill, 3), canvas=[cw, ch], aspect=round(aspect, 3))

    # destination quad: placed, rotated, tilted
    mx, my = max(0, (cw - ow) / 2), max(0, (ch - oh) / 2)
    cx = cw / 2 + rng.uniform(-0.8, 0.8) * mx
    cy = ch / 2 + rng.uniform(-0.8, 0.8) * my
    rot = rng.uniform(-p["rot"], p["rot"])
    th = np.deg2rad(rot)
    R = np.array([[np.cos(th), -np.sin(th)], [np.sin(th), np.cos(th)]], np.float32)
    corners = np.array([[-ow / 2, -oh / 2], [ow / 2, -oh / 2], [ow / 2, oh / 2], [-ow / 2, oh / 2]], np.float32)
    dst = corners @ R.T
    jit = np.array([[rng.uniform(-p["tilt"], p["tilt"]) * ow, rng.uniform(-p["tilt"], p["tilt"]) * oh] for _ in range(4)], np.float32)
    dst = dst + jit + np.array([cx, cy], np.float32)
    par.update(rot=round(rot, 2), tilt=[[round(float(a), 1), round(float(b), 1)] for a, b in jit])
    src = np.float32([[0, 0], [ow, 0], [ow, oh], [0, oh]])
    M = cv2.getPerspectiveTransform(src, dst.astype(np.float32))

    # glare lives on the plastic: draw it on the slab layer before warping so it follows the geometry
    layer = obj_bgr.astype(np.float32)
    g = _u(rng, p["glare"])
    if g > 0.02 and rng.random() < 0.9:
        layer = _glare(layer, rng, g)
    par["glare"] = round(g, 3)
    stripe = 0.0
    if rng.random() < p["p_stripe"]:
        stripe = rng.uniform(0.4, 1.0) * p["stripe"]
        ys, xs = np.mgrid[0:oh, 0:ow].astype(np.float32)
        ang = rng.uniform(-0.9, 0.9)
        d = (xs - ow / 2) * np.cos(ang) + (ys - oh / 2) * np.sin(ang)
        d0 = rng.uniform(-0.35, 0.35) * max(ow, oh)
        wd = rng.uniform(0.04, 0.14) * max(ow, oh)
        m = np.exp(-(((d - d0) / wd) ** 2)) * stripe
        layer = layer * (1 - m[..., None]) + 255.0 * m[..., None]
    par["stripe"] = round(stripe, 3)

    rgba = np.dstack([layer, obj_a.astype(np.float32)])
    warped = cv2.warpPerspective(rgba, M, (cw, ch), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0))
    a = np.clip(warped[..., 3:4], 0, 1)

    bg, kind = _background(ch, cw, rng)
    par["surface"] = kind
    # contact shadow: the blurred slab silhouette, offset down-right
    sh = cv2.GaussianBlur(a[..., 0], (0, 0), max(2.0, 0.012 * max(cw, ch)))
    dx, dy = int(0.01 * cw), int(0.012 * ch)
    sh = np.roll(np.roll(sh, dy, axis=0), dx, axis=1)
    bg = bg * (1 - 0.4 * sh[..., None])
    return bg * (1 - a) + warped[..., :3] * a


def _light_and_colour(img: np.ndarray, rng: random.Random, p: dict, par: dict) -> np.ndarray:
    h, w = img.shape[:2]
    ys = np.linspace(0, 1, h, dtype=np.float32)[:, None, None]
    xs = np.linspace(0, 1, w, dtype=np.float32)[None, :, None]
    a, b = rng.uniform(-1, 1), rng.uniform(-1, 1)
    img = img * (1 - p["uneven"] * np.clip(0.5 + a * (xs - 0.5) + b * (ys - 0.5), 0, 1))
    r2 = ((xs - 0.5) ** 2 + (ys - 0.5) ** 2) / 0.5
    img = img * (1 - p["vignette"] * np.clip(r2, 0, 1))
    cast = np.array([1 + rng.uniform(-p["cast"], p["cast"]) for _ in range(3)], np.float32)
    img = img * cast[None, None, :]
    sat = _u(rng, p["sat"])
    gray = img.mean(axis=2, keepdims=True)
    img = gray + (img - gray) * sat
    expo = _u(rng, p["exposure"])
    gam = _u(rng, p["gamma"])
    img = 255.0 * (np.clip(img * expo, 0, 255) / 255.0) ** gam
    par.update(exposure=round(expo, 3), gamma=round(gam, 3), sat=round(sat, 3), cast=[round(float(c), 3) for c in cast])
    return img


def _optics(img: np.ndarray, rng: random.Random, p: dict, par: dict) -> np.ndarray:
    h, w = img.shape[:2]
    # blur radius scales with the frame so a given preset blurs the same fraction of the slab at any size
    s = _u(rng, p["defocus"]) * (max(h, w) / 1600.0)
    par["defocus"] = round(s, 2)
    if s > 0.05:
        blurred = cv2.GaussianBlur(img, (0, 0), s)
        if rng.random() < p["p_focus_ramp"]:
            ang = rng.uniform(0, 2 * np.pi)
            ys, xs = np.mgrid[0:h, 0:w].astype(np.float32)
            t = ((xs / w - 0.5) * np.cos(ang) + (ys / h - 0.5) * np.sin(ang)) * rng.uniform(1.2, 3.0) + 0.5
            t = np.clip(t, 0, 1)[..., None]
            img = img * (1 - t) + blurred * t
            par["focus_ramp"] = True
        else:
            img = blurred
            par["focus_ramp"] = False
    if rng.random() < p["p_motion"]:
        k = rng.randint(*p["motion"])
        k = max(3, int(round(k * max(h, w) / 1600.0)) | 1)
        img = _motion_blur(img, rng, k)
        par["motion"] = k
    else:
        par["motion"] = 0
    return img


def _sensor(img: np.ndarray, rng: random.Random, p: dict, par: dict) -> np.ndarray:
    nrng = np.random.default_rng(rng.randint(0, 2**31))
    sigma = _u(rng, p["noise"])
    lum = img.mean(axis=2, keepdims=True) / 255.0
    shape = sigma * (0.4 + (1.0 - lum))  # darker pixels are noisier
    chroma = nrng.normal(0, 1, img.shape).astype(np.float32)
    luma = nrng.normal(0, 1, img.shape[:2] + (1,)).astype(np.float32)
    img = img + shape * (0.6 * luma + 0.8 * chroma)
    par["noise"] = round(sigma, 2)
    return np.clip(img, 0, 255)


def _isp(img8: np.ndarray, rng: random.Random, p: dict, par: dict) -> np.ndarray:
    smear = rng.random() < p["p_smear"]
    if smear:  # noise smoothing, which also smears thin label text
        img8 = cv2.bilateralFilter(img8, 7, rng.uniform(25, 60), 5)
    par["smear"] = smear
    amt = _u(rng, p["sharpen"])
    if amt > 0.02:
        soft = cv2.GaussianBlur(img8, (0, 0), 1.2)
        img8 = cv2.addWeighted(img8, 1 + amt, soft, -amt, 0)
    par["sharpen"] = round(amt, 2)
    return img8


def _encode(img8: np.ndarray, q: int) -> np.ndarray:
    ok, buf = cv2.imencode(".jpg", img8, [cv2.IMWRITE_JPEG_QUALITY, int(q)])
    assert ok
    return cv2.imdecode(buf, cv2.IMREAD_COLOR)


def phone_photo(pil: Image.Image, rng: random.Random, level: str = "typical") -> tuple[Image.Image, dict]:
    """Return (degraded image, parameters drawn). Deterministic for a given `rng` state."""
    if level not in PRESETS:
        raise ValueError(f"unknown level {level!r}; choose from {LEVELS}")
    p = PRESETS[level]
    par: dict = {"level": level}
    rgba = np.array(pil.convert("RGBA"))
    obj = cv2.cvtColor(rgba[..., :3], cv2.COLOR_RGB2BGR)
    alpha = (rgba[..., 3].astype(np.float32) / 255.0)
    img = _compose(obj, alpha, rng, p, par)
    img = _light_and_colour(img, rng, p, par)
    img = _optics(img, rng, p, par)
    img = _sensor(img, rng, p, par)

    h, w = img.shape[:2]
    short = _u(rng, (p["short"][0], p["short"][1]))
    s = min(1.0, short / min(h, w))
    img8 = cv2.resize(np.clip(img, 0, 255).astype(np.uint8), None, fx=s, fy=s, interpolation=cv2.INTER_AREA) if s < 1 else np.clip(img, 0, 255).astype(np.uint8)
    par["out_size"] = [img8.shape[1], img8.shape[0]]
    img8 = _isp(img8, rng, p, par)
    q = int(round(_u(rng, p["jpeg"])))
    img8 = _encode(img8, q)
    par["jpeg"] = q
    if rng.random() < p["p_messenger"]:  # resized and recompressed by a chat app
        long = max(img8.shape[:2])
        f = min(1.0, 1280 / long)
        if f < 1:
            img8 = cv2.resize(img8, None, fx=f, fy=f, interpolation=cv2.INTER_AREA)
        mq = rng.randint(55, 75)
        img8 = _encode(img8, mq)
        par["messenger"] = {"jpeg": mq, "size": [img8.shape[1], img8.shape[0]]}
    else:
        par["messenger"] = None
    return Image.fromarray(cv2.cvtColor(img8, cv2.COLOR_BGR2RGB)), par


# ---------------------------------------------------------------- datasets


def stable_seed(*parts: object) -> int:
    """Process-independent seed (Python's hash() is salted per run, so never use it for this)."""
    h = hashlib.sha256("|".join(str(p) for p in parts).encode()).digest()
    return int.from_bytes(h[:8], "big")


def degrade_dataset(
    src: Path,
    out: Path,
    levels: tuple[str, ...] = LEVELS,
    variants: int = 3,
    seed: int = 1,
    labeled_only: bool = False,
    limit: int = 0,
) -> list[dict]:
    """Write `variants` phone-style copies per image per level, with a labels.json beside them.

    Each output row keeps the base row's truth (and `must_not_read`/`note`), gets source
    `<source>+phone`, level = the preset, and `base_file` / `phone_params` for tracing.
    """
    src, out = Path(src).resolve(), Path(out).resolve()
    private = "data/private"
    if private in str(src) and private not in str(out):
        raise ValueError(f"{src} holds private photos; the output must also live under {private}/ (it is gitignored)")
    recs = json.loads((src / "labels.json").read_text())
    if labeled_only:
        recs = [r for r in recs if r.get("truth")]
    if limit:
        recs = recs[:limit]
    (out / "images").mkdir(parents=True, exist_ok=True)
    rows: list[dict] = []
    for rec in recs:
        path = src / rec["file"]
        if not path.exists():
            continue
        with Image.open(path) as im:
            base = im.copy()
        stem = Path(rec["file"]).stem
        for level in levels:
            for v in range(variants):
                rng = random.Random(stable_seed(seed, rec["file"], level, v))
                photo, par = phone_photo(base, rng, level)
                name = f"images/{stem}__{level}{v}.jpg"
                photo.save(out / name, quality=95)
                row = {k: val for k, val in rec.items() if k not in ("file", "source", "level")}
                row.update(file=name, source=f"{rec.get('source', 'real')}+phone", level=level,
                           base_file=rec["file"], base_dataset=src.name, variant=v, phone_params=par)
                rows.append(row)
    (out / "labels.json").write_text(json.dumps(rows, indent=1))
    return rows


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--dataset", required=True, help="dir with labels.json and the images it names")
    ap.add_argument("--out", help="default: <dataset>_phone")
    ap.add_argument("--levels", nargs="+", default=list(LEVELS), choices=LEVELS)
    ap.add_argument("--variants", type=int, default=3, help="independent random draws per image per level")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--labeled-only", action="store_true", help="skip negative (no-label) photos")
    ap.add_argument("--limit", type=int, default=0, help="only the first N rows (smoke tests)")
    a = ap.parse_args()
    out = Path(a.out) if a.out else Path(str(Path(a.dataset).resolve()).rstrip("/") + "_phone")
    rows = degrade_dataset(Path(a.dataset), out, tuple(a.levels), a.variants, a.seed, a.labeled_only, a.limit)
    print(f"wrote {len(rows)} images to {out}")


if __name__ == "__main__":
    main()
