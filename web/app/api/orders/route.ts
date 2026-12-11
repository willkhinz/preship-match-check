import { z } from "zod";
import { body, json, route } from "@/lib/api";
import { requireRole } from "@/lib/auth";
import { withUser } from "@/lib/db";

const LIST = `select o.id, o.status, o.expected_grader, o.expected_grade, o.expected_cert, o.price_cents, o.created_at,
                     c.name, c.year, c.mint_mark, c.denomination,
                     (select m.verdict from scans s join match_results m on m.scan_id = s.id
                       where s.order_id = o.id and s.stage = 'pre_ship' order by m.id desc limit 1) as last_verdict
                from sell_orders o join catalog_items c on c.id = o.catalog_item_id
               order by o.created_at desc`;

/** Row-level security filters this to the seller's own orders; intake and admin see all. */
export const GET = route(async () => {
  const s = await requireRole("seller", "intake", "admin");
  return json({ orders: await withUser(s, async (c) => (await c.query(LIST)).rows) });
});

const NewOrder = z.object({
  catalogItemId: z.string().uuid(),
  grader: z.enum(["PCGS", "NGC"]),
  grade: z.string().regex(/^(MS|PF|AU|XF) \d{2}$/, "e.g. MS 70"),
  cert: z.string().regex(/^\d{6,10}$/, "digits only, 6 to 10").nullish(),
  priceCents: z.number().int().min(0).max(100_000_000),
});

export const POST = route(async (req: Request) => {
  const s = await requireRole("seller");
  const o = await body(req, NewOrder);
  const id = await withUser(s, async (c) => {
    const r = await c.query(
      `insert into sell_orders (seller_id, catalog_item_id, expected_grader, expected_grade, expected_cert, price_cents)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [s.userId, o.catalogItemId, o.grader, o.grade, o.cert ?? null, o.priceCents]);
    await c.query("insert into audit_events (actor_id, action, entity, entity_id, data) values ($1, 'order.created', 'sell_order', $2, '{}')", [s.userId, r.rows[0].id]);
    return r.rows[0].id as string;
  });
  return json({ id }, 201);
});
