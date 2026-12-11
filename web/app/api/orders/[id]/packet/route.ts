import { HttpError, requireRole } from "@/lib/auth";
import { json, route } from "@/lib/api";
import { pool, withUser } from "@/lib/db";

/** The seller's own sealed packet (for the packing slip). Sellers reach only their own orders (RLS). */
export const GET = route(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await requireRole("seller", "intake", "admin");
  const { id } = await ctx.params;
  await withUser(s, async (c) => { if (!(await c.query("select 1 from sell_orders where id = $1", [id])).rowCount) throw new HttpError(404, "order not found"); });
  const p = (await pool.query(
    `select p.qr_token, p.manifest_sha256, p.sealed_at, (p.manifest->>'flaggedForReview')::boolean as flagged,
            o.status, o.expected_grader, o.expected_grade,
            coalesce(o.expected_cert, (select f->>'read' from jsonb_array_elements(p.manifest->'verdict'->'fieldResults') f
                                        where f->>'field' = 'cert' and f->>'status' = 'match')) as expected_cert, c.name, c.year, c.mint_mark, c.denomination
       from evidence_packets p join sell_orders o on o.id = p.order_id join catalog_items c on c.id = o.catalog_item_id
      where p.order_id = $1`, [id])).rows[0];
  if (!p) throw new HttpError(404, "not sealed yet");
  return json({ packet: p });
});
