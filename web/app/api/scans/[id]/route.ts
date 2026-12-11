import { HttpError, requireRole } from "@/lib/auth";
import { json, route } from "@/lib/api";
import { pool, withUser } from "@/lib/db";

/** Poll target for the capture screen: processing -> done, with reading, quality hints and verdict. */
export const GET = route(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await requireRole("seller", "intake", "admin");
  const { id } = await ctx.params;
  const scan = (await pool.query("select id, order_id, stage, status, created_at from scans where id = $1", [id])).rows[0];
  if (!scan) throw new HttpError(404, "scan not found");
  await withUser(s, async (c) => { if (!(await c.query("select 1 from sell_orders where id = $1", [scan.order_id])).rowCount) throw new HttpError(404, "scan not found"); });

  const ex = (await pool.query(
    "select model, model_version, fields, field_confidence, quality, latency_ms from extractions where scan_id = $1 order by id desc limit 1", [id])).rows[0];
  const mr = (await pool.query(
    "select verdict, field_results, rule_version from match_results where scan_id = $1 order by id desc limit 1", [id])).rows[0];
  const failed = (await pool.query(
    "select last_error from jobs where kind = 'read' and payload->>'scanId' = $1 and status = 'failed' limit 1", [id])).rows[0];
  const images = (await pool.query("select role, width, height from scan_images where scan_id = $1 order by role", [id])).rows;
  return json({
    scan, images,
    reading: ex ? { model: ex.model, fields: ex.fields, confidence: ex.field_confidence, quality: ex.quality, latencyMs: ex.latency_ms } : null,
    verdict: mr ? { verdict: mr.verdict, ruleVersion: mr.rule_version, fields: mr.field_results } : null,
    error: failed?.last_error ?? null,
  });
});
