"use client";
import { useEffect, useState } from "react";

export interface FieldRow { field: string; status: "match" | "mismatch" | "review"; expected: string; read: string | null; confidence: number | null; reason: string }
export interface ScanData {
  scan: { id: string; status: string; stage: string };
  reading: { model: string; fields: Record<string, unknown>; confidence: Record<string, number>; quality: Record<string, { ok: boolean; hints: string[] }> | null; latencyMs: number } | null;
  verdict: { verdict: "match" | "mismatch" | "review"; ruleVersion: number; fields: FieldRow[] } | null;
  error: string | null;
}

const LABELS: Record<string, string> = { grader: "Grader", cert: "Cert number", grade: "Grade", year: "Year", mintMark: "Mint mark", denomination: "Denomination" };
const chip = { match: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200", mismatch: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200", review: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200" };

/** Polls a scan until the verdict lands, then renders the field-by-field comparison. */
export function useScan(scanId: string | null) {
  const [data, setData] = useState<ScanData | null>(null);
  useEffect(() => {
    if (!scanId) return;
    let stop = false;
    const tick = async () => {
      const r = await fetch(`/api/scans/${scanId}`);
      if (!r.ok) return;
      const d: ScanData = await r.json();
      if (stop) return;
      setData(d);
      if (!d.verdict && !d.error) setTimeout(tick, 1500);
    };
    tick();
    return () => { stop = true; };
  }, [scanId]);
  return data;
}

export function VerdictBanner({ verdict }: { verdict: "match" | "mismatch" | "review" }) {
  const text = { match: "Matches the order", mismatch: "Does not match the order", review: "Needs a human look" }[verdict];
  return <div className={`rounded-xl px-4 py-3 text-lg font-semibold ${chip[verdict]}`}>{text}</div>;
}

export function FieldTable({ rows }: { rows: FieldRow[] }) {
  return (
    <table className="w-full text-sm">
      <thead><tr className="text-left text-stone-500"><th className="py-1 pr-3">Field</th><th className="pr-3">Order says</th><th className="pr-3">Photo says</th><th className="pr-3">Confidence</th><th>Result</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.field} className="border-t border-stone-200 dark:border-stone-800 align-top">
            <td className="py-2 pr-3 font-medium">{LABELS[r.field] ?? r.field}</td>
            <td className="pr-3 font-mono">{r.expected}</td>
            <td className={`pr-3 font-mono ${r.status === "mismatch" ? "text-red-700 dark:text-red-300" : ""}`}>{r.read ?? "—"}</td>
            <td className="pr-3 tabular-nums">{r.confidence == null ? "—" : r.confidence.toFixed(2)}</td>
            <td><span className={`rounded-full px-2 py-0.5 text-xs font-medium ${chip[r.status]}`}>{r.status}</span><div className="mt-1 text-xs text-stone-500">{r.reason}</div></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function QualityHints({ quality }: { quality: NonNullable<ScanData["reading"]>["quality"] }) {
  const hints = Object.entries(quality ?? {}).flatMap(([role, q]) => q.hints.map((h) => `${role}: ${h}`));
  if (!hints.length) return null;
  return (
    <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/40">
      <div className="font-medium">Retake suggestions</div>
      <ul className="mt-1 list-disc pl-5">{hints.map((h) => <li key={h}>{h}</li>)}</ul>
    </div>
  );
}
