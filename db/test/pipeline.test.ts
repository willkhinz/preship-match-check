import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type pg from "pg";
import { sha256Hex } from "../src/canonical.ts";
import { enqueue } from "../src/jobs.ts";
import { sealOrder, verifyPacket } from "../src/seal.ts";
import { type TestDb, createTestDb, seedUser } from "./helpers.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PHOTO = join(ROOT, "data/commons/images/1881_S_with_rim_tone_graded_MS_64_by_NGC.jpg");
const PY = join(ROOT, "worker/.venv/bin/python");

let t: TestDb;
let pool: pg.Pool;
let storage: string;
let dbUrl: string;

beforeAll(async () => {
  t = await createTestDb();
  pool = t.pool;
  dbUrl = (process.env.DATABASE_URL ?? "postgres://preship@localhost:54329/preship").replace(/\/[^/]+$/, `/${t.name}`);
  storage = mkdtempSync(join(tmpdir(), "preship-storage-"));
});
afterAll(async () => { await t.drop(); rmSync(storage, { recursive: true, force: true }); });

/** An order for the 1881-S NGC MS 64 Morgan, optionally with a wrong catalog year. */
async function orderWithPhotos(sellerId: string, catalogYear: number, cert: string | null = '1536203042') {
  const cat = (await pool.query(
    "insert into catalog_items (name, metal, year, mint_mark, denomination) values ('Morgan Dollar', 'silver', $1, 'S', '$1') returning id",
    [catalogYear])).rows[0].id;
  const order = (await pool.query(
    `insert into sell_orders (seller_id, catalog_item_id, expected_grader, expected_grade, expected_cert, price_cents)
     values ($1, $2, 'NGC', 'MS 64', $3, 10500) returning id`, [sellerId, cat, cert])).rows[0].id;
  return { order, scan: await scanWithPhotos(order, "pre_ship", sellerId) };
}

async function scanWithPhotos(order: string, stage: "pre_ship" | "intake", userId: string): Promise<string> {
  const scan = (await pool.query(
    "insert into scans (order_id, stage, captured_by) values ($1, $2, $3) returning id", [order, stage, userId])).rows[0].id;

  const bytes = readFileSync(PHOTO);
  const sha = sha256Hex(bytes);                      // hashed server-side, never trusted from the client
  mkdirSync(join(storage, "sha256"), { recursive: true });
  copyFileSync(PHOTO, join(storage, "sha256", sha));
  for (const role of ["front", "back", "label"]) {
    await pool.query(
      "insert into scan_images (scan_id, role, storage_key, sha256, width, height) values ($1, $2, $3, $4, 1842, 2653)",
      [scan, role, `sha256/${sha}`, sha]);
  }
  await enqueue(pool, "read", { scanId: scan });
  return scan;
}

function runWorkers() {
  const env = { ...process.env, DATABASE_URL: dbUrl, STORAGE_DIR: storage };
  const py = spawnSync(PY, ["-m", "preship.worker", "--once"], { cwd: join(ROOT, "worker"), env, encoding: "utf8" });
  expect(py.status, py.stdout + py.stderr).toBe(0);
  const node = spawnSync("node", ["src/match-worker.ts", "--once"], { cwd: join(ROOT, "db"), env, encoding: "utf8" });
  expect(node.status, node.stdout + node.stderr).toBe(0);
}

describe("end to end on a real NGC photo", () => {
  it("reads, matches, checks the order and seals", async () => {
    const seller = await seedUser(pool, "seller");
    const { order, scan } = await orderWithPhotos(seller, 1881);
    runWorkers();

    const ex = (await pool.query("select model, fields, field_confidence from extractions where scan_id = $1", [scan])).rows[0];
    expect(ex.fields).toMatchObject({ grader: "NGC", cert: "1536203042", grade: "MS 64", year: "1881", mintMark: "S", denomination: "$1" });
    expect(ex.model).toContain("barcode");

    const mr = (await pool.query("select verdict from match_results where scan_id = $1", [scan])).rows[0];
    expect(mr.verdict).toBe("match");
    expect((await pool.query("select status from sell_orders where id = $1", [order])).rows[0].status).toBe("checked");
    expect((await pool.query("select status from jobs where kind = 'read'")).rows.every((r) => r.status === "done")).toBe(true);

    const packet = await sealOrder(pool, { orderId: order, actorId: seller });
    expect(verifyPacket(packet)).toBe(true);
    expect(packet.manifest.verdict.verdict).toBe("match");
    expect(packet.manifest.images).toHaveLength(3);
  }, 180_000);

  it("a wrong catalog year is a mismatch, leaves the order draft, and cannot seal", async () => {
    const seller = await seedUser(pool, "seller");
    const { order, scan } = await orderWithPhotos(seller, 1882);   // the slab says 1881
    runWorkers();

    const mr = (await pool.query("select verdict, field_results from match_results where scan_id = $1", [scan])).rows[0];
    expect(mr.verdict).toBe("mismatch");
    const year = (mr.field_results as { field: string; status: string; reason: string }[]).find((f) => f.field === "year")!;
    expect(year.status).toBe("mismatch");
    expect(year.reason).toContain("1881");
    expect((await pool.query("select status from sell_orders where id = $1", [order])).rows[0].status).toBe("draft");
    await expect(sealOrder(pool, { orderId: order, actorId: seller })).rejects.toMatchObject({ code: "not_checked" });
  }, 180_000);

  it("an order with no cert records the one sealed, and intake is checked against it", async () => {
    const seller = await seedUser(pool, "seller");
    const { order } = await orderWithPhotos(seller, 1881, null);
    runWorkers();
    const packet = await sealOrder(pool, { orderId: order, actorId: seller });
    expect(packet.manifest.order.cert).toBeNull();

    const intake = await scanWithPhotos(order, "intake", await seedUser(pool, "intake"));
    runWorkers();
    const mr = (await pool.query("select verdict, field_results from match_results where scan_id = $1", [intake])).rows[0];
    expect(mr.verdict).toBe("match");
    expect((mr.field_results as { field: string }[]).find((f) => f.field === "cert"))
      .toMatchObject({ expected: "1536203042", read: "1536203042" });
  }, 180_000);
});
