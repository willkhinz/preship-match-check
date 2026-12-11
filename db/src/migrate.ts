import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

/** Apply any migration file not yet recorded, in filename order, each in its own transaction. */
export async function migrate(client: pg.Client | pg.PoolClient): Promise<string[]> {
  await client.query(
    "create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())",
  );
  const done = new Set((await client.query("select name from _migrations")).rows.map((r) => r.name as string));
  const applied: string[] = [];
  for (const f of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(f)) continue;
    await client.query("begin");
    try {
      await client.query(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
      await client.query("insert into _migrations (name) values ($1)", [f]);
      await client.query("commit");
      applied.push(f);
    } catch (e) {
      await client.query("rollback");
      throw new Error(`migration ${f} failed: ${(e as Error).message}`);
    }
  }
  return applied;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL ?? "postgres://preship@localhost:54329/preship" });
  await client.connect();
  const applied = await migrate(client);
  console.log(applied.length ? `applied: ${applied.join(", ")}` : "up to date");
  await client.end();
}
