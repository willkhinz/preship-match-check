import { randomBytes } from "node:crypto";
import type pg from "pg";
import { canonicalJson, sha256Hex } from "./canonical.ts";

export type SealErrorCode =
  | "not_found" | "forbidden" | "not_checked" | "already_sealed"
  | "no_scan" | "incomplete_images" | "mismatch";

export class SealError extends Error {
  code: SealErrorCode;
  // No parameter properties: Node's built-in TypeScript stripping can't transform them.
  constructor(code: SealErrorCode, message: string) {
    super(message);
    this.name = "SealError";
    this.code = code;
  }
}

export interface Manifest {
  version: 1;
  order: {
    id: string; sellerId: string; grader: string; grade: string; cert: string | null;
    catalog: { name: string; year: number; mintMark: string; denomination: string };
  };
  scan: { id: string; stage: "pre_ship" };
  images: { role: string; sha256: string; storedSha256: string | null; transform: string | null; width: number | null; height: number | null; storageKey: string }[];
  extraction: { model: string; modelVersion: string; fields: unknown; fieldConfidence: unknown };
  verdict: { verdict: "match" | "review"; ruleVersion: number; fieldResults: unknown };
  /** True when the packet sealed with a review verdict: intake must look at it. */
  flaggedForReview: boolean;
  /** Server clock. Phone EXIF times are never trusted. */
  sealedAt: string;
}

export interface SealedPacket {
  id: string; orderId: string; manifest: Manifest; manifestSha256: string; qrToken: string; sealedAt: Date;
}

/** Recompute the hash of a stored manifest. A mismatch means the record was altered. */
export function verifyPacket(p: Pick<SealedPacket, "manifest" | "manifestSha256">): boolean {
  return sha256Hex(canonicalJson(p.manifest)) === p.manifestSha256;
}

export async function audit(
  client: pg.ClientBase, actorId: string | null, action: string, entity: string, entityId: string | null,
  data: Record<string, unknown> = {},
): Promise<void> {
  await client.query(
    "insert into audit_events (actor_id, action, entity, entity_id, data) values ($1, $2, $3, $4, $5)",
    [actorId, action, entity, entityId, JSON.stringify(data)],
  );
}

/**
 * Seal an order's pre-ship evidence in ONE transaction.
 *
 * SELECT ... FOR UPDATE serialises concurrent seal attempts on the same order: the
 * second waits, then sees status 'sealed' and is rejected. The unique index on
 * evidence_packets(order_id) and the forward-only status trigger are the backstops
 * if this code path were ever bypassed.
 */
export async function sealOrder(
  pool: pg.Pool, args: { orderId: string; actorId: string },
): Promise<SealedPacket> {
  const client = await pool.connect();
  try {
    await client.query("begin");

    const o = (await client.query(
      `select o.id, o.seller_id, o.status, o.expected_grader, o.expected_grade, o.expected_cert,
              c.name, c.year, c.mint_mark, c.denomination
         from sell_orders o join catalog_items c on c.id = o.catalog_item_id
        where o.id = $1 for update of o`, [args.orderId])).rows[0];
    if (!o) throw new SealError("not_found", "order not found");
    if (o.seller_id !== args.actorId) throw new SealError("forbidden", "not your order");
    if (o.status === "sealed" || ["shipped", "received", "passed", "failed"].includes(o.status))
      throw new SealError("already_sealed", `order is already ${o.status}`);
    if (o.status !== "checked") throw new SealError("not_checked", "run a pre-ship check first");

    const scan = (await client.query(
      `select id from scans where order_id = $1 and stage = 'pre_ship' and status = 'done'
        order by created_at desc, id desc limit 1`, [o.id])).rows[0];
    if (!scan) throw new SealError("no_scan", "no completed pre-ship scan");

    const mr = (await client.query(
      "select verdict, rule_version, field_results from match_results where scan_id = $1 order by id desc limit 1",
      [scan.id])).rows[0];
    if (!mr) throw new SealError("no_scan", "scan has no verdict");
    if (mr.verdict === "mismatch") throw new SealError("mismatch", "the coin does not match the order");

    const images = (await client.query(
      "select role, sha256, stored_sha256, transform, width, height, storage_key from scan_images where scan_id = $1 order by role",
      [scan.id])).rows;
    if (new Set(images.map((i) => i.role)).size !== 3)
      throw new SealError("incomplete_images", "front, back and label photos are all required");

    const ex = (await client.query(
      "select model, model_version, fields, field_confidence from extractions where scan_id = $1 order by id desc limit 1",
      [scan.id])).rows[0];
    if (!ex) throw new SealError("no_scan", "scan has no reading");

    const sealedAt: string = (await client.query("select to_char(now() at time zone 'utc', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') as t")).rows[0].t;

    const manifest: Manifest = {
      version: 1,
      order: {
        id: o.id, sellerId: o.seller_id, grader: o.expected_grader, grade: o.expected_grade, cert: o.expected_cert,
        catalog: { name: o.name, year: o.year, mintMark: o.mint_mark, denomination: o.denomination },
      },
      scan: { id: scan.id, stage: "pre_ship" },
      images: images.map((i) => ({ role: i.role, sha256: i.sha256, storedSha256: i.stored_sha256, transform: i.transform, width: i.width, height: i.height, storageKey: i.storage_key })),
      extraction: { model: ex.model, modelVersion: ex.model_version, fields: ex.fields, fieldConfidence: ex.field_confidence },
      verdict: { verdict: mr.verdict, ruleVersion: mr.rule_version, fieldResults: mr.field_results },
      flaggedForReview: mr.verdict === "review",
      sealedAt,
    };
    const manifestSha256 = sha256Hex(canonicalJson(manifest));
    const qrToken = randomBytes(24).toString("base64url");

    let packetId: string;
    try {
      packetId = (await client.query(
        `insert into evidence_packets (order_id, scan_id, manifest, manifest_sha256, qr_token, sealed_at)
         values ($1, $2, $3, $4, $5, $6::timestamptz) returning id`,
        [o.id, scan.id, JSON.stringify(manifest), manifestSha256, qrToken, sealedAt])).rows[0].id;
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw new SealError("already_sealed", "order already has a sealed packet");
      throw e;
    }

    await client.query("update sell_orders set status = 'sealed' where id = $1", [o.id]);
    await audit(client, args.actorId, "order.sealed", "sell_order", o.id,
      { packetId, manifestSha256, verdict: mr.verdict, flaggedForReview: manifest.flaggedForReview });

    await client.query("commit");
    return { id: packetId, orderId: o.id, manifest, manifestSha256, qrToken, sealedAt: new Date(sealedAt) };
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Load a sealed packet by its QR token and confirm its hash still verifies. */
export async function loadPacketByToken(pool: pg.Pool, token: string): Promise<(SealedPacket & { verified: boolean }) | null> {
  const r = (await pool.query(
    "select id, order_id, manifest, manifest_sha256, qr_token, sealed_at from evidence_packets where qr_token = $1", [token])).rows[0];
  if (!r) return null;
  const p: SealedPacket = {
    id: r.id, orderId: r.order_id, manifest: r.manifest, manifestSha256: r.manifest_sha256,
    qrToken: r.qr_token, sealedAt: r.sealed_at,
  };
  return { ...p, verified: verifyPacket(p) };
}
