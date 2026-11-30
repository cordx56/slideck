import { describe, it, expect } from "vitest";
import { shapeRich } from "../src/lower/rich-shaping";
import { ApproximateMetrics } from "../src/lower/metrics";
import type { RichStyle } from "../src/ir";

// ApproximateMetrics: 0.8em above the baseline, 0.2em below it. With
// lineHeight 1.2 the leading between lines is therefore 0.2em.
const ASCENT = 0.8;
const DESCENT = 0.2;
const LEADING = 0.2;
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

  it("a line of only small runs takes the small metrics", () => {
    const r = shape("?[tiny](size=20)");
    expect(r.firstBaseline).toBeCloseTo(20 * ASCENT);
    expect(r.height).toBeCloseTo(20 * 1.2);
  });

  it("keeps the plain size * lineHeight pitch for uniform lines", () => {
    const r = shape("a\n?[b](color=red)\nc");
    expect(r.runs.map((run) => run.baseline)).toEqual([
      expect.closeTo(40 * ASCENT),
      expect.closeTo(40 * ASCENT + 48),
      expect.closeTo(40 * ASCENT + 96),
    ]);
    expect(r.height).toBeCloseTo(3 * 48);
  });

  it("does not carry a large line's leading onto a smaller line below", () => {
    const r = shape("?[Big](size=80)\n?[small](size=20)");
    const [big, small] = r.runs;
    // Big descent + small ascent + leading of the smaller size only, instead
    // of the 80px line's full box (80 * 1.2 - 80 * ASCENT = 32px of descent
    // plus leading).
    expect(small!.baseline - big!.baseline).toBeCloseTo(80 * DESCENT + 20 * ASCENT + 20 * LEADING);
    expect(r.height).toBeCloseTo(small!.baseline + 20 * (DESCENT + LEADING));
  });

  it("spaces a small line above a large one symmetrically", () => {
    const r = shape("?[small](size=20)\n?[Big](size=80)");
    const [small, big] = r.runs;
    expect(big!.baseline - small!.baseline).toBeCloseTo(20 * DESCENT + 80 * ASCENT + 20 * LEADING);
  });

  it("measures a mixed line from its largest run against plain neighbours", () => {
    const r = shape("?[Big](size=80) x\nplain");
    const plain = r.runs.find((run) => run.text === "plain")!;
    expect(plain.baseline).toBeCloseTo(80 * ASCENT + 80 * DESCENT + 40 * LEADING + 40 * ASCENT);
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
