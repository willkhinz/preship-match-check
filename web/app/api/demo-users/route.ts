import { json, route } from "@/lib/api";
import { pool } from "@/lib/db";

/** Demo accounts for the sign-in screen. Seeded by scripts/seed.ts; no real data. */
export const GET = route(async () => {
  const r = await pool.query("select id, email, role from users order by role, email");
  return json({ users: r.rows });
});
