"use client";
import { useRef, useState } from "react";

const STEPS = [
  { role: "front", title: "Slab front", hint: "Whole holder in frame, label at the top, straight on." },
  { role: "back", title: "Slab back", hint: "Flip it over. Same framing, no hand covering the holder." },
  { role: "label", title: "Label close-up", hint: "Fill the frame with the label. Tilt slightly to avoid glare." },
] as const;

export type CaptureResult = { scanId: string };

/** Three guided photos -> signed uploads -> complete. Photos go straight to the upload URL, not through the API. */
export default function Capture({ orderId, stage, onDone }: { orderId: string; stage: "pre_ship" | "intake"; onDone: (r: CaptureResult) => void }) {
  const [files, setFiles] = useState<Record<string, File>>({});
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const refs = useRef<Record<string, HTMLInputElement | null>>({});
  const ready = STEPS.every((s) => files[s.role]);

  async function submit() {
    setErr(""); setBusy("Starting…");
    try {
      const start = await fetch("/api/scans", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ orderId, stage }) });
      const s = await start.json();
      if (!start.ok) throw new Error(s.error ?? "could not start the scan");
      for (const step of STEPS) {
        setBusy(`Uploading ${step.title.toLowerCase()}…`);
        const put = await fetch(s.uploadUrls[step.role], { method: "PUT", body: files[step.role] });
        if (!put.ok) throw new Error(`${step.title}: ${(await put.json().catch(() => ({}))).error ?? put.status}`);
      }
      setBusy("Submitting…");
      const done = await fetch(`/api/scans/${s.scanId}/complete`, { method: "POST" });
      if (!done.ok) throw new Error((await done.json()).error ?? "could not submit");
      onDone({ scanId: s.scanId });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="space-y-4">
      <ol className="grid gap-3 sm:grid-cols-3">
        {STEPS.map((s, i) => {
          const f = files[s.role];
          return (
            <li key={s.role} className="rounded-xl border border-stone-300 dark:border-stone-700 p-3">
              <div className="text-sm font-medium">{i + 1}. {s.title}</div>
              <p className="mt-1 text-xs text-stone-500">{s.hint}</p>
              <div className="relative mt-2 aspect-[3/4] overflow-hidden rounded-lg border-2 border-dashed border-stone-300 dark:border-stone-600">
                {f ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={URL.createObjectURL(f)} alt={s.title} className="h-full w-full object-cover" />
                ) : (
                  <div className="grid h-full place-items-center text-xs text-stone-400">
                    <div className="h-4/5 w-3/5 rounded-xl border border-stone-400/60" aria-hidden />
                  </div>
                )}
              </div>
              <input
                ref={(el) => { refs.current[s.role] = el; }} type="file" accept="image/jpeg,image/png" capture="environment" hidden
                onChange={(e) => { const file = e.target.files?.[0]; if (file) setFiles((p) => ({ ...p, [s.role]: file })); }}
              />
              <button type="button" onClick={() => refs.current[s.role]?.click()}
                className="mt-2 w-full rounded-lg bg-stone-200 px-3 py-2 text-sm hover:bg-stone-300 dark:bg-stone-800 dark:hover:bg-stone-700">
                {f ? "Retake" : "Take or choose photo"}
              </button>
            </li>
          );
        })}
      </ol>
      {err && <p role="alert" className="rounded-lg bg-red-100 px-3 py-2 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{err}</p>}
      <button type="button" disabled={!ready || !!busy} onClick={submit}
        className="rounded-lg bg-stone-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-stone-100 dark:text-stone-900">
        {busy || "Check this coin"}
      </button>
    </div>
  );
}
