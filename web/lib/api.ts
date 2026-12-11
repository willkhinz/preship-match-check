import { NextResponse } from "next/server";
import { ZodError, type ZodTypeAny, type z } from "zod";
import { HttpError } from "./auth";

/** Wrap a handler: HttpError/ZodError/SealError become clean JSON errors, anything else is a 500. */
export function route<A extends unknown[]>(fn: (...a: A) => Promise<Response>) {
  return async (...a: A): Promise<Response> => {
    try {
      return await fn(...a);
    } catch (e) {
      if (e instanceof HttpError) return NextResponse.json({ error: e.message }, { status: e.status });
      if (e instanceof ZodError) return NextResponse.json({ error: "invalid input", issues: e.issues }, { status: 400 });
      const code = (e as { code?: string }).code;
      if (e instanceof Error && e.name === "SealError") {
        return NextResponse.json({ error: e.message, code }, { status: code === "forbidden" ? 403 : code === "not_found" ? 404 : 409 });
      }
      console.error(e);
      return NextResponse.json({ error: "internal error" }, { status: 500 });
    }
  };
}

export async function body<T extends ZodTypeAny>(req: Request, schema: T): Promise<z.infer<T>> {
  return schema.parse(await req.json().catch(() => ({})));
}

export const json = (data: unknown, status = 200) => NextResponse.json(data, { status });
