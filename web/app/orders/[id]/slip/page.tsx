"use client";
import QRCode from "qrcode";
import Link from "next/link";
import { use, useEffect, useState } from "react";

interface P { qr_token: string; manifest_sha256: string; sealed_at: string; flagged: boolean; status: string; expected_grader: string; expected_grade: string; expected_cert: string | null; name: string }

export default function Slip({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [p, setP] = useState<P | null>(null);
  const [qr, setQr] = useState("");
  const [msg, setMsg] = useState("");
  useEffect(() => {
    fetch(`/api/orders/${id}/packet`).then(async (r) => {
      const d = await r.json();
      if (!r.ok) { setMsg(d.error); return; }
      setP(d.packet);
      setQr(await QRCode.toDataURL(`${location.origin}/intake/${d.packet.qr_token}`, { margin: 1, width: 280 }));
    });
  }, [id]);
  async function ship() {
    const r = await fetch(`/api/orders/${id}/ship`, { method: "POST" });
    if (r.ok) setP((x) => x && { ...x, status: "shipped" }); else setMsg((await r.json()).error);
  }
  if (!p) return <p>{msg || "Loading…"}</p>;
  return (
    <div className="space-y-6">
      <div className="no-print flex items-center gap-3"><Link href="/orders" className="text-sm underline">← Orders</Link></div>
      <div className="max-w-md rounded-2xl border border-stone-300 p-6 dark:border-stone-700 print:border-black">
        <h1 className="text-xl font-semibold">Packing slip</h1>
        <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">Put this in the box. Staff scan the code on arrival.</p>
        <dl className="mt-4 space-y-1 text-sm">
          <div className="flex justify-between"><dt>Coin</dt><dd className="font-medium">{p.name}</dd></div>
          <div className="flex justify-between"><dt>Slab</dt><dd className="font-mono">{p.expected_grader} {p.expected_grade}</dd></div>
          <div className="flex justify-between"><dt>Cert</dt><dd className="font-mono">{p.expected_cert ?? "not recorded"}</dd></div>
          <div className="flex justify-between"><dt>Sealed</dt><dd>{new Date(p.sealed_at).toLocaleString()}</dd></div>
        </dl>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {qr && <img src={qr} alt="QR code for intake" className="mx-auto my-4 h-56 w-56" />}
        <p className="break-all text-center font-mono text-[10px] text-stone-500">sha256 {p.manifest_sha256}</p>
        {p.flagged && <p className="mt-3 rounded-lg bg-amber-100 px-3 py-2 text-xs text-amber-900">Flagged: some fields were unclear before shipping. Intake will double-check.</p>}
      </div>
      <div className="no-print flex gap-3">
        <button onClick={() => window.print()} className="rounded-lg bg-stone-900 px-4 py-2 text-sm text-white dark:bg-stone-100 dark:text-stone-900">Print / save as PDF</button>
        {p.status === "sealed" && <button onClick={ship} className="rounded-lg bg-stone-200 px-4 py-2 text-sm dark:bg-stone-800">Mark as shipped</button>}
        {p.status === "shipped" && <span className="self-center text-sm text-emerald-700">Shipped</span>}
        {msg && <span role="alert" className="self-center text-sm text-red-700">{msg}</span>}
      </div>
    </div>
  );
}
