// @vitest-environment happy-dom
// The structural edits of a table (md/table-edit.ts) with a host of their own: the grid and the target cell of each
// edit, how the column widths and row heights follow the rows and columns, and the user event of a clear.
import { EditorState, Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it } from 'vitest';
import { TableEdit, type EditSizing } from '../src/md/table-edit';
import * as M from '../src/md/table-model';
import type { TableSizes } from '../src/md/table-sizes';

const SOURCE = ['| A | B | C |', '| --- | --- | --- |', '| a1 | b1 | c1 |', '| a2 | b2 | c2 |'].join('\n');
const DOC = `Text above\n\n${SOURCE}\n\nText below\n`;
/** The owner of the transactions of the edits, as the controller is in the editor. */
const owner = {};

let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
  document.body.replaceChildren();
});

/**
 * The edits of a 3-column table with 3 rows, its sizes, and what each edit did: the grid and target of each
 * structural edit, and the user event of each main transaction.
 */
function make(sizes: TableSizes = { w: [100, 200, 300], h: [null, 30, 40] }, selection: { anchor: M.CellPos; head: M.CellPos } | null = null) {
  const events: string[] = [];
  view = new EditorView({
    parent: document.body.appendChild(document.createElement('div')),
    state: EditorState.create({ doc: DOC }),
    dispatchTransactions: (trs, v) => {
      for (const tr of trs) if (tr.docChanged) events.push(tr.annotation(Transaction.userEvent) ?? '');
      v.update(trs);
    },
  });
  const model = M.gfmDialect.parse(SOURCE)!;
  let sizesEdit: { prev: TableSizes; sizes: TableSizes | null } | null = null;
  const sizing: EditSizing & { sizes: TableSizes } = {
    sizes,
    remapSizes(remap) {
      const prev = this.sizes;
      this.sizes = remap(prev);
      sizesEdit = { prev, sizes: this.sizes };
    },
    takeSizesEdit() {
      const edit = sizesEdit;
      sizesEdit = null;
      return edit;
    },
  };
  const edit = new TableEdit({
    view: () => view!,
    tableFrom: () => DOC.indexOf(SOURCE),
    source: () => SOURCE,
    model: () => model,
    dialect: () => M.gfmDialect,
    sizing: () => sizing,
    cellSel: () => ({ selection }),
    owner: () => owner,
  });
  const structural: string[] = [];
  const real = edit.structural.bind(edit);
  edit.structural = (grid, target) => {
    structural.push(`${grid.cells.map((r) => r.join(',')).join(' / ')} at ${target ? `${target.row},${target.col}` : 'none'}`);
    real(grid, target);
  };
  return { edit, sizing, structural, events };
}

describe('the structural edits of a table', () => {
  it('insert a row with no height of its own, and never put the caret on the header row', () => {
    const t = make();
    t.edit.insertRowAt(0, 2);
    expect(t.structural).toEqual(['A,B,C / ,, / a1,b1,c1 / a2,b2,c2 at 1,2']);
    expect(t.sizing.sizes).toEqual({ w: [100, 200, 300], h: [null, null, 30, 40] });
  });

  it('insert a column with the width of a new column when the others have widths, and with none when they have none', () => {
    const t = make();
    t.edit.insertColumnAt(1, 2);
    expect(t.structural).toEqual(['A,,B,C / a1,,b1,c1 / a2,,b2,c2 at 2,1']);
    expect(t.sizing.sizes.w).toEqual([100, 120, 200, 300]);
    const none = make({ w: [null, null, null], h: [null, null, null] });
    none.edit.insertColumnAt(3);
    expect(none.sizing.sizes.w).toEqual([null, null, null, null]);
  });

  it('delete rows from the header row on, but never the header row itself', () => {
    const t = make();
    t.edit.deleteRows({ top: 0, bottom: 1, left: 0, right: 0 });
    expect(t.structural).toEqual(['A,B,C / a2,b2,c2 at 1,0']);
    expect(t.sizing.sizes.h).toEqual([null, 40]);
  });

  it('delete all columns but the first, which keeps its width', () => {
    const t = make();
    t.edit.deleteColumns({ top: 0, bottom: 2, left: 0, right: 2 });
    expect(t.structural).toEqual(['A / a1 / a2 at 0,0']);
    expect(t.sizing.sizes.w).toEqual([100]);
  });

  it('align the columns of the selection, with the caret in the clicked cell', () => {
    const t = make();
    t.edit.align({ top: 0, bottom: 2, left: 1, right: 2 }, 'center', { row: 2, col: 2 });
    expect(t.structural).toEqual(['A,B,C / a1,b1,c1 / a2,b2,c2 at 2,2']);
    expect(view!.state.doc.toString()).toContain('| :-: | :-: |');
  });

  it('clear the text of cells as one delete, without writing the table again', () => {
    const t = make();
    t.edit.clearCells({ top: 1, bottom: 2, left: 1, right: 1 });
    expect(t.structural).toEqual([]);
    expect(t.events).toEqual(['delete.cells']);
    expect(view!.state.doc.toString()).toContain('| a1 |  | c1 |');
  });

  it('paste a block cell by cell as GFM cells, and one value only on selected cells', () => {
    /** A paste event of plain text. It tells whether the paste took it over. */
    const paste = (t: ReturnType<typeof make>, text: string, at: M.CellPos) => {
      let taken = false;
      const e = { clipboardData: { getData: (type: string) => (type === 'text/plain' ? text : '') }, preventDefault: () => (taken = true) };
      return t.edit.onPaste(e as unknown as ClipboardEvent, at) && taken;
    };
    const block = make();
    // A value with a pipe and a line break: in a GFM cell the pipe gets a backslash and the break becomes <br>.
    expect(paste(block, '"x|y\nnext"\tz\n', { row: 1, col: 1 }), 'a block is taken over').toBe(true);
    expect(block.structural).toEqual(['A,B,C / a1,x\\|y<br>next,z / a2,b2,c2 at 1,2']);
    // A block past the right and bottom edges adds columns and rows, and the sizes grow with them.
    const grow = make();
    expect(paste(grow, 'p\tq\nr\ts\n', { row: 2, col: 2 }), 'a block past the edges is taken over').toBe(true);
    expect(grow.structural).toEqual(['A,B,C, / a1,b1,c1, / a2,b2,p,q / ,,r,s at 3,3']);
    expect(grow.sizing.sizes).toEqual({ w: [100, 200, 300, 120], h: [null, 30, 40, null] });
    const one = make(undefined, null);
    expect(paste(one, 'one', { row: 1, col: 0 }), 'one value in the open cell stays a normal paste').toBe(false);
    const selected = make(undefined, { anchor: { row: 2, col: 0 }, head: { row: 2, col: 0 } });
    expect(paste(selected, 'one\n', { row: 2, col: 0 }), 'one value on selected cells is taken over').toBe(true);
    expect(selected.structural).toEqual(['A,B,C / a1,b1,c1 / one,b2,c2 at 2,0']);
  });

  it('on whole rows from the header, Backspace clears the header text and deletes the other rows', () => {
    const t = make();
    t.edit.backspace({ top: 0, bottom: 1, left: 0, right: 2 });
    expect(t.structural).toEqual([',, / a2,b2,c2 at 1,0']);
    expect(t.sizing.sizes.h).toEqual([null, 40]);
  });
});
