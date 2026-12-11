"use client";
import Link from "next/link";
import { useEffect, useState } from "react";

interface Q { id: string; status: string; expected_grader: string; expected_grade: string; name: string; qr_token: string; flagged: boolean; seller_verdict: string; intake_verdict: string | null; risk: number }
const RISK = ["Intake mismatch", "Intake review", "Flagged before shipping", "Not yet checked", "Intake match"];
const TONE = ["bg-red-100 text-red-900", "bg-amber-100 text-amber-900", "bg-amber-50 text-amber-900", "bg-stone-100 text-stone-700", "bg-emerald-100 text-emerald-900"];

export default function Intake() {
  const [q, setQ] = useState<Q[]>([]);
  useEffect(() => { fetch("/api/intake/queue").then(async (r) => { if (r.status === 401 || r.status === 403) location.href = "/login"; else setQ((await r.json()).queue ?? []); }); }, []);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Intake queue</h1>
      <p className="text-sm text-stone-600 dark:text-stone-400">Riskiest first. Open an order by scanning its packing-slip QR, or click here.</p>
      <ul className="divide-y divide-stone-200 rounded-xl border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
        {q.map((o) => (
          <li key={o.id}>
            <Link href={`/intake/${o.qr_token}`} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-stone-100 dark:hover:bg-stone-900">
              <span><span className="font-medium">{o.name}</span> <span className="font-mono text-sm text-stone-500">{o.expected_grader} {o.expected_grade}</span></span>
              <span className="flex items-center gap-2 text-xs"><span className="text-stone-500">{o.status}</span><span className={`rounded-full px-2 py-0.5 ${TONE[o.risk]}`}>{RISK[o.risk]}</span></span>
            </Link>
          </li>
        ))}
        {!q.length && <li className="p-6 text-center text-stone-500">Nothing in flight.</li>}
      </ul>
    </div>
  );
}
