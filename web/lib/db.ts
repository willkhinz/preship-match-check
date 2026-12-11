import pg from "pg";

const g = globalThis as unknown as { __pool?: pg.Pool };

export const pool: pg.Pool =
  g.__pool ?? (g.__pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL ?? "postgres://preship@localhost:54329/preship",
    max: 10,
  }));

export interface Session { userId: string; role: "seller" | "intake" | "admin"; email: string }

/**
 * Run `fn` in a transaction as the restricted app role with the caller's identity set, so
 * Postgres row-level security enforces "sellers see only their own orders" in addition to
 * the checks in each route handler. Never connect the app as a superuser or table owner:
 * both bypass RLS.
 */
export async function withUser<T>(s: Session, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("set local role preship_app");
    await c.query("select set_config('app.user_id', $1, true), set_config('app.role', $2, true)", [s.userId, s.role]);
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
