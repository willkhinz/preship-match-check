import { NextResponse } from "next/server";
import { z } from "zod";
import { body, route } from "@/lib/api";
import { COOKIE_NAME, HttpError, makeCookieValue } from "@/lib/auth";
import { pool } from "@/lib/db";

export const POST = route(async (req: Request) => {
  const { userId } = await body(req, z.object({ userId: z.string().uuid() }));
  const u = (await pool.query("select id, role from users where id = $1", [userId])).rows[0];
  if (!u) throw new HttpError(404, "no such demo account");
  const res = NextResponse.json({ ok: true, role: u.role });
  res.cookies.set(COOKIE_NAME, makeCookieValue(u.id), { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 12 });
  return res;
});

export const DELETE = route(async () => {
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(COOKIE_NAME);
  return res;
});
