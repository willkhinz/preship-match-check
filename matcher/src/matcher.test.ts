import { describe, expect, it } from "vitest";
import {
  type Expected,
  type Reading,
  matchOrder,
  normGrade,
  normMint,
  normDenomination,
  certFormatOk,
} from "./matcher";

const order: Expected = {
  grader: "PCGS",
  cert: "12345678",
  grade: "MS 70",
  year: 2022,
  mintMark: "W",
  denomination: "$1",
};

const good = (over: Reading = {}): Reading => ({
  grader: { value: "PCGS", confidence: 0.98 },
  cert: { value: "12345678", confidence: 0.99 },
  grade: { value: "MS 70", confidence: 0.95 },
  year: { value: 2022, confidence: 0.97 },
  mintMark: { value: "W", confidence: 0.93 },
  denomination: { value: "$1", confidence: 0.96 },
  ...over,
});

describe("verdict rules (v1)", () => {
  it("matches when every field agrees at high confidence", () => {
    const r = matchOrder(order, good());
    expect(r.verdict).toBe("match");
    expect(r.ruleVersion).toBe(2);
  });

  it("flags a confident disagreement as mismatch", () => {
    const r = matchOrder(order, good({ year: { value: 2021, confidence: 0.95 } }));
    expect(r.verdict).toBe("mismatch");
    expect(r.fields.find((f) => f.field === "year")?.status).toBe("mismatch");
  });

  it("catches transposed cert digits", () => {
    const r = matchOrder(order, good({ cert: { value: "12345687", confidence: 0.97 } }));
    expect(r.verdict).toBe("mismatch");
  });

  it("catches a grade one point off", () => {
    const r = matchOrder(order, good({ grade: { value: "MS 69", confidence: 0.96 } }));
    expect(r.verdict).toBe("mismatch");
  });

  it("catches a missing mint mark (order says W, slab has none)", () => {
    const r = matchOrder(order, good({ mintMark: { value: null, confidence: 0.9 } }));
    // null means unread, which must NOT pass as a match
    expect(r.verdict).toBe("review");
    const r2 = matchOrder(order, good({ mintMark: { value: "none", confidence: 0.9 } }));
    expect(r2.verdict).toBe("mismatch");
  });

  it("sends a low-confidence disagreement to review, not mismatch", () => {
    const r = matchOrder(order, good({ year: { value: 2021, confidence: 0.5 } }));
    expect(r.verdict).toBe("review");
  });

  it("sends a low-confidence agreement to review, never match", () => {
    const r = matchOrder(order, good({ grade: { value: "MS 70", confidence: 0.6 } }));
    expect(r.verdict).toBe("review");
  });

  it("mismatch outranks review when both are present", () => {
    const r = matchOrder(
      order,
      good({
        year: { value: 2021, confidence: 0.95 },
        grade: { value: "MS 70", confidence: 0.4 },
      }),
    );
    expect(r.verdict).toBe("mismatch");
  });

  it("treats an absent field as review", () => {
    const reading = good();
    delete reading.denomination;
    expect(matchOrder(order, reading).verdict).toBe("review");
  });

  it("reviews an agreeing cert with an invalid format", () => {
    const o = { ...order, cert: "123" };
    const r = matchOrder(o, good({ cert: { value: "123", confidence: 0.99 } }));
    expect(r.verdict).toBe("review");
  });

  it("flags a wrong grader as mismatch", () => {
    const r = matchOrder(order, good({ grader: { value: "NGC", confidence: 0.99 } }));
    expect(r.verdict).toBe("mismatch");
  });
});

describe("normalisation", () => {
  it("normalises grade spellings", () => {
    expect(normGrade("ms70")).toBe("MS 70");
    expect(normGrade("MS-70")).toBe("MS 70");
    expect(normGrade("PR 69")).toBe("PF 69");
    expect(normGrade("ms 07")).toBe("MS 7");
  });

  it("treats P as unmarked only when the order allows it", () => {
    expect(normMint("P", true)).toBe("");
    expect(normMint("P", false)).toBe("P");
    expect(normMint("none")).toBe("");
  });

  it("normalises denominations", () => {
    expect(normDenomination("$1")).toBe("$1");
    expect(normDenomination("1")).toBe("$1");
    expect(normDenomination("$50")).toBe("$50");
    expect(normDenomination("Dollar")).toBe("$1");
  });

  it("validates cert formats per grader", () => {
    expect(certFormatOk("PCGS", "12345678")).toBe(true);
    expect(certFormatOk("PCGS", "12345")).toBe(false);
    expect(certFormatOk("NGC", "1234567001")).toBe(true);
    // real labels: 1536203-042 and the shorter hoard-label form 37986-1
    expect(certFormatOk("NGC", "1536203042")).toBe(true);
    expect(certFormatOk("NGC", "379861")).toBe(true);
    expect(certFormatOk("NGC", "12345")).toBe(false);
    expect(certFormatOk("NGC", "12345678901")).toBe(false);
  });

  it("reads grader shorthand denominations from real labels", () => {
    expect(normDenomination("S$1")).toBe("$1");
    expect(normDenomination("G$10")).toBe("$10");
    expect(normDenomination("$50")).toBe("$50");
  });

  it("does not let P-mint-mark order accept a W read", () => {
    const o: Expected = { ...order, mintMark: null, philadelphiaIsUnmarked: true };
    const ok = matchOrder(o, good({ mintMark: { value: "P", confidence: 0.9 } }));
    expect(ok.verdict).toBe("match");
    const bad = matchOrder(o, good({ mintMark: { value: "W", confidence: 0.9 } }));
    expect(bad.verdict).toBe("mismatch");
  });
});

describe("orders that name no cert", () => {
  const anyCert: Expected = { ...order, cert: null };
  const certField = (e: Expected, over: Reading = {}) => matchOrder(e, good(over)).fields.find((f) => f.field === "cert")!;

  it("accepts and records a confidently read cert", () => {
    expect(matchOrder(anyCert, good()).verdict).toBe("match");
    expect(certField(anyCert)).toMatchObject({ expected: "any", read: "12345678" });
  });

  it("still needs the cert to be read well enough to record", () => {
    expect(matchOrder(anyCert, good({ cert: { value: "12345678", confidence: 0.4 } })).verdict).toBe("review");
    expect(matchOrder(anyCert, good({ cert: { value: null, confidence: 0 } })).verdict).toBe("review");
    expect(matchOrder(anyCert, good({ cert: { value: "123", confidence: 0.99 } })).verdict).toBe("review");
  });

  it("still catches every other wrong field", () => {
    expect(matchOrder(anyCert, good({ grade: { value: "MS 69", confidence: 0.97 } })).verdict).toBe("mismatch");
  });

  it("at intake, a different slab of the same coin and grade is a mismatch", () => {
    const sealed: Expected = { ...order, cert: "12345678", certFromSeal: true };
    const r = matchOrder(sealed, good({ cert: { value: "87654321", confidence: 0.97 } }));
    expect(r.verdict).toBe("mismatch");
    expect(r.fields.find((f) => f.field === "cert")!.reason).toContain("sealed record says");
  });

  it("at intake, sends it to a person when nothing was recorded at sealing", () => {
    expect(matchOrder({ ...anyCert, certNotRecorded: true }, good()).verdict).toBe("review");
  });
});
