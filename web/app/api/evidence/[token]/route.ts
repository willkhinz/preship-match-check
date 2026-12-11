import { loadPacketByToken } from "@db/seal";
import { HttpError, requireRole } from "@/lib/auth";
import { json, route } from "@/lib/api";
import { pool } from "@/lib/db";

/** QR scan target for intake staff: the order, the sealed packet, and whether its hash still verifies. */
export const GET = route(async (_req: Request, ctx: { params: Promise<{ token: string }> }) => {
  await requireRole("intake", "admin");
  const p = await loadPacketByToken(pool, (await ctx.params).token);
  if (!p) throw new HttpError(404, "unknown packet");
  const order = (await pool.query(
    `select o.id, o.status, o.expected_grader, o.expected_grade, o.expected_cert, o.price_cents,
            c.name, c.year, c.mint_mark, c.denomination
       from sell_orders o join catalog_items c on c.id = o.catalog_item_id where o.id = $1`, [p.orderId])).rows[0];
  const intakeScans = (await pool.query(
    `select s.id, s.status, s.created_at,
            (select m.verdict from match_results m where m.scan_id = s.id order by m.id desc limit 1) as verdict
       from scans s where s.order_id = $1 and s.stage = 'intake' order by s.created_at desc`, [p.orderId])).rows;
  return json({
    order, intakeScans,
    packet: { id: p.id, manifest: p.manifest, manifestSha256: p.manifestSha256, sealedAt: p.sealedAt, verified: p.verified },
  });
});
