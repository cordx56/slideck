import { describe, it, expect } from "vitest";
import { shapeRich } from "../src/lower/rich-shaping";
import { ApproximateMetrics } from "../src/lower/metrics";
import type { RichStyle } from "../src/ir";

// ApproximateMetrics puts the baseline at 0.8em below the top of the line.
const ASCENT = 0.8;
const m = new ApproximateMetrics();
const rich: RichStyle = {
  linkColor: "#00f",
  linkUnderline: true,
  monoFamily: "",
  monoColor: "#000",
  boldFamily: "",
  italicFamily: "",
  boldItalicFamily: "",
};
// Element size 40 with lineHeight 1.2: a plain line is 48px tall.
const shape = (text: string, maxWidth = 10000) =>
  shapeRich(
    text,
    { font: "body", size: 40, align: "left", lineHeight: 1.2, letterSpacing: 0 },
    maxWidth,
    m,
    rich,
    "#000",
  );

describe("shapeRich with ?[..](size=..)", () => {
  it("runs of different sizes share the baseline of the largest", () => {
    const r = shape("small ?[Big](size=80) ?[tiny](size=20)");
    expect(r.runs.map((run) => [run.text, run.size])).toEqual([
      ["small ", 40],
      ["Big", 80],
      [" ", 40],
      ["tiny", 20],
    ]);
    for (const run of r.runs) expect(run.baseline).toBeCloseTo(80 * ASCENT);
    // The line box grows to the largest run.
    expect(r.height).toBeCloseTo(80 * 1.2);
  });

  it("smaller runs never shrink the line below the element size", () => {
    const r = shape("?[tiny](size=20)");
    expect(r.runs[0]!.baseline).toBeCloseTo(40 * ASCENT);
    expect(r.height).toBeCloseTo(40 * 1.2);
  });

  it("sizes each line independently", () => {
    const r = shape("?[Big](size=80)\nplain");
    // Line 2 starts below the enlarged line 1 box and keeps the plain metrics.
    expect(r.runs[1]!.baseline).toBeCloseTo(80 * 1.2 + 40 * ASCENT);
    expect(r.height).toBeCloseTo(80 * 1.2 + 40 * 1.2);
  });

  it("measures and wraps runs at their own size", () => {
    const plain = shape("abcd").runs[0]!.width;
    expect(shape("?[abcd](size=80)").runs[0]!.width).toBeCloseTo(plain * 2);
    // Fits at the element size but not at double size: the big word wraps.
    const r = shape("abcd ?[abcd](size=80)", plain * 2);
    expect(r.runs.map((run) => run.text)).toEqual(["abcd", "abcd"]);
    expect(r.runs[1]!.baseline).toBeCloseTo(40 * 1.2 + 80 * ASCENT);
  });

  it("renders math inside the directive at its size, on the shared baseline", () => {
    const r = shape("x ?[$y$](size=80)");
    const glyph = r.maths[0]!.items.find((item) => item.kind === "text");
    expect(glyph?.kind === "text" && glyph.size).toBe(80);
    expect(r.maths[0]!.baseline).toBeCloseTo(r.runs[0]!.baseline);
    expect(r.runs[0]!.baseline).toBeCloseTo(80 * ASCENT);
  });
});
