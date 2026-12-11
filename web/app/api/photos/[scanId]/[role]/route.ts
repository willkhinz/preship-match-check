import { HttpError, requireRole } from "@/lib/auth";
import { route } from "@/lib/api";
import { pool, withUser } from "@/lib/db";
import { readStored } from "@/lib/storage";

/** Serve a stored (GPS-stripped) photo. Sellers see only their own orders' photos (RLS); staff see all. */
export const GET = route(async (_req: Request, ctx: { params: Promise<{ scanId: string; role: string }> }) => {
  const s = await requireRole("seller", "intake", "admin");
  const { scanId, role } = await ctx.params;
  const img = (await pool.query(
    `select i.storage_key, sc.order_id from scan_images i join scans sc on sc.id = i.scan_id
      where i.scan_id = $1 and i.role = $2`, [scanId, role])).rows[0];
  if (!img) throw new HttpError(404, "no such photo");
  await withUser(s, async (c) => { if (!(await c.query("select 1 from sell_orders where id = $1", [img.order_id])).rowCount) throw new HttpError(404, "no such photo"); });
  const buf = await readStored(img.storage_key);
  if (!buf) throw new HttpError(404, "photo missing from storage");
  return new Response(new Uint8Array(buf), { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=3600" } });
});
