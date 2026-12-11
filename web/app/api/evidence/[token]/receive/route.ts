import { HttpError, requireRole } from "@/lib/auth";
import { json, route } from "@/lib/api";
import { pool } from "@/lib/db";

/** Intake confirms the package arrived: sealed/shipped -> received, in one locked transaction. Idempotent. */
export const POST = route(async (_req: Request, ctx: { params: Promise<{ token: string }> }) => {
  const s = await requireRole("intake", "admin");
  const { token } = await ctx.params;
  const c = await pool.connect();
  try {
    await c.query("begin");
    const o = (await c.query(
      `select o.id, o.status from evidence_packets p join sell_orders o on o.id = p.order_id
        where p.qr_token = $1 for update of o`, [token])).rows[0];
    if (!o) throw new HttpError(404, "unknown packet");
    if (o.status === "received") { await c.query("rollback"); return json({ ok: true, status: "received" }); }
    if (!["sealed", "shipped"].includes(o.status)) throw new HttpError(409, `order is ${o.status}`);
    if (o.status === "sealed") await c.query("update sell_orders set status = 'shipped' where id = $1", [o.id]);
    await c.query("update sell_orders set status = 'received' where id = $1", [o.id]);
    await c.query("insert into audit_events (actor_id, action, entity, entity_id) values ($1, 'order.received', 'sell_order', $2)", [s.userId, o.id]);
    await c.query("commit");
    return json({ ok: true, status: "received" });
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
});
