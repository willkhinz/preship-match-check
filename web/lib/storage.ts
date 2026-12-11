import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import sharp from "sharp";

/**
 * Local-disk storage with short-lived signed upload URLs, mirroring presigned S3/R2 uploads:
 * the browser PUTs bytes straight to the URL, the API only issues and later verifies them.
 * A production deployment swaps put/get for an S3-compatible client; callers don't change.
 */
export const STORAGE_DIR = resolve(process.env.STORAGE_DIR ?? join(process.cwd(), "..", "storage"));
const SECRET = process.env.AUTH_SECRET ?? "dev-only-secret-change-me";
export const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
export const UPLOAD_TTL_SECONDS = 300;

const mac = (v: string) => createHmac("sha256", SECRET).update(v).digest("base64url");

export function signUpload(scanId: string, role: string): string {
  const payload = Buffer.from(JSON.stringify({ scanId, role, exp: Math.floor(Date.now() / 1000) + UPLOAD_TTL_SECONDS })).toString("base64url");
  return `${payload}.${mac(payload)}`;
}

export function verifyUploadToken(token: string): { scanId: string; role: string } | null {
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const a = Buffer.from(mac(payload)), b = Buffer.from(sig);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const p = JSON.parse(Buffer.from(payload, "base64url").toString()) as { scanId: string; role: string; exp: number };
  return p.exp >= Date.now() / 1000 ? { scanId: p.scanId, role: p.role } : null;
}

/** JPEG or PNG only (iOS converts HEIC to JPEG for web uploads). Checked on the bytes, not the header. */
export function sniffImage(buf: Buffer): "jpeg" | "png" | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  return null;
}

const pendingPath = (scanId: string, role: string) => join(STORAGE_DIR, "pending", scanId, role);

export async function savePending(scanId: string, role: string, buf: Buffer): Promise<void> {
  await mkdir(join(STORAGE_DIR, "pending", scanId), { recursive: true });
  await writeFile(pendingPath(scanId, role), buf);
}

export async function readPending(scanId: string, role: string): Promise<Buffer | null> {
  try { return await readFile(pendingPath(scanId, role)); } catch { return null; }
}

export async function hasPending(scanId: string, role: string): Promise<boolean> {
  try { return (await stat(pendingPath(scanId, role))).isFile(); } catch { return false; }
}

export async function cleanPending(scanId: string): Promise<void> {
  await rm(join(STORAGE_DIR, "pending", scanId), { recursive: true, force: true });
}

export const TRANSFORM = "auto-orient; strip-metadata (EXIF/GPS); jpeg q92";

/**
 * Store the derivative (orientation applied, all metadata incl. GPS dropped) under its own hash.
 * `sha256` of the ORIGINAL upload is computed by the caller and recorded alongside, so the evidence
 * chain still verifies after stripping. Keys are content hashes: write-once by construction.
 */
export async function storeDerivative(original: Buffer): Promise<{ key: string; storedSha256: string; width: number; height: number }> {
  const { createHash } = await import("node:crypto");
  const out = await sharp(original).rotate().jpeg({ quality: 92 }).toBuffer({ resolveWithObject: true });
  const storedSha256 = createHash("sha256").update(out.data).digest("hex");
  const key = `sha256/${storedSha256}`;
  const dest = join(STORAGE_DIR, key);
  await mkdir(join(STORAGE_DIR, "sha256"), { recursive: true });
  const tmp = `${dest}.${randomUUID()}.tmp`;
  await writeFile(tmp, out.data);
  await rename(tmp, dest);   // same bytes for the same key; a concurrent writer is harmless
  return { key, storedSha256, width: out.info.width, height: out.info.height };
}

export async function readStored(key: string): Promise<Buffer | null> {
  if (!/^sha256\/[0-9a-f]{64}$/.test(key)) return null;       // never build paths from free-form input
  try { return await readFile(join(STORAGE_DIR, key)); } catch { return null; }
}
