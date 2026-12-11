from import_coco import canon_denom, canon_grade, to_truth, union_box


def test_grade_and_denomination_shorthand():
    assert canon_grade("ms64") == "MS 64" and canon_grade("PR 69+") == "PF 69" and canon_grade("AU-58") == "AU 58"
    assert canon_grade("MS 99") is None and canon_grade("64") is None
    assert canon_denom("S$1") == "$1" and canon_denom("G$20") == "$20" and canon_denom("50c") == "$0.5"
    assert canon_denom("$2.50") == "$2.5" and canon_denom("$7") is None and canon_denom("") is None


def test_to_truth_accepts_typed_label_and_rejects_gaps():
    ok, bad = to_truth({"grader": "NGC", "cert": "6543514-013", "grade": "PF67", "year": "1959", "mintMark": "", "denomination": "50C"})
    assert bad == [] and ok == {"grader": "NGC", "cert": "6543514013", "grade": "PF 67", "year": 1959, "mintMark": "", "denomination": "$0.5"}
    none, bad = to_truth({"grader": "NGC", "cert": "", "grade": "MS 64", "year": "81", "mintMark": "X", "denomination": "$1"})
    assert none is None and bad == ["cert", "year", "mintMark"]


def test_union_box_is_padded_and_clipped():
    assert union_box([], 100, 100) is None
    assert union_box([[10, 20, 30, 10]], 100, 100) == [6, 16, 38, 18]
    assert union_box([[0, 0, 100, 100]], 100, 100) == [0, 0, 100, 100]


def test_circulated_grades_and_parenthesised_mint():
    assert canon_grade("VG 10") == "VG 10" and canon_grade("F12") == "F 12" and canon_grade("G 4") == "G 4"
    ok, bad = to_truth({"grader": "NGC", "cert": "123456-001", "grade": "MS 69", "year": "2015", "mintMark": "(S)", "denomination": "S$1"})
    assert bad == [] and ok["mintMark"] == "S"


def test_apply_model_marks_labels_unverified_and_skips_unreadable(tmp_path):
    import json
    from import_coco import apply_model
    rows = [{"file": f"f{i}.jpg", "truth": None} for i in range(3)]
    (tmp_path / "labels.json").write_text(json.dumps(rows))
    (tmp_path / "gemini_map.json").write_text(json.dumps({"N001": "f0.jpg", "N002": "f1.jpg", "N003": "f2.jpg"}))
    base = {"grader": "NGC", "cert": "123456-001", "grade": "MS 64", "year": "1881", "mintMark": "S", "denomination": "S$1"}
    out = tmp_path / "out.jsonl"
    out.write_text("\n".join(json.dumps(d) for d in [{"id": "N001", **base}, {"id": "N002", **base, "mintMark": None}, {"id": "N001", **base, "year": "1900"}]))
    apply_model(tmp_path, [out])
    got = json.loads((tmp_path / "labels_model.json").read_text())
    assert got[0]["truth"]["year"] == 1881 and got[0]["label_status"] == "model_unverified"  # first line wins
    assert got[1]["truth"] is None and got[2]["truth"] is None


def test_quoted_privy_mark_and_odd_denominations():
    ok, bad = to_truth({"grader": "NGC", "cert": "123456-001", "grade": "MS 70", "year": "2021", "mintMark": "'CC'", "denomination": "$1"})
    assert bad == [] and ok["mintMark"] == "CC"
    assert canon_denom("2C") == "$0.02" and canon_denom("3C") == "$0.03" and canon_denom("H10C") == "$0.05"


def test_agreement_compares_a_persons_labels_with_the_existing_ones(tmp_path, capsys):
    import json
    from import_coco import agreement
    t = {"grader": "NGC", "cert": "123456001", "grade": "MS 64", "year": 1881, "mintMark": "S", "denomination": "$1"}
    (tmp_path / "labels_final.json").write_text(json.dumps([{"file": "a", "truth": t}, {"file": "b", "truth": t}, {"file": "c", "truth": None}]))
    typed = {"grader": "NGC", "cert": "123456-001", "grade": "ms64", "year": "1881", "mintMark": "S", "denomination": "S$1"}
    (tmp_path / "decisions.jsonl").write_text("\n".join(json.dumps(d) for d in [
        {"id": "a", "decision": "fixed", "edits": typed},
        {"id": "b", "decision": "fixed", "edits": {**typed, "year": "1880"}},
        {"id": "c", "decision": "unreadable", "edits": None},
    ]))
    out = agreement(tmp_path)
    assert out["compared"] == 2 and out["identical"] == 1 and out["both_left_unlabeled"] == 1
    assert out["differences"] == [("b", "year", 1881, 1880)]
