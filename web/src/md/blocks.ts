// Block live preview. CodeMirror allows block decorations only from a state
// field, so tables, math blocks, frontmatter, image previews, and folded
// callout bodies come from here.
import { syntaxTree } from '@codemirror/language';
import { EditorState, StateField, type Range, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import { docContext, refreshPreview } from './context';
import { CALLOUT_RE, focusField, foldToggles, isToggled, touchTest } from './state';
import { parseWikiInner } from './syntax';
import { TableWidget } from './table';
import { isRawTable, rawTableField } from './table-state';
import { HiddenWidget, HtmlBlockWidget, ImageWidget, MathBlockWidget, PropertiesWidget } from './widgets';
import { parseSafeHtml, renderHtmlFacet } from './safehtml';
import { hasHtmlTags } from './html';
import { parseMixedHtml } from './render';
import { imageUrl, isImagePath } from '../paths';
import type { SyntaxNode } from '@lezer/common';

const CONTAINERS = new Set(['Document', 'Blockquote', 'BulletList', 'OrderedList', 'ListItem']);

/**
 * Give the full-line range of a block, or null when other text (a list
 * marker, for example) shares its first line. A block replace must cover
 * whole lines.
 */
function wholeLines(state: EditorState, from: number, to: number): { from: number; to: number } | null {
  const first = state.doc.lineAt(from);
  if (state.doc.sliceString(first.from, from).trim() !== '') return null;
  const last = state.doc.lineAt(to);
  return { from: first.from, to: last.to };
}

/**
 * The start positions of all tables in the syntax tree, in document order.
 * The index of a table in this list is part of the key of its sizes (15).
 */
export function tableStarts(state: EditorState): number[] {
  const out: number[] = [];
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== 'Table') return;
      out.push(node.from);
      return false;
    },
  });
  return out;
}

/**
 * The block decorations from the syntax tree. With `cut`, only for the blocks that end before it: the tree of a parse
 * that is still running ends there, and a block that reaches it may be cut short.
 */
function build(state: EditorState, cut = Infinity): DecorationSet {
  const touched = touchTest(state);
  const focused = state.field(focusField);
  const dir = state.facet(docContext).dir();
  const out: Range<Decoration>[] = [];
  const doc = state.doc;
  let starts: number[] | null = null;

  syntaxTree(state).iterate({
    enter(node) {
      const name = node.name;
      const whole = node.to < cut;
      if (name === 'Blockquote') {
        const first = doc.lineAt(node.from);
        const last = doc.lineAt(node.to);
        const m = CALLOUT_RE.exec(first.text);
        if (whole && m && m[3] && last.number > first.number) {
          const collapsed = (m[3] === '-') !== isToggled(state, first.from);
          const body = { from: doc.line(first.number + 1).from, to: last.to };
          if (collapsed && !touched(body.from, body.to)) {
            out.push(Decoration.replace({ widget: new HiddenWidget(), block: true }).range(body.from, body.to));
            return false;
          }
        }
        return true;
      }
      if (CONTAINERS.has(name)) return true;
      if (!whole) return false;
      switch (name) {
        case 'Table': {
          // A table always shows the grid editor (ARCHITECTURE.md 12), except
          // after "Edit as markdown" until the cursor leaves it.
          const range = wholeLines(state, node.from, node.to);
          if (!range || isRawTable(state, range.from, range.to)) return false;
          starts ??= tableStarts(state);
          const widget = new TableWidget(doc.sliceString(range.from, range.to), dir, undefined, Math.max(0, starts.indexOf(node.from)), state.facet(renderHtmlFacet), state.facet(docContext).tableHeights);
          out.push(Decoration.replace({ widget, block: true }).range(range.from, range.to));
          return false;
        }
        case 'Frontmatter':
        case 'MathBlock': {
          const range = wholeLines(state, node.from, node.to);
          if (!range) return false;
          const source = doc.sliceString(range.from, range.to);
          if (!touched(range.from, range.to)) {
            let widget;
            if (name === 'Frontmatter') widget = new PropertiesWidget(source, dir);
            else widget = new MathBlockWidget(mathSource(doc.sliceString(node.from, node.to)));
            out.push(Decoration.replace({ widget, block: true }).range(range.from, range.to));
          } else if (name === 'MathBlock') {
            // Show a live preview below the source while the user edits it.
            const widget = new MathBlockWidget(mathSource(doc.sliceString(node.from, node.to)), true);
            out.push(Decoration.widget({ widget, block: true, side: 1 }).range(range.to));
          }
          return false;
        }
        case 'HTMLBlock':
          addSafeHtml(state, node.from, node.to, touched, dir, out);
          return false;
        case 'Paragraph':
          // A line of only HTML tags (a one-line <picture>, README badges) is a paragraph to the parser.
          if (onlyTags(state, node.node) && addSafeHtml(state, node.from, node.to, touched, dir, out)) return false;
          // Markdown with HTML tags in it (<b>, <a href>): the whole paragraph through the safe subset (5.1).
          if (addSafeHtml(state, node.from, node.to, touched, dir, out, true)) return false;
          if (focused && touched(node.from, node.to)) addImagePreviews(state, node.from, node.to, touched, dir, out);
          return false;
        case 'ATXHeading1':
        case 'ATXHeading2':
        case 'ATXHeading3':
        case 'ATXHeading4':
        case 'ATXHeading5':
        case 'ATXHeading6':
          if (focused && touched(node.from, node.to)) addImagePreviews(state, node.from, node.to, touched, dir, out);
          return false;
        default:
          return false;
      }
    },
  });
  return Decoration.set(out, true);
}

/** True when a paragraph holds HTML tags and nothing else but white space. */
function onlyTags(state: EditorState, node: SyntaxNode): boolean {
  if (!node.firstChild) return false;
  let pos = node.from;
  let rest = '';
  for (let child: SyntaxNode | null = node.firstChild; child; child = child.nextSibling) {
    if (child.name !== 'HTMLTag') return false;
    rest += state.doc.sliceString(pos, child.from);
    pos = child.to;
  }
  return !(rest + state.doc.sliceString(pos, node.to)).trim();
}

/**
 * Render an HTML block of the safe subset (safehtml.ts) while the cursor is outside it, as tables and math blocks.
 * Returns false when the block shows its source: the cursor is in it, or it holds anything outside the subset.
 */
function addSafeHtml(
  state: EditorState,
  from: number,
  to: number,
  touched: (from: number, to: number) => boolean,
  dir: string | null,
  out: Range<Decoration>[],
  mixed = false,
): boolean {
  // Render HTML is off for this tab (the global setting or the tab menu): the source stays.
  if (!state.facet(renderHtmlFacet)) return false;
  const source = state.doc.sliceString(from, to);
  if (mixed && !hasHtmlTags(source)) return false;
  const range = wholeLines(state, from, to);
  if (!range || touched(range.from, range.to)) return false;
  if (!(mixed ? parseMixedHtml(source, dir) : parseSafeHtml(source, dir))) return false;
  out.push(Decoration.replace({ widget: new HtmlBlockWidget(source, dir, mixed), block: true }).range(range.from, range.to));
  return true;
}

function mathSource(src: string): string {
  return src.replace(/^\s*\$\$/, '').replace(/\$\$\s*$/, '');
}

// While the cursor touches an image, the source shows and the image renders
// below its line.
function addImagePreviews(
  state: EditorState,
  from: number,
  to: number,
  touched: (from: number, to: number) => boolean,
  dir: string | null,
  out: Range<Decoration>[],
) {
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (node.name !== 'Image' && node.name !== 'WikiEmbed') return;
      if (!touched(node.from, node.to)) return false;
      let src: string | null = null;
      let alt = '';
      let size: string | null = null;
      if (node.name === 'Image') {
        const url = node.node.getChild('URL');
        const marks = node.node.getChildren('LinkMark');
        if (!url) return false;
        src = imageUrl(dir, state.sliceDoc(url.from, url.to));
        const altRaw = marks.length >= 2 ? state.sliceDoc(marks[0].to, marks[1].from) : '';
        const m = /\|(\d+(?:x\d+)?)\s*$/.exec(altRaw);
        alt = m ? altRaw.slice(0, m.index) : altRaw;
        size = m ? m[1] : null;
      } else {
        const info = parseWikiInner(state.sliceDoc(node.from + 3, node.to - 2));
        if (!isImagePath(info.file)) return false;
        src = imageUrl(dir, info.file);
        alt = info.file;
        size = /^\d+(x\d+)?$/.test(info.display) ? info.display : null;
      }
      const line = state.doc.lineAt(node.to);
      out.push(Decoration.widget({ widget: new ImageWidget(src, alt, size, true), block: true, side: 1 }).range(line.to));
      return false;
    },
  });
}

export const blockPreview = StateField.define<DecorationSet>({
  create: (state) => build(state),
  update(value, tr) {
    if (
      tr.docChanged ||
      tr.selection ||
      syntaxTree(tr.state) !== syntaxTree(tr.startState) ||
      tr.state.field(focusField) !== tr.startState.field(focusField) ||
      tr.state.field(foldToggles) !== tr.startState.field(foldToggles) ||
      tr.state.field(rawTableField, false) !== tr.startState.field(rawTableField, false) ||
      tr.effects.some((e) => e.is(refreshPreview))
    ) {
      return rebuild(value, tr);
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * Build the block decorations again after a transaction. An update parses for a short time only, and the parser's
 * background work brings the rest of the tree later: on a large document or a busy machine, the tree can end before
 * the end of the document. Past that point the tree cannot speak for a block yet. So a decoration from before that
 * reaches past it stays, mapped through the change, until the tree catches up and the full build replaces it.
 * Without it, a table would drop to plain text for a moment and close its open cell.
 */
function rebuild(value: DecorationSet, tr: Transaction): DecorationSet {
  const state = tr.state;
  const parsedTo = syntaxTree(state).length;
  if (parsedTo >= state.doc.length) return build(state);
  const kept: Range<Decoration>[] = [];
  const touched = touchTest(state);
  // The changed ranges in the new document. In a long file the tree may never reach the end (the parser stops some
  // way past the view), so this runs on each key: a kept table that no change touches stays as it is.
  const changed: [number, number][] = [];
  tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => changed.push([fromB, toB]));
  value.map(tr.changes).between(0, state.doc.length, (from, to, deco) => {
    if (to < parsedTo) return;
    const table = deco.spec.widget instanceof TableWidget ? deco.spec.widget : null;
    if (table && !changed.some(([a, b]) => a <= to && b >= from)) {
      kept.push(deco.range(from, to));
      return;
    }
    if (!table) {
      // A block that the selection touches shows its source, as in the full build (a math block, front matter, an
      // HTML block, a folded callout body). A widget at a point (an image preview) waits for the tree.
      if (from < to && touched(from, to)) return;
      kept.push(deco.range(from, to));
      return;
    }
    // A kept table follows its text, so its grid and the positions of its cells stay true. Text that has stopped being
    // a table shows as text.
    const range = from < to ? wholeLines(state, from, to) : null;
    const source = range ? state.doc.sliceString(range.from, range.to) : '';
    if (!range || !table.dialect.parse(source)) return;
    const widget = new TableWidget(source, table.dir, table.dialect, table.index, state.facet(renderHtmlFacet), table.heights);
    kept.push(Decoration.replace({ widget, block: true }).range(range.from, range.to));
  });
  const overlaps = (from: number, to: number) =>
    kept.some((k) => (from === to ? from > k.from && from < k.to : from < k.to && to > k.from));
  const fresh: Range<Decoration>[] = [];
  build(state, parsedTo).between(0, state.doc.length, (from, to, deco) => {
    if (!overlaps(from, to)) fresh.push(deco.range(from, to));
  });
  return Decoration.set([...fresh, ...kept], true);
}
