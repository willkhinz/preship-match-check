"""Reader unit tests. Parsing and reconcile are pure functions, so they run without images."""
import pytest

from preship.reader import (
    barcode_cert_candidates, barcode_supports, locate_label, ngc_barcode_grade, parse_lines, reconcile, INDEPENDENT_DISAGREE, OCR_ONLY_CAP,
)


def L(*xs):
    return [(t, 0.9) for t in xs]


def test_parses_ngc_label():
    r = parse_lines(L("1881 S S$1", "MS 64", "1536203-042", "NUMISMATIC GUARANTY CORPORATION"))
    assert r["year"][0] == "1881" and r["mintMark"][0] == "S" and r["denomination"][0] == "$1"
    assert r["grade"][0] == "MS 64" and r["cert"][0] == "1536203042" and r["grader"][0] == "NGC"


def test_no_mint_mark_is_empty_not_missing():
    r = parse_lines(L("1922 S$1", "MS 63"))
    assert r["mintMark"][0] == ""


def test_tolerates_dollar_sign_read_as_s():
    r = parse_lines(L("1902 OSS1"))
    assert r["mintMark"][0] == "O" and r["denomination"][0] == "$1"


def test_pcgs_style_mint_attached_to_year():
    r = parse_lines(L("1986-S $1", "PR69DCAM", "12345678", "PCGS"))
    assert r["mintMark"][0] == "S" and r["grade"][0] == "PF 69" and r["cert"][0] == "12345678"
    assert r["grader"][0] == "PCGS"


def test_noise_cannot_invent_a_cert():
    # year + mint + denomination run together must not become an 8-digit PCGS cert
    assert "cert" not in parse_lines(L("19020SS1"))


def test_ngc_barcode_structure():
    bc = [("017130641536203042", None)]
    assert ngc_barcode_grade(bc) == {64}
    assert "1536203042" in barcode_cert_candidates(bc)


def test_truncated_cert_is_not_confirmed_by_barcode():
    """Regression: a substring of the barcode used to count as agreement (confident and wrong)."""
    bc = [("011693701434671555", None)]
    assert "143467155" not in barcode_cert_candidates(bc)
    assert "1434671555" in barcode_cert_candidates(bc)


def test_hoard_short_cert_found_between_padding():
    assert "379861" in barcode_cert_candidates([("017280631837986113", None)])


def _variant(**kw):
    return {k: (v, 0.9) for k, v in kw.items()}


def test_ocr_only_agreement_is_capped():
    out = reconcile([_variant(year="1881")] * 5, [], [])
    assert out["year"]["confidence"] <= OCR_ONLY_CAP


def test_independent_agreement_lifts_and_disagreement_demotes():
    ocr = [_variant(year="1881")] * 5
    agree = reconcile(ocr, [], [{"name": "av", "values": {"year": "1881"}, "conflicts": set()}])
    assert agree["year"]["confidence"] >= 0.95
    differ = reconcile(ocr, [], [{"name": "av", "values": {"year": "1882"}, "conflicts": set()}])
    assert differ["year"]["confidence"] == INDEPENDENT_DISAGREE


def test_disagreement_is_not_undone_by_a_second_agreeing_reader():
    ocr = [_variant(year="1881")] * 5
    out = reconcile(ocr, [], [
        {"name": "a", "values": {"year": "1882"}, "conflicts": set()},
        {"name": "b", "values": {"year": "1881"}, "conflicts": set()},
    ])
    assert out["year"]["confidence"] == INDEPENDENT_DISAGREE


def test_barcode_grade_disagreement_demotes():
    ocr = [_variant(grade="XF 55")] * 5
    out = reconcile(ocr, [("012889582585097399", None)], [])   # barcode says grade 58
    assert out["grade"]["confidence"] == INDEPENDENT_DISAGREE


def test_ngc_denomination_with_mint_run_together():
    """Regression: '1881SS$1' (mint S + metal S$1) lost its mint mark when both S's were taken as metal."""
    r = parse_lines(L("1881SS$1§ /OD-"))
    assert r["mintMark"][0] == "S" and r["denomination"][0] == "$1"


def test_space_before_dollar_means_the_letter_is_a_mint_mark():
    assert parse_lines(L("1986-S $1"))["mintMark"][0] == "S"
    assert parse_lines(L("1986 S $1"))["mintMark"][0] == "S"
    assert parse_lines(L("1986 $1"))["mintMark"][0] == ""


def test_metal_letter_alone_is_not_a_mint_mark():
    assert parse_lines(L("1922 S$1"))["mintMark"][0] == ""
    assert parse_lines(L("1986 G$10"))["mintMark"][0] == ""


def test_one_read_as_I():
    r = parse_lines(L("1881S S$I"))
    assert r["mintMark"][0] == "S" and r["denomination"][0] == "$1"


# ---- NGC barcode layouts seen on real labels (digits below are made up, structure is not) --------
# 18: 01 + item(4) + grade(2) + 10-digit field
# 20: 2-digit lead + item(4) + grade(2) + "00" + 10-digit cert field
# 16: 2-digit lead + item(4) + grade(2) + serial(6) + coin number(2), printed as serial-0NN
NGC20 = "01" "1234" "64" "00" "7654321012"
NGC20_OTHER_LEAD = "82" "1234" "70" "00" "7654321012"
NGC20_SHORT_CERT = "01" "1234" "68" "00" "0765432101"
NGC16 = "01" "1234" "63" "765432" "05"


def _codes(*ds):
    return [(d, None) for d in ds]


@pytest.mark.parametrize("code,cert,grade", [
    (NGC20, "7654321012", 64),
    (NGC20_OTHER_LEAD, "7654321012", 70),
    (NGC20_SHORT_CERT, "765432101", 68),
    (NGC16, "765432005", 63),
])
def test_newer_ngc_barcode_layouts_give_cert_and_grade(code, cert, grade):
    assert barcode_supports(cert, _codes(code))
    assert ngc_barcode_grade(_codes(code)) == {grade}


def test_newer_layouts_never_accept_a_substring_of_the_cert_field():
    for wrong in ["765432101", "654321012", "76543210"]:
        assert not barcode_supports(wrong, _codes(NGC20))
    assert not barcode_supports("765432", _codes(NGC16))
    assert not barcode_supports("76543205", _codes(NGC16))


def test_twenty_digits_without_the_padding_pair_is_not_treated_as_ngc():
    odd = "01" "1234" "64" "91" "7654321012"
    assert not barcode_supports("7654321012", _codes(odd))
    assert ngc_barcode_grade(_codes(odd)) == set()


def test_reconcile_confirms_cert_and_grade_from_a_twenty_digit_barcode():
    variants = [{"cert": ("7654321012", 0.9), "grade": ("MS 64", 0.9), "grader": ("NGC", 0.9)}] * 4
    out = reconcile(variants, _codes(NGC20))
    assert out["cert"]["confidence"] >= 0.97 and "barcode" in out["cert"]["sources"]
    assert out["grade"]["confidence"] >= 0.97
    assert out["grader"]["confidence"] >= 0.97


def test_reconcile_sends_a_grade_that_contradicts_the_barcode_to_review():
    variants = [{"grade": ("MS 65", 0.9)}] * 4
    assert reconcile(variants, _codes(NGC20))["grade"]["confidence"] < 0.85


# ---- series names between the mint mark and the denomination -------------------------------------
@pytest.mark.parametrize("line,mint,denom", [
    ("2021 S Morgan $1", "S", "$1"),
    ("2002 S SILVER 50C", "S", "$0.5"),
    ("1979 S TYPE 2 $1", "S", "$1"),
    ("2021 P Sacagawea $1", "P", "$1"),
    ("1948 S B.T. WASHINGTON 50C", "S", "$0.5"),
    ("2020 W 'V75' 25C", "W", "$0.25"),
    ("2021 'CC' Morgan $1", "CC", "$1"),
    ("2011 (S) S$1", "S", "$1"),
    ("2021 Morgan $1", "", "$1"),
    ("1965 SMS 50C", "", "$0.5"),
    ("1866 MOTTO 50C", "", "$0.5"),
])
def test_year_line_with_a_series_name(line, mint, denom):
    r = parse_lines(L(line))
    assert r["mintMark"][0] == mint and r["denomination"][0] == denom


@pytest.mark.parametrize("line", ["2021 5 Morgan $1", "2021 SI Morgan $1", "1921 2X2 50C", "2021 = Morgan $1"])
def test_unclear_text_after_the_year_never_claims_a_mint_mark_or_its_absence(line):
    assert "mintMark" not in parse_lines(L(line))


@pytest.mark.parametrize("line,grade", [
    ("VG 10", "VG 10"), ("F 12", "F 12"), ("VF 35", "VF 35"), ("AG 3", "AG 3"), ("G 4", "G 4"), ("FR 2", "FR 2"),
    ("MS 64", "MS 64"), ("AU 58", "AU 58"),
])
def test_grades_below_xf(line, grade):
    assert parse_lines(L(line))["grade"][0] == grade


@pytest.mark.parametrize("line", ["F 13", "G 5", "VG 12", "OF 12", "AG 33", "SEE FIG 4", "1881 G$5"])
def test_numbers_off_the_grading_scale_are_not_grades(line):
    assert "grade" not in parse_lines(L(line))


# ---- safety: partial barcode reads, NGC cert fragments, independent agreement ---------------------
def _only(field, value, conf=0.9):
    return [{field: (value, conf)}] * 4


def test_a_partial_barcode_read_is_never_adopted_as_an_ngc_cert():
    # ITF barcodes can decode partially; on an NGC slab a short digit run is not the cert
    out = reconcile([{"grader": ("NGC", 0.9)}] * 4, [("654351300", None)])
    assert out["cert"]["value"] is None


def test_short_barcode_still_supplies_the_cert_when_nothing_says_ngc():
    out = reconcile([{"grader": ("PCGS", 0.9)}] * 4, [("12345678", None)])
    assert out["cert"]["value"] == "12345678"


def test_digit_fragment_of_an_ngc_cert_does_not_outvote_the_dashed_read():
    frag = parse_lines(L("361052 1023 NGC"))          # dash lost: only a bare fragment
    assert frag.get("cert") is None or frag.get("cert_bare")
    variants = [{"grader": ("NGC", 0.9), "cert": ("3610521", 0.9), "cert_bare": (True, 1.0)}] * 4
    ind = {"name": "x", "values": {"cert": "3610521023", "grader": "NGC"}, "conflicts": set()}
    out = reconcile(variants, [], [ind])
    assert out["cert"]["value"] == "3610521023" and out["cert"]["confidence"] < 0.85


def test_serial_split_by_a_space_is_rejoined():
    assert parse_lines(L("439 1664-002"))["cert"][0] == "4391664002"
    assert parse_lines(L("361052 1-023"))["cert"][0] == "3610521023"
    assert parse_lines(L("1896 361-023")).get("cert", (None,))[0] != "1896361023"


def test_barcode_confirms_a_value_only_the_independent_reader_saw():
    ind = {"name": "x", "values": {"cert": "7654321012", "grade": "MS 64", "grader": "NGC"}, "conflicts": set()}
    out = reconcile([{}] * 4, _codes(NGC20), [ind])
    assert out["cert"]["confidence"] >= 0.97 and out["grader"]["confidence"] >= 0.97
    assert out["grade"]["confidence"] >= 0.85


def test_barcode_does_not_confirm_a_different_independent_value():
    ind = {"name": "x", "values": {"cert": "7654321099", "grade": "MS 65"}, "conflicts": set()}
    out = reconcile([{}] * 4, _codes(NGC20), [ind])
    assert out["cert"]["confidence"] < 0.85 and out["grade"]["confidence"] < 0.85


@pytest.mark.parametrize("line,denom", [("1836 LARGE 5C H10C", "$0.05"), ("1855 H10C", "$0.05"), ("1864 LARGE MOTTO 2C", "$0.02"), ("1865 3C", "$0.03")])
def test_half_dime_and_small_cent_denominations(line, denom):
    assert parse_lines(L(line))["denomination"][0] == denom


@pytest.mark.parametrize("line", ["1936 AAG@----- D 25C", "2021 FIRST 14-COIN RELEASES P 10C"])
def test_noise_or_a_stray_letter_after_the_year_never_claims_no_mint_mark(line):
    r = parse_lines(L(line))
    assert r.get("mintMark", (None,))[0] != ""


def test_label_is_located_from_lines_that_look_like_label_text():
    boxes = [("SOLD AS IS", 0.9, 0, 0, 100, 20), ("1881 S S$1", 0.9, 300, 200, 700, 250),
             ("MS 64", 0.9, 400, 260, 560, 300), ("1536203-042", 0.9, 350, 310, 650, 345)]
    x, y, w, h = locate_label(boxes, (2000, 1500))
    assert x <= 300 and y <= 200 and x + w >= 700 and y + h >= 345 and y > 20
    assert locate_label(boxes[:2], (2000, 1500)) is None   # one matching line is not enough evidence


def test_eighteen_digit_layout_with_another_lead_still_confirms_the_ten_digit_cert():
    code = "82" "1234" "70" "7654321012"
    assert barcode_supports("7654321012", _codes(code)) and ngc_barcode_grade(_codes(code)) == {70}
    assert not barcode_supports("654321", _codes(code))   # the short-cert slot is only known for lead 01


# ---- a cut-off cert is not a competing claim ------------------------------------------------------
def _apple(cert):
    return {"name": "x", "values": {"cert": cert}, "conflicts": set()}


def test_truncated_ocr_cert_yields_to_a_full_one_that_the_barcode_confirms():
    out = reconcile([{"cert": ("765432101", 0.9)}] * 5, _codes(NGC20), [_apple("7654321012")])
    assert out["cert"]["value"] == "7654321012" and out["cert"]["confidence"] >= 0.85


def test_a_differing_digit_still_goes_to_review_even_with_a_confirming_barcode():
    out = reconcile([{"cert": ("7654321013", 0.9)}] * 5, _codes(NGC20), [_apple("7654321012")])
    assert out["cert"]["confidence"] < 0.85


def test_barcode_alone_never_supplies_a_cert_that_no_reader_read_in_full():
    out = reconcile([{"cert": ("765432101", 0.9)}] * 5, _codes(NGC20), [_apple("765432101")])
    assert out["cert"]["value"] != "7654321012" and out["cert"]["confidence"] < 0.85
