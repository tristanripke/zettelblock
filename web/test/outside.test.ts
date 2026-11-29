import { EditorState, Transaction, type ChangeSpec } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import {
  diffLines,
  lineStats,
  MAX_ROUNDS,
  MAX_STEPS,
  nextStep,
  outsideField,
  remoteEdit,
  RoundLog,
  ROUND_GAP_MS,
  stepSpec,
  type OutsideKind,
} from '../src/outside';

const start = (doc: string) => EditorState.create({ doc, extensions: [outsideField] });
const outside = (s: EditorState, changes: ChangeSpec, kind: OutsideKind = 'agent') =>
  s.update({ changes, annotations: [remoteEdit.of(kind), Transaction.addToHistory.of(false)] }).state;
const user = (s: EditorState, changes: ChangeSpec) => s.update({ changes }).state;
const run = (s: EditorState, which: 'undo' | 'redo') => {
  const next = nextStep(s, which);
  if (!next.ok) return { state: s, result: next.reason };
  return { state: s.update(stepSpec(next.step, which)).state, result: 'ok' as const };
};

describe('Undo agent change (3.5)', () => {
  it('takes back the agent edit and keeps a later user edit', () => {
    let s = start('one\ntwo\nthree\n');
    s = outside(s, { from: 4, insert: 'AGENT ' });
    s = user(s, { from: 0, insert: 'user: ' });
    const u = run(s, 'undo');
    expect(u.result).toBe('ok');
    expect(u.state.doc.toString()).toBe('user: one\ntwo\nthree\n');
  });

  it('keeps the user edit when the user typed right at the edge of the agent text', () => {
    let s = start('abc');
    s = outside(s, { from: 1, insert: 'XYZ' });
    s = user(s, { from: 4, insert: '!' });
    expect(run(s, 'undo').state.doc.toString()).toBe('a!bc');
  });

  it('reports a conflict when the user changed the text that the agent wrote', () => {
    let s = start('hello world');
    s = outside(s, { from: 6, to: 11, insert: 'there' });
    s = user(s, { from: 8, to: 9, insert: 'E' });
    expect(run(s, 'undo').result).toBe('conflict');
  });

  it('reports a conflict when a later edit deletes across the place where the agent deleted', () => {
    let s = start('keep REMOVED keep');
    s = outside(s, { from: 5, to: 13 });
    s = user(s, { from: 2, to: 7 });
    expect(run(s, 'undo').result).toBe('conflict');
  });

  it('undoes agent edits from the newest to the oldest, and redoes them', () => {
    let s = start('a');
    s = outside(s, { from: 1, insert: 'b' });
    s = outside(s, { from: 2, insert: 'c' });
    let u = run(s, 'undo');
    expect(u.state.doc.toString()).toBe('ab');
    u = run(u.state, 'undo');
    expect(u.state.doc.toString()).toBe('a');
    expect(run(u.state, 'undo').result).toBe('none');
    const r = run(u.state, 'redo');
    expect(r.state.doc.toString()).toBe('ab');
    expect(run(r.state, 'redo').state.doc.toString()).toBe('abc');
  });

  it('ends the redo chain with a new outside change, not with a user edit', () => {
    let s = start('a');
    s = outside(s, { from: 1, insert: 'b' });
    s = run(s, 'undo').state;
    s = user(s, { from: 0, insert: 'x' });
    expect(nextStep(s, 'redo').ok).toBe(true);
    s = outside(s, { from: 0, insert: 'y' }, 'external');
    expect(nextStep(s, 'redo')).toEqual({ ok: false, reason: 'none' });
  });

  it('counts a change on disk as an outside change', () => {
    let s = start('text');
    s = outside(s, { from: 4, insert: ' from disk' }, 'external');
    const next = nextStep(s, 'undo');
    expect(next.ok && next.step.kind).toBe('external');
  });

  it('does not touch the user undo history', () => {
    let s = start('a');
    s = outside(s, { from: 1, insert: 'b' });
    const next = nextStep(s, 'undo');
    if (!next.ok) throw new Error('no step');
    const spec = stepSpec(next.step, 'undo');
    expect(spec.annotations.some((a) => a.type === Transaction.addToHistory && a.value === false)).toBe(true);
  });

  it(`keeps the last ${MAX_STEPS} steps`, () => {
    let s = start('');
    for (let i = 0; i < MAX_STEPS + 5; i++) s = outside(s, { from: s.doc.length, insert: 'x' });
    expect(s.field(outsideField).undo).toHaveLength(MAX_STEPS);
  });
});

describe('the History rounds (3.5)', () => {
  it('groups changes that come close together, until the user types', () => {
    const log = new RoundLog();
    log.record('agent', 'a', 'ab', 1000);
    log.record('agent', 'ab', 'abc', 1000 + ROUND_GAP_MS - 1);
    expect(log.rounds).toHaveLength(1);
    expect(log.rounds[0]).toMatchObject({ before: 'a', after: 'abc', edits: 2 });
    log.closeRound();
    log.record('agent', 'abcX', 'abcXd', 7000);
    expect(log.rounds).toHaveLength(2);
  });

  it('starts a new round after the gap, or for another kind of change', () => {
    const log = new RoundLog();
    log.record('agent', 'a', 'b', 0);
    log.record('agent', 'b', 'c', ROUND_GAP_MS + 1);
    log.record('external', 'c', 'd', ROUND_GAP_MS + 2);
    expect(log.rounds.map((r) => r.kind)).toEqual(['agent', 'agent', 'external']);
  });

  it(`keeps the last ${MAX_ROUNDS} rounds`, () => {
    const log = new RoundLog();
    for (let i = 0; i < MAX_ROUNDS + 3; i++) {
      log.closeRound();
      log.record('agent', `v${i}`, `v${i + 1}`, i * 10_000);
    }
    expect(log.rounds).toHaveLength(MAX_ROUNDS);
    expect(log.rounds[0].before).toBe('v3');
  });

  it('counts the lines added and removed', () => {
    expect(lineStats('a\nb\nc\n', 'a\nB\nc\nd\n')).toEqual({ added: 2, removed: 1 });
  });

  it('shows the changed lines with context and marks the gaps', () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n') + '\n';
    const after = before.replace('line 2\n', 'line two\n').replace('line 17\n', 'line seventeen\n');
    const d = diffLines(before, after, 1);
    expect(d).toContainEqual({ kind: '-', text: 'line 2' });
    expect(d).toContainEqual({ kind: '+', text: 'line seventeen' });
    expect(d.filter((l) => l === null)).toHaveLength(1);
  });
});
