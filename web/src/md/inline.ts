// Inline live preview. A view plugin builds decorations for the visible part
// of the document: it hides syntax marks, styles lines, and adds small
// inline widgets. Block widgets come from the state field in blocks.ts.
import { syntaxTree } from '@codemirror/language';
import { EditorState, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import type { SyntaxNode, SyntaxNodeRef } from '@lezer/common';
import { docContext, refreshPreview } from './context';
import { calloutKind } from './icons';
import { CALLOUT_RE, focusField, foldToggles, isToggled, touchTest } from './state';
import { parseWikiInner } from './syntax';
import { isRawTable, rawTableField } from './table-state';
import { isBrTag, renderHtmlFacet } from './safehtml';
import {
  BrWidget,
  BulletWidget,
  CalloutIconWidget,
  CheckboxWidget,
  CodeLabelWidget,
  FoldWidget,
  ImageWidget,
  InlineMathWidget,
  LinkWidget,
} from './widgets';
import { classifyLink, cleanDestination, imageUrl, isImagePath } from '../paths';

const hide = Decoration.replace({});
const lineDeco = (cls: string, attrs?: Record<string, string>) => Decoration.line({ class: cls, attributes: attrs });
const markDeco = (cls: string) => Decoration.mark({ class: cls });
const plainMark = (cls: string, attrs?: Record<string, string>) => Decoration.mark({ class: cls, attributes: attrs });

const SKIP_CHILDREN = new Set(['Table', 'MathBlock', 'Frontmatter', 'HTMLBlock', 'CommentBlock']);
const HIDE_MARKS: Record<string, string> = {
  Emphasis: 'EmphasisMark',
  StrongEmphasis: 'EmphasisMark',
  Strikethrough: 'StrikethroughMark',
  Highlight: 'HighlightMark',
  InlineCode: 'CodeMark',
};

function addLines(
  state: EditorState,
  out: Range<Decoration>[],
  from: number,
  to: number,
  cls: (n: number, first: boolean, last: boolean) => string,
  attrs?: Record<string, string>,
) {
  const first = state.doc.lineAt(from);
  const last = state.doc.lineAt(to);
  for (let n = first.number; n <= last.number; n++) {
    const line = state.doc.line(n);
    out.push(lineDeco(cls(n, n === first.number, n === last.number), attrs).range(line.from));
  }
}

function listDepth(node: SyntaxNodeRef): number {
  let depth = 0;
  for (let p = node.node.parent; p; p = p.parent) if (p.name === 'BulletList' || p.name === 'OrderedList') depth++;
  return Math.max(0, depth - 1);
}

/** The digits of the widest number of an ordered list, read from the marks of its items. */
function listDigits(list: SyntaxNode, doc: Text): number {
  let digits = 1;
  for (let item = list.firstChild; item; item = item.nextSibling) {
    const mark = item.name === 'ListItem' ? item.getChild('ListMark') : null;
    if (mark) digits = Math.max(digits, doc.sliceString(mark.from, mark.to).replace(/\D/g, '').length);
  }
  return digits;
}

function build(view: EditorView): DecorationSet {
  const state = view.state;
  const doc = state.doc;
  const touched = touchTest(state);
  const lineTouched = (pos: number) => {
    const line = doc.lineAt(pos);
    return touched(line.from, line.to);
  };
  const dir = state.facet(docContext).dir();
  const out: Range<Decoration>[] = [];
  const calloutTitleLines = new Set<number>();
  // The digits of each ordered list, by its start, counted once in this pass.
  const digitsOf = new Map<number, number>();
  const { from, to } = view.viewport;

  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      const name = node.name;
      if (SKIP_CHILDREN.has(name)) {
        if (name === 'Table' && isRawTable(state, node.from, node.to)) addLines(state, out, node.from, node.to, () => 'cm-table-source');
        if (name === 'MathBlock' && touched(node.from, node.to)) addLines(state, out, node.from, node.to, () => 'cm-math-source-line');
        if (name === 'Frontmatter' && touched(node.from, node.to)) {
          addLines(
            state,
            out,
            node.from,
            node.to,
            (_n, first, last) => 'cm-frontmatter-source' + (first ? ' cm-frontmatter-first' : '') + (last ? ' cm-frontmatter-last' : ''),
          );
        }
        return false;
      }

      // Headings
      const atx = /^ATXHeading(\d)$/.exec(name);
      if (atx) {
        const line = doc.lineAt(node.from);
        out.push(lineDeco(`cm-h cm-h${atx[1]}`).range(line.from));
        if (!lineTouched(node.from)) {
          for (let m = node.node.firstChild; m; m = m.nextSibling) {
            if (m.name !== 'HeaderMark') continue;
            if (m.from === line.from || m.from === node.from) {
              let end = m.to;
              while (end < line.to && doc.sliceString(end, end + 1) === ' ') end++;
              out.push(hide.range(m.from, end));
            } else {
              let start = m.from;
              while (start > line.from && doc.sliceString(start - 1, start) === ' ') start--;
              out.push(hide.range(start, m.to));
            }
          }
        }
        return;
      }
      const setext = /^SetextHeading(\d)$/.exec(name);
      if (setext) {
        const mark = node.node.getChild('HeaderMark');
        const markLine = mark ? doc.lineAt(mark.from) : null;
        addLines(state, out, node.from, node.to, (n) =>
          markLine && n === markLine.number ? 'cm-setext-mark' : `cm-h cm-h${setext[1]}`,
        );
        if (mark && markLine && !touched(node.from, node.to)) {
          out.push(hide.range(mark.from, mark.to));
          out.push(lineDeco('cm-setext-mark-hidden').range(markLine.from));
        }
        return;
      }

      switch (name) {
        case 'Emphasis':
        case 'StrongEmphasis':
        case 'Strikethrough':
        case 'Highlight':
        case 'InlineCode': {
          if (name === 'Highlight') out.push(markDeco('cm-highlight').range(node.from, node.to));
          if (name === 'InlineCode') out.push(plainMark('cm-inline-code').range(node.from, node.to));
          if (!touched(node.from, node.to)) {
            const markName = HIDE_MARKS[name];
            for (let m = node.node.firstChild; m; m = m.nextSibling) {
              if (m.name === markName) out.push(hide.range(m.from, m.to));
            }
          }
          return name === 'InlineCode' ? false : undefined;
        }
        case 'Escape':
          if (!touched(node.from, node.to)) out.push(hide.range(node.from, node.from + 1));
          return false;
        case 'Link': {
          const marks = node.node.getChildren('LinkMark');
          const url = node.node.getChild('URL');
          if (marks.length < 2) return;
          const labelFrom = marks[0].to;
          const labelTo = marks[1].from;
          if (url && !touched(node.from, node.to) && labelTo > labelFrom) {
            const { kind, target } = classifyLink(doc.sliceString(url.from, url.to));
            out.push(hide.range(node.from, labelFrom));
            out.push(hide.range(labelTo, node.to));
            out.push(
              Decoration.mark({
                class: 'cm-rendered-link' + (kind === 'url' ? ' cm-external-link' : ''),
                attributes: { 'data-link-kind': kind, 'data-link-target': target, title: target },
              }).range(labelFrom, labelTo),
            );
          } else if (url) {
            out.push(markDeco('cm-link-label').range(labelFrom, labelTo));
            out.push(plainMark('cm-link-url').range(url.from, url.to));
          }
          return;
        }
        case 'Image': {
          const url = node.node.getChild('URL');
          const marks = node.node.getChildren('LinkMark');
          if (!url || marks.length < 2) return false;
          if (touched(node.from, node.to)) {
            out.push(plainMark('cm-link-url').range(url.from, url.to));
            return false;
          }
          const altRaw = doc.sliceString(marks[0].to, marks[1].from);
          const size = /\|(\d+(?:x\d+)?)\s*$/.exec(altRaw);
          const alt = size ? altRaw.slice(0, size.index) : altRaw;
          const src = imageUrl(dir, doc.sliceString(url.from, url.to));
          out.push(Decoration.replace({ widget: new ImageWidget(src, alt, size ? size[1] : null) }).range(node.from, node.to));
          return false;
        }
        case 'Autolink': {
          if (!touched(node.from, node.to)) {
            const raw = cleanDestination(doc.sliceString(node.from, node.to).replace(/^<|>$/g, ''));
            out.push(hide.range(node.from, node.from + 1));
            out.push(hide.range(node.to - 1, node.to));
            out.push(
              plainMark('cm-rendered-link cm-external-link', { 'data-link-kind': 'url', 'data-link-target': raw, title: raw }).range(
                node.from + 1,
                node.to - 1,
              ),
            );
          } else {
            out.push(plainMark('cm-autolink-source').range(node.from, node.to));
          }
          return false;
        }
        case 'URL': {
          const parent = node.node.parent?.name;
          if (parent === 'Link' || parent === 'Image' || parent === 'Autolink' || parent === 'LinkReference') return false;
          const raw = doc.sliceString(node.from, node.to);
          if (touched(node.from, node.to)) out.push(plainMark('cm-link-label').range(node.from, node.to));
          else
            out.push(
              plainMark('cm-rendered-link cm-external-link', {
                'data-link-kind': 'url',
                'data-link-target': /^www\./i.test(raw) ? 'https://' + raw : raw,
              }).range(node.from, node.to),
            );
          return false;
        }
        case 'Wikilink':
        case 'WikiEmbed': {
          const off = name === 'WikiEmbed' ? 3 : 2;
          const info = parseWikiInner(doc.sliceString(node.from + off, node.to - 2));
          if (touched(node.from, node.to)) {
            out.push(plainMark('cm-wikilink-source').range(node.from, node.to));
            return false;
          }
          if (name === 'WikiEmbed' && isImagePath(info.file)) {
            const size = /^\d+(x\d+)?$/.test(info.display) ? info.display : null;
            out.push(
              Decoration.replace({ widget: new ImageWidget(imageUrl(dir, info.file), size ? info.file : info.display, size) }).range(
                node.from,
                node.to,
              ),
            );
          } else {
            const cls = 'cm-rendered-link cm-wikilink' + (name === 'WikiEmbed' ? ' cm-wiki-embed' : '');
            const kind = info.file ? 'wiki' : 'heading';
            const target = info.file ? info.target : info.heading;
            out.push(Decoration.replace({ widget: new LinkWidget(info.display, kind, target, cls) }).range(node.from, node.to));
          }
          return false;
        }
        case 'InlineMath': {
          const src = doc.sliceString(node.from, node.to);
          const display = src.startsWith('$$');
          if (touched(node.from, node.to)) {
            out.push(plainMark('cm-math-source').range(node.from, node.to));
          } else {
            const body = src.slice(display ? 2 : 1, display ? -2 : -1);
            out.push(Decoration.replace({ widget: new InlineMathWidget(body, display) }).range(node.from, node.to));
          }
          return false;
        }
        case 'HorizontalRule': {
          const line = doc.lineAt(node.from);
          if (!lineTouched(node.from)) {
            out.push(lineDeco('cm-hr-line').range(line.from));
            out.push(hide.range(node.from, node.to));
          }
          return false;
        }
        case 'FencedCode': {
          const isTouched = touched(node.from, node.to);
          const firstLine = doc.lineAt(node.from);
          const lastLine = doc.lineAt(node.to);
          const closed = lastLine.number > firstLine.number && /^\s*(`{3,}|~{3,})\s*$/.test(lastLine.text);
          addLines(state, out, node.from, node.to, (_n, first, last) => {
            let cls = 'cm-codeblock';
            if (first) cls += ' cm-codeblock-begin';
            if (last) cls += ' cm-codeblock-end';
            if (!isTouched && ((first) || (last && closed))) cls += ' cm-codeblock-fence-hidden';
            if (isTouched && (first || (last && closed))) cls += ' cm-codeblock-fence';
            return cls;
          });
          if (!isTouched) {
            const info = node.node.getChild('CodeInfo');
            const lang = info ? doc.sliceString(info.from, info.to) : '';
            out.push(Decoration.replace({ widget: new CodeLabelWidget(lang) }).range(firstLine.from, firstLine.to));
            if (closed && lastLine.to > lastLine.from) out.push(hide.range(lastLine.from, lastLine.to));
          }
          return false;
        }
        case 'CodeBlock':
          addLines(state, out, node.from, node.to, () => 'cm-codeblock cm-indented-code');
          return false;
        case 'Blockquote': {
          const firstLine = doc.lineAt(node.from);
          const lastLine = doc.lineAt(node.to);
          const nested = node.node.parent?.name === 'Blockquote';
          const m = nested ? null : CALLOUT_RE.exec(firstLine.text);
          if (!m) {
            if (!nested) addLines(state, out, node.from, node.to, () => 'cm-quote');
            return;
          }
          const kind = calloutKind(m[2]);
          const foldable = m[3] !== '';
          const collapsed = foldable && (m[3] === '-') !== isToggled(state, firstLine.from);
          const attrs = { style: `--callout-color: ${kind.color}` };
          const single = collapsed || lastLine.number === firstLine.number;
          for (let n = firstLine.number; n <= lastLine.number; n++) {
            const line = doc.line(n);
            let cls = `cm-callout cm-callout-${kind.type}`;
            if (n === firstLine.number) cls += ' cm-callout-first';
            if (n === lastLine.number || (single && n === firstLine.number)) cls += ' cm-callout-last';
            out.push(lineDeco(cls, attrs).range(line.from));
          }
          calloutTitleLines.add(firstLine.number);
          const headEnd = firstLine.from + firstLine.text.length - m[4].length;
          if (!lineTouched(firstLine.from)) {
            out.push(
              Decoration.replace({ widget: new CalloutIconWidget(kind.icon, m[4].trim() ? null : kind.label) }).range(
                firstLine.from,
                headEnd,
              ),
            );
            if (m[4].length) out.push(markDeco('cm-callout-title').range(headEnd, firstLine.to));
          } else {
            out.push(markDeco('cm-callout-title-source').range(firstLine.from, firstLine.to));
          }
          if (foldable) {
            out.push(
              Decoration.widget({ widget: new FoldWidget(firstLine.from, collapsed), side: 1 }).range(firstLine.to),
            );
          }
          return;
        }
        case 'QuoteMark': {
          const line = doc.lineAt(node.from);
          if (calloutTitleLines.has(line.number) && !lineTouched(node.from)) return false;
          if (!lineTouched(node.from)) {
            const end = doc.sliceString(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to;
            out.push(hide.range(node.from, end));
          } else {
            out.push(markDeco('cm-quote-mark').range(node.from, node.to));
          }
          return false;
        }
        case 'ListItem': {
          // A hanging indent, so line breaks respect the indentation. The depth sets the indent, not the spaces of the source, so the spaces before
          // the mark are hidden. The mark and its space sit in a box (.cm-list-prefix), and the line has a negative
          // text-indent of the box's width, so a wrapped line starts under the text. The box has a fixed width, but
          // in a numbered list whose widest number has two digits or more, it takes that many digit widths
          // (cm-list-wide), so the mark fits in any font and every item's text starts at the same place.
          const line = doc.lineAt(node.from);
          const depth = Math.min(listDepth(node), 6);
          const item = node.node;
          const mark = item.getChild('ListMark');
          const taskMarker = item.getChild('Task')?.getChild('TaskMarker');
          const list = item.parent;
          const kind = taskMarker ? 'task' : list?.name === 'OrderedList' ? 'number' : 'bullet';
          let digits = 1;
          if (kind === 'number' && list) {
            digits = digitsOf.get(list.from) ?? listDigits(list, doc);
            digitsOf.set(list.from, digits);
          }
          // Not cm-list-number: that class colors the number mark itself.
          const wide = digits > 1 ? ` cm-list-wide cm-list-digits-${Math.min(digits, 9)}` : '';
          const cls = `cm-list-depth-${depth} cm-list-kind-${kind}${wide}`;
          const hideIndent = (l: { from: number }, upTo: number) => {
            let ws = upTo;
            while (ws > l.from && /[ \t]/.test(doc.sliceString(ws - 1, ws))) ws--;
            if (ws < upTo) out.push(hide.range(ws, upTo));
          };
          out.push(lineDeco(`cm-list-line ${cls}`).range(line.from));
          if (mark && doc.lineAt(mark.from).number === line.number) {
            hideIndent(line, mark.from);
            const markEnd = taskMarker ? taskMarker.to : mark.to;
            const end = doc.sliceString(markEnd, markEnd + 1) === ' ' ? markEnd + 1 : markEnd;
            // inclusiveStart: the box starts before the bullet or checkbox widget at the same position, so it wraps it.
            out.push(Decoration.mark({ class: 'cm-list-prefix', inclusiveStart: true }).range(mark.from, end));
          }
          // Further lines of the same item (not of a nested list) keep the indent of its text.
          const nested = [...item.getChildren('BulletList'), ...item.getChildren('OrderedList')].map((c) => [doc.lineAt(c.from).number, doc.lineAt(c.to).number]);
          const lastLine = doc.lineAt(node.to).number;
          for (let n = line.number + 1; n <= lastLine; n++) {
            const l = doc.line(n);
            if (l.length === 0 || nested.some(([a, b]) => n >= a && n <= b)) continue;
            const text = l.text.length - l.text.trimStart().length;
            out.push(lineDeco(`cm-list-cont ${cls}`).range(l.from));
            hideIndent(l, l.from + text);
          }
          return;
        }
        case 'ListMark': {
          const item = node.node.parent;
          const list = item?.parent;
          if (!item || !list) return false;
          const task = item.getChild('Task');
          const marker = task?.getChild('TaskMarker');
          if (marker) {
            const checked = /x/i.test(doc.sliceString(marker.from, marker.to));
            if (!touched(node.from, marker.to)) {
              // The task text names the checkbox for a screen reader.
              const label = task ? doc.sliceString(marker.to, task.to).split('\n', 1)[0].trim().slice(0, 120) : '';
              out.push(Decoration.replace({ widget: new CheckboxWidget(checked, label) }).range(node.from, marker.to));
            }
            if (checked && task && marker.to + 1 < task.to) out.push(markDeco('cm-task-done').range(marker.to + 1, task.to));
            return false;
          }
          if (list.name === 'BulletList') {
            if (!touched(node.from, node.to)) {
              out.push(Decoration.replace({ widget: new BulletWidget(listDepth(node)) }).range(node.from, node.to));
            } else {
              out.push(markDeco('cm-list-mark').range(node.from, node.to));
            }
          } else {
            out.push(markDeco('cm-list-number').range(node.from, node.to));
          }
          return false;
        }
        case 'HTMLTag': {
          // A <br> is a line break while the cursor is not on its line (ARCHITECTURE.md 5.1). In a table cell the
          // line is the cell, so the cell editor shows the source.
          const line = doc.lineAt(node.from);
          // A table here is the table source ("Edit as markdown"): its <br> stays text, as the cell editor shows it.
          const inTable = !!node.node.parent?.parent && /^Table/.test(node.node.parent.name);
          if (state.facet(renderHtmlFacet) && !inTable && isBrTag(doc.sliceString(node.from, node.to)) && !touched(line.from, line.to)) {
            out.push(Decoration.replace({ widget: new BrWidget() }).range(node.from, node.to));
            return false;
          }
          out.push(plainMark('cm-html').range(node.from, node.to));
          return false;
        }
        case 'Comment':
          out.push(plainMark('cm-html').range(node.from, node.to));
          return false;
      }
      return;
    },
  });
  return Decoration.set(out, true);
}

export const inlinePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        syntaxTree(update.state) !== syntaxTree(update.startState) ||
        update.state.field(focusField) !== update.startState.field(focusField) ||
        update.state.field(foldToggles) !== update.startState.field(foldToggles) ||
        update.state.field(rawTableField, false) !== update.startState.field(rawTableField, false) ||
        update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshPreview)))
      ) {
        this.decorations = build(update.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);
