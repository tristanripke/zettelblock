// Scroll position and cursor of a view, for a restart (ARCHITECTURE.md 15).
// Positions are lines and columns, not pixels, so they survive edits and
// changes of theme, zoom, and column width.
import { EditorSelection, type StateEffect, type StateEffectType, type Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

export interface LineColumn {
  line: number;
  column: number;
}

export interface ViewState {
  anchor: LineColumn;
  head: LineColumn;
  /** The first visible document line, 1-based. */
  topLine: number;
  /** The pixels of that line above the top edge of the view. */
  topOffset: number;
}

/** A view state checked against a document: offsets in the document and a valid scroll target. */
export interface ResolvedViewState {
  anchor: number;
  head: number;
  topLine: number;
  topOffset: number;
}

const MAX_OFFSET = 100000;

function toInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.trunc(value);
}

/** Give the document offset for a line and column, clamped to the document. Null for a bad value. */
export function clampLineColumn(doc: Text, value: unknown): number | null {
  if (!value || typeof value !== 'object') return null;
  const line = toInt((value as { line?: unknown }).line);
  const column = toInt((value as { column?: unknown }).column);
  if (line === null) return null;
  if (line > doc.lines) return doc.length;
  const l = doc.line(Math.max(1, line));
  const col = Math.min(Math.max(1, column ?? 1), l.length + 1);
  return l.from + col - 1;
}

/**
 * Check a view state from the Shell against the document. The lines and
 * columns are clamped to the document, which can have changed while Zettelblock
 * was closed. Give null when the value is not a view state at all. Never throw.
 */
export function resolveViewState(doc: Text, state: unknown): ResolvedViewState | null {
  try {
    if (!state || typeof state !== 'object') return null;
    const s = state as Partial<Record<keyof ViewState, unknown>>;
    const head = clampLineColumn(doc, s.head);
    const anchor = clampLineColumn(doc, s.anchor) ?? head;
    const rawTop = toInt(s.topLine);
    const topLine = rawTop === null ? (head === null ? 1 : doc.lineAt(head).number) : Math.min(Math.max(1, rawTop), doc.lines);
    const rawOffset = typeof s.topOffset === 'number' && Number.isFinite(s.topOffset) ? s.topOffset : 0;
    const topOffset = Math.min(Math.max(0, rawOffset), MAX_OFFSET);
    const a = anchor ?? 0;
    return { anchor: a, head: head ?? a, topLine, topOffset };
  } catch {
    return null;
  }
}

function lineColumn(doc: Text, pos: number): LineColumn {
  const line = doc.lineAt(pos);
  return { line: line.number, column: pos - line.from + 1 };
}

/** Read the view state of a view. */
export function captureViewState(view: EditorView): ViewState {
  const { doc, selection } = view.state;
  const main = selection.main;
  // The height of the document part above the top edge of the scroller.
  const above = view.scrollDOM.getBoundingClientRect().top - view.documentTop;
  let topLine = 1;
  let topOffset = 0;
  if (above > 0) {
    const block = view.lineBlockAtHeight(above);
    topLine = doc.lineAt(block.from).number;
    topOffset = Math.max(0, Math.round(above - block.top));
  }
  return { anchor: lineColumn(doc, main.anchor), head: lineColumn(doc, main.head), topLine, topOffset };
}

/**
 * The scroll effect that puts the block of `pos` exactly `offset` pixels above
 * the top edge. CodeMirror makes such an effect for its own scroll snapshots
 * (EditorView.scrollSnapshot), and applies it after it measured the layout.
 * Its constructor is not public, so take it from a snapshot. If that fails,
 * use the public scrollIntoView, which aligns the text and not the block.
 */
function blockScrollEffect(view: EditorView, pos: number, offset: number): StateEffect<unknown> {
  try {
    const snapshot = view.scrollSnapshot() as StateEffect<object> & { type?: StateEffectType<unknown> };
    const Target = snapshot.value.constructor as new (...args: unknown[]) => unknown;
    if (snapshot.type && 'isSnapshot' in snapshot.value) {
      // The target counts from the top of the document, without the padding
      // above the first line. Read the padding from the CSS, because the view
      // can be new and not measured yet.
      const padding = parseFloat(getComputedStyle(view.contentDOM).paddingTop) || view.documentPadding.top;
      return snapshot.type.of(new Target(EditorSelection.cursor(pos), 'start', 'start', -(offset + padding), 0, true));
    }
  } catch {
    // Use the fallback below.
  }
  return EditorView.scrollIntoView(pos, { y: 'start', yMargin: -offset });
}

/** The transaction spec that restores a resolved view state. */
export function restoreSpec(view: EditorView, state: ResolvedViewState) {
  const pos = view.state.doc.line(state.topLine).from;
  // At the top of the document, also show the padding above the first line.
  const offset = state.topLine === 1 && state.topOffset === 0 ? -MAX_OFFSET : state.topOffset;
  return {
    selection: { anchor: state.anchor, head: state.head },
    effects: blockScrollEffect(view, pos, offset),
  };
}

/**
 * Put the view at a saved view state: its selection and its top line. A state that does not fit the text resolves as
 * far as it can, and a state that cannot be read changes nothing. `what` names the restore in the warning when the
 * view refuses it.
 */
export function restorePosition(view: EditorView, saved: unknown, what: string) {
  const restored = resolveViewState(view.state.doc, saved);
  if (!restored) return;
  try {
    view.dispatch(restoreSpec(view, restored));
  } catch (e) {
    console.warn(`[zettelblock] could not ${what}`, e);
  }
}
