"use client";
import Link from "next/link";
import { useEffect, useState } from "react";

interface O { id: string; status: string; expected_grader: string; expected_grade: string; expected_cert: string | null; price_cents: number; name: string; year: number; last_verdict: string | null }
interface C { id: string; name: string }

const STATUS_CHIP: Record<string, string> = {
  draft: "bg-stone-200 text-stone-800 dark:bg-stone-800 dark:text-stone-200",
  checked: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  sealed: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  shipped: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
};

export default function Orders() {
  const [orders, setOrders] = useState<O[]>([]);
  const [catalog, setCatalog] = useState<C[]>([]);
  const [err, setErr] = useState("");
  const load = () => fetch("/api/orders").then(async (r) => { if (r.status === 401) location.href = "/login"; else setOrders((await r.json()).orders ?? []); });
  useEffect(() => { load(); fetch("/api/catalog").then((r) => r.json()).then((d) => setCatalog(d.items ?? [])); }, []);

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const r = await fetch("/api/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      catalogItemId: f.get("item"), grader: f.get("grader"), grade: f.get("grade"), cert: f.get("cert") || null, priceCents: Math.round(Number(f.get("price")) * 100),
    }) });
    if (!r.ok) { const d = await r.json(); setErr(d.issues?.map((i: { message: string }) => i.message).join(", ") ?? d.error); return; }
    setErr(""); e.currentTarget.reset(); load();
  }

  return (
    <div className="space-y-8">
      <section>
        <h1 className="mb-3 text-2xl font-semibold">Your sell orders</h1>
        <div className="overflow-x-auto rounded-xl border border-stone-200 dark:border-stone-800">
          <table className="w-full text-sm">
            <thead className="bg-stone-100 text-left text-stone-500 dark:bg-stone-900"><tr><th className="p-3">Coin</th><th>Slab</th><th>Price</th><th>Status</th><th /></tr></thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id} className="border-t border-stone-200 dark:border-stone-800">
                  <td className="p-3 font-medium">{o.name}</td>
                  <td className="font-mono">{o.expected_grader} {o.expected_grade} · {o.expected_cert ?? "any cert"}</td>
                  <td>${(o.price_cents / 100).toFixed(2)}</td>
                  <td><span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_CHIP[o.status] ?? STATUS_CHIP.draft}`}>{o.status}</span>{o.last_verdict && o.status === "draft" && <span className="ml-2 text-xs text-stone-500">last check: {o.last_verdict}</span>}</td>
                  <td className="p-3 text-right">
                    {["draft", "checked"].includes(o.status) && <Link className="rounded-lg bg-stone-900 px-3 py-1.5 text-white dark:bg-stone-100 dark:text-stone-900" href={`/orders/${o.id}/check`}>Check before shipping</Link>}
                    {["sealed", "shipped"].includes(o.status) && <Link className="underline" href={`/orders/${o.id}/slip`}>Packing slip</Link>}
                  </td>
                </tr>
              ))}
              {!orders.length && <tr><td colSpan={5} className="p-6 text-center text-stone-500">No orders yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      <section>
        <h2 className="mb-3 text-lg font-semibold">New sell order</h2>
        <form onSubmit={create} className="grid max-w-2xl gap-3 sm:grid-cols-2">
          <label className="text-sm sm:col-span-2">Coin<select name="item" required className="mt-1 w-full rounded-lg border border-stone-300 bg-transparent p-2 dark:border-stone-700">{catalog.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label className="text-sm">Grader<select name="grader" className="mt-1 w-full rounded-lg border border-stone-300 bg-transparent p-2 dark:border-stone-700"><option>PCGS</option><option>NGC</option></select></label>
          <label className="text-sm">Grade<input name="grade" required placeholder="MS 70" pattern="(MS|PF|AU|XF) \d{2}" className="mt-1 w-full rounded-lg border border-stone-300 bg-transparent p-2 dark:border-stone-700" /></label>
          <label className="text-sm">Cert number (optional)<input name="cert" inputMode="numeric" pattern="\d{6,10}" placeholder="blank = any slab of this grade" className="mt-1 w-full rounded-lg border border-stone-300 bg-transparent p-2 font-mono dark:border-stone-700" /></label>
          <label className="text-sm">Price (USD)<input name="price" required type="number" min="0" step="0.01" className="mt-1 w-full rounded-lg border border-stone-300 bg-transparent p-2 dark:border-stone-700" /></label>
          {err && <p role="alert" className="text-sm text-red-700 sm:col-span-2">{err}</p>}
          <button className="rounded-lg bg-stone-900 px-4 py-2 text-sm font-medium text-white dark:bg-stone-100 dark:text-stone-900 sm:col-span-2 sm:w-fit">Create order</button>
        </form>
      </section>
    </div>
  );
}
