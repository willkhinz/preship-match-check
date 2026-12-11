import { z } from "zod";
import { body, json, route } from "@/lib/api";
import { HttpError, requireRole } from "@/lib/auth";
import { pool, withUser } from "@/lib/db";
import { signUpload } from "@/lib/storage";

const ROLES = ["front", "back", "label"] as const;

/**
 * Start a capture session and return signed upload URLs. Photos never pass through this handler:
 * the browser PUTs them straight to the storage URL, then calls /complete.
 */
export const POST = route(async (req: Request) => {
  const s = await requireRole("seller", "intake");
  const { orderId, stage } = await body(req, z.object({ orderId: z.string().uuid(), stage: z.enum(["pre_ship", "intake"]) }));
  if ((stage === "pre_ship") !== (s.role === "seller")) throw new HttpError(403, `${s.role} cannot start a ${stage} scan`);

  const order = await withUser(s, async (c) =>
    (await c.query("select id, status from sell_orders where id = $1", [orderId])).rows[0]);
  if (!order) throw new HttpError(404, "order not found");            // RLS hides other sellers' orders
  if (stage === "pre_ship" && !["draft", "checked"].includes(order.status)) throw new HttpError(409, `order is ${order.status}`);
  if (stage === "intake" && order.status !== "received") throw new HttpError(409, "receive the package first");

  const scan = (await pool.query(
    "insert into scans (order_id, stage, captured_by) values ($1, $2, $3) returning id", [orderId, stage, s.userId])).rows[0];
  return json({ scanId: scan.id, uploadUrls: Object.fromEntries(ROLES.map((r) => [r, `/api/upload/${signUpload(scan.id, r)}`])) }, 201);
});
