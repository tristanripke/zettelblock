// Formatting commands (ARCHITECTURE.md 5.2). Ctrl+B, Ctrl+I and the other
// format keys, a Format menu, a toolbar near a selection, and a link popup. The rules:
// - A command works on the selection, or on the word at the cursor when there is none.
// - Mixed selection: the command applies its format to all of it. Only when all of it already has
//   the format does the command remove it. The same rule holds for every format.
// - One command is one change, so one Ctrl+Z takes it back.
// This module is pure logic on an EditorState, so Vitest can test it.
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { EditorSelection, type ChangeSpec, type EditorState, type TransactionSpec } from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';

export type InlineFormat = 'bold' | 'italic' | 'strikethrough' | 'highlight' | 'inlineCode';
export type BlockFormat = 'heading1' | 'heading2' | 'heading3' | 'heading4' | 'heading5' | 'heading6' | 'normalText' | 'bulletList' | 'numberedList' | 'taskList' | 'quote';
export type FormatAction = InlineFormat | BlockFormat | 'link';

export const INLINE_FORMATS: readonly InlineFormat[] = ['bold', 'italic', 'strikethrough', 'highlight', 'inlineCode'];
export const BLOCK_FORMATS: readonly BlockFormat[] = ['heading1', 'heading2', 'heading3', 'heading4', 'heading5', 'heading6', 'normalText', 'bulletList', 'numberedList', 'taskList', 'quote'];
export const FORMAT_ACTIONS: ReadonlySet<string> = new Set<string>([...INLINE_FORMATS, ...BLOCK_FORMATS, 'link']);

const INLINE: Record<InlineFormat, { mark: string; node: string }> = {
  bold: { mark: '**', node: 'StrongEmphasis' },
  italic: { mark: '*', node: 'Emphasis' },
  strikethrough: { mark: '~~', node: 'Strikethrough' },
  highlight: { mark: '==', node: 'Highlight' },
  inlineCode: { mark: '`', node: 'InlineCode' },
};

const MARK_NODES = new Set(['EmphasisMark', 'StrikethroughMark', 'HighlightMark', 'CodeMark']);

function tree(state: EditorState): Tree {
  return ensureSyntaxTree(state, state.doc.length, 500) ?? syntaxTree(state);
}

/** The mark children of a format node: the first and the last mark. */
function marksOf(node: SyntaxNode): { open: SyntaxNode; close: SyntaxNode } | null {
  const marks: SyntaxNode[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) if (MARK_NODES.has(c.name)) marks.push(c);
  if (marks.length < 2) return null;
  return { open: marks[0], close: marks[marks.length - 1] };
}

/** The format nodes of one kind that touch [from, to), outermost only. */
function formatNodes(state: EditorState, name: string, from: number, to: number): SyntaxNode[] {
  const found: SyntaxNode[] = [];
  tree(state).iterate({
    from: Math.max(0, from - 1),
    to: Math.min(state.doc.length, to + 1),
    enter: (n) => {
      if (n.name !== name) return;
      // A node that ends where the range starts (or starts where it ends) touches it only at the edge.
      if (n.to > from && n.from < to) found.push(n.node);
      else if (from === to && n.from <= from && n.to >= to) found.push(n.node);
      return false;
    },
  });
  return found;
}

/** Split [from, to) into one piece per line, without the spaces at both ends. */
function lineSegments(state: EditorState, from: number, to: number): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  const first = state.doc.lineAt(from).number;
  const last = state.doc.lineAt(to).number;
  for (let n = first; n <= last; n++) {
    const line = state.doc.line(n);
    let a = Math.max(from, line.from);
    let b = Math.min(to, line.to);
    while (a < b && /\s/.test(state.doc.sliceString(a, a + 1))) a++;
    while (b > a && /\s/.test(state.doc.sliceString(b - 1, b))) b--;
    if (b > a) out.push({ from: a, to: b });
  }
  return out;
}

/** True when every character of the segment lies in one of the nodes. */
function covered(seg: { from: number; to: number }, nodes: SyntaxNode[]): boolean {
  let pos = seg.from;
  const sorted = [...nodes].sort((a, b) => a.from - b.from);
  for (const n of sorted) {
    if (n.from > pos) return false;
    pos = Math.max(pos, n.to);
    if (pos >= seg.to) return true;
  }
  return pos >= seg.to;
}

/**
 * Toggle an inline format on the main selection (or the word at the cursor). Returns the transaction,
 * or null when there is nothing to do.
 */
export function toggleInline(state: EditorState, format: InlineFormat): TransactionSpec | null {
  const { mark, node } = INLINE[format];
  const sel = state.selection.main;
  let from = sel.from;
  let to = sel.to;
  if (sel.empty) {
    // The cursor in an existing format of this kind: remove it.
    const around = formatNodes(state, node, from, to).find((n) => n.from < from && n.to > from);
    if (around) return unwrap(state, [around], sel.head);
    const word = state.wordAt(sel.head);
    if (!word) {
      // No word: insert the marks and put the cursor between them.
      return {
        changes: { from: sel.head, insert: mark + mark },
        selection: EditorSelection.cursor(sel.head + mark.length),
        userEvent: 'input.format',
        scrollIntoView: true,
      };
    }
    from = word.from;
    to = word.to;
  }
  const segments = lineSegments(state, from, to);
  if (segments.length === 0) return null;
  const perSegment = segments.map((seg) => ({ seg, nodes: formatNodes(state, node, seg.from, seg.to) }));
  const all = perSegment.every(({ seg, nodes }) => covered(seg, nodes));
  if (all) {
    const nodes = [...new Map(perSegment.flatMap((p) => p.nodes).map((n) => [n.from, n])).values()];
    return unwrap(state, nodes, null, sel.empty ? null : { from, to });
  }
  // Apply: each segment, merged with the nodes of this kind that it touches, gets one pair of marks.
  const changes: ChangeSpec[] = [];
  const ranges: { from: number; to: number }[] = [];
  let shift = 0;
  for (const { seg, nodes } of perSegment) {
    const a = Math.min(seg.from, ...nodes.map((n) => n.from));
    const b = Math.max(seg.to, ...nodes.map((n) => n.to));
    let inner = state.doc.sliceString(a, b);
    // Drop the marks of the merged nodes, from the end so the offsets stay right.
    const cuts = nodes.flatMap((n) => {
      const m = marksOf(n);
      return m ? [m.open, m.close] : [];
    });
    for (const c of cuts.sort((x, y) => y.from - x.from)) inner = inner.slice(0, c.from - a) + inner.slice(c.to - a);
    changes.push({ from: a, to: b, insert: mark + inner + mark });
    ranges.push({ from: a + shift + mark.length, to: a + shift + mark.length + inner.length });
    shift += 2 * mark.length + inner.length - (b - a);
  }
  const selection = sel.empty
    ? EditorSelection.cursor(Math.min(ranges[0].to, sel.head + mark.length))
    : EditorSelection.range(ranges[0].from, ranges[ranges.length - 1].to);
  return { changes, selection, userEvent: 'input.format', scrollIntoView: true };
}

/** Remove the marks of the nodes. With `cursor`, keep a cursor. Without it, select the old range without marks. */
function unwrap(state: EditorState, nodes: SyntaxNode[], cursor: number | null, select: { from: number; to: number } | null = null): TransactionSpec {
  const changes: ChangeSpec[] = [];
  for (const n of nodes) {
    const m = marksOf(n);
    if (!m) continue;
    changes.push({ from: m.open.from, to: m.open.to }, { from: m.close.from, to: m.close.to });
  }
  const set = state.changes(changes);
  const selection =
    cursor !== null
      ? EditorSelection.cursor(set.mapPos(cursor, -1))
      : select
        ? EditorSelection.range(set.mapPos(select.from, 1), set.mapPos(select.to, -1))
        : state.selection.map(set);
  return { changes: set, selection, userEvent: 'input.format', scrollIntoView: true };
}

/** The range that an inline action works on: the selection, or the word at the cursor. */
function inlineRange(state: EditorState): { from: number; to: number } | null {
  const sel = state.selection.main;
  if (!sel.empty) return { from: sel.from, to: sel.to };
  const word = state.wordAt(sel.head);
  return word ? { from: word.from, to: word.to } : null;
}

/**
 * True when all of the selection already has the inline format (the "on" state of the toolbar, 5.2).
 * It is the same test as the toggle rule: an action on an "on" format removes it.
 */
export function inlineActive(state: EditorState, format: InlineFormat): boolean {
  const { node } = INLINE[format];
  const sel = state.selection.main;
  if (sel.empty) return formatNodes(state, node, sel.from, sel.to).some((n) => n.from < sel.from && n.to > sel.from);
  const segments = lineSegments(state, sel.from, sel.to);
  return segments.length > 0 && segments.every((seg) => covered(seg, formatNodes(state, node, seg.from, seg.to)));
}

/**
 * Clear formatting: remove every inline format (bold, italic, strikethrough,
 * highlight, inline code) that touches the selection, or the word at the cursor. A format that reaches
 * past the selection goes as a whole. Links stay. One undo step.
 */
export function clearInline(state: EditorState): TransactionSpec | null {
  const range = inlineRange(state);
  if (!range) return null;
  const nodes = INLINE_FORMATS.flatMap((f) => formatNodes(state, INLINE[f].node, range.from, range.to));
  if (nodes.length === 0) return null;
  const sel = state.selection.main;
  return unwrap(state, nodes, sel.empty ? sel.head : null, sel.empty ? null : range);
}

/* Block formats: headings, lists, tasks, quotes, normal text. */

/** The block prefix of a line: quote marks, the indent, a heading, or a list mark with a task box. */
export interface LinePrefix {
  /** "> " marks and spaces before the content. */
  quote: string;
  indent: string;
  heading: number;
  list: 'bullet' | 'numbered' | null;
  task: ' ' | 'x' | null;
  /** The length of the whole prefix. */
  length: number;
}

const PREFIX = /^([ \t]*(?:>[ \t]?)*)([ \t]*)(?:(#{1,6})[ \t]+|(?:([-*+])|(\d{1,9})[.)])[ \t]+(?:\[([ xX])\][ \t]+)?)?/;

export function parsePrefix(text: string): LinePrefix {
  const m = PREFIX.exec(text)!;
  const quote = /[>]/.test(m[1]) ? m[1] : '';
  const indent = quote ? m[2] : m[1] + m[2];
  return {
    quote,
    indent,
    heading: m[3] ? m[3].length : 0,
    list: m[4] ? 'bullet' : m[5] ? 'numbered' : null,
    task: m[6] ? (m[6] === ' ' ? ' ' : 'x') : null,
    length: m[0].length,
  };
}

/** The lines of the main selection. A selection that ends at a line start leaves that line out. */
function selectedLines(state: EditorState) {
  const sel = state.selection.main;
  const first = state.doc.lineAt(sel.from);
  let last = state.doc.lineAt(sel.to);
  if (!sel.empty && sel.to === last.from && last.number > first.number) last = state.doc.line(last.number - 1);
  const lines = [];
  for (let n = first.number; n <= last.number; n++) lines.push(state.doc.line(n));
  // In a selection of several lines, empty lines keep their state.
  return lines.length > 1 ? lines.filter((l) => l.text.trim() !== '') : lines;
}

function has(p: LinePrefix, format: BlockFormat): boolean {
  switch (format) {
    case 'bulletList':
      return p.list === 'bullet' && p.task === null;
    case 'numberedList':
      return p.list === 'numbered';
    case 'taskList':
      return p.task !== null;
    case 'quote':
      return p.quote !== '';
    case 'normalText':
      return p.heading === 0 && p.list === null && p.quote === '';
    default:
      return p.heading === Number(format.slice(-1));
  }
}

/** True when all lines of the selection have the block format (the "on" state of the toolbar). */
export function blockActive(state: EditorState, format: BlockFormat): boolean {
  const lines = selectedLines(state);
  return lines.length > 0 && lines.every((l) => has(parsePrefix(l.text), format));
}

/** The heading level that all lines of the selection share (1 to 6), 0 for normal text, null for a mix. */
export function headingLevel(state: EditorState): number | null {
  const levels = new Set(selectedLines(state).map((l) => parsePrefix(l.text).heading));
  return levels.size === 1 ? [...levels][0] : null;
}

/** Set or remove a block format on the lines of the selection (the toggle rule of 5.2). */
export function toggleBlock(state: EditorState, format: BlockFormat): TransactionSpec | null {
  const lines = selectedLines(state);
  if (lines.length === 0) return null;
  const prefixes = lines.map((l) => parsePrefix(l.text));
  const remove = format !== 'normalText' && prefixes.every((p) => has(p, format));
  const changes: ChangeSpec[] = [];
  let number = 1;
  lines.forEach((line, i) => {
    const p = prefixes[i];
    const lead = p.quote + p.indent;
    let next: string;
    if (format === 'normalText') next = '';
    else if (format === 'quote') next = remove ? p.indent + listPart(p) : `> ${p.quote}${p.indent}${p.heading ? '#'.repeat(p.heading) + ' ' : ''}${listPart(p)}`;
    else if (remove) next = lead;
    else if (format === 'bulletList') next = `${lead}- `;
    else if (format === 'numberedList') next = `${lead}${number++}. `;
    else if (format === 'taskList') next = `${lead}- [${p.task ?? ' '}] `;
    else next = `${p.quote}${'#'.repeat(Number(format.slice(-1)))} `;
    // A quote removes only one level of quote marks and keeps the rest of the prefix.
    if (format === 'quote' && remove) {
      const q = p.quote.replace(/^[ \t]*>[ \t]?/, '');
      next = q + p.indent + (p.heading ? '#'.repeat(p.heading) + ' ' : '') + listPart(p);
    }
    const old = line.text.slice(0, p.length);
    if (old !== next) changes.push({ from: line.from, to: line.from + p.length, insert: next });
  });
  if (changes.length === 0) return null;
  const set = state.changes(changes);
  return { changes: set, selection: state.selection.map(set, 1), userEvent: 'input.format', scrollIntoView: true };
}

/** The list mark and task box of a prefix, as text. */
function listPart(p: LinePrefix): string {
  if (p.list === null) return '';
  return (p.list === 'bullet' ? '- ' : '1. ') + (p.task !== null ? `[${p.task}] ` : '');
}

/* Links (the popup in ui/linkpopup.ts). */

export interface LinkAt {
  from: number;
  to: number;
  text: string;
  url: string;
}

/** The markdown link [text](url) at the main selection, or null. */
export function linkAt(state: EditorState): LinkAt | null {
  const sel = state.selection.main;
  let found: LinkAt | null = null;
  tree(state).iterate({
    from: Math.max(0, sel.from - 1),
    to: Math.min(state.doc.length, sel.to + 1),
    enter: (n) => {
      if (n.name !== 'Link' || !(n.from <= sel.from && n.to >= sel.to)) return;
      const marks = n.node.getChildren('LinkMark');
      const url = n.node.getChild('URL');
      if (marks.length < 2 || !url) return false;
      found = { from: n.from, to: n.to, text: state.doc.sliceString(marks[0].to, marks[1].from), url: state.doc.sliceString(url.from, url.to) };
      return false;
    },
  });
  return found;
}

/** A URL in markdown: angle brackets around one with spaces or parentheses. */
function linkTarget(url: string): string {
  const u = url.trim();
  return /[\s()]/.test(u) && !/^<.*>$/.test(u) ? `<${u}>` : u;
}

/** Make or replace a link. `at` is an existing link to replace, else the selection. */
export function setLink(state: EditorState, text: string, url: string, at: LinkAt | null): TransactionSpec {
  const from = at ? at.from : state.selection.main.from;
  const to = at ? at.to : state.selection.main.to;
  const label = text.trim() === '' ? url.trim() : text;
  const insert = `[${label.replace(/([[\]])/g, '\\$1')}](${linkTarget(url)})`;
  return { changes: { from, to, insert }, selection: EditorSelection.cursor(from + insert.length), userEvent: 'input.format', scrollIntoView: true };
}

/** Remove the link and keep its text. */
export function removeLink(_state: EditorState, at: LinkAt): TransactionSpec {
  return { changes: { from: at.from, to: at.to, insert: at.text }, selection: EditorSelection.range(at.from, at.from + at.text.length), userEvent: 'input.format' };
}
