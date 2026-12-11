"use client";
import Link from "next/link";
import { use, useCallback, useEffect, useState } from "react";
import Capture from "@/components/Capture";
import { FieldTable, QualityHints, VerdictBanner, useScan } from "@/components/ScanResult";

interface Ev {
  order: { id: string; status: string; expected_grader: string; expected_grade: string; expected_cert: string | null; name: string };
  intakeScans: { id: string; status: string; verdict: string | null }[];
  packet: { manifest: { scan: { id: string }; verdict: { verdict: string; fieldResults: { field: string; status: string; read: string | null }[] }; flaggedForReview: boolean; images: { role: string; sha256: string; storedSha256: string | null }[] }; manifestSha256: string; sealedAt: string; verified: boolean };
}

export default function Compare({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [ev, setEv] = useState<Ev | null>(null);
  const [scanId, setScanId] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [reason, setReason] = useState("");
  const data = useScan(scanId);
  const load = useCallback(async () => {
    const r = await fetch(`/api/evidence/${token}`);
    const d = await r.json();
    if (!r.ok) { if (r.status === 401 || r.status === 403) location.href = "/login"; else setMsg(d.error); return; }
    setEv(d);
  }, [token]);
  useEffect(() => { load(); }, [load]);

  async function receive() { const r = await fetch(`/api/evidence/${token}/receive`, { method: "POST" }); if (r.ok) load(); else setMsg((await r.json()).error); }
  async function decide(decision: "pass" | "fail") {
    const r = await fetch(`/api/scans/${scanId}/decision`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision, reason }) });
    const d = await r.json();
    if (!r.ok) { setMsg(d.issues?.[0]?.message ?? d.error); return; }
    setMsg(""); load();
  }

  if (!ev) return <p>{msg || "Loading…"}</p>;
  const { order, packet } = ev;
  const sellerScan = packet.manifest.scan.id;
  const v = data?.verdict;
  const final = ["passed", "failed"].includes(order.status);

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3"><Link href="/intake" className="text-sm underline">← Queue</Link><h1 className="text-2xl font-semibold">{order.name}</h1><span className="rounded-full bg-stone-200 px-2 py-0.5 text-xs dark:bg-stone-800">{order.status}</span></div>
      <div className="grid gap-4 rounded-xl border border-stone-200 p-4 text-sm dark:border-stone-800 sm:grid-cols-3">
        <div><div className="text-stone-500">Order says</div><div className="font-mono">{order.expected_grader} {order.expected_grade} · {order.expected_cert ?? `any cert (sealed: ${packet.manifest.verdict.fieldResults.find((f) => f.field === "cert" && f.status === "match")?.read ?? "not recorded"})`}</div></div>
        <div><div className="text-stone-500">Seller&apos;s pre-ship verdict</div><div className="font-medium">{packet.manifest.verdict.verdict}{packet.manifest.flaggedForReview && " (flagged)"}</div></div>
        <div><div className="text-stone-500">Evidence seal</div><div className={packet.verified ? "text-emerald-700" : "font-semibold text-red-700"}>{packet.verified ? "hash verified" : "HASH DOES NOT VERIFY"}</div><div className="break-all font-mono text-[10px] text-stone-500">{packet.manifestSha256}</div></div>
      </div>

      <section>
        <h2 className="mb-2 font-semibold">Seller&apos;s photos (before shipping)</h2>
        <div className="grid grid-cols-3 gap-3">
          {["front", "back", "label"].map((r) => (
            // eslint-disable-next-line @next/next/no-img-element
            <figure key={r}><img src={`/api/photos/${sellerScan}/${r}`} alt={`seller ${r}`} className="aspect-[3/4] w-full rounded-lg border border-stone-200 object-cover dark:border-stone-800" /><figcaption className="mt-1 text-xs text-stone-500">{r}</figcaption></figure>
          ))}
        </div>
      </section>

      {["sealed", "shipped"].includes(order.status) && <button onClick={receive} className="rounded-lg bg-stone-900 px-4 py-2 text-sm text-white dark:bg-stone-100 dark:text-stone-900">Package arrived: start intake check</button>}

      {order.status === "received" && !scanId && <section><h2 className="mb-2 font-semibold">Photograph the coin on arrival</h2><Capture orderId={order.id} stage="intake" onDone={(r) => setScanId(r.scanId)} /></section>}
      {scanId && !v && !data?.error && <p className="animate-pulse text-stone-600" role="status">Reading the label…</p>}
      {data?.error && <p role="alert" className="text-red-700">The reader failed: {data.error}</p>}

      {v && (
        <section className="space-y-4">
          <h2 className="font-semibold">Arrival check</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            {["front", "back", "label"].map((r) => (
              // eslint-disable-next-line @next/next/no-img-element
              <figure key={r}><img src={`/api/photos/${scanId}/${r}`} alt={`arrival ${r}`} className="aspect-[3/4] w-full rounded-lg border border-stone-200 object-cover dark:border-stone-800" /><figcaption className="mt-1 text-xs text-stone-500">arrival {r}</figcaption></figure>
            ))}
          </div>
          <VerdictBanner verdict={v.verdict} />
          <FieldTable rows={v.fields} />
          <QualityHints quality={data!.reading?.quality ?? null} />
          {order.status === "received" && (
            <div className="space-y-2 rounded-xl border border-stone-200 p-4 dark:border-stone-800">
              <label className="block text-sm font-medium">Decision reason (required)<textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} className="mt-1 w-full rounded-lg border border-stone-300 bg-transparent p-2 dark:border-stone-700" /></label>
              <div className="flex gap-3">
                <button onClick={() => decide("pass")} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm text-white">Pass to verification</button>
                <button onClick={() => decide("fail")} className="rounded-lg bg-red-700 px-4 py-2 text-sm text-white">Fail the order</button>
              </div>
            </div>
          )}
        </section>
      )}
      {final && <p className="rounded-lg bg-stone-100 p-3 text-sm dark:bg-stone-900">Decision recorded: <strong>{order.status}</strong>.</p>}
      {msg && <p role="alert" className="text-sm text-red-700">{msg}</p>}
    </div>
  );
}
