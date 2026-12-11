import { HttpError } from "@/lib/auth";
import { json, route } from "@/lib/api";
import { MAX_UPLOAD_BYTES, savePending, sniffImage, verifyUploadToken } from "@/lib/storage";

/** The "presigned URL" target. Authorised by the signed, expiring token alone. */
export const PUT = route(async (req: Request, ctx: { params: Promise<{ token: string }> }) => {
  const t = verifyUploadToken((await ctx.params).token);
  if (!t) throw new HttpError(403, "upload link expired or invalid");
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_UPLOAD_BYTES) throw new HttpError(413, "photo too large (12 MB max)");
  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length === 0 || buf.length > MAX_UPLOAD_BYTES) throw new HttpError(413, "photo too large or empty");
  if (!sniffImage(buf)) throw new HttpError(415, "JPEG or PNG only");     // re-checked on the bytes, not the header
  await savePending(t.scanId, t.role, buf);
  return json({ ok: true, bytes: buf.length });
});
