/**
 * Field matcher, rule version 2.
 *
 * Plain rules, no model, so every verdict can be explained field by field.
 *
 *   1. Any field that disagrees with the order at high confidence -> mismatch.
 *   2. Otherwise, any required field that is unread or below the confidence
 *      threshold (or has an invalid format) -> review.
 *   3. Otherwise -> match.
 *
 * Version 2: an order may name no cert (it sells a coin and grade, not one slab). The cert is
 * then recorded before shipping, and intake checks the arriving slab against that record.
 *
 * The costly error is a false match (a wrong coin passes), so a disagreement
 * between the two readers must arrive here as LOW confidence, never as a
 * confident wrong value. That is the reconcile step's job (worker/preship).
 */

export const RULE_VERSION = 2;

/** Confidence at or above which a read value is trusted enough to call a mismatch. */
export const MISMATCH_MIN_CONF = 0.85;
/** Confidence at or above which a read value is trusted enough to call a match. */
export const MATCH_MIN_CONF = 0.85;

export type FieldName =
  | "grader"
  | "cert"
  | "grade"
  | "year"
  | "mintMark"
  | "denomination";

export const REQUIRED_FIELDS: readonly FieldName[] = [
  "grader",
  "cert",
  "grade",
  "year",
  "mintMark",
  "denomination",
];

export interface ReadField<T = string | number | null> {
  value: T;
  /** 0..1, produced by the reconcile step. */
  confidence: number;
}

/** What the pipeline read off the slab. Missing keys count as unread. */
export type Reading = Partial<Record<FieldName, ReadField>>;

/** What the seller said they are sending. */
export interface Expected {
  grader: "PCGS" | "NGC";
  /** null or "" means the order accepts any cert; the one read is recorded. */
  cert: string | null;
  /** Intake only: `cert` is the one recorded when the package was sealed. */
  certFromSeal?: boolean;
  /** Intake only: the order names no cert and none was recorded at sealing, so a person must look. */
  certNotRecorded?: boolean;
  /** Prefix + number, e.g. "MS 70", "PF 69". */
  grade: string;
  year: number;
  /** null or "" means no mint mark. */
  mintMark: string | null;
  /** Catalog value, e.g. "$1", "$50". */
  denomination: string;
  /** If true, a read of "P" is equivalent to no mint mark (modern Philadelphia). */
  philadelphiaIsUnmarked?: boolean;
}

export type FieldStatus = "match" | "mismatch" | "review";

export interface FieldResult {
  field: FieldName;
  status: FieldStatus;
  expected: string;
  read: string | null;
  confidence: number | null;
  reason: string;
}

export type Verdict = "match" | "mismatch" | "review";

export interface MatchResult {
  verdict: Verdict;
  ruleVersion: number;
  fields: FieldResult[];
}

// ---------- normalisation ----------

export function normGrader(v: unknown): string {
  const s = String(v ?? "").trim().toUpperCase();
  if (s.startsWith("PCGS")) return "PCGS";
  if (s.startsWith("NGC")) return "NGC";
  return s;
}

export function normCert(v: unknown): string {
  return String(v ?? "").replace(/\D/g, "");
}

/**
 * Cert number format by grader, on digits only.
 * PCGS: 7-8 digits.
 * NGC: serial + dash + coin number, e.g. 1536203-042 (10 digits) but older and
 * special-label (hoard) slabs are shorter, e.g. 37986-1 (6 digits). Seen on real labels.
 */
export function certFormatOk(grader: string, certDigits: string): boolean {
  if (grader === "PCGS") return /^\d{7,8}$/.test(certDigits);
  if (grader === "NGC") return /^\d{6,10}$/.test(certDigits);
  return false;
}

export function normGrade(v: unknown): string {
  const s = String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, " ").trim();
  const m = s.match(/^(MS|PF|PR|SP|AU|XF|EF|VF|F|VG|G|AG|FR|PO)\s*(\d{1,2})$/);
  if (!m) return s.replace(/\s+/g, " ");
  const prefix = m[1] === "PR" ? "PF" : m[1] === "EF" ? "XF" : m[1];
  return `${prefix} ${Number(m[2])}`;
}

export function normYear(v: unknown): string {
  const m = String(v ?? "").match(/\d{4}/);
  return m ? m[0] : "";
}

export function normMint(v: unknown, philadelphiaIsUnmarked = false): string {
  const s = String(v ?? "").trim().toUpperCase();
  if (s === "" || s === "NONE" || s === "NO MINT MARK" || s === "-") return "";
  if (philadelphiaIsUnmarked && s === "P") return "";
  return s;
}

export function normDenomination(v: unknown): string {
  const s = String(v ?? "").trim().toUpperCase().replace(/\s+/g, "");
  // NGC/PCGS shorthand: S$1 (silver dollar), G$10 (gold), C$1 etc. Metal letter is dropped.
  const m = s.match(/^(?:[A-Z]{1,2})?\$?(\d+(?:\.\d+)?)$/);
  if (m && (s.includes("$") || /^\d/.test(s))) return `$${Number(m[1])}`;
  const words: Record<string, string> = {
    "ONEDOLLAR": "$1", "DOLLAR": "$1", "HALFDOLLAR": "$0.5", "QUARTER": "$0.25",
    "DIME": "$0.1", "NICKEL": "$0.05", "CENT": "$0.01", "PENNY": "$0.01",
  };
  return words[s] ?? s;
}

// ---------- comparison ----------

function expectedNormalised(e: Expected): Record<FieldName, string> {
  return {
    grader: normGrader(e.grader),
    cert: normCert(e.cert),
    grade: normGrade(e.grade),
    year: normYear(e.year),
    mintMark: normMint(e.mintMark, e.philadelphiaIsUnmarked),
    denomination: normDenomination(e.denomination),
  };
}

function readNormalised(
  field: FieldName,
  value: string | number | null,
  e: Expected,
): string {
  switch (field) {
    case "grader": return normGrader(value);
    case "cert": return normCert(value);
    case "grade": return normGrade(value);
    case "year": return normYear(value);
    case "mintMark": return normMint(value, e.philadelphiaIsUnmarked);
    case "denomination": return normDenomination(value);
  }
}

function display(field: FieldName, s: string): string {
  return field === "mintMark" && s === "" ? "(none)" : s;
}

export function compareField(
  field: FieldName,
  expected: Expected,
  reading: Reading,
): FieldResult {
  const exp = expectedNormalised(expected)[field];
  const r = reading[field];

  // Mint mark is special: "no mark" is a legitimate read, distinct from "unread".
  const isUnread =
    !r || r.value === null || r.value === undefined ||
    (field !== "mintMark" && String(r.value).trim() === "");

  if (isUnread) {
    return {
      field, status: "review", expected: display(field, exp), read: null,
      confidence: r?.confidence ?? null, reason: "not read",
    };
  }

  const got = readNormalised(field, r.value, expected);
  const anyCert = field === "cert" && !exp;
  const says = field === "cert" && expected.certFromSeal ? "sealed record says" : "order says";
  const base = {
    field, expected: anyCert ? "any" : display(field, exp), read: display(field, got),
    confidence: r.confidence,
  };

  if (anyCert) {
    const grader = normGrader(reading.grader?.value ?? expected.grader);
    if (expected.certNotRecorded) return { ...base, status: "review", reason: "no cert was recorded at sealing" };
    if (!certFormatOk(grader, got)) return { ...base, status: "review", reason: `cert format invalid for ${grader}` };
    if (r.confidence < MATCH_MIN_CONF) {
      return { ...base, status: "review", reason: `read ${got} but only ${r.confidence.toFixed(2)} confident` };
    }
    return { ...base, status: "match", reason: "any cert accepted; recorded" };
  }

  if (got !== exp) {
    if (r.confidence >= MISMATCH_MIN_CONF) {
      return { ...base, status: "mismatch", reason: `read ${base.read}, ${says} ${base.expected}` };
    }
    return { ...base, status: "review", reason: `read ${base.read} but only ${r.confidence.toFixed(2)} confident` };
  }

  if (field === "cert") {
    const grader = normGrader(reading.grader?.value ?? expected.grader);
    if (!certFormatOk(grader, got)) {
      return { ...base, status: "review", reason: `cert format invalid for ${grader}` };
    }
  }

  if (r.confidence < MATCH_MIN_CONF) {
    return { ...base, status: "review", reason: `agrees but only ${r.confidence.toFixed(2)} confident` };
  }
  return { ...base, status: "match", reason: "agrees" };
}

export function matchOrder(expected: Expected, reading: Reading): MatchResult {
  const fields = REQUIRED_FIELDS.map((f) => compareField(f, expected, reading));
  let verdict: Verdict = "match";
  if (fields.some((f) => f.status === "mismatch")) verdict = "mismatch";
  else if (fields.some((f) => f.status === "review")) verdict = "review";
  return { verdict, ruleVersion: RULE_VERSION, fields };
}
