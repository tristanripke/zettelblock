// @vitest-environment happy-dom
// The moves between the cells of a table (md/table-moves.ts) with a host of their own: the cell and the caret place
// that each key opens, the row that Tab and Enter add or remove with its height, the arrow keys at and inside the edge
// of a cell, and the way out of the table to the line above or below.
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';
import { csvDialect } from '../src/md/csv';
import * as M from '../src/md/table-model';
import type { TableSizes } from '../src/md/table-sizes';
import { TableMoves, type MoveActive } from '../src/md/table-moves';

// The test DOM sends selectionchange inside an editor update, where CodeMirror cannot handle it. The steps here set
// every selection through the editors, so the event is dropped.
const realDispatch = document.dispatchEvent.bind(document);
document.dispatchEvent = (event: Event) => (event.type === 'selectionchange' ? true : realDispatch(event));

const SOURCE = ['| A | B |', '| --- | --- |', '| a1 | b1 |', '| a2 | b2 |'].join('\n');
const DOC = `Text above\n\n${SOURCE}\n\nText below\n`;

let main: EditorView | null = null;
afterEach(() => {
  main?.destroy();
  main = null;
  document.body.replaceChildren();
});

/**
 * A cell view for the moves: its text, its caret, and the line of each position for coordsAtPos. A position on line
 * `k` (from 0) has its top at 20 * k, so a text of `lines` lines has its caret on the first, a middle or the last line.
 */
function cellView(text: string, caret: number, lineOf: (pos: number) => number = () => 0): EditorView {
  const state = EditorState.create({ doc: text, selection: { anchor: caret } });
  const coordsAtPos = (pos: number) => ({ top: lineOf(pos) * 20, bottom: lineOf(pos) * 20 + 16, left: pos, right: pos });
  return { state, coordsAtPos } as unknown as EditorView;
}

/** The moves of a table with the open cell `at`, and what they did. */
function make(at: { row: number; col: number; view?: EditorView }, opts: { source?: string; dialect?: M.TableDialect } = {}) {
  const source = opts.source ?? SOURCE;
  const dialect = opts.dialect ?? M.gfmDialect;
  const doc = dialect.kind === 'csv' ? source : `Text above\n\n${source}\n\nText below\n`;
  main = new EditorView({ parent: document.body.appendChild(document.createElement('div')), state: EditorState.create({ doc, selection: { anchor: 3 } }) });
  const model = dialect.parse(source)!;
  const cells = model.rows.map(() => Array.from({ length: model.columns }, () => document.createElement('td')));
  const calls: string[] = [];
  const active: MoveActive = { row: at.row, col: at.col, view: at.view ?? cellView('', 0) };
  const sizing = {
    sizes: { w: [100, 200], h: model.rows.map((_r, i) => (i === 0 ? null : 30 + i)) } as TableSizes,
    remapSizes(remap: (s: TableSizes) => TableSizes) {
      this.sizes = remap(this.sizes);
    },
  };
  const moves = new TableMoves({
    view: () => main!,
    active: () => active,
    activate: (row, col, place) => void calls.push(`activate ${row},${col} ${JSON.stringify(place)}`),
    deactivate: (defer) => void calls.push(`deactivate ${defer}`),
    model: () => model,
    dialect: () => dialect,
    cells: () => cells,
    tableFrom: () => (dialect.kind === 'csv' ? 0 : doc.indexOf(source)),
    source: () => source,
    edits: () => ({ structural: (grid, target) => void calls.push(`structural ${grid.cells.length} rows at ${target ? `${target.row},${target.col}` : 'none'}`) }),
    sizing: () => sizing,
  });
  return { moves, calls, sizing, active };
}

describe('the moves between the cells of a table', () => {
  it('Tab opens the next cell at its end, and after the last cell adds a row', () => {
    const t = make({ row: 1, col: 1 });
    t.moves.moveBy(1);
    t.moves.moveBy(-1);
    const last = make({ row: 2, col: 1 });
    last.moves.moveBy(1);
    expect([...t.calls, ...last.calls]).toEqual(['activate 2,0 "end"', 'activate 1,0 "end"', 'structural 4 rows at 3,0']);
  });

  it('Enter in the last row adds a row with the caret in the same column', () => {
    const t = make({ row: 2, col: 1, view: cellView('b2', 2) });
    t.moves.moveDown();
    expect(t.calls).toEqual(['structural 4 rows at 3,1']);
  });

  it('Enter in an empty last row removes it with its height, and leaves the table below', () => {
    const source = ['| A | B |', '| --- | --- |', '| a1 | b1 |', '|  |  |'].join('\n');
    const t = make({ row: 2, col: 0 }, { source });
    t.moves.moveDown();
    expect(t.calls).toEqual(['deactivate true', 'structural 2 rows at none']);
    expect(t.sizing.sizes.h).toEqual([null, 31]);
    expect(main!.state.selection.main.head, 'the cursor on the line under the blank line').toBe(main!.state.doc.toString().indexOf('Text below'));
  });

  it('Shift+Enter opens the cell above, but never leaves the header row upward', () => {
    const t = make({ row: 1, col: 1 });
    t.moves.moveUp();
    const head = make({ row: 0, col: 1 });
    head.moves.moveUp();
    expect([...t.calls, ...head.calls]).toEqual(['activate 0,1 "end"']);
  });

  it('ArrowUp and ArrowDown stay in a cell of several lines until the caret is on its first or last line, and leave past the last row', () => {
    // "one two three" wraps into three lines: one, two and three.
    const lineOf = (pos: number) => (pos < 4 ? 0 : pos < 8 ? 1 : 2);
    const middle = make({ row: 1, col: 0, view: cellView('one two three', 5, lineOf) });
    expect(middle.moves.arrowVertical(middle.active.view, -1), 'up from the middle line').toBe(false);
    expect(middle.moves.arrowVertical(middle.active.view, 1), 'down from the middle line').toBe(false);
    const top = make({ row: 1, col: 0, view: cellView('one two three', 1, lineOf) });
    expect(top.moves.arrowVertical(top.active.view, -1), 'up from the first line').toBe(true);
    expect([...middle.calls, ...top.calls]).toEqual(['activate 0,0 {"x":1,"y":-8}']);
    // From the last line of the last row, ArrowDown leaves the table to the line below it.
    const last = make({ row: 2, col: 0, view: cellView('a2', 2) });
    expect(last.moves.arrowVertical(last.active.view, 1), 'down from the last row').toBe(true);
    expect(last.calls).toEqual([]);
    expect(main!.state.selection.main.head, 'the cursor on the line below the table').toBe(DOC.indexOf('Text below'));
  });

  it('ArrowLeft and ArrowRight move to the next cell only at the edge of the text', () => {
    const inside = make({ row: 1, col: 1, view: cellView('b1', 1) });
    expect(inside.moves.arrowSide(inside.active.view, -1), 'left inside the text').toBe(false);
    expect(inside.moves.arrowSide(inside.active.view, 1), 'right inside the text').toBe(false);
    const start = make({ row: 1, col: 1, view: cellView('b1', 0) });
    start.moves.arrowSide(start.active.view, -1);
    const end = make({ row: 1, col: 0, view: cellView('a1', 2) });
    end.moves.arrowSide(end.active.view, 1);
    expect([...inside.calls, ...start.calls, ...end.calls]).toEqual(['activate 1,0 "end"', 'activate 1,1 "start"']);
  });

  it('leaves a GFM table to the line above or below, and a CSV grid not at all', () => {
    const t = make({ row: 1, col: 0 });
    t.moves.leave(-1);
    expect(main!.state.selection.main.head, 'above: the blank line').toBe(DOC.indexOf(SOURCE) - 1);
    t.moves.leave(1);
    expect(main!.state.selection.main.head, 'below: the line after the blank line').toBe(DOC.indexOf('Text below'));
    const csv = make({ row: 1, col: 0 }, { source: 'a,b\n1,2\n', dialect: csvDialect(',') });
    csv.moves.leave(1);
    expect(main!.state.selection.main.head, 'a CSV grid keeps the cursor').toBe(3);
    expect(main!.state.doc.toString()).toBe('a,b\n1,2\n');
  });
});
