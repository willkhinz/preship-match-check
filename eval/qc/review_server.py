"""Local review tool for label QC. Standard library only; binds to 127.0.0.1.

    python review_server.py --queue queue.json --images /path/to/image/root --out decisions.jsonl

queue.json: [{"id", "file", "truth": {six fields}, "reading": {field: {value, confidence}}, "reason", "audit_stratum"?}]
A queue item with "blind": true is labeled from scratch: no reader column, empty fields, Enter saves and
moves on. "crop": [x, y, w, h] shows that region of the photo enlarged above it.
Decisions are appended to the JSONL (one line per decision, never rewritten), so a crash loses nothing and
re-running skips what is already decided. Keys: a = label correct, s = save my edits, u = unreadable,
n = not a PCGS/NGC slab, k = skip.
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

FIELDS = ["grader", "cert", "grade", "year", "mintMark", "denomination"]
LOCK = threading.Lock()

PAGE = """<!doctype html><meta charset=utf-8><title>Label review</title>
<meta name=viewport content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:light dark;--b:#d6d3d1}body{font:15px system-ui;margin:0;padding:16px;max-width:1200px;margin:auto}
#wrap{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:20px}@media(max-width:800px){#wrap{grid-template-columns:1fr}}
img{max-width:100%;max-height:82vh;border:1px solid var(--b);border-radius:8px;display:block;margin:auto;cursor:zoom-in}
table{width:100%;border-collapse:collapse}td,th{padding:6px;border-top:1px solid var(--b);text-align:left}
input{width:100%;padding:6px;font:inherit;font-family:ui-monospace,monospace;box-sizing:border-box}
.diff{background:#fde68a;color:#451a03}button{padding:9px 12px;margin:4px 4px 0 0;font:inherit;border-radius:8px;border:1px solid var(--b);cursor:pointer}
#bar{color:#78716c;margin-bottom:8px}.why{background:#e7e5e4;color:#292524;padding:6px 10px;border-radius:8px;margin-bottom:8px}
</style>
<div id=bar></div><div id=wrap><div><canvas id=cv style="max-width:100%;display:none;border-radius:8px;margin-bottom:8px"></canvas><img id=im></div><div>
<div class=why id=why></div>
<table><thead><tr><th>field<th>page label (editable)<th id=rh>reader</thead><tbody id=rows></tbody></table>
<p><button id=okb onclick="send('correct')"><b>a</b> label correct</button>
<button onclick="send('fixed')"><b>s</b> save my edits</button>
<button onclick="send('unreadable')"><b>u</b> unreadable</button>
<button onclick="send('not_slab')"><b>n</b> not a PCGS/NGC slab</button>
<button onclick="send('skip')"><b>k</b> skip</button></p>
<p id=rules style="color:#78716c">Rules: type what the label prints. Grade is letters and number (MS64, VG10); words like DETAILS have no number, so press <b>unreadable</b>. Mint mark is the letter after the year, including 'CC' or 'O' privy marks; empty if none. A year range like 1776-1976: type the later year. Two or more coins in one photo, or SAMPLE labels: <b>not a PCGS/NGC slab</b>. Blurred cert: <b>unreadable</b>.</p>
<p style="color:#78716c">Zoom: click the photo. Read the label itself, not the page text; the label is the ground truth.</p>
</div></div>
<script>
const F=["grader","cert","grade","year","mintMark","denomination"];let cur=null;
async function load(){const r=await (await fetch('/api/next')).json();cur=r.item;
 document.getElementById('bar').textContent=r.done+' decided, '+r.left+' left';
 if(!cur){document.getElementById('wrap').innerHTML='<h2>Queue finished.</h2>';return}
 const im=document.getElementById('im'),cv=document.getElementById('cv');cv.style.display='none';
 im.onload=()=>{const c=cur&&cur.crop;if(!c)return;const k=Math.max(1,900/c[2]);cv.width=c[2]*k;cv.height=c[3]*k;
  cv.getContext('2d').drawImage(im,c[0],c[1],c[2],c[3],0,0,cv.width,cv.height);cv.style.display='block'};
 im.src='/img?f='+encodeURIComponent(cur.file);
 document.getElementById('rh').style.display=document.getElementById('okb').style.display=cur.blind?'none':'';
 document.getElementById('rules').style.display=cur.blind?'':'none';cv.style.maxHeight=cur.blind?'34vh':'';im.style.maxHeight=cur.blind?'22vh':'';
 document.getElementById('why').textContent=(cur.audit_stratum?'audit sample ('+cur.audit_stratum+')':'')+' '+(cur.reason||'');
 document.getElementById('why').style.display=document.getElementById('why').textContent.trim()?'':'none';
 document.getElementById('rows').innerHTML=F.map(f=>{const rd=(cur.reading||{})[f]||{};const rv=rd.value==null?'(not read)':rd.value;
  const diff=rd.value!=null&&String(rd.value)!==String(cur.truth[f]);
  if(cur.blind)return `<tr><td>${f}<td><input id=f_${f} autocomplete=off value="${cur.truth[f]??''}">`;
  return `<tr><td>${f}<td><input id=f_${f} value="${cur.truth[f]??''}"><td class="${diff?'diff':''}">${rv} <small>${rd.confidence==null?'':rd.confidence.toFixed(2)}</small>`}).join('');if(cur.blind)document.getElementById('f_cert').focus()}
async function send(d){if(!cur)return;if(cur.blind&&d==='correct')return;const edits={};F.forEach(f=>edits[f]=document.getElementById('f_'+f).value);
 await fetch('/api/decision',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:cur.id,decision:d,edits})});load()}
addEventListener('keydown',e=>{if(e.target.tagName==='INPUT'){if(e.key==='Enter'&&cur&&cur.blind)send('fixed');return}const m={a:'correct',s:'fixed',u:'unreadable',n:'not_slab',k:'skip'}[e.key];if(m)send(m)});
document.getElementById('im').onclick=e=>{e.target.style.maxHeight=e.target.style.maxHeight?'':'none'};
load()
</script>"""


def make_handler(queue: list[dict], root: Path, out: Path):
    decided: set[str] = set()
    if out.exists():
        decided = {json.loads(l)["id"] for l in out.read_text().splitlines() if l.strip()}

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):  # quiet
            pass

        def _send(self, code, body, ctype="application/json"):
            b = body if isinstance(body, bytes) else body.encode()
            self.send_response(code)
            self.send_header("content-type", ctype)
            self.send_header("content-length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

        def do_GET(self):
            u = urlparse(self.path)
            if u.path == "/":
                return self._send(200, PAGE, "text/html; charset=utf-8")
            if u.path == "/api/next":
                with LOCK:
                    left = [q for q in queue if q["id"] not in decided]
                    return self._send(200, json.dumps({"item": left[0] if left else None, "left": len(left), "done": len(decided)}))
            if u.path == "/img":
                rel = parse_qs(u.query).get("f", [""])[0]
                p = (root / rel).resolve()
                if root.resolve() not in p.parents or not p.is_file():    # no path traversal
                    return self._send(404, '{"error":"not found"}')
                return self._send(200, p.read_bytes(), mimetypes.guess_type(p.name)[0] or "application/octet-stream")
            self._send(404, '{"error":"not found"}')

        def do_POST(self):
            if urlparse(self.path).path != "/api/decision":
                return self._send(404, '{"error":"not found"}')
            d = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))) or b"{}")
            if d.get("decision") not in ("correct", "fixed", "unreadable", "not_slab", "skip") or not any(q["id"] == d.get("id") for q in queue):
                return self._send(400, '{"error":"bad decision"}')
            if d["decision"] == "skip":
                with LOCK:
                    queue.append(queue.pop(next(i for i, q in enumerate(queue) if q["id"] == d["id"])))   # to the back
                return self._send(200, '{"ok":true}')
            with LOCK:
                if d["id"] in decided:
                    return self._send(409, '{"error":"already decided"}')
                with out.open("a") as f:
                    f.write(json.dumps({"id": d["id"], "decision": d["decision"], "edits": d.get("edits") if d["decision"] == "fixed" else None}) + "\n")
                decided.add(d["id"])
            self._send(200, '{"ok":true}')

    return H


def serve(queue, root, out, port=8765):
    srv = ThreadingHTTPServer(("127.0.0.1", port), make_handler(queue, Path(root), Path(out)))
    return srv


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--queue", required=True)
    ap.add_argument("--images", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--port", type=int, default=8765)
    a = ap.parse_args()
    s = serve(json.loads(Path(a.queue).read_text()), a.images, a.out, a.port)
    print(f"review tool on http://127.0.0.1:{a.port}  (Ctrl-C to stop)")
    s.serve_forever()
