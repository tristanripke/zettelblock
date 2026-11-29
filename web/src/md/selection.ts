// The selection highlight of the main view, drawn from the text (ARCHITECTURE.md 5). CodeMirror's own selection
// layer takes the left and right edge of every selected line from the first line element on the page. When that
// line was a list line with its hanging indent, the highlight of the lines below started at the indent, and on
// whole lines it ran to the right edge of the column, far past short (hard-wrapped) lines. This layer measures each line itself, like a native selection: a row of text is highlighted from its first to its last selected letter (a
// list line from after its bullet), a selected line break adds a short mark after the text, an empty line gets
// nothing, and a selected block widget (a table, an HTML block) is covered as a whole.
import { syntaxTree } from '@codemirror/language';
import type { Range as Ranged } from '@codemirror/state';
import { BlockType, Decoration, Direction, layer, RectangleMarker, ViewPlugin, type DecorationSet, type EditorView, type LayerMarker, type ViewUpdate } from '@codemirror/view';

/** The width of the mark for a selected line break, in em of the line. */
const BREAK_EM = 0.4;

interface Row {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** The rows of a text range in screen coordinates: one box per visual row, hugging the text. */
function textRows(view: EditorView, from: number, to: number): Row[] {
  if (from >= to) return [];
  let range: Range;
  try {
    const a = view.domAtPos(from);
    const b = view.domAtPos(to);
    range = document.createRange();
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
  } catch {
    return [];
  }
  const rows: Row[] = [];
  for (const r of range.getClientRects()) {
    if (r.width <= 0 && r.height <= 0) continue;
    const mid = (r.top + r.bottom) / 2;
    const row = rows.find((x) => mid >= x.top && mid <= x.bottom);
    if (row) {
      row.left = Math.min(row.left, r.left);
      row.right = Math.max(row.right, r.right);
      row.top = Math.min(row.top, r.top);
      row.bottom = Math.max(row.bottom, r.bottom);
    } else rows.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
  }
  return rows.filter((r) => r.right > r.left).sort((x, y) => x.top - y.top);
}

/** The line element at a position, for its line height and its start. */
function lineElement(view: EditorView, pos: number): HTMLElement | null {
  try {
    const { node } = view.domAtPos(pos);
    return (node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement)?.closest<HTMLElement>('.cm-line') ?? null;
  } catch {
    return null;
  }
}

function markers(view: EditorView): LayerMarker[] {
  const out: LayerMarker[] = [];
  const ranges = view.state.selection.ranges.filter((r) => !r.empty);
  if (!ranges.length) return out;
  const scroll = view.scrollDOM.getBoundingClientRect();
  const ltr = view.textDirection === Direction.LTR;
  const base = {
    left: (ltr ? scroll.left : scroll.right - view.scrollDOM.clientWidth * view.scaleX) - view.scrollDOM.scrollLeft * view.scaleX,
    top: scroll.top - view.scrollDOM.scrollTop * view.scaleY,
  };
  const content = view.contentDOM.getBoundingClientRect();
  const box = (left: number, top: number, right: number, bottom: number) =>
    out.push(new RectangleMarker('cm-selectionBackground', left - base.left, top - base.top, Math.max(0, right - left), bottom - top));
  for (const range of ranges) {
    for (const block of view.viewportLineBlocks) {
      if (block.to < range.from || block.from > range.to) continue;
      const top = view.documentTop + block.top;
      if (block.type !== BlockType.Text) {
        // A block widget: covered as a whole when the selection spans it.
        if (range.from <= block.from && range.to >= block.to) box(content.left, top, content.right, top + block.height);
        continue;
      }
      const from = Math.max(range.from, block.from);
      const to = Math.min(range.to, block.to);
      const line = lineElement(view, block.from);
      const style = line ? getComputedStyle(line) : null;
      const em = style ? parseFloat(style.fontSize) || 16 : 16;
      const lineHeight = style ? parseFloat(style.lineHeight) || em * 1.5 : em * 1.5;
      // Each row as tall as the line height, centered on its text, so the highlight has no gaps between rows.
      const rows = textRows(view, from, to).map((r) => {
        const mid = (r.top + r.bottom) / 2;
        const half = Math.max(lineHeight, r.bottom - r.top) / 2;
        return { ...r, top: mid - half, bottom: mid + half };
      });
      // An empty line (the space between paragraphs) gets no highlight, like a native selection.
      if (!rows.length) continue;
      const breaks = range.to > block.to;
      // A list line: the highlight starts at the text, after the bullet or number (the intended look).
      const prefix = line?.querySelector<HTMLElement>('.cm-list-prefix');
      if (prefix) {
        const p = prefix.getBoundingClientRect();
        for (const r of rows) {
          if (r.bottom <= p.top || r.top >= p.bottom) continue;
          if (ltr) r.left = Math.max(r.left, p.right);
          else r.right = Math.min(r.right, p.left);
        }
      }
      rows.forEach((r, i) => {
        // A selected line break shows as a short mark after the last row of the line.
        const last = i === rows.length - 1;
        const left = !ltr && last && breaks ? r.left - BREAK_EM * em : r.left;
        const right = ltr && last && breaks ? r.right + BREAK_EM * em : r.right;
        box(left, r.top, right, r.bottom);
      });
    }
  }
  return out;
}

/**
 * Text with a background of its own (a code block line, inline code, a highlight) paints over the selection layer,
 * which lies below the text. So the selected part of such text gets a mark too, and styles.css gives the mark the
 * selection color. Only these nodes and only the visible part of the selection, so a large selection stays cheap.
 */
const ON_BACKGROUND = new Set(['FencedCode', 'CodeBlock', 'InlineCode', 'Highlight']);
const selectedOnBackground = Decoration.mark({ class: 'zb-selected-on-bg' });

function backgroundMarks(view: EditorView): DecorationSet {
  const out: Ranged<Decoration>[] = [];
  const tree = syntaxTree(view.state);
  for (const r of view.state.selection.ranges) {
    if (r.empty) continue;
    for (const v of view.visibleRanges) {
      const from = Math.max(r.from, v.from);
      const to = Math.min(r.to, v.to);
      if (from >= to) continue;
      tree.iterate({
        from,
        to,
        enter: (n) => {
          if (!ON_BACKGROUND.has(n.name)) return;
          const a = Math.max(n.from, from);
          const b = Math.min(n.to, to);
          if (a < b) out.push(selectedOnBackground.range(a, b));
          return false;
        },
      });
    }
  }
  return Decoration.set(out, true);
}

const selectionOnBackground = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = backgroundMarks(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged || syntaxTree(u.state) !== syntaxTree(u.startState)) this.decorations = backgroundMarks(u.view);
    }
  },
  { decorations: (p) => p.decorations },
);

/** The selection layer of the main view. styles.css hides the one of drawSelection() in the main view. */
export const proseSelection = [
  layer({
    above: false,
    class: 'zb-selectionLayer',
    markers,
    update: (u) => u.docChanged || u.selectionSet || u.viewportChanged || u.geometryChanged,
  }),
  selectionOnBackground,
];
