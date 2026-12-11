// End-to-end smoke test against the RUNNING stack (scripts/dev.sh). Drives the HTTP API like a browser would.
//   node scripts/smoke.mjs [baseUrl]
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.argv[2] ?? "http://localhost:3000";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PHOTO = readFileSync(join(ROOT, "data/commons/images/1881_S_with_rim_tone_graded_MS_64_by_NGC.jpg"));

let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failures++; };

class Client {
  cookie = "";
  async req(path, init = {}) {
    const r = await fetch(BASE + path, { ...init, headers: { ...(init.headers ?? {}), cookie: this.cookie }, redirect: "manual" });
    const sc = r.headers.get("set-cookie");
    if (sc) this.cookie = sc.split(";")[0];
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch { body = text; }
    return { status: r.status, body };
  }
  post(path, data) { return this.req(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data ?? {}) }); }
}

const users = (await (await fetch(BASE + "/api/demo-users")).json()).users;
async function login(email) {
  const c = new Client();
  const u = users.find((x) => x.email === email);
  const r = await c.post("/api/login", { userId: u.id });
  if (r.status !== 200) throw new Error(`login ${email}: ${r.status}`);
  return c;
}

async function scanPhotos(c, orderId, stage, photo = PHOTO) {
  const s = await c.post("/api/scans", { orderId, stage });
  if (s.status !== 201) return { start: s };
  for (const role of ["front", "back", "label"]) {
    const put = await fetch(BASE + s.body.uploadUrls[role], { method: "PUT", body: photo });
    if (!put.ok) throw new Error(`upload ${role}: ${put.status}`);
  }
  const done = await c.post(`/api/scans/${s.body.scanId}/complete`);
  if (done.status !== 200) return { start: s, done };
  for (let i = 0; i < 90; i++) {
    const g = await c.req(`/api/scans/${s.body.scanId}`);
    if (g.body.verdict || g.body.error) return { start: s, scan: g.body, scanId: s.body.scanId };
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("timed out waiting for the verdict");
}

const ava = await login("ava.seller@example.test");
const ben = await login("ben.seller@example.test");
const iris = await login("iris.intake@example.test");

// ---- access control
const avaOrders = (await ava.req("/api/orders")).body.orders;
const benOrders = (await ben.req("/api/orders")).body.orders;
const morgan = avaOrders.find((o) => o.name.startsWith("1881-S"));
const morgan02 = avaOrders.find((o) => o.name.startsWith("1902-O"));
ok(avaOrders.length === 2 && benOrders.length === 2, "each seller sees only their own 2 orders (row-level security)");
ok(!benOrders.some((o) => o.id === morgan.id), "Ben cannot see Ava's order");
ok((await ben.post("/api/scans", { orderId: morgan.id, stage: "pre_ship" })).status === 404, "Ben cannot start a scan on Ava's order");
ok((await ava.req("/api/intake/queue")).status === 403, "a seller cannot open the intake queue");
ok((await new Client().req("/api/orders")).status === 401, "no session -> 401");
ok((await ava.post(`/api/orders/${morgan.id}/seal`)).status === 409, "cannot seal before a check");

// ---- bad uploads
const probe = await ava.post("/api/scans", { orderId: morgan.id, stage: "pre_ship" });
const url = BASE + probe.body.uploadUrls.front;
ok((await fetch(url, { method: "PUT", body: "not an image at all" })).status === 415, "non-image bytes rejected (415)");
ok((await fetch(BASE + "/api/upload/forged.token", { method: "PUT", body: PHOTO })).status === 403, "forged upload token rejected (403)");

// ---- happy path: correct coin
console.log("\nreading the real NGC 1881-S Morgan photo through the whole pipeline...");
const t0 = Date.now();
const a = await scanPhotos(ava, morgan.id, "pre_ship");
ok(a.scan?.verdict?.verdict === "match", `pre-ship verdict is match (${((Date.now() - t0) / 1000).toFixed(1)}s upload->verdict)`);
const f = a.scan?.reading?.fields ?? {};
ok(f.cert === "1536203042" && f.grade === "MS 64" && f.year === "1881" && f.mintMark === "S", "reading is correct: cert, grade, year, mint mark");
ok((await ava.post(`/api/orders/${morgan.id}/seal`)).status === 201, "seal succeeds on a match");
ok((await ava.post(`/api/orders/${morgan.id}/seal`)).status === 409, "a second seal is rejected");
const pk = (await ava.req(`/api/orders/${morgan.id}/packet`)).body.packet;
ok(pk?.qr_token?.length >= 32 && !pk.qr_token.includes(morgan.id), "QR token is random, not derived from the order id");
ok((await ava.post(`/api/orders/${morgan.id}/ship`)).status === 200, "seller marks it shipped");

// ---- intake
ok((await ava.req(`/api/evidence/${pk.qr_token}`)).status === 403, "a seller cannot load evidence by QR");
const ev = await iris.req(`/api/evidence/${pk.qr_token}`);
ok(ev.status === 200 && ev.body.packet.verified === true, "intake loads the packet and its hash verifies");
const sellerPhoto = await fetch(BASE + `/api/photos/${ev.body.packet.manifest.scan.id}/label`, { headers: { cookie: iris.cookie } });
ok(sellerPhoto.status === 200 && sellerPhoto.headers.get("content-type") === "image/jpeg", "intake can view the seller's stored photo");
ok((await ben.req(`/api/photos/${ev.body.packet.manifest.scan.id}/label`)).status === 404, "another seller cannot view that photo");
ok((await iris.post(`/api/scans`, { orderId: morgan.id, stage: "intake" })).status === 409, "cannot start an intake scan before receiving");
ok((await iris.post(`/api/evidence/${pk.qr_token}/receive`)).status === 200, "intake marks it received");
const b = await scanPhotos(iris, morgan.id, "intake");
ok(b.scan?.verdict?.verdict === "match", "arrival scan verdict is match");
ok((await iris.post(`/api/scans/${b.scanId}/decision`, { decision: "pass", reason: "" })).status === 400, "a decision without a reason is rejected");
ok((await iris.post(`/api/scans/${b.scanId}/decision`, { decision: "pass", reason: "Slab and label match the order." })).status === 200, "decision recorded with a reason");
ok((await iris.post(`/api/scans/${b.scanId}/decision`, { decision: "fail", reason: "changed my mind" })).status === 409, "a decision cannot be recorded twice");
const q = (await iris.req("/api/intake/queue")).body.queue;
ok(!q.some((o) => o.id === morgan.id), "a passed order leaves the intake queue");

// ---- wrong coin: the 1902-O order, photographed with the 1881-S slab
console.log("\nwrong coin: 1902-O order, 1881-S slab photographed...");
const w = await scanPhotos(ava, morgan02.id, "pre_ship");
const vw = w.scan?.verdict;
ok(vw?.verdict === "mismatch", "wrong coin is flagged as a mismatch");
const bad = (vw?.fields ?? []).filter((x) => x.status === "mismatch").map((x) => x.field).sort();
ok(["cert", "grade", "mintMark", "year"].every((x) => bad.includes(x)), `mismatching fields reported: ${bad.join(", ")}`);
ok((await ava.post(`/api/orders/${morgan02.id}/seal`)).status === 409, "a mismatched order cannot be sealed");

console.log(failures ? `\n${failures} FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);
