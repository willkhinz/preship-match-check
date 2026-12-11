import type pg from "pg";
import { type Expected, type Reading, matchOrder } from "../../matcher/src/matcher.ts";
import { recordVerdict } from "./results.ts";

/**
 * Matcher worker body: load the order and the stored reading, apply the versioned TS rules,
 * and store the verdict. The reading was written earlier by the Python vision worker.
 */
export async function runMatchJob(pool: pg.Pool, scanId: string): Promise<{ verdict: string }> {
  const row = (await pool.query(
    `select s.stage, o.expected_grader, o.expected_cert, o.expected_grade,
            (select f->>'read' from evidence_packets p, jsonb_array_elements(p.manifest->'verdict'->'fieldResults') f
              where p.order_id = o.id and f->>'field' = 'cert' and f->>'status' = 'match') as sealed_cert,
            c.year, c.mint_mark, c.denomination,
            (select e.fields from extractions e where e.scan_id = s.id order by e.id desc limit 1) as fields,
            (select e.field_confidence from extractions e where e.scan_id = s.id order by e.id desc limit 1) as conf
       from scans s join sell_orders o on o.id = s.order_id join catalog_items c on c.id = o.catalog_item_id
      where s.id = $1`, [scanId])).rows[0];
  if (!row) throw new Error(`scan ${scanId} not found`);
  if (!row.fields) throw new Error(`scan ${scanId} has no reading yet`);

  const expected: Expected = {
    grader: row.expected_grader, cert: row.expected_cert, grade: row.expected_grade,
    year: row.year, mintMark: row.mint_mark || null, denomination: row.denomination,
  };
  // No cert on the order: the one recorded at sealing is what must arrive, or a different slab
  // of the same coin and grade would pass intake.
  if (!row.expected_cert && row.stage === "intake") {
    if (row.sealed_cert) Object.assign(expected, { cert: row.sealed_cert, certFromSeal: true });
    else expected.certNotRecorded = true;
  }
  const reading: Reading = {};
  for (const [f, v] of Object.entries(row.fields as Record<string, string | number | null>)) {
    reading[f as keyof Reading] = { value: v, confidence: (row.conf as Record<string, number>)[f] ?? 0 };
  }
  const result = matchOrder(expected, reading);
  await recordVerdict(pool, scanId, { verdict: result.verdict, fieldResults: result.fields, ruleVersion: result.ruleVersion });
  return { verdict: result.verdict };
}
