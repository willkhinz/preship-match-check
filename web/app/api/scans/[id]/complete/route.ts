import { createHash } from "node:crypto";
import { enqueue } from "@db/jobs";
import { HttpError, requireRole } from "@/lib/auth";
import { json, route } from "@/lib/api";
import { pool, withUser } from "@/lib/db";
import { TRANSFORM, cleanPending, readPending, storeDerivative } from "@/lib/storage";

const ROLES = ["front", "back", "label"] as const;

/**
 * Verify the three uploads exist, hash each ON THE SERVER (never trusting a client hash), store a
 * GPS-stripped derivative, record both hashes, and queue the vision job.
 */
export const POST = route(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await requireRole("seller", "intake");
  const { id } = await ctx.params;
  const scan = (await pool.query("select id, order_id, stage, captured_by, status from scans where id = $1", [id])).rows[0];
  if (!scan || scan.captured_by !== s.userId) throw new HttpError(404, "scan not found");
  if (scan.status !== "uploading") throw new HttpError(409, "scan already submitted");
  await withUser(s, async (c) => { if (!(await c.query("select 1 from sell_orders where id = $1", [scan.order_id])).rowCount) throw new HttpError(404, "scan not found"); });

  const bufs: Record<string, Buffer> = {};
  for (const r of ROLES) {
    const b = await readPending(id, r);
    if (!b) throw new HttpError(400, `missing ${r} photo`);
    bufs[r] = b;
  }

  const rows = [];
  for (const r of ROLES) {
    const original = bufs[r]!;
    const sha256 = createHash("sha256").update(original).digest("hex");
    const d = await storeDerivative(original);
    rows.push({ role: r, sha256, ...d });
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    for (const r of rows) {
      await client.query(
        `insert into scan_images (scan_id, role, storage_key, sha256, stored_sha256, transform, width, height)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, r.role, r.key, r.sha256, r.storedSha256, TRANSFORM, r.width, r.height]);
    }
    await client.query("update scans set status = 'processing' where id = $1", [id]);
    await enqueue(client, "read", { scanId: id });
    await client.query("commit");
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  await cleanPending(id);
  return json({ ok: true, scanId: id });
});
