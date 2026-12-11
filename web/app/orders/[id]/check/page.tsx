"use client";
import Link from "next/link";
import { use, useState } from "react";
import Capture from "@/components/Capture";
import { FieldTable, QualityHints, VerdictBanner, useScan } from "@/components/ScanResult";

export default function Check({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [scanId, setScanId] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const data = useScan(scanId);
  const v = data?.verdict;

  async function seal() {
    const r = await fetch(`/api/orders/${id}/seal`, { method: "POST" });
    const d = await r.json();
    if (!r.ok) { setErr(d.error); return; }
    location.href = `/orders/${id}/slip`;
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3"><Link href="/orders" className="text-sm underline">← Orders</Link><h1 className="text-2xl font-semibold">Check before shipping</h1></div>
      {!scanId && <Capture orderId={id} stage="pre_ship" onDone={(r) => setScanId(r.scanId)} />}
      {scanId && !v && !data?.error && <p className="animate-pulse text-stone-600" role="status">Reading the label…</p>}
      {data?.error && <p role="alert" className="text-red-700">The reader failed: {data.error}</p>}
      {v && (
        <div className="space-y-4">
          <VerdictBanner verdict={v.verdict} />
          {v.verdict === "mismatch" && <p className="text-sm">Fix the order or pick the right coin, then scan again. Do not ship this coin against this order.</p>}
          {v.verdict === "review" && <p className="text-sm">One or more fields could not be read with confidence. You can still seal; the package is flagged so a person double-checks it on arrival. Better photos usually clear this up.</p>}
          <FieldTable rows={v.fields} />
          <QualityHints quality={data!.reading?.quality ?? null} />
          <div className="flex flex-wrap gap-3">
            <button onClick={() => { setScanId(null); setErr(""); }} className="rounded-lg bg-stone-200 px-4 py-2 text-sm dark:bg-stone-800">Scan again</button>
            {v.verdict !== "mismatch" && <button onClick={seal} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white">Seal and get packing slip</button>}
          </div>
          {err && <p role="alert" className="text-sm text-red-700">{err}</p>}
        </div>
      )}
    </div>
  );
}
