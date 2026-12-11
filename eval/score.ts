/**
 * Score readings with the real matcher and write eval/REPORT.md.
 *
 *   node eval/score.ts            (Node >= 22.18 strips types natively)
 *
 * Reported separately by source (real vs synthetic) and degradation level,
 * never pooled: synthetic labels flatter OCR, and only real photos are the
 * headline.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  MATCH_MIN_CONF,
  type Expected,
  type FieldName,
  type Reading,
  REQUIRED_FIELDS,
  RULE_VERSION,
  matchOrder,
  normCert,
  normDenomination,
  normGrade,
  normGrader,
  normMint,
  normYear,
} from "../matcher/src/matcher.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
import { DIMENSIONS, reliability, strataOf } from "./strata.ts";

// usage: node eval/score.ts [readings.json] [report.md]   (paths relative to the repo root)
const READINGS = process.argv[2] ?? "eval/out/readings.json";
const REPORT = process.argv[3] ?? "eval/REPORT.md";
const rows: Row[] = JSON.parse(readFileSync(join(ROOT, READINGS), "utf8"));

interface Truth { grader: string; cert: string; grade: string; year: number; mintMark: string; denomination: string }
interface PhoneParams {
  fill: number; glare: number; stripe: number; defocus: number; motion: number; smear: boolean;
  exposure: number; out_size: [number, number]; messenger: unknown | null; jpeg: number;
}
interface Row {
  dataset: string; file: string; source: string; level: string; truth: Truth | null; note?: string;
  image_size?: [number, number] | null; view_hint?: string; label_status?: string; split?: string;
  base_file?: string; base_dataset?: string; phone_params?: PhoneParams;
  result: {
    ok: boolean; error?: string; latency_ms?: number;
    quality?: { ok: boolean; hints: string[] };
    fields?: Record<string, { value: string | number | null; confidence: number; sources: string[] }>;
  };
}

const NORM: Record<FieldName, (v: unknown) => string> = {
  grader: normGrader, cert: normCert, grade: normGrade, year: normYear,
  mintMark: (v) => normMint(v), denomination: normDenomination,
};

const toReading = (r: Row): Reading => {
  const out: Reading = {};
  for (const f of REQUIRED_FIELDS) {
    const x = r.result.fields?.[f];
    if (x) out[f] = { value: x.value, confidence: x.confidence };
  }
  return out;
};
const toExpected = (t: Truth): Expected => ({ ...t, mintMark: t.mintMark || null });

// ---- seeded mismatches: one field wrong at a time -------------------------------
function perturb(t: Truth, f: FieldName): Truth {
  const n: Truth = { ...t };
  switch (f) {
    case "year": n.year = t.year + 1; break;
    case "grade": {
      const m = t.grade.match(/^([A-Z]+) (\d+)$/)!;
      const num = Number(m[2]);
      n.grade = `${m[1]} ${num >= 70 ? num - 1 : num + 1}`; break;
    }
    case "mintMark": n.mintMark = t.mintMark === "" ? "S" : ""; break;
    case "cert": {
      const d = t.cert.split("");
      for (let i = d.length - 2; i >= 0; i--) if (d[i] !== d[i + 1]) { [d[i], d[i + 1]] = [d[i + 1]!, d[i]!]; break; }
      n.cert = d.join(""); break;
    }
    case "denomination": n.denomination = t.denomination === "$1" ? "$5" : "$1"; break;
    case "grader": n.grader = t.grader === "PCGS" ? "NGC" : "PCGS"; break;
  }
  return n;
}

// ---- stats helpers --------------------------------------------------------------
const pct = (a: number, b: number) => (b === 0 ? "n/a" : `${((100 * a) / b).toFixed(1)}%`);
const quantile = (xs: number[], q: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
};
/** 95% Wilson interval for k/n, as "lo–hi%". Rule-of-three bound when k = 0. */
function wilson(k: number, n: number): string {
  if (n === 0) return "n/a";
  const z = 1.96, p = k / n, d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return `${(100 * Math.max(0, c - h)).toFixed(1)}–${(100 * Math.min(1, c + h)).toFixed(1)}%`;
}

type Group = { name: string; rows: Row[] };
const groups = (): Group[] => {
  const keys = new Map<string, Row[]>();
  for (const r of rows) {
    if (!r.truth) continue;
    for (const k of [`${r.source}`, `${r.source}/${r.level}`]) (keys.get(k) ?? keys.set(k, []).get(k)!).push(r);
  }
  return [...keys].sort(([a], [b]) => a.localeCompare(b)).map(([name, rs]) => ({ name, rows: rs }));
};

const failures: unknown[] = [];

function fieldTable(g: Group): string {
  const lines = ["| field | exact | 95% CI | confident & wrong |", "|---|---|---|---|"];
  for (const f of REQUIRED_FIELDS) {
    let ok = 0, confWrong = 0, n = 0;
    for (const r of g.rows) {
      n++;
      const x = r.result.fields?.[f];
      const truth = NORM[f](f === "year" ? r.truth![f] : r.truth![f]);
      const got = x && x.value !== null ? NORM[f](x.value) : null;
      const right = got === truth;
      if (right) ok++;
      else if (x && x.value !== null && x.confidence >= MATCH_MIN_CONF) {
        confWrong++;
        failures.push({ file: r.file, level: r.level, field: f, truth, got, conf: x.confidence });
      }
    }
    lines.push(`| ${f} | ${pct(ok, n)} (${ok}/${n}) | ${wilson(ok, n)} | ${confWrong} |`);
  }
  return lines.join("\n");
}

function verdicts(g: Group) {
  let n = 0, match = 0, review = 0, mismatch = 0, quality = 0;
  for (const r of g.rows) {
    n++;
    if (r.result.quality && !r.result.quality.ok) quality++;
    const v = matchOrder(toExpected(r.truth!), toReading(r)).verdict;
    if (v === "match") match++; else if (v === "review") review++; else mismatch++;
  }
  return { n, match, review, mismatch, quality };
}

function seeded(g: Group, sink: unknown[] = failures) {
  let n = 0, caught = 0, review = 0, falseMatch = 0;
  for (const r of g.rows) {
    const reading = toReading(r);
    for (const f of REQUIRED_FIELDS) {
      n++;
      const v = matchOrder(toExpected(perturb(r.truth!, f)), reading).verdict;
      if (v === "mismatch") caught++; else if (v === "review") review++;
      else {
        falseMatch++;
        sink.push({ file: r.file, level: r.level, seededField: f, verdict: "FALSE MATCH" });
      }
    }
  }
  return { n, caught, review, falseMatch };
}

// ---- report ---------------------------------------------------------------------
const out: string[] = [];
const lat = rows.map((r) => r.result.latency_ms).filter((x): x is number => typeof x === "number");
const errors = rows.filter((r) => !r.result.ok);
out.push(`# Eval report`, "",
  `Rule version ${RULE_VERSION}. Match/mismatch confidence threshold ${MATCH_MIN_CONF}. ${rows.length} images read, ${errors.length} reader errors.`,
  "", "Real and synthetic results are never pooled. Synthetic labels are rendered in fonts and layouts the pipeline was developed against, so they flatter it; the real set is the number to quote, and it is small.", "");

const gs = groups();
out.push("## Verdict on the correct order", "",
  "Each image is checked against its own true order. `mismatch` here is a false alarm; `review` sends it to a person.", "",
  "| group | n | match | review | false alarm | quality-gate flagged |", "|---|---|---|---|---|---|");
for (const g of gs) {
  const v = verdicts(g);
  out.push(`| ${g.name} | ${v.n} | ${pct(v.match, v.n)} | ${pct(v.review, v.n)} | ${pct(v.mismatch, v.n)} | ${pct(v.quality, v.n)} |`);
}

out.push("", "## Seeded wrong orders (the headline)", "",
  "Each image is checked against orders wrong by exactly one field: year +1, grade ±1, mint mark added/removed, two cert digits transposed, wrong denomination, wrong grader. **False match** (a wrong coin passes) is the costly error; target zero. With zero observed, the 95% upper bound on the per-slab false-match rate is about 3/slabs (rule of three), shown below. Under 30 slabs no bound is claimed.", "",
  "| group | wrong orders | mismatch caught | sent to review | **false match** | false-match 95% upper bound |", "|---|---|---|---|---|---|");
for (const g of gs) {
  const s = seeded(g);
  // The wrong orders made from one slab share its photo and reading, so they are not independent
  // trials. The bound uses distinct slabs; counting wrong orders would overstate the evidence.
  const slabs = new Set(g.rows.map((r) => `${r.truth!.grader}:${r.truth!.cert}`)).size;
  const ub = s.falseMatch > 0 ? "see failures" : slabs < 30 ? `none (${slabs} slabs)` : `< ${(300 / slabs).toFixed(1)}% (${slabs} slabs)`;
  out.push(`| ${g.name} | ${s.n} | ${pct(s.caught, s.n)} | ${pct(s.review, s.n)} | **${s.falseMatch}** (${pct(s.falseMatch, s.n)}) | ${ub} |`);
}
out.push("", "Caught + review + false match = 100%. A wrong order that lands in review still stops the box from being sealed as a match.");

out.push("", "## Per-field reading accuracy", "",
  "`exact`: the read value equals the truth, regardless of confidence. `confident & wrong`: wrong value at or above the match threshold, the dangerous kind.", "");
for (const g of gs) out.push(`### ${g.name}`, "", fieldTable(g), "");

// ---- calibration: does a stated confidence mean what it says? ------------------
{
  const bins = [[0, 0.5], [0.5, 0.7], [0.7, 0.85], [0.85, 0.95], [0.95, 1.01]] as const;
  for (const source of [...new Set(rows.filter((r) => r.truth).map((r) => r.source))].sort()) {
    const rs = rows.filter((r) => r.truth && r.source === source);
    if (!rs.length) continue;
    out.push(`## Calibration (${source})`, "",
      "Every field read, bucketed by stated confidence. If calibration holds, accuracy rises with the bucket. The match threshold sits at 0.85.", "",
      "| confidence | reads | accurate | 95% CI |", "|---|---|---|---|");
    for (const [lo, hi] of bins) {
      let n = 0, ok = 0;
      for (const r of rs) for (const f of REQUIRED_FIELDS) {
        const x = r.result.fields?.[f];
        if (!x || x.value === null || x.confidence < lo || x.confidence >= hi) continue;
        n++;
        if (NORM[f](x.value) === NORM[f](r.truth![f])) ok++;
      }
      out.push(`| ${lo.toFixed(2)}–${Math.min(hi, 1).toFixed(2)} | ${n} | ${pct(ok, n)} | ${wilson(ok, n)} |`);
    }
    out.push("");
  }
}

const negs = rows.filter((r) => r.truth === null);
if (negs.length) {
  let bad = 0;
  out.push("## Negative cases (no readable label)", "",
    "Photos with no usable PCGS/NGC grade label (back of a holder, a bare coin, a non-standard holder, a promotional sample label). Each lists the fields that must NOT reach match confidence; passing means none do.", "",
    "| file | fields at/above threshold | passed |", "|---|---|---|");
  for (const r of negs) {
    const must = (r as Row & { must_not_read?: FieldName[] }).must_not_read ?? REQUIRED_FIELDS;
    const hi = must.filter((f) => (r.result.fields?.[f]?.confidence ?? 0) >= MATCH_MIN_CONF && r.result.fields?.[f]?.value != null);
    const pass = hi.length === 0;
    if (!pass) bad++;
    out.push(`| ${r.file.split("/").pop()} | ${hi.join(", ") || "none"} | ${pass ? "yes" : "**no**"} |`);
  }
  out.push("", `${negs.length - bad}/${negs.length} negatives passed.`);
}

// ---- stratified results: where does it fail? -----------------------------------
const isPhone = (r: Row) => r.source.endsWith("+phone");
const isSynth = (r: Row) => r.source.startsWith("synthetic");
const verdictOf = (r: Row) => matchOrder(toExpected(r.truth!), toReading(r)).verdict;

function confidentWrongFields(g: Group): number {
  let n = 0;
  for (const r of g.rows) for (const f of REQUIRED_FIELDS) {
    const x = r.result.fields?.[f];
    if (x && x.value !== null && x.confidence >= MATCH_MIN_CONF && NORM[f](x.value) !== NORM[f](r.truth![f])) n++;
  }
  return n;
}

{
  const real = rows.filter((r) => r.truth && !isPhone(r) && !isSynth(r));
  if (real.length) {
    const tagged = real.map((r) => ({ r, s: strataOf(r) }));
    out.push("", "## Stratified results (real photos)", "",
      `Real photos only: ${real.length} labeled photos, not synthetic and not phone-degraded. Each table slices the same photos one way, so a photo appears once per table. A stratum under 30 photos is flagged: its percentages are indicative, not a claim.`, "",
      "**Policy.** Tune rules and thresholds on `split = dev` only. Quote the `test` split. The split is a hash of grader+cert, so one slab never lands in both. Until a rule change has been made without looking at `test`, no number below is a held-out result.", "");
    for (const dim of DIMENSIONS) {
      const by = new Map<string, Row[]>();
      for (const { r, s } of tagged) if (s[dim]) (by.get(s[dim]!) ?? by.set(s[dim]!, []).get(s[dim]!)!).push(r);
      if (!by.size) continue;
      out.push(`### By ${dim}`, "",
        "| stratum | photos | match | 95% CI | review | false alarm | wrong orders tried | **false match** | confident & wrong fields | note |",
        "|---|---|---|---|---|---|---|---|---|---|");
      for (const [name, rs] of [...by].sort(([a], [b]) => a.localeCompare(b))) {
        const g: Group = { name, rows: rs };
        const v = verdicts(g);
        const sd = seeded(g, []);
        out.push(`| ${name} | ${v.n} | ${pct(v.match, v.n)} | ${wilson(v.match, v.n)} | ${pct(v.review, v.n)} | ${pct(v.mismatch, v.n)} | ${sd.n} | **${sd.falseMatch}** | ${confidentWrongFields(g)} | ${reliability(v.n)} |`);
      }
      out.push("");
    }
    if (tagged.some(({ s }) => s["label status"])) {
      out.push("Labels marked `disputed` or `unconfirmed` may themselves be wrong; a miss there is not necessarily a reader error. Read the `corroborated` and `audited_ok` rows as the cleanest estimate.", "");
    }
  }
}

// ---- robustness: the same slabs, made to look like phone photos ------------------
{
  const phone = rows.filter((r) => r.truth && isPhone(r));
  if (phone.length) {
    const key = (ds: string, f: string) => `${ds.split("/").pop()}|${f}`;
    const base = new Map<string, Row>();
    for (const r of rows) if (r.truth && !isPhone(r) && !isSynth(r)) base.set(key(r.dataset, r.file), r);
    const levels = [...new Set(phone.map((r) => r.level))];
    out.push("", "## Robustness to phone-style photos", "",
      "Each real photo above, degraded by `worker/preship/phone.py` at four severities (framing, tilt, glare, blur, low light, noise, compression). These are a guess at phone photos, not a measurement of them: only real phone photos can decide whether the presets are about right. Never pooled with real results.", "");
    out.push("### Retention: of slabs the clean photo matched, how many still match", "",
      "| level | variants | still match | to review | false alarm | retention (95% CI) |", "|---|---|---|---|---|---|");
    const baseMatch = [...base.values()].filter((b) => verdictOf(b) === "match").length;
    out.push(`| clean (baseline) | ${base.size} slabs | ${baseMatch} | | | |`);
    for (const lv of levels) {
      let n = 0, keep = 0, rev = 0, fa = 0;
      for (const r of phone.filter((x) => x.level === lv)) {
        const b = base.get(`${r.base_dataset}|${r.base_file}`);
        if (!b || verdictOf(b) !== "match") continue;
        n++;
        const v = verdictOf(r);
        if (v === "match") keep++; else if (v === "review") rev++; else fa++;
      }
      out.push(`| ${lv} | ${n} | ${keep} | ${rev} | ${fa} | ${pct(keep, n)} (${wilson(keep, n)}) |`);
    }
    out.push("", "Retention is conditioned on the clean photo matching, so it isolates what the degradation costs. Slabs the clean photo already failed are excluded here and appear in the verdict tables above.", "");

    const px = phone.filter((r) => r.phone_params);
    if (px.length) {
      const P = (r: Row) => r.phone_params!;
      const factors: [string, (r: Row) => boolean][] = [
        ["slab fills under half the frame", (r) => P(r).fill < 0.5],
        ["strong glare blob (>= 0.5)", (r) => P(r).glare >= 0.5],
        ["window-reflection stripe", (r) => P(r).stripe > 0],
        ["defocus blur >= 2 px", (r) => P(r).defocus >= 2],
        ["motion blur", (r) => P(r).motion > 0],
        ["noise smoothing (smeared text)", (r) => P(r).smear],
        ["dark exposure (< 0.65)", (r) => P(r).exposure < 0.65],
        ["short side under 1000 px", (r) => Math.min(...P(r).out_size) < 1000],
        ["messaging-app recompress", (r) => P(r).messenger != null],
      ];
      out.push("### What goes with failure", "",
        "Match rate on the correct order, with and without each degradation. Factors co-occur and come from only a few base slabs, so this points at where to look; it does not prove a cause.", "",
        "| degradation | photos with it | match | photos without | match |", "|---|---|---|---|---|");
      for (const [name, pred] of factors) {
        const w = px.filter(pred), wo = px.filter((r) => !pred(r));
        const m = (xs: Row[]) => xs.filter((r) => verdictOf(r) === "match").length;
        out.push(`| ${name} | ${w.length} | ${pct(m(w), w.length)} | ${wo.length} | ${pct(m(wo), wo.length)} |`);
      }
      out.push("");
    }
  }
}

out.push("", "## Latency", "",
  `Reader only (no network model call yet): p50 ${quantile(lat, 0.5)} ms, p95 ${quantile(lat, 0.95)} ms over ${lat.length} images. Model cost per scan: n/a (model reader not enabled in this run).`);
if (errors.length) out.push("", "## Reader errors", "", ...errors.slice(0, 10).map((e) => `- ${e.file}: ${e.result.error}`));

writeFileSync(join(ROOT, REPORT), out.join("\n") + "\n");
writeFileSync(join(ROOT, READINGS.replace(/readings([^/]*)\.json$/, "failures$1.json")), JSON.stringify(failures, null, 1));
console.log(out.join("\n"));
