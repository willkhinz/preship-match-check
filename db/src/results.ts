import type pg from "pg";
import { audit } from "./seal.ts";

export interface ScanResultInput {
  scanId: string;
  extraction: { model: string; modelVersion: string; fields: unknown; fieldConfidence: unknown; rawOcr?: string; latencyMs?: number };
  match: { verdict: "match" | "mismatch" | "review"; fieldResults: unknown; ruleVersion: number };
}

/**
 * Worker write path: reading + verdict + scan status (+ order status) in one transaction.
 * A pre-ship scan with a non-mismatch verdict moves a draft order to 'checked'.
 * Rows are only ever inserted: a re-scan adds new rows, it never overwrites old ones.
 */
export async function recordScanResult(pool: pg.Pool, input: ScanResultInput): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const scan = (await client.query(
      "select s.id, s.order_id, s.stage from scans s where s.id = $1 for update", [input.scanId])).rows[0];
    if (!scan) throw new Error("scan not found");

    const e = input.extraction;
    await client.query(
      `insert into extractions (scan_id, model, model_version, fields, field_confidence, raw_ocr, latency_ms)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [scan.id, e.model, e.modelVersion, JSON.stringify(e.fields), JSON.stringify(e.fieldConfidence), e.rawOcr ?? null, e.latencyMs ?? null]);
    await client.query(
      "insert into match_results (scan_id, verdict, field_results, rule_version) values ($1, $2, $3, $4)",
      [scan.id, input.match.verdict, JSON.stringify(input.match.fieldResults), input.match.ruleVersion]);
    await client.query("update scans set status = 'done' where id = $1", [scan.id]);

    if (scan.stage === "pre_ship" && input.match.verdict !== "mismatch") {
      await client.query("select 1 from sell_orders where id = $1 for update", [scan.order_id]);
      await client.query("update sell_orders set status = 'checked' where id = $1 and status = 'draft'", [scan.order_id]);
    }
    await audit(client, null, "scan.completed", "scan", scan.id, { verdict: input.match.verdict, ruleVersion: input.match.ruleVersion });
    await client.query("commit");
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export interface Expected {
  grader: "PCGS" | "NGC"; cert: string; grade: string; year: number; mintMark: string | null; denomination: string;
}

/** Verdict-only write path, used by the matcher worker after the vision worker has stored the reading. */
export async function recordVerdict(
  pool: pg.Pool, scanId: string, match: ScanResultInput["match"],
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const scan = (await client.query("select id, order_id, stage from scans where id = $1 for update", [scanId])).rows[0];
    if (!scan) throw new Error("scan not found");
    await client.query(
      "insert into match_results (scan_id, verdict, field_results, rule_version) values ($1, $2, $3, $4)",
      [scan.id, match.verdict, JSON.stringify(match.fieldResults), match.ruleVersion]);
    await client.query("update scans set status = 'done' where id = $1", [scan.id]);
    if (scan.stage === "pre_ship" && match.verdict !== "mismatch") {
      await client.query("select 1 from sell_orders where id = $1 for update", [scan.order_id]);
      await client.query("update sell_orders set status = 'checked' where id = $1 and status = 'draft'", [scan.order_id]);
    }
    await audit(client, null, "scan.completed", "scan", scan.id, { verdict: match.verdict, ruleVersion: match.ruleVersion });
    await client.query("commit");
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
