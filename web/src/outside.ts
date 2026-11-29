// Undo agent change and the history of outside changes (ARCHITECTURE.md 3.5).
// No DOM code: Vitest tests this module with plain EditorStates.
//
// An outside change is an edit that the user did not type: an agent edit through
// zblock ('agent') or a change on disk ('external'). Agents also change files on
// disk with their own tools, so both kinds count. The user's own undo history
// (Ctrl+Z) never holds them. This module keeps them apart:
//
// - Steps: each outside change gives an undo step, the inverse change. Every later
//   edit (by the user or from outside) maps the step, so "Undo agent change" takes
//   back only that change and keeps the later edits. When a later edit touches the
//   text of the step, the step has a conflict: it cannot be undone on its own.
// - Rounds: outside changes that come close together form a round. A round keeps
//   the text from before it and after it, in memory only, for the History list.
import DiffMatchPatch from 'diff-match-patch';
import { Annotation, ChangeSet, StateField, Transaction, type EditorState, type Text } from '@codemirror/state';

export type OutsideKind = 'agent' | 'external';

/** Marks a transaction that came from the disk ('external') or an agent ('agent'). */
export const remoteEdit = Annotation.define<OutsideKind>();

/** Marks the transaction of "Undo agent change" or "Redo agent change". */
export const outsideUndo = Annotation.define<'undo' | 'redo'>();

/** Text that a step inserted (from < to), or a place where it deleted text (from == to). */
interface Guard {
  from: number;
  to: number;
}

export interface Step {
  id: number;
  kind: OutsideKind;
  /** Milliseconds since 1970, when the outside change came. */
  time: number;
  /** The change that this step applies to the current text. */
  changes: ChangeSet;
  guards: Guard[];
  /** A later edit changed the text of this step, so it cannot be applied on its own. */
  conflict: boolean;
}

export interface OutsideState {
  undo: readonly Step[];
  redo: readonly Step[];
  nextId: number;
}

/** The undo steps that a tab keeps. Older steps go. */
export const MAX_STEPS = 100;

function guardsOf(changes: ChangeSet): Guard[] {
  const out: Guard[] = [];
  changes.iterChanges((_fromA, _toA, fromB, toB) => out.push({ from: fromB, to: toB }));
  return out;
}

/** True when `changes` edits inside the guarded text (edits right at its edges are fine). */
function touches(changes: ChangeSet, g: Guard): boolean {
  let hit = false;
  changes.iterChangedRanges((fromA, toA) => {
    if (hit) return;
    if (g.from < g.to) hit = fromA < g.to && toA > g.from;
    else hit = fromA < g.from && toA > g.from;
  });
  return hit;
}

function mapStep(step: Step, changes: ChangeSet): Step {
  return {
    ...step,
    changes: step.changes.map(changes),
    conflict: step.conflict || step.guards.some((g) => touches(changes, g)),
    guards: step.guards.map((g) =>
      g.from === g.to
        ? { from: changes.mapPos(g.from, -1), to: changes.mapPos(g.from, -1) }
        : { from: changes.mapPos(g.from, 1), to: Math.max(changes.mapPos(g.from, 1), changes.mapPos(g.to, -1)) },
    ),
  };
}

function stepOf(id: number, kind: OutsideKind, time: number, tr: Transaction): Step {
  return { id, kind, time, changes: tr.changes.invert(tr.startState.doc), guards: guardsOf(tr.changes), conflict: false };
}

export const outsideField = StateField.define<OutsideState>({
  create: () => ({ undo: [], redo: [], nextId: 1 }),
  update(value, tr) {
    if (!tr.docChanged) return value;
    const own = tr.annotation(outsideUndo);
    const kind = tr.annotation(remoteEdit);
    let undo = [...value.undo];
    let redo = [...value.redo];
    let nextId = value.nextId;
    if (own === 'undo' && undo.length) {
      const step = undo.pop()!;
      undo = undo.map((s) => mapStep(s, tr.changes));
      redo = redo.map((s) => mapStep(s, tr.changes));
      redo.push(stepOf(step.id, step.kind, step.time, tr));
    } else if (own === 'redo' && redo.length) {
      const step = redo.pop()!;
      undo = undo.map((s) => mapStep(s, tr.changes));
      redo = redo.map((s) => mapStep(s, tr.changes));
      undo.push(stepOf(step.id, step.kind, step.time, tr));
    } else {
      undo = undo.map((s) => mapStep(s, tr.changes));
      redo = redo.map((s) => mapStep(s, tr.changes));
      if (kind) {
        undo.push(stepOf(nextId++, kind, Date.now(), tr));
        if (undo.length > MAX_STEPS) undo = undo.slice(-MAX_STEPS);
        // A new outside change ends the redo chain, as in every undo history.
        redo = [];
      }
    }
    return { undo, redo, nextId };
  },
});

export type StepResult = { ok: true; step: Step } | { ok: false; reason: 'none' | 'conflict'; step?: Step };

/** The step that "Undo agent change" (or "Redo agent change") applies next, or why it cannot. */
export function nextStep(state: EditorState, which: 'undo' | 'redo'): StepResult {
  const s = state.field(outsideField, false);
  const list = which === 'undo' ? s?.undo : s?.redo;
  const step = list?.[list.length - 1];
  if (!step) return { ok: false, reason: 'none' };
  if (step.conflict) return { ok: false, reason: 'conflict', step };
  return { ok: true, step };
}

/** The transaction spec of an undo or redo. The user's own undo history does not record it. */
export function stepSpec(step: Step, which: 'undo' | 'redo') {
  return {
    changes: step.changes,
    annotations: [outsideUndo.of(which), Transaction.addToHistory.of(false), Transaction.userEvent.of(`${which}.agent`)],
  };
}

/* Rounds (the History list). */

export interface Round {
  id: number;
  kind: OutsideKind;
  /** Milliseconds since 1970: the first and the last change of the round. */
  start: number;
  end: number;
  /** The text before the first change and after the last change of the round. */
  before: string;
  after: string;
  /** The number of outside changes in the round. */
  edits: number;
}

/** Changes of the same kind less than this apart, with no user edit between, form one round. */
export const ROUND_GAP_MS = 5000;
/** The rounds that a tab keeps, and the characters that their texts may use together. */
export const MAX_ROUNDS = 20;
export const MAX_ROUND_CHARS = 20_000_000;

/** The rounds of one tab, newest last. In memory only: nothing goes to disk or to the network. */
export class RoundLog {
  private list: Round[] = [];
  private nextId = 1;
  /** False after a user edit: the next outside change starts a new round. */
  private open = false;

  get rounds(): readonly Round[] {
    return this.list;
  }

  /** The user typed (or used undo, redo, or restore): the next outside change starts a round. */
  closeRound() {
    this.open = false;
  }

  /** Record an outside change from `before` to `after` at `now`. Returns the round it went into, or null when it was too large to keep. */
  record(kind: OutsideKind, before: string, after: string, now: number): Round | null {
    const last = this.list[this.list.length - 1];
    if (this.open && last && last.kind === kind && now - last.end < ROUND_GAP_MS) {
      last.after = after;
      last.end = now;
      last.edits++;
      this.trim();
      return this.list.includes(last) ? last : null;
    }
    if (before.length + after.length > MAX_ROUND_CHARS) return null;
    const round: Round = { id: this.nextId++, kind, start: now, end: now, before, after, edits: 1 };
    this.list.push(round);
    this.open = true;
    this.trim();
    return round;
  }

  private trim() {
    if (this.list.length > MAX_ROUNDS) this.list = this.list.slice(-MAX_ROUNDS);
    let total = this.list.reduce((n, r) => n + r.before.length + r.after.length, 0);
    while (this.list.length > 1 && total > MAX_ROUND_CHARS) {
      const gone = this.list.shift()!;
      total -= gone.before.length + gone.after.length;
    }
  }
}

/* Line diffs for the History list. */

export interface DiffLine {
  kind: ' ' | '+' | '-';
  text: string;
}

function lineDiff(before: string, after: string): [number, string][] {
  const dmp = new DiffMatchPatch();
  const { chars1, chars2, lineArray } = dmp.diff_linesToChars_(before, after);
  const diffs = dmp.diff_main(chars1, chars2, false);
  dmp.diff_charsToLines_(diffs, lineArray);
  return diffs;
}

function linesOf(text: string): string[] {
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Lines added and removed from `before` to `after`. */
export function lineStats(before: string, after: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const [op, text] of lineDiff(before, after)) {
    if (op === 1) added += linesOf(text).length;
    else if (op === -1) removed += linesOf(text).length;
  }
  return { added, removed };
}

/**
 * The changed lines from `before` to `after`, with `context` unchanged lines around each change.
 * A null entry marks lines that the diff leaves out.
 */
export function diffLines(before: string, after: string, context = 3): (DiffLine | null)[] {
  const all: DiffLine[] = [];
  for (const [op, text] of lineDiff(before, after)) {
    const kind = op === 1 ? '+' : op === -1 ? '-' : ' ';
    for (const line of linesOf(text)) all.push({ kind, text: line });
  }
  const keep = all.map(() => false);
  all.forEach((l, i) => {
    if (l.kind === ' ') return;
    for (let j = Math.max(0, i - context); j <= Math.min(all.length - 1, i + context); j++) keep[j] = true;
  });
  const out: (DiffLine | null)[] = [];
  all.forEach((l, i) => {
    if (keep[i]) out.push(l);
    else if (out.length && out[out.length - 1] !== null) out.push(null);
  });
  if (out[out.length - 1] === null) out.pop();
  return out;
}

/** True when the document equals `text` (a caller skips a restore that changes nothing). */
export function sameText(doc: Text, text: string): boolean {
  return doc.length === text.length && doc.toString() === text;
}
