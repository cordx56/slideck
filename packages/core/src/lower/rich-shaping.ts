import type { RichStyle } from "../ir/mir";
import type { FontRef } from "../ir/lir";
import { type FontMetrics, isCJK } from "./metrics";
import { parseRich, type RichSegment } from "../lib/richtext";
import { renderMath, type MathItem } from "../lib/math";
import type { TextStyle } from "./text-shaping";

// Lower rich text (inline markdown + math) into placed run / math sequences.
// A mixed variant of shapeText. Coords use box top-left origin (x=left, baseline=y from top).

export interface RichRun {
  text: string;
  x: number; // run left edge
  baseline: number; // baseline y
  width: number;
  font: FontRef;
  size: number;
  color: string;
  underline: boolean;
  strike: boolean;
  href?: string; // link target (for PDF/SVG click region)
}

export interface RichMathPlaced {
  items: MathItem[];
  x: number;
  baseline: number;
}

export interface RichLayout {
  runs: RichRun[];
  maths: RichMathPlaced[];
  height: number;
  // Baseline of the first line from the box top (aligns list markers).
  firstBaseline: number;
}

interface Style {
  bold: boolean;
  italic: boolean;
  code: boolean;
  strike: boolean;
  link: boolean;
  href?: string;
  // Explicit color from a ?[..](color=..) directive; overrides link / code /
  // default precedence at run-emit time.
  color?: string;
  // Font size in px: a ?[..](size=..) directive's, else the element's.
  size: number;
}

type Atom =
  | { kind: "text"; text: string; style: Style; w: number; space: boolean }
  | { kind: "break" }
  | { kind: "math"; items: MathItem[]; w: number; size: number };

const atomSize = (a: Atom): number =>
  a.kind === "text" ? a.style.size : a.kind === "math" ? a.size : 0;

const sameStyle = (a: Style, b: Style): boolean =>
  a.bold === b.bold &&
  a.italic === b.italic &&
  a.code === b.code &&
  a.strike === b.strike &&
  a.link === b.link &&
  a.href === b.href &&
  a.color === b.color &&
  a.size === b.size;

// Pick the family for a run based on its style. Each role (code/bold/italic/
// boldItalic) maps to a separately-registered face declared in defaults.text
// (or auto-detected in prepare). Roles with no declared face fall back to the
// surrounding text font; for italic that fallback also marks the run for
// synthetic italic (skewX in the renderer) so it still leans visually.
function fontFor(
  style: Style,
  baseFont: string,
  rich: RichStyle,
): { family: string; italic: boolean } {
  if (style.code) return { family: rich.monoFamily || baseFont, italic: false };
  if (style.bold && style.italic) {
    if (rich.boldItalicFamily) return { family: rich.boldItalicFamily, italic: false };
    if (rich.boldFamily) return { family: rich.boldFamily, italic: true }; // synth italic on bold
    if (rich.italicFamily) return { family: rich.italicFamily, italic: false };
    return { family: baseFont, italic: true };
  }
  if (style.bold) return { family: rich.boldFamily || baseFont, italic: false };
  if (style.italic) {
    if (rich.italicFamily) return { family: rich.italicFamily, italic: false };
    return { family: baseFont, italic: true };
  }
  return { family: baseFont, italic: false };
}

function pushText(
  atoms: Atom[],
  text: string,
  style: Style,
  baseFont: string,
  ls: number,
  metrics: FontMetrics,
  rich: RichStyle,
): void {
  // The chosen family already encodes the variant (each face is its own
  // family), so a single-arg measure() call yields the correct width.
  const { family } = fontFor(style, baseFont, rich);
  const measure = (s: string): number =>
    metrics.measure(s, family, style.size) + ls * [...s].length;
  let word = "";
  const flushWord = (): void => {
    if (word) {
      atoms.push({ kind: "text", text: word, style, w: measure(word), space: false });
      word = "";
    }
  };
  let space = "";
  const flushSpace = (): void => {
    if (space) {
      atoms.push({ kind: "text", text: space, style, w: measure(space), space: true });
      space = "";
    }
  };
  for (const ch of text) {
    if (ch === "\n") {
      flushWord();
      flushSpace();
      atoms.push({ kind: "break" });
      continue;
    }
    if (/\s/.test(ch)) {
      flushWord();
      space += ch;
      continue;
    }
    flushSpace();
    if (isCJK(ch.codePointAt(0) ?? 0)) {
      flushWord();
      atoms.push({ kind: "text", text: ch, style, w: measure(ch), space: false });
    } else {
      word += ch;
    }
  }
  flushWord();
  flushSpace();
}

function buildAtoms(
  segments: RichSegment[],
  baseFont: string,
  size: number,
  ls: number,
  metrics: FontMetrics,
  rich: RichStyle,
): Atom[] {
  const atoms: Atom[] = [];
  for (const seg of segments) {
    const segSize = seg.size ?? size;
    if (seg.kind === "math") {
      const m = renderMath(seg.tex, segSize);
      if (m) {
        atoms.push({ kind: "math", items: m.items, w: m.width, size: segSize });
        continue;
      }
      // Raw text on failure.
      const plain: Style = {
        bold: false,
        italic: false,
        code: false,
        strike: false,
        link: false,
        size: segSize,
      };
      pushText(atoms, seg.tex, plain, baseFont, ls, metrics, rich);
      continue;
    }
    pushText(
      atoms,
      seg.text,
      {
        bold: seg.bold,
        italic: seg.italic,
        code: seg.code,
        strike: seg.strike,
        link: seg.link,
        href: seg.href,
        color: seg.color,
        size: segSize,
      },
      baseFont,
      ls,
      metrics,
      rich,
    );
  }
  return atoms;
}

function wrap(atoms: Atom[], maxWidth: number): Atom[][] {
  const limit = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : Infinity;
  const lines: Atom[][] = [];
  let line: Atom[] = [];
  let w = 0;
  // Tracks how the current empty line came to be: a soft wrap is overflow-induced
  // and we drop its leading space (so the previous line's trailing space doesn't
  // bleed in); a hard break is user-written ("\n") and we keep the leading space
  // because the indent is intentional (e.g. code blocks with `    foo`).
  let openedByWrap = false;
  for (const a of atoms) {
    if (a.kind === "break") {
      lines.push(line);
      line = [];
      w = 0;
      openedByWrap = false;
      continue;
    }
    const isSpace = a.kind === "text" && a.space;
    if (line.length > 0 && w + a.w > limit && !isSpace) {
      lines.push(line);
      line = [];
      w = 0;
      openedByWrap = true;
    }
    if (line.length === 0 && isSpace && openedByWrap) continue;
    line.push(a);
    w += a.w;
  }
  lines.push(line);
  return lines;
}

// Line with trailing spaces removed (for accurate align calc and run width).
function trimTrailing(line: Atom[]): Atom[] {
  let end = line.length;
  while (end > 0) {
    const a = line[end - 1];
    if (a.kind === "text" && a.space) end--;
    else break;
  }
  return line.slice(0, end);
}

// Font size that sets a line's vertical metrics: its largest run, so runs of
// every size share one baseline. A line without runs uses the element size.
function lineSizeOf(line: Atom[], elementSize: number): number {
  return line.length ? Math.max(...line.map(atomSize)) : elementSize;
}

// Stack lines of the given sizes (ascent / descent as ratios of the size).
// Adjacent lines are separated by their descent and ascent plus a leading
// scaled by the smaller of the two sizes, so a large line neither pushes a
// small neighbour away nor gets pushed by it. With equal sizes the pitch is
// size * lineHeight, as in plain text.
function stackLines(
  sizes: number[],
  lineHeight: number,
  ascent: number,
  descent: number,
): { baselines: number[]; height: number } {
  const leading = lineHeight - ascent - descent;
  const baselines: number[] = [];
  let y = 0;
  let prev: number | undefined;
  for (const size of sizes) {
    y +=
      prev === undefined
        ? size * ascent
        : prev * descent + Math.min(prev, size) * leading + size * ascent;
    baselines.push(y);
    prev = size;
  }
  // The last line keeps its own leading below, like every line of plain text.
  const last = prev ?? 0;
  return { baselines, height: y + last * (descent + leading) };
}

export function shapeRich(
  text: string,
  style: TextStyle,
  maxWidth: number,
  metrics: FontMetrics,
  rich: RichStyle,
  color: string,
): RichLayout {
  const { font: baseFont, size, align, lineHeight, letterSpacing } = style;
  const atoms = buildAtoms(parseRich(text), baseFont, size, letterSpacing, metrics, rich);
  const lines = wrap(atoms, maxWidth).map(trimTrailing);
  const { baselines, height } = stackLines(
    lines.map((line) => lineSizeOf(line, size)),
    lineHeight,
    metrics.ascentRatio(baseFont),
    metrics.descentRatio(baseFont),
  );
  const boxW = Number.isFinite(maxWidth) && maxWidth > 0 ? maxWidth : 0;

  const runs: RichRun[] = [];
  const maths: RichMathPlaced[] = [];

  lines.forEach((line, i) => {
    const baseline = baselines[i] ?? 0;
    const lw = line.reduce((s, a) => s + (a.kind === "break" ? 0 : a.w), 0);
    const ref = boxW || lw;
    let x = align === "center" ? (ref - lw) / 2 : align === "right" ? ref - lw : 0;

    let cur: { style: Style; text: string; x: number; w: number } | null = null;
    const flush = (): void => {
      if (!cur) return;
      const s = cur.style;
      runs.push({
        text: cur.text,
        x: cur.x,
        baseline,
        width: cur.w,
        font: fontFor(s, baseFont, rich),
        size: s.size,
        // Explicit ?[..](color=..) wins; otherwise link / code / default.
        color: s.color ?? (s.link ? rich.linkColor : s.code ? rich.monoColor : color),
        underline: s.link && rich.linkUnderline,
        strike: s.strike,
        href: s.href,
      });
      cur = null;
    };

    for (const a of line) {
      if (a.kind === "math") {
        flush();
        maths.push({ items: a.items, x, baseline });
        x += a.w;
        continue;
      }
      if (a.kind !== "text") continue;
      if (cur && sameStyle(cur.style, a.style)) {
        cur.text += a.text;
        cur.w += a.w;
      } else {
        flush();
        cur = { style: a.style, text: a.text, x, w: a.w };
      }
      x += a.w;
    }
    flush();
  });

  return { runs, maths, height, firstBaseline: baselines[0] ?? 0 };
}
