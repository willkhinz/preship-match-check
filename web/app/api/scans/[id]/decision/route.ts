import { z } from "zod";
import { body, json, route } from "@/lib/api";
import { HttpError, requireRole } from "@/lib/auth";
import { pool } from "@/lib/db";

const Decision = z.object({ decision: z.enum(["pass", "fail"]), reason: z.string().trim().min(5, "a reason is required").max(1000) });

/** A person records the final call on an intake scan, with a required reason. Terminal: passed or failed. */
export const POST = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await requireRole("intake");
  const { id } = await ctx.params;
  const d = await body(req, Decision);
  const c = await pool.connect();
  try {
    await c.query("begin");
    const scan = (await c.query("select id, order_id, stage, status from scans where id = $1", [id])).rows[0];
    if (!scan || scan.stage !== "intake") throw new HttpError(404, "intake scan not found");
    if (scan.status !== "done") throw new HttpError(409, "the scan is still processing");
    const o = (await c.query("select status from sell_orders where id = $1 for update", [scan.order_id])).rows[0];
    if (o.status !== "received") throw new HttpError(409, `order is ${o.status}; a decision was already recorded`);
    const verdict = (await c.query("select verdict from match_results where scan_id = $1 order by id desc limit 1", [id])).rows[0]?.verdict;
    await c.query("update sell_orders set status = $2 where id = $1", [scan.order_id, d.decision === "pass" ? "passed" : "failed"]);
    await c.query(
      "insert into audit_events (actor_id, action, entity, entity_id, data) values ($1, 'intake.decision', 'sell_order', $2, $3)",
      [s.userId, scan.order_id, JSON.stringify({ decision: d.decision, reason: d.reason, scanId: id, machineVerdict: verdict })]);
    await c.query("commit");
    return json({ ok: true, status: d.decision === "pass" ? "passed" : "failed" });
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
});
