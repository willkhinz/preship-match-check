import { json, route } from "@/lib/api";
import { requireRole } from "@/lib/auth";
import { withUser } from "@/lib/db";

/** Orders in flight to intake, riskiest first: intake mismatch, review, flagged packet, unchecked, match. */
export const GET = route(async () => {
  const s = await requireRole("intake", "admin");
  const rows = await withUser(s, async (c) => (await c.query(
    `with last_intake as (
       select distinct on (sc.order_id) sc.order_id, m.verdict
         from scans sc join match_results m on m.scan_id = sc.id
        where sc.stage = 'intake' order by sc.order_id, m.id desc)
     select o.id, o.status, o.expected_grader, o.expected_grade, c.name, c.year,
            p.qr_token, (p.manifest->>'flaggedForReview')::boolean as flagged,
            p.manifest->'verdict'->>'verdict' as seller_verdict, li.verdict as intake_verdict,
            case when li.verdict = 'mismatch' then 0 when li.verdict = 'review' then 1
                 when (p.manifest->>'flaggedForReview')::boolean then 2 when li.verdict is null then 3 else 4 end as risk
       from sell_orders o join catalog_items c on c.id = o.catalog_item_id
       join evidence_packets p on p.order_id = o.id left join last_intake li on li.order_id = o.id
      where o.status in ('sealed', 'shipped', 'received')
      order by risk, p.sealed_at desc`)).rows);
  return json({ queue: rows });
});
