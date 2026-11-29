import { describe, expect, it } from 'vitest';
import { history, redo, undo } from '@codemirror/commands';
import { EditorState, Transaction } from '@codemirror/state';
import { fitLength, fitSizes, insertAt, isEmpty, matchWidths, moveBlock, NEW_COLUMN, removeRange, SizeStore, sizesEffect, sizesHistory, tableKey } from '../src/md/table-sizes';
import { moveColumns, moveRows } from '../src/md/table-model';

describe('tableKey', () => {
  it('joins the index and the trimmed header line', () => {
    expect(tableKey(2, '  | A | B |  ')).toBe('2|| A | B |');
    expect(tableKey(0, 'x'.repeat(300)).length).toBe(2 + 200);
  });
});

describe('fit and remap', () => {
  it('cuts or fills lists', () => {
    expect(fitLength([1, 2, 3], 2, null)).toEqual([1, 2]);
    expect(fitLength([1], 3, null)).toEqual([1, null, null]);
  });
  it('fills new columns of a sized table with the default width', () => {
    expect(fitSizes({ w: [100, 80], h: [] }, 3, 2)).toEqual({ w: [100, 80, NEW_COLUMN], h: [null, null] });
    expect(fitSizes({ w: [null], h: [40] }, 2, 1)).toEqual({ w: [null, null], h: [40] });
  });
  it('inserts, removes, and moves like the grid edits', () => {
    expect(insertAt([1, 2, 3], 1, 9)).toEqual([1, 9, 2, 3]);
    expect(removeRange([1, 2, 3, 4], 1, 2)).toEqual([1, 4]);
    // The same moves as moveRows and moveColumns of the grid.
    const list = [0, 1, 2, 3, 4];
    const grid = { cells: list.map((v) => [String(v)]), aligns: [null] };
    const rowMove = moveRows(grid, 1, 2, 4)!;
    expect(moveBlock(list, 1, 2, 4)).toEqual(rowMove.grid.cells.map((r) => Number(r[0])));
    const colGrid = { cells: [list.map(String)], aligns: list.map(() => null) };
    const colMove = moveColumns(colGrid, 3, 4, 0)!;
    expect(moveBlock(list, 3, 4, 0)).toEqual(colMove.grid.cells[0].map(Number));
  });
  it('knows empty sizes', () => {
    expect(isEmpty(null)).toBe(true);
    expect(isEmpty({ w: [null], h: [null] })).toBe(true);
    expect(isEmpty({ w: [null], h: [30] })).toBe(false);
  });
});

describe('SizeStore', () => {
  it('loads only valid entries and clamps values', () => {
    const s = new SizeStore();
    s.load({ '0|h': { w: [100, 'x', -5, 9e9], h: [null] }, '1|e': { w: [null], h: [] }, bad: 3 });
    expect(s.size).toBe(1);
    expect(s.get('0|h')).toEqual({ w: [100, null, 1, 4000], h: [null] });
  });
  it('never throws on bad input', () => {
    const s = new SizeStore();
    for (const v of [null, 3, 'x', [], [1, 2]]) expect(() => s.load(v)).not.toThrow();
    expect(s.size).toBe(0);
  });
  it('moves a unique entry with the same header to a new index', () => {
    const s = new SizeStore();
    s.load({ '0|| A | B |': { w: [90, 90], h: [] } });
    expect(s.get('1|| A | B |')).toEqual({ w: [90, 90], h: [] });
    expect(Object.keys(s.toJSON())).toEqual(['1|| A | B |']);
  });
  it('does not guess when two entries share the header', () => {
    const s = new SizeStore();
    s.load({ '0|h': { w: [90], h: [] }, '2|h': { w: [70], h: [] } });
    expect(s.get('1|h')).toBeUndefined();
  });
  it('renames, removes empty sizes, and drops keys that are gone', () => {
    const s = new SizeStore();
    s.set('0|a', { w: [50], h: [] });
    s.rename('0|a', '0|b');
    expect(s.toJSON()).toEqual({ '0|b': { w: [50], h: [] } });
    s.set('1|c', { w: [60], h: [] });
    expect(Object.keys(s.toJSON(new Set(['1|c'])))).toEqual(['1|c']);
    s.set('1|c', { w: [null], h: [null] });
    expect(Object.keys(s.toJSON())).toEqual(['0|b']);
  });
});

describe('matchWidths (an edit from outside changed the columns)', () => {
  it('keeps each width with its header when a column is inserted in the middle', () => {
    expect(matchWidths(['A', 'B', 'C'], [100, 200, 300], ['A', 'X', 'B', 'C'])).toEqual([100, NEW_COLUMN, 200, 300]);
  });
  it('drops the width of a removed column', () => {
    expect(matchWidths(['A', 'B', 'C'], [100, 200, 300], ['A', 'C'])).toEqual([100, 300]);
  });
  it('follows moved columns', () => {
    expect(matchWidths(['A', 'B', 'C'], [100, 200, 300], ['C', 'A', 'B'])).toEqual([300, 100, 200]);
  });
  it('uses the position for empty or repeated headers only where the text there is the same', () => {
    expect(matchWidths(['', '', 'C'], [10, 20, 300], ['', '', 'C', 'D'])).toEqual([10, 20, 300, NEW_COLUMN]);
    expect(matchWidths(['A', 'A', 'B'], [10, 20, 30], ['B', 'A', 'A'])).toEqual([30, 20, NEW_COLUMN]);
  });
  it('trims headers and keeps a table without widths automatic', () => {
    expect(matchWidths([' A ', 'B'], [100, 200], ['B', 'A'])).toEqual([200, 100]);
    expect(matchWidths(['A', 'B'], [null, null], ['A', 'X', 'B'])).toEqual([null, null, null]);
  });
});

describe('sizesEffect in the history', () => {
  const doc = '| A | B |\n| --- | --- |\n| 1 | 2 |\n';
  const sizesOf = (tr: Transaction) => tr.effects.filter((e) => e.is(sizesEffect)).map((e) => e.value);
  it('undo gives back the old sizes and redo the new ones, with the text', () => {
    let state = EditorState.create({ doc, extensions: [history(), sizesHistory] });
    const seen: Transaction[] = [];
    const run = (cmd: (t: { state: EditorState; dispatch: (tr: Transaction) => void }) => boolean) =>
      cmd({ state, dispatch: (tr) => { seen.push(tr); state = tr.state; } });
    const prev = { w: [100, 200], h: [null, null] };
    const next = { w: [100, NEW_COLUMN, 200], h: [null, null] };
    const tr = state.update({ changes: { from: 5, insert: ' X |' }, effects: sizesEffect.of({ from: 0, sizes: next, prev }) });
    state = tr.state;
    expect(run(undo)).toBe(true);
    expect(state.doc.toString()).toBe(doc);
    expect(sizesOf(seen[0])).toEqual([{ from: 0, sizes: prev, prev: next }]);
    expect(run(redo)).toBe(true);
    expect(sizesOf(seen[1])).toEqual([{ from: 0, sizes: next, prev }]);
  });
  it('maps the table start through later edits above it', () => {
    let state = EditorState.create({ doc, extensions: [history(), sizesHistory] });
    state = state.update({ changes: { from: 5, insert: ' X |' }, effects: sizesEffect.of({ from: 0, sizes: null, prev: { w: [1, 2], h: [] } }) }).state;
    state = state.update({ changes: { from: 0, insert: 'Intro\n\n' }, annotations: Transaction.addToHistory.of(false) }).state;
    let undone: Transaction | null = null;
    undo({ state, dispatch: (tr) => { undone = tr; } });
    expect(sizesOf(undone!)[0].from).toBe(7);
  });
});
