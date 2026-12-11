// Demo data: accounts, catalog and a few orders. Fake people, public-domain-style catalog. No real data.
// Run: node scripts/seed.ts   (idempotent)
import pg from "pg";

const db = new pg.Client({ connectionString: process.env.DATABASE_URL ?? "postgres://preship@localhost:54329/preship" });
await db.connect();

const users = [
  ["ava.seller@example.test", "seller"], ["ben.seller@example.test", "seller"],
  ["iris.intake@example.test", "intake"], ["root.admin@example.test", "admin"],
] as const;
const uid: Record<string, string> = {};
for (const [email, role] of users) {
  const r = await db.query(
    "insert into users (email, role) values ($1, $2) on conflict (email) do update set role = excluded.role returning id", [email, role]);
  uid[email] = r.rows[0].id;
}

const catalog = [
  ["1881-S Morgan Dollar", "silver", 1881, "S", "$1", "Morgan"],
  ["1902-O Morgan Dollar", "silver", 1902, "O", "$1", "Morgan"],
  ["1922 Peace Dollar", "silver", 1922, "", "$1", "Peace"],
  ["2022-W Proof American Silver Eagle", "silver", 2022, "W", "$1", "Proof"],
  ["1986-S Proof American Silver Eagle", "silver", 1986, "S", "$1", "Proof"],
  ["1873-CC Seated Liberty Dime", "silver", 1873, "CC", "$0.1", "Without Arrows"],
] as const;
const cid: Record<string, string> = {};
for (const [name, metal, year, mint, denom, variety] of catalog) {
  const ex = await db.query("select id from catalog_items where name = $1", [name]);
  cid[name] = ex.rows[0]?.id ?? (await db.query(
    "insert into catalog_items (name, metal, year, mint_mark, denomination, variety) values ($1, $2, $3, $4, $5, $6) returning id",
    [name, metal, year, mint, denom, variety])).rows[0].id;
}

const have = (await db.query("select count(*)::int n from sell_orders")).rows[0].n;
if (have === 0) {
  const orders: [string, string, string, string, string, number][] = [
    ["ava.seller@example.test", "1881-S Morgan Dollar", "NGC", "MS 64", "1536203042", 10500],
    ["ava.seller@example.test", "1902-O Morgan Dollar", "NGC", "MS 63", "379861", 8900],
    ["ben.seller@example.test", "1922 Peace Dollar", "NGC", "MS 63", "1961816121", 9400],
    ["ben.seller@example.test", "2022-W Proof American Silver Eagle", "PCGS", "PF 70", "48213376", 12900],
  ];
  for (const [seller, item, grader, grade, cert, price] of orders) {
    await db.query(
      `insert into sell_orders (seller_id, catalog_item_id, expected_grader, expected_grade, expected_cert, price_cents)
       values ($1, $2, $3, $4, $5, $6)`, [uid[seller], cid[item], grader, grade, cert, price]);
  }
}
console.log("seeded:", users.length, "users,", catalog.length, "catalog items,", have === 0 ? "4 orders" : "orders kept");
await db.end();
