"""Tests for the phone-photo degradation (worker/preship/phone.py)."""
from __future__ import annotations

import json
import random
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np
import pytest
from PIL import Image

from preship import phone
from preship.synth import random_truth, render_label, render_slab

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="module")
def slab() -> Image.Image:
    rng = random.Random(5)
    return render_slab(render_label(random_truth(rng), rng), rng)


def _sharpness(im: Image.Image) -> float:
    g = cv2.cvtColor(np.array(im.convert("RGB")), cv2.COLOR_RGB2GRAY)
    s = 700 / min(g.shape)
    g = cv2.resize(g, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
    return float(cv2.Laplacian(g, cv2.CV_64F).var())


def test_deterministic_and_seed_sensitive(slab):
    a, pa = phone.phone_photo(slab, random.Random(1), "typical")
    b, pb = phone.phone_photo(slab, random.Random(1), "typical")
    c, _ = phone.phone_photo(slab, random.Random(2), "typical")
    assert pa == pb and np.array_equal(np.array(a), np.array(b))
    assert a.size != c.size or not np.array_equal(np.array(a), np.array(c))


def test_unknown_level_rejected(slab):
    with pytest.raises(ValueError):
        phone.phone_photo(slab, random.Random(1), "nope")


def test_params_recorded_and_within_preset(slab):
    for level in phone.LEVELS:
        p = phone.PRESETS[level]
        for seed in range(4):
            im, par = phone.phone_photo(slab, random.Random(seed), level)
            assert par["level"] == level
            assert p["fill"][0] <= par["fill"] <= p["fill"][1]
            assert abs(par["rot"]) <= p["rot"]
            assert p["jpeg"][0] <= par["jpeg"] <= p["jpeg"][1]
            assert min(im.size) <= p["short"][1] + 1
            json.dumps(par)  # must be serialisable for labels.json


def test_harder_presets_are_less_sharp_on_average(slab):
    means = []
    for level in phone.LEVELS:
        means.append(np.mean([_sharpness(phone.phone_photo(slab, random.Random(s), level)[0]) for s in range(8)]))
    assert means[0] > means[1] > means[2] > means[3], means


def test_slab_smaller_in_frame_for_harder_presets(slab):
    fills = {lv: np.mean([phone.phone_photo(slab, random.Random(s), lv)[1]["fill"] for s in range(10)]) for lv in phone.LEVELS}
    assert fills["mild"] > fills["typical"] > fills["rough"] > fills["awful"]


def test_never_upsamples_the_slab(slab):
    # the canvas is built around the slab at native size, so output is never bigger than the source / fill
    im, par = phone.phone_photo(slab, random.Random(3), "mild")
    assert max(im.size) <= phone.MAX_CANVAS_LONG


def test_transparent_input_keeps_alpha_as_background(slab):
    rgba = slab.convert("RGBA")
    a = np.array(rgba)
    a[:, : a.shape[1] // 2, 3] = 0  # left half transparent
    out, par = phone.phone_photo(Image.fromarray(a), random.Random(4), "mild")
    assert out.size[0] > 0 and par["surface"] in phone._SURFACES


def test_stable_seed_is_process_independent():
    here = phone.stable_seed(1, "x.jpg", "typical", 0)
    code = "from preship.phone import stable_seed; print(stable_seed(1,'x.jpg','typical',0))"
    r = subprocess.run([sys.executable, "-c", code], cwd=ROOT / "worker", capture_output=True, text=True,
                       env={"PYTHONHASHSEED": "random", "PATH": ""})
    assert int(r.stdout.strip()) == here


def _make_ds(tmp_path: Path, slab: Image.Image, name="ds") -> Path:
    d = tmp_path / name
    (d / "images").mkdir(parents=True)
    slab.save(d / "images/a.png")
    slab.save(d / "images/b.png")
    truth = {"grader": "NGC", "cert": "1234567-001", "grade": "MS 64", "year": 1881, "mintMark": "S", "denomination": "$1"}
    rows = [
        {"file": "images/a.png", "source": "commons", "level": "real", "truth": truth},
        {"file": "images/b.png", "source": "commons", "level": "real", "truth": None, "must_not_read": ["cert"], "note": "bare coin"},
        {"file": "images/missing.png", "source": "commons", "level": "real", "truth": truth},
    ]
    (d / "labels.json").write_text(json.dumps(rows))
    return d


def test_degrade_dataset_preserves_truth_and_traces(tmp_path, slab):
    src = _make_ds(tmp_path, slab)
    out = tmp_path / "out"
    rows = phone.degrade_dataset(src, out, levels=("mild", "rough"), variants=2, seed=9)
    assert len(rows) == 2 * 2 * 2  # two readable images x two levels x two variants; the missing file is skipped
    for r in rows:
        assert (out / r["file"]).exists()
        assert r["source"] == "commons+phone" and r["level"] in ("mild", "rough")
        assert r["base_file"] in ("images/a.png", "images/b.png") and "phone_params" in r
    pos = [r for r in rows if r["base_file"] == "images/a.png"]
    assert all(r["truth"]["cert"] == "1234567-001" for r in pos)
    neg = [r for r in rows if r["base_file"] == "images/b.png"]
    assert all(r["truth"] is None and r["must_not_read"] == ["cert"] and r["note"] == "bare coin" for r in neg)
    assert json.loads((out / "labels.json").read_text()) == rows


def test_degrade_dataset_is_reproducible(tmp_path, slab):
    src = _make_ds(tmp_path, slab)
    a = phone.degrade_dataset(src, tmp_path / "o1", levels=("typical",), variants=2, seed=3)
    b = phone.degrade_dataset(src, tmp_path / "o2", levels=("typical",), variants=2, seed=3)
    assert [r["phone_params"] for r in a] == [r["phone_params"] for r in b]
    assert (tmp_path / "o1" / a[0]["file"]).read_bytes() == (tmp_path / "o2" / b[0]["file"]).read_bytes()


def test_labeled_only_and_limit(tmp_path, slab):
    src = _make_ds(tmp_path, slab)
    rows = phone.degrade_dataset(src, tmp_path / "o", levels=("mild",), variants=1, labeled_only=True)
    assert {r["base_file"] for r in rows} == {"images/a.png"}
    rows = phone.degrade_dataset(src, tmp_path / "o2", levels=("mild",), variants=1, limit=1)
    assert len(rows) == 1


def test_private_photos_cannot_be_written_outside_private(tmp_path, slab):
    priv = tmp_path / "data" / "private" / "scrape" / "host"
    src = _make_ds(priv.parent, slab, name="host")
    with pytest.raises(ValueError, match="private"):
        phone.degrade_dataset(src, tmp_path / "public_out", levels=("mild",), variants=1)
    ok = phone.degrade_dataset(src, priv.parent / "host_phone", levels=("mild",), variants=1)
    assert ok
