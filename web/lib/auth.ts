import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { type Session, pool } from "./db";

/**
 * DEMO AUTH ONLY. Anyone can pick a seeded demo account; there are no passwords because there is
 * no real data. What matters here is that every route handler checks the role, and Postgres RLS
 * backs that up. Production would use Auth.js or Supabase Auth with real credentials.
 */
const SECRET = process.env.AUTH_SECRET ?? "dev-only-secret-change-me";
const COOKIE = "preship_session";

const sign = (v: string) => createHmac("sha256", SECRET).update(v).digest("base64url");

export function makeCookieValue(userId: string): string {
  return `${userId}.${sign(userId)}`;
}

export async function getSession(): Promise<Session | null> {
  const raw = (await cookies()).get(COOKIE)?.value;
  if (!raw) return null;
  const [userId, sig] = raw.split(".");
  if (!userId || !sig) return null;
  const want = Buffer.from(sign(userId));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const u = (await pool.query("select id, email, role from users where id = $1", [userId])).rows[0];
  return u ? { userId: u.id, email: u.email, role: u.role } : null;
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function requireRole(...roles: Session["role"][]): Promise<Session> {
  const s = await getSession();
  if (!s) throw new HttpError(401, "sign in first");
  if (!roles.includes(s.role)) throw new HttpError(403, `requires role: ${roles.join(" or ")}`);
  return s;
}

export const COOKIE_NAME = COOKIE;
