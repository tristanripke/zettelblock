// Agent operations (ARCHITECTURE.md 6.3). Lines and columns are 1-based.
// A column counts UTF-16 code units, as JavaScript strings do.
import { EditorSelection, type EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { Doc } from './doc';
import { diffToChanges, findAll, type TextChange } from './merge';
import { findHeading, outline } from './outline';

export interface LineColumn {
  line: number;
  column: number;
}

export class OpError extends Error {}

function toLineColumn(state: EditorState, pos: number): LineColumn {
  const line = state.doc.lineAt(pos);
  return { line: line.number, column: pos - line.from + 1 };
}

function toPos(state: EditorState, at: unknown, name: string): number {
  if (!at || typeof at !== 'object') throw new OpError(`${name} must be an object { line, column }.`);
  const { line, column } = at as Partial<LineColumn>;
  if (!Number.isInteger(line) || (line as number) < 1 || (line as number) > state.doc.lines) {
    throw new OpError(`${name}.line must be an integer from 1 to ${state.doc.lines}.`);
  }
  const l = state.doc.line(line as number);
  const col = column === undefined ? 1 : column;
  if (!Number.isInteger(col) || (col as number) < 1 || (col as number) > l.length + 1) {
    throw new OpError(`${name}.column must be an integer from 1 to ${l.length + 1} on line ${line}.`);
  }
  return l.from + (col as number) - 1;
}

function str(args: Record<string, unknown>, key: string, required = true): string {
  const v = args[key];
  if (typeof v === 'string') return v;
  if (!required && v === undefined) return '';
  throw new OpError(`${key} must be a string.`);
}

// The editor operations: each is one `case 'name':` line, and this file has no other `case '...'` line. A test of
// the Rust core (the_ops_are_those_of_the_page in shell-tauri/crates/zettelblock-core/src/protocol.rs) reads these
// lines and compares them with its own list, so a new operation needs a change on both sides.
export function runOp(doc: Doc, op: string, args: Record<string, unknown> = {}): unknown {
  const view = doc.view;
  const state = view.state;
  switch (op) {
    case 'read': {
      const sel = state.selection.main;
      return {
        text: state.doc.toString(),
        selection: { anchor: toLineColumn(state, sel.anchor), head: toLineColumn(state, sel.head) },
        dirty: doc.isDirty,
      };
    }
    case 'replace': {
      const oldText = str(args, 'oldText');
      const newText = str(args, 'newText', false);
      if (oldText === '') throw new OpError('oldText must not be empty.');
      const text = state.doc.toString();
      const hits = findAll(text, oldText);
      if (hits.length === 0) throw new OpError('oldText was not found.');
      if (hits.length > 1 && args.replaceAll !== true) {
        throw new OpError(`oldText was found ${hits.length} times. Set replaceAll to true, or add more context to oldText.`);
      }
      const inner = diffToChanges(oldText, newText);
      const changes: TextChange[] = [];
      for (const start of hits) {
        for (const c of inner) changes.push({ from: start + c.from, to: start + c.to, insert: c.insert });
      }
      doc.applyChanges(changes, 'agent');
      return { replacements: hits.length };
    }
    case 'insert': {
      const text = str(args, 'text');
      const at = args.at ?? 'cursor';
      let pos: number;
      if (at === 'start') pos = 0;
      else if (at === 'end') pos = state.doc.length;
      else if (at === 'cursor') pos = state.selection.main.head;
      else pos = toPos(state, at, 'at');
      doc.applyChanges([{ from: pos, to: pos, insert: text }], 'agent');
      return { ok: true };
    }
    case 'setText': {
      doc.applyText(str(args, 'text'), 'agent');
      return { ok: true };
    }
    case 'getSelection': {
      const sel = state.selection.main;
      return {
        anchor: toLineColumn(state, sel.anchor),
        head: toLineColumn(state, sel.head),
        text: state.sliceDoc(sel.from, sel.to),
      };
    }
    case 'setSelection': {
      const anchor = toPos(state, args.anchor, 'anchor');
      const head = args.head === undefined || args.head === null ? anchor : toPos(state, args.head, 'head');
      view.dispatch({
        selection: EditorSelection.single(anchor, head),
        effects: EditorView.scrollIntoView(EditorSelection.range(anchor, head), { y: 'center' }),
        userEvent: 'select.agent',
      });
      return { ok: true };
    }
    case 'scrollTo': {
      let line: number | null = null;
      if (typeof args.heading === 'string') {
        line = findHeading(state, args.heading);
        if (line === null) throw new OpError(`No heading matches "${args.heading}".`);
      } else if (Number.isInteger(args.line)) {
        line = Math.max(1, Math.min(state.doc.lines, args.line as number));
      } else {
        throw new OpError('Give line (integer) or heading (string).');
      }
      doc.scrollToLine(line);
      return { line };
    }
    case 'outline':
      return { headings: outline(state) };
    case 'flush':
      doc.flush();
      return { ok: true };
    default:
      throw new OpError(`Unknown op "${op}".`);
  }
}
