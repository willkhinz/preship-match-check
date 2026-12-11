import { sealOrder } from "@db/seal";
import { requireRole } from "@/lib/auth";
import { json, route } from "@/lib/api";
import { pool } from "@/lib/db";

/** Seal the pre-ship packet. One transaction, row-locked; see db/src/seal.ts. */
export const POST = route(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await requireRole("seller");
  const { id } = await ctx.params;
  const p = await sealOrder(pool, { orderId: id, actorId: s.userId });
  return json({
    packet: { id: p.id, qrToken: p.qrToken, manifestSha256: p.manifestSha256, sealedAt: p.sealedAt, flaggedForReview: p.manifest.flaggedForReview },
  }, 201);
});
