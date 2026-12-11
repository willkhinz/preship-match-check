import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { canonicalJson, sha256Hex } from "../src/canonical.ts";
import { enqueue, claim, complete, fail, reclaimStale } from "../src/jobs.ts";
import { recordScanResult } from "../src/results.ts";
import { SealError, loadPacketByToken, sealOrder, verifyPacket } from "../src/seal.ts";
import { type TestDb, createTestDb, seedOrder, seedScan, seedUser } from "./helpers.ts";

let t: TestDb;
let pool: pg.Pool;
beforeAll(async () => { t = await createTestDb(); pool = t.pool; });
afterAll(async () => { await t.drop(); });

const rejects = async (p: Promise<unknown>, re: RegExp) => {
  await expect(p).rejects.toThrow(re);
};

describe("canonical JSON", () => {
  it("is independent of key order and nesting order", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } }))
      .toBe(canonicalJson({ a: { c: [3, { y: 2, z: 1 }], d: 2 }, b: 1 }));
  });
  it("drops undefined and rejects non-finite numbers", () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
    expect(() => canonicalJson({ a: NaN })).toThrow();
  });
  it("hashes deterministically", () => {
    expect(sha256Hex(canonicalJson({ a: 1 }))).toBe(sha256Hex('{"a":1}'));
  });
});

describe("order status moves only forward (trigger)", () => {
  it("allows each forward step", async () => {
    const s = await seedUser(pool, "seller");
    const o = await seedOrder(pool, s, { status: "passed" });
    expect((await pool.query("select status from sell_orders where id = $1", [o])).rows[0].status).toBe("passed");
  });
  it("rejects skipping a step", async () => {
    const o = await seedOrder(pool, await seedUser(pool, "seller"));
    await rejects(pool.query("update sell_orders set status = 'sealed' where id = $1", [o]), /illegal order status transition draft -> sealed/);
  });
  it("rejects going backwards", async () => {
    const o = await seedOrder(pool, await seedUser(pool, "seller"), { status: "sealed" });
    await rejects(pool.query("update sell_orders set status = 'draft' where id = $1", [o]), /illegal order status transition sealed -> draft/);
  });
  it("rejects leaving a terminal state", async () => {
    const o = await seedOrder(pool, await seedUser(pool, "seller"), { status: "passed" });
    await rejects(pool.query("update sell_orders set status = 'failed' where id = $1", [o]), /illegal order status transition/);
  });
});

describe("append-only tables", () => {
  it("rejects UPDATE and DELETE on audit_events", async () => {
    await pool.query("insert into audit_events (action, entity) values ('x', 'y')");
    await rejects(pool.query("update audit_events set action = 'z'"), /append-only/);
    await rejects(pool.query("delete from audit_events"), /append-only/);
  });
  it("rejects UPDATE and DELETE on readings and verdicts", async () => {
    const s = await seedUser(pool, "seller");
    const scan = await seedScan(pool, await seedOrder(pool, s), s);
    await rejects(pool.query("update extractions set model = 'tampered' where scan_id = $1", [scan]), /append-only/);
    await rejects(pool.query("delete from match_results where scan_id = $1", [scan]), /append-only/);
    await rejects(pool.query("update scan_images set sha256 = $2 where scan_id = $1", [scan, "0".repeat(64)]), /append-only/);
  });
  it("rejects a malformed sha256", async () => {
    const s = await seedUser(pool, "seller");
    const scan = (await pool.query("insert into scans (order_id, stage, captured_by) values ($1, 'pre_ship', $2) returning id",
      [await seedOrder(pool, s), s])).rows[0].id;
    await rejects(pool.query("insert into scan_images (scan_id, role, storage_key, sha256) values ($1, 'front', 'k', 'nothex')", [scan]), /check/);
  });
});

describe("sealing", () => {
  async function checkedOrder(verdict: "match" | "mismatch" | "review" = "match") {
    const seller = await seedUser(pool, "seller");
    const order = await seedOrder(pool, seller, { status: "checked" });
    await seedScan(pool, order, seller, verdict);
    return { seller, order };
  }

  it("seals a matching order: hash verifies, status moves, audit written", async () => {
    const { seller, order } = await checkedOrder();
    const p = await sealOrder(pool, { orderId: order, actorId: seller });
    expect(verifyPacket(p)).toBe(true);
    expect(p.manifest.images).toHaveLength(3);
    expect(p.manifest.flaggedForReview).toBe(false);
    expect(p.qrToken.length).toBeGreaterThanOrEqual(32);
    expect(p.qrToken).not.toContain(order);
    expect((await pool.query("select status from sell_orders where id = $1", [order])).rows[0].status).toBe("sealed");
    const a = await pool.query("select action from audit_events where entity_id = $1", [order]);
    expect(a.rows.map((r) => r.action)).toContain("order.sealed");
  });

  it("stored manifest re-hashes to the stored hash after a jsonb round trip", async () => {
    const { seller, order } = await checkedOrder();
    const p = await sealOrder(pool, { orderId: order, actorId: seller });
    const loaded = await loadPacketByToken(pool, p.qrToken);
    expect(loaded?.verified).toBe(true);
    expect(loaded?.manifestSha256).toBe(p.manifestSha256);
  });

  it("detects a tampered manifest", async () => {
    const { seller, order } = await checkedOrder();
    const p = await sealOrder(pool, { orderId: order, actorId: seller });
    const tampered = structuredClone(p);
    tampered.manifest.order.cert = "99999999";
    expect(verifyPacket(tampered)).toBe(false);
  });

  it("the database itself refuses to edit a sealed packet", async () => {
    const { seller, order } = await checkedOrder();
    await sealOrder(pool, { orderId: order, actorId: seller });
    await rejects(pool.query("update evidence_packets set manifest = '{}' where order_id = $1", [order]), /append-only/);
  });

  it("seals a review verdict but flags it for intake", async () => {
    const { seller, order } = await checkedOrder("review");
    const p = await sealOrder(pool, { orderId: order, actorId: seller });
    expect(p.manifest.flaggedForReview).toBe(true);
  });

  it("refuses a mismatch verdict", async () => {
    const { seller, order } = await checkedOrder("mismatch");
    await expect(sealOrder(pool, { orderId: order, actorId: seller })).rejects.toMatchObject({ code: "mismatch" });
  });

  it("refuses another seller, an unchecked order, and a second seal", async () => {
    const { seller, order } = await checkedOrder();
    const other = await seedUser(pool, "seller");
    await expect(sealOrder(pool, { orderId: order, actorId: other })).rejects.toMatchObject({ code: "forbidden" });
    const draft = await seedOrder(pool, seller);
    await expect(sealOrder(pool, { orderId: draft, actorId: seller })).rejects.toMatchObject({ code: "not_checked" });
    await sealOrder(pool, { orderId: order, actorId: seller });
    await expect(sealOrder(pool, { orderId: order, actorId: seller })).rejects.toMatchObject({ code: "already_sealed" });
  });

  it("refuses to seal with a photo missing", async () => {
    const seller = await seedUser(pool, "seller");
    const order = await seedOrder(pool, seller, { status: "checked" });
    const scan = await seedScan(pool, order, seller);
    // images are append-only, so build an incomplete scan from scratch instead
    const scan2 = (await pool.query("insert into scans (order_id, stage, captured_by, status) values ($1, 'pre_ship', $2, 'done') returning id", [order, seller])).rows[0].id;
    await pool.query("insert into scan_images (scan_id, role, storage_key, sha256) values ($1, 'front', 'k', $2)", [scan2, "a".repeat(64)]);
    await pool.query("insert into extractions (scan_id, model, model_version, fields, field_confidence) values ($1, 'm', '1', '{}', '{}')", [scan2]);
    await pool.query("insert into match_results (scan_id, verdict, field_results, rule_version) values ($1, 'match', '[]', 1)", [scan2]);
    expect(scan).toBeTruthy();
    await expect(sealOrder(pool, { orderId: order, actorId: seller })).rejects.toMatchObject({ code: "incomplete_images" });
  });

  it("two concurrent seals produce exactly one packet", async () => {
    const { seller, order } = await checkedOrder();
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => sealOrder(pool, { orderId: order, actorId: seller })));
    const ok = results.filter((r) => r.status === "fulfilled");
    const bad = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(5);
    for (const b of bad) expect(b.reason).toBeInstanceOf(SealError);
    const n = (await pool.query("select count(*)::int as n from evidence_packets where order_id = $1", [order])).rows[0].n;
    expect(n).toBe(1);
  });

  it("the unique index alone stops a second packet even if the code path is bypassed", async () => {
    const { seller, order } = await checkedOrder();
    const p = await sealOrder(pool, { orderId: order, actorId: seller });
    await rejects(pool.query(
      "insert into evidence_packets (order_id, scan_id, manifest, manifest_sha256, qr_token) values ($1, $2, '{}', $3, 'other-token')",
      [order, p.manifest.scan.id, "b".repeat(64)]), /duplicate key/);
  });
});

describe("recordScanResult", () => {
  it("writes reading + verdict + status and moves a draft order to checked", async () => {
    const seller = await seedUser(pool, "seller");
    const order = await seedOrder(pool, seller);
    const scan = (await pool.query("insert into scans (order_id, stage, captured_by) values ($1, 'pre_ship', $2) returning id", [order, seller])).rows[0].id;
    await recordScanResult(pool, {
      scanId: scan,
      extraction: { model: "ocr+apple_vision", modelVersion: "0.1", fields: { cert: "1" }, fieldConfidence: { cert: 0.99 }, latencyMs: 1200 },
      match: { verdict: "match", fieldResults: [], ruleVersion: 1 },
    });
    expect((await pool.query("select status from scans where id = $1", [scan])).rows[0].status).toBe("done");
    expect((await pool.query("select status from sell_orders where id = $1", [order])).rows[0].status).toBe("checked");
  });
  it("a mismatch does not advance the order and a rescan appends rather than overwrites", async () => {
    const seller = await seedUser(pool, "seller");
    const order = await seedOrder(pool, seller);
    const mk = async (verdict: "mismatch" | "match") => {
      const scan = (await pool.query("insert into scans (order_id, stage, captured_by) values ($1, 'pre_ship', $2) returning id", [order, seller])).rows[0].id;
      await recordScanResult(pool, { scanId: scan, extraction: { model: "m", modelVersion: "1", fields: {}, fieldConfidence: {} }, match: { verdict, fieldResults: [], ruleVersion: 1 } });
    };
    await mk("mismatch");
    expect((await pool.query("select status from sell_orders where id = $1", [order])).rows[0].status).toBe("draft");
    await mk("match");
    expect((await pool.query("select status from sell_orders where id = $1", [order])).rows[0].status).toBe("checked");
    expect((await pool.query("select count(*)::int n from scans where order_id = $1", [order])).rows[0].n).toBe(2);
  });
});

describe("row-level security", () => {
  async function asUser<T>(userId: string, role: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("set local role preship_app");
      await c.query("select set_config('app.user_id', $1, true), set_config('app.role', $2, true)", [userId, role]);
      return await fn(c);
    } finally {
      // Always end the transaction: a failed statement leaves it aborted with the app role set,
      // and that connection would otherwise go back to the pool poisoned.
      await c.query("rollback").catch(() => {});
      c.release();
    }
  }

  it("a seller sees only their own orders; intake sees all", async () => {
    const a = await seedUser(pool, "seller"), b = await seedUser(pool, "seller"), staff = await seedUser(pool, "intake");
    const oa = await seedOrder(pool, a), ob = await seedOrder(pool, b);
    const idsA = await asUser(a, "seller", async (c) => (await c.query("select id from sell_orders")).rows.map((r) => r.id));
    expect(idsA).toContain(oa);
    expect(idsA).not.toContain(ob);
    const idsStaff = await asUser(staff, "intake", async (c) => (await c.query("select id from sell_orders")).rows.map((r) => r.id));
    expect(idsStaff).toEqual(expect.arrayContaining([oa, ob]));
  });
  it("a seller cannot create or modify another seller's order", async () => {
    const a = await seedUser(pool, "seller"), b = await seedUser(pool, "seller");
    const ob = await seedOrder(pool, b);
    const upd = await asUser(a, "seller", async (c) => (await c.query("update sell_orders set price_cents = 1 where id = $1", [ob])).rowCount);
    expect(upd).toBe(0);
    const cat = (await pool.query("select id from catalog_items limit 1")).rows[0].id;
    await expect(asUser(a, "seller", (c) => c.query(
      `insert into sell_orders (seller_id, catalog_item_id, expected_grader, expected_grade, expected_cert, price_cents)
       values ($1, $2, 'PCGS', 'MS 70', '12345678', 1)`, [b, cat]))).rejects.toThrow(/row-level security/);
  });
  it("the app role cannot edit append-only tables even before the trigger fires", async () => {
    const s = await seedUser(pool, "seller");
    await seedScan(pool, await seedOrder(pool, s), s);
    await expect(asUser(s, "seller", (c) => c.query("update extractions set model = 'x'"))).rejects.toThrow(/permission denied/);
  });
});

describe("job queue", () => {
  it("hands each job to exactly one of many concurrent workers", async () => {
    const N = 40;
    await Promise.all(Array.from({ length: N }, (_, i) => enqueue(pool, "scan", { i })));
    const seen: number[] = [];
    const worker = async () => {
      for (;;) {
        const j = await claim(pool);
        if (!j) return;
        seen.push((j.payload as { i: number }).i);
        await complete(pool, j.id);
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    expect(seen).toHaveLength(N);
    expect(new Set(seen).size).toBe(N);
  });
  it("retries with backoff, then parks as failed", async () => {
    await pool.query("delete from jobs");
    await enqueue(pool, "scan", { x: 1 });
    for (let attempt = 1; attempt <= 3; attempt++) {
      await pool.query("update jobs set run_after = now() where status = 'queued'");
      const j = await claim(pool);
      expect(j?.attempts).toBe(attempt);
      await fail(pool, j!, "boom");
    }
    const row = (await pool.query("select status, last_error from jobs")).rows[0];
    expect(row).toMatchObject({ status: "failed", last_error: "boom" });
    expect(await claim(pool)).toBeNull();
  });
  it("reclaims a job stuck in running", async () => {
    await pool.query("delete from jobs");
    await enqueue(pool, "scan", {});
    const j = await claim(pool);
    expect(j).not.toBeNull();
    await pool.query("update jobs set locked_at = now() - interval '1 hour'");
    expect(await reclaimStale(pool, 300)).toBe(1);
    expect(await claim(pool)).not.toBeNull();
  });
});
