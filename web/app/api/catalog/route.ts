import { json, route } from "@/lib/api";
import { requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";

export const GET = route(async () => {
  await requireRole("seller", "intake", "admin");
  const r = await pool.query("select id, name, metal, year, mint_mark, denomination, variety from catalog_items order by year, name");
  return json({ items: r.rows });
});
