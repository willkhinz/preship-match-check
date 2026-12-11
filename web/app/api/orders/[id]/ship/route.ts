import { HttpError, requireRole } from "@/lib/auth";
import { json, route } from "@/lib/api";
import { pool } from "@/lib/db";

/** Seller marks the sealed package as shipped. The status trigger rejects any other starting state. */
export const POST = route(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await requireRole("seller");
  const { id } = await ctx.params;
  const c = await pool.connect();
  try {
    await c.query("begin");
    const o = (await c.query("select seller_id, status from sell_orders where id = $1 for update", [id])).rows[0];
    if (!o || o.seller_id !== s.userId) throw new HttpError(404, "order not found");
    if (o.status !== "sealed") throw new HttpError(409, `order is ${o.status}; only a sealed order can ship`);
    await c.query("update sell_orders set status = 'shipped' where id = $1", [id]);
    await c.query("insert into audit_events (actor_id, action, entity, entity_id) values ($1, 'order.shipped', 'sell_order', $2)", [s.userId, id]);
    await c.query("commit");
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
  return json({ ok: true });
});
