/**
 * Strata for the eval report: which slice of coins/photos a result belongs to.
 *
 * Every function here is pure and works from the row alone, so any labeled dataset (Commons, the
 * scraped set, real phone photos) slots in with no extra metadata. Optional row fields
 * (`image_size`, `view_hint`, `label_status`) add dimensions when present.
 *
 * Why strata: one pooled accuracy number hides that, say, MS67+ coins or 1800s dates or 800 px
 * photos fail far more often than the average. And a stratum with few photos cannot support a claim,
 * so every table flags small n instead of printing a confident-looking percentage.
 */
import { createHash } from "node:crypto";

export const MIN_N = 30; // below this a stratum is "indicative only"
export const TEST_PCT = 20; // must equal eval/qc/qc.py split_of's default

export interface StrataTruth {
  grader: string; cert: string; grade: string; year: number; mintMark: string; denomination: string;
}
export interface StrataRow {
  truth: StrataTruth | null;
  source: string;
  image_size?: [number, number] | null;
  view_hint?: string;
  label_status?: string; // corroborated | unconfirmed | disputed | audited_ok (from eval/qc)
  split?: string; // explicit override; otherwise derived from grader+cert
}

/** Dev/test by slab, identical to eval/qc/qc.py split_of (checked by a shared fixture in the tests). */
export function splitOf(grader: string, cert: string, testPct = TEST_PCT): "dev" | "test" {
  const h = parseInt(createHash("sha256").update(`${grader}:${cert}`).digest("hex").slice(0, 8), 16) % 100;
  return h < testPct ? "test" : "dev";
}

export function gradeBand(grade: string): string {
  const m = /^([A-Z]+) (\d+)$/.exec(grade);
  if (!m) return "other";
  const pre = m[1]!, n = Number(m[2]);
  if (pre === "MS") return n <= 62 ? "MS 60-62" : n <= 64 ? "MS 63-64" : n <= 66 ? "MS 65-66" : "MS 67+";
  if (pre === "PF" || pre === "PR") return n <= 64 ? "PF 60-64" : n <= 67 ? "PF 65-67" : "PF 68+";
  return "circulated (AU/XF/other)";
}

export function eraOf(year: number): string {
  return year < 1900 ? "pre-1900" : year < 1965 ? "1900-1964" : "1965+";
}

export function denomBand(d: string): string {
  switch (d) {
    case "$1": return "dollar";
    case "$0.5": case "$0.25": case "$0.1": return "half/quarter/dime";
    case "$0.05": case "$0.01": return "cent/nickel";
    case "$2.5": case "$3": case "$5": case "$10": case "$20": case "$25": case "$50": return "gold";
    default: return "other";
  }
}

export function resolutionBand(size: [number, number]): string {
  const s = Math.min(size[0], size[1]);
  return s < 600 ? "<600 px" : s < 1200 ? "600-1199 px" : s < 1800 ? "1200-1799 px" : "1800+ px";
}

/** Dimension -> stratum label. Dimensions with no data for this row are omitted. */
export function strataOf(r: StrataRow): Record<string, string> {
  const out: Record<string, string> = {};
  const t = r.truth;
  if (!t) return out;
  out["grader"] = t.grader;
  out["grade band"] = gradeBand(t.grade);
  out["era"] = eraOf(t.year);
  out["denomination"] = denomBand(t.denomination);
  out["mint mark"] = t.mintMark === "" ? "none" : "has mint mark";
  out["split"] = r.split ?? splitOf(t.grader, t.cert);
  if (r.image_size) out["resolution"] = resolutionBand(r.image_size);
  if (r.view_hint) out["view"] = r.view_hint;
  if (r.label_status) out["label status"] = r.label_status;
  return out;
}

/** "ok" when the stratum can carry a claim, else a flag for the table. */
export const reliability = (n: number): string => (n >= MIN_N ? "" : `n<${MIN_N}: indicative only`);

/** Dimensions in a stable display order. */
export const DIMENSIONS = ["grader", "grade band", "era", "denomination", "mint mark", "resolution", "view", "label status", "split"];
