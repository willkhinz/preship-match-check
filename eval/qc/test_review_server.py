import json
import threading
import urllib.error
import urllib.request

from review_server import serve

T = {"grader": "NGC", "cert": "1", "grade": "MS 64", "year": 1881, "mintMark": "S", "denomination": "$1"}


def _start(tmp_path):
    (tmp_path / "a.jpg").write_bytes(b"\xff\xd8\xff fake")
    (tmp_path.parent / "secret.txt").write_text("secret")
    q = [{"id": "1", "file": "a.jpg", "truth": T, "reading": {}}, {"id": "2", "file": "a.jpg", "truth": T, "reading": {}}]
    srv = serve(q, tmp_path, tmp_path / "d.jsonl", port=0)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}", tmp_path / "d.jsonl"


def _post(base, body):
    req = urllib.request.Request(base + "/api/decision", json.dumps(body).encode(), {"content-type": "application/json"})
    try:
        return urllib.request.urlopen(req).status
    except urllib.error.HTTPError as e:
        return e.code


def test_flow_and_resume(tmp_path):
    srv, base, out = _start(tmp_path)
    nxt = json.load(urllib.request.urlopen(base + "/api/next"))
    assert nxt["item"]["id"] == "1" and nxt["left"] == 2
    assert _post(base, {"id": "1", "decision": "correct", "edits": {}}) == 200
    assert _post(base, {"id": "1", "decision": "unreadable"}) == 409            # no double decisions
    assert _post(base, {"id": "2", "decision": "fixed", "edits": {**T, "year": "1882"}}) == 200
    rows = [json.loads(l) for l in out.read_text().splitlines()]
    assert [r["decision"] for r in rows] == ["correct", "fixed"] and rows[1]["edits"]["year"] == "1882" and rows[0]["edits"] is None
    assert json.load(urllib.request.urlopen(base + "/api/next"))["item"] is None
    srv.shutdown()


def test_rejects_bad_input_and_path_traversal(tmp_path):
    srv, base, _ = _start(tmp_path)
    assert _post(base, {"id": "1", "decision": "bogus"}) == 400
    assert _post(base, {"id": "nope", "decision": "correct"}) == 400
    for evil in ("../secret.txt", "..%2Fsecret.txt", "/etc/passwd"):
        try:
            urllib.request.urlopen(base + "/img?f=" + evil)
            raise AssertionError("traversal succeeded")
        except urllib.error.HTTPError as e:
            assert e.code == 404
    assert urllib.request.urlopen(base + "/img?f=a.jpg").status == 200
    srv.shutdown()


def test_skip_moves_to_back_without_deciding(tmp_path):
    srv, base, out = _start(tmp_path)
    assert _post(base, {"id": "1", "decision": "skip"}) == 200
    assert json.load(urllib.request.urlopen(base + "/api/next"))["item"]["id"] == "2"
    assert not out.exists()
    srv.shutdown()
