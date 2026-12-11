import { test } from "node:test";
import assert from "node:assert/strict";
import { denomBand, eraOf, gradeBand, MIN_N, reliability, resolutionBand, splitOf, strataOf } from "./strata.ts";

// Expected values come from eval/qc/qc.py split_of (run once, pinned here): the two must never drift.
test("splitOf agrees with the Python QC implementation", () => {
  const py: [string, string, string][] = [
    ["PCGS", "04355430", "dev"], ["NGC", "1536203042", "dev"], ["PCGS", "12345678", "dev"],
    ["NGC", "2034618097", "dev"], ["PCGS", "16515504", "test"], ["NGC", "37986001", "dev"],
    ["PCGS", "00000001", "dev"], ["NGC", "1234567890", "dev"], ["PCGS", "99999999", "dev"], ["NGC", "5550123", "dev"],
  ];
  for (const [g, c, want] of py) assert.equal(splitOf(g, c), want, `${g}:${c}`);
});

test("split is about 20% test and depends on grader as well as cert", () => {
  let test = 0;
  for (let i = 0; i < 5000; i++) if (splitOf("PCGS", String(10_000_000 + i)) === "test") test++;
  assert.ok(test > 800 && test < 1200, `test share ${test}/5000`);
  assert.notEqual(
    Array.from({ length: 200 }, (_, i) => splitOf("PCGS", String(i))).join(),
    Array.from({ length: 200 }, (_, i) => splitOf("NGC", String(i))).join(),
  );
});

test("grade bands", () => {
  assert.equal(gradeBand("MS 61"), "MS 60-62");
  assert.equal(gradeBand("MS 64"), "MS 63-64");
  assert.equal(gradeBand("MS 66"), "MS 65-66");
  assert.equal(gradeBand("MS 70"), "MS 67+");
  assert.equal(gradeBand("PF 69"), "PF 68+");
  assert.equal(gradeBand("PR 65"), "PF 65-67");
  assert.equal(gradeBand("AU 55"), "circulated (AU/XF/other)");
  assert.equal(gradeBand("garbage"), "other");
});

test("era, denomination and resolution bands", () => {
  assert.equal(eraOf(1899), "pre-1900");
  assert.equal(eraOf(1900), "1900-1964");
  assert.equal(eraOf(1964), "1900-1964");
  assert.equal(eraOf(1965), "1965+");
  assert.equal(denomBand("$1"), "dollar");
  assert.equal(denomBand("$0.1"), "half/quarter/dime");
  assert.equal(denomBand("$0.05"), "cent/nickel");
  assert.equal(denomBand("$10"), "gold");
  assert.equal(denomBand("$7"), "other");
  assert.equal(resolutionBand([3000, 599]), "<600 px");
  assert.equal(resolutionBand([1200, 4000]), "1200-1799 px");
  assert.equal(resolutionBand([1800, 1800]), "1800+ px");
});

test("strataOf omits dimensions with no data and has none for negatives", () => {
  const truth = { grader: "NGC", cert: "1536203042", grade: "MS 64", year: 1881, mintMark: "S", denomination: "$1" };
  const s = strataOf({ truth, source: "commons" });
  assert.deepEqual(Object.keys(s).sort(), ["denomination", "era", "grade band", "grader", "mint mark", "split"]);
  assert.equal(s["mint mark"], "has mint mark");
  const full = strataOf({ truth: { ...truth, mintMark: "" }, source: "x", image_size: [900, 1200], view_hint: "holder", label_status: "disputed", split: "test" });
  assert.equal(full["mint mark"], "none");
  assert.equal(full["resolution"], "600-1199 px");
  assert.equal(full["view"], "holder");
  assert.equal(full["label status"], "disputed");
  assert.equal(full["split"], "test");
  assert.deepEqual(strataOf({ truth: null, source: "commons" }), {});
});

test("small strata are flagged", () => {
  assert.match(reliability(MIN_N - 1), /indicative only/);
  assert.equal(reliability(MIN_N), "");
});
