import numpy as np
from qc import (audit_sample, conflicting_slabs, cross_check, dhash, hamming_matrix_pairs,
                label_error_estimate, plausibility_flags, slab_groups, split_of)

T = {"grader": "NGC", "cert": "1536203042", "grade": "MS 64", "year": 1881, "mintMark": "S", "denomination": "$1"}


def reading(**over):
    base = {f: {"value": T[f], "confidence": 0.97} for f in T}
    for k, v in over.items():
        base[k] = v
    return base


def test_corroborated_disputed_unconfirmed():
    assert cross_check(T, reading()).status == "corroborated"
    d = cross_check(T, reading(year={"value": "1882", "confidence": 0.98}))
    assert d.status == "disputed" and d.disputed_fields == ["year"]
    u = cross_check(T, reading(mintMark={"value": "S", "confidence": 0.7}))
    assert u.status == "unconfirmed" and u.unsure_fields == ["mintMark"]


def test_low_confidence_disagreement_is_not_a_dispute():
    # the reader is unsure, so it cannot accuse the label; this is "unconfirmed", never dropped
    assert cross_check(T, reading(year={"value": "1882", "confidence": 0.5})).status == "unconfirmed"


def test_cert_dashes_and_pr_spelling_normalise():
    t = dict(T, cert="1536203042")
    assert cross_check(t, reading(cert={"value": "1536203-042", "confidence": 0.99})).status == "corroborated"
    t2 = dict(T, grade="PF 69")
    assert cross_check(t2, reading(grade={"value": "PR 69", "confidence": 0.99})).status == "corroborated"


def test_split_is_deterministic_and_about_80_20():
    assert split_of("NGC", "123") == split_of("NGC", "123")
    n_test = sum(split_of("PCGS", str(10_000_000 + i)) == "test" for i in range(5000))
    assert 0.17 < n_test / 5000 < 0.23


def test_same_slab_never_straddles_the_split():
    recs = [{"truth": dict(T)}, {"truth": dict(T)}]
    for r in recs:
        r["split"] = split_of(r["truth"]["grader"], r["truth"]["cert"])
    assert len({r["split"] for r in recs}) == 1


def test_conflicting_labels_for_one_cert_are_flagged():
    a, b = {"truth": dict(T)}, {"truth": dict(T, grade="MS 65")}
    assert conflicting_slabs(slab_groups([a, b])) == {("NGC", "1536203042"): ["grade"]}
    assert conflicting_slabs(slab_groups([a, {"truth": dict(T)}])) == {}


def test_plausibility_flags():
    assert plausibility_flags(T) == []
    assert "mint_year" in plausibility_flags(dict(T, mintMark="CC", year=1950))
    assert "mint_year" in plausibility_flags(dict(T, mintMark="W", year=1881))
    assert "cert_format" in plausibility_flags(dict(T, grader="PCGS", cert="123"))
    assert "grade_range" in plausibility_flags(dict(T, grade="MS 80"))
    assert "year_range" in plausibility_flags(dict(T, year=1500))
    assert "mint_year" not in plausibility_flags(dict(T, mintMark="CC", year=1881))


def test_near_duplicate_images_are_found():
    rng = np.random.default_rng(0)
    a = (rng.random((64, 64)) * 255).astype(np.uint8)
    b = np.clip(a.astype(int) + rng.integers(-3, 4, a.shape), 0, 255).astype(np.uint8)   # same photo, JPEG-ish noise
    c = (rng.random((64, 64)) * 255).astype(np.uint8)                                      # different photo
    pairs = hamming_matrix_pairs([dhash(a), dhash(b), dhash(c)], max_dist=8)
    assert (0, 1) in [(i, j) for i, j, _ in pairs] and not any(2 in (i, j) for i, j, _ in pairs)


def _recs(n_each):
    recs = []
    for status, k in n_each.items():
        for i in range(k):
            recs.append({"truth": dict(T, grader="PCGS" if i % 2 else "NGC", cert=str(i)), "qc": {"status": status}})
    return recs


def test_audit_sample_covers_every_stratum_including_disputed():
    recs = _recs({"corroborated": 900, "unconfirmed": 80, "disputed": 20})
    s = audit_sample(recs, 100, seed=3)
    strata = {a["audit_stratum"].split("|")[0] for a in s}
    assert strata == {"corroborated", "unconfirmed", "disputed"}      # not only the easy ones
    assert abs(sum(a["audit_weight"] for a in s) - len(recs)) < 1e-6   # weights re-expand to the population


def test_error_estimate_is_weighted_by_stratum():
    recs = _recs({"corroborated": 900, "disputed": 100})
    s = audit_sample(recs, 200, seed=1)
    for a in s:   # errors only among disputed ones: 30%
        a["label_correct"] = not (a["qc"]["status"] == "disputed" and int(a["truth"]["cert"]) % 10 < 3)
    est = label_error_estimate(s)
    assert 0.0 < est["estimated_label_error_rate"] < 0.1       # ~3% overall, not the 30% of the small stratum
    z = label_error_estimate([dict(a, label_correct=True) for a in s])
    assert z["estimated_label_error_rate"] == 0 and z["zero_error_upper_bound"] == 3 / len(s)
