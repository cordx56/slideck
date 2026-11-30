// Text style resolution and layout for lower. The MIR carries the styles
// declared by the theme; the auto-detected role faces only become known in
// prepare, so the two are merged here instead of mutating the deck.
import type { Primitive, TextRun } from "../ir/lir";
import type { MirText, RichStyle } from "../ir/mir";
import { hasRichMarkup } from "../lib/richtext";
import type { FontRoles, LowerCtx } from "./context";
import type { Box } from "./position";
import { emitRich } from "./rich-emit";
import { shapeRich, type RichLayout } from "./rich-shaping";
import { shapeText } from "./text-shaping";

// Fill each undeclared ("") role family with the auto-detected face for that
// role. A role that still resolves to "" makes rich-shaping fall back to the
// surrounding text font, so measured and rendered widths stay identical.
export function resolveRichStyle(rich: RichStyle, roles: Readonly<FontRoles>): RichStyle {
  return {
    ...rich,
    monoFamily: rich.monoFamily || roles.mono,
    boldFamily: rich.boldFamily || roles.bold,
    italicFamily: rich.italicFamily || roles.italic,
    boldItalicFamily: rich.boldItalicFamily || roles.boldItalic,
  };
}

function shapeRichText(el: MirText, width: number, ctx: LowerCtx): RichLayout {
  return shapeRich(el.text, el, width, ctx.metrics, resolveRichStyle(el.rich, ctx.roles), el.color);
}

export function measureTextHeight(el: MirText, width: number, ctx: LowerCtx): number {
  if (hasRichMarkup(el.text)) return shapeRichText(el, width, ctx).height;
  return shapeText(el.text, el, width, ctx.metrics).height;
}

// Offset of the text block from the top of its box. Center-aligned text is
// centered on both axes, which matters when the box is taller than the text
// (an explicit height, top + bottom, or a stretched auto-layout cell); other
// alignments hang from the top edge.
function blockOffsetY(el: MirText, boxHeight: number, textHeight: number): number {
  return el.align === "center" ? (boxHeight - textHeight) / 2 : 0;
}

// Baseline of the first line from the top of the box the text is placed in.
export function measureFirstBaseline(el: MirText, box: Box, ctx: LowerCtx): number {
  if (hasRichMarkup(el.text)) {
    const layout = shapeRichText(el, box.w, ctx);
    return blockOffsetY(el, box.h, layout.height) + layout.firstBaseline;
  }
  const shaped = shapeText(el.text, el, box.w, ctx.metrics);
  return blockOffsetY(el, box.h, shaped.height) + (shaped.lines[0]?.baseline ?? 0);
}

export function layoutText(el: MirText, box: Box, ctx: LowerCtx): Primitive[] {
  if (hasRichMarkup(el.text)) {
    const layout = shapeRichText(el, box.w, ctx);
    const block = { ...box, y: box.y + blockOffsetY(el, box.h, layout.height) };
    return emitRich(layout, block, el.color);
  }

  const shaped = shapeText(el.text, el, box.w, ctx.metrics);
  const y = box.y + blockOffsetY(el, box.h, shaped.height);
  const runs: TextRun[] = shaped.lines.map((line) => ({
    text: line.text,
    font: { family: el.font },
    size: el.size,
    color: el.color,
    x: box.x + line.x,
    y: y + line.baseline,
  }));
  return [{ kind: "text", x: box.x, y, runs, align: el.align }];
}
