import { randomBytes } from "node:crypto";
import pg from "pg";
import { migrate } from "../src/migrate.ts";

const BASE = process.env.DATABASE_URL ?? "postgres://preship@localhost:54329/preship";
const withDb = (name: string) => BASE.replace(/\/[^/]+$/, `/${name}`);

export interface TestDb { pool: pg.Pool; name: string; drop(): Promise<void> }

/** A fresh, fully migrated database that exists only for one test file. */
export async function createTestDb(): Promise<TestDb> {
  const name = `preship_test_${randomBytes(4).toString("hex")}`;
  const admin = new pg.Client({ connectionString: withDb("postgres") });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();
  const pool = new pg.Pool({ connectionString: withDb(name), max: 12 });
  const c = await pool.connect();
  await migrate(c);
  c.release();
  return {
    pool, name,
    async drop() {
      await pool.end();
      const a = new pg.Client({ connectionString: withDb("postgres") });
      await a.connect();
      await a.query(`drop database if exists ${name} with (force)`);
      await a.end();
    },
  };
}

export async function seedUser(pool: pg.Pool, role: "seller" | "intake" | "admin", email?: string): Promise<string> {
  return (await pool.query("insert into users (email, role) values ($1, $2) returning id",
    [email ?? `${role}-${randomBytes(3).toString("hex")}@example.test`, role])).rows[0].id;
}

export async function seedOrder(pool: pg.Pool, sellerId: string, over: { status?: string } = {}): Promise<string> {
  const cat = (await pool.query(
    `insert into catalog_items (name, metal, year, mint_mark, denomination)
     values ('Silver Eagle', 'silver', 2022, 'W', '$1') returning id`)).rows[0].id;
  const id = (await pool.query(
    `insert into sell_orders (seller_id, catalog_item_id, expected_grader, expected_grade, expected_cert, price_cents)
     values ($1, $2, 'PCGS', 'MS 70', '12345678', 9900) returning id`, [sellerId, cat])).rows[0].id;
  if (over.status && over.status !== "draft") {
    const path = ["checked", "sealed", "shipped", "received", "passed"];
    for (const s of path) {
      await pool.query("update sell_orders set status = $2 where id = $1", [id, s]);
      if (s === over.status) break;
    }
  }
  return id;
}

/** A completed pre-ship scan with three photos, a reading and a verdict. */
export async function seedScan(
  pool: pg.Pool, orderId: string, actor: string, verdict: "match" | "mismatch" | "review" = "match",
): Promise<string> {
  const scan = (await pool.query(
    "insert into scans (order_id, stage, captured_by, status) values ($1, 'pre_ship', $2, 'done') returning id",
    [orderId, actor])).rows[0].id;
  for (const role of ["front", "back", "label"]) {
    await pool.query(
      "insert into scan_images (scan_id, role, storage_key, sha256, width, height) values ($1, $2, $3, $4, 2000, 1500)",
      [scan, role, `sha256/${role}`, randomBytes(32).toString("hex")]);
  }
  await pool.query(
    "insert into extractions (scan_id, model, model_version, fields, field_confidence) values ($1, 'ocr+apple_vision', '0.1', $2, $3)",
    [scan, JSON.stringify({ grader: "PCGS", cert: "12345678" }), JSON.stringify({ grader: 0.97, cert: 0.99 })]);
  await pool.query(
    "insert into match_results (scan_id, verdict, field_results, rule_version) values ($1, $2, '[]', 1)", [scan, verdict]);
  return scan;
}
