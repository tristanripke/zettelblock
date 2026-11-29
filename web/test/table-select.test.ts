// @vitest-environment happy-dom
// The cell selection of a table (md/table-select.ts) with a host of its own: the classes that draw a selected block
// and its edges, whole rows and columns, the copied text in each dialect, and that selecting cells closes the cell
// editor.
import { afterEach, describe, expect, it } from 'vitest';
import { csvDialect } from '../src/md/csv';
import * as M from '../src/md/table-model';
import { TableSelect } from '../src/md/table-select';

const GFM = ['| A | B | C |', '| --- | --- | --- |', '| a \\| pipe | b | c |', '| d | e | f |'].join('\n');
const CSV = 'name,count,note\nalpha,1,"with, comma"\nbeta,2,"say ""hi"""\n';

let copied: string[] = [];
Object.defineProperty(navigator, 'clipboard', {
  configurable: true,
  value: { writeText: (text: string) => (copied.push(text), Promise.resolve()) },
});

afterEach(() => {
  copied = [];
  document.body.replaceChildren();
});

/** A cell selection over a grid of cell elements for `source`, and the calls of its host's deactivate. */
function make(source: string, dialect: M.TableDialect = M.gfmDialect) {
  const model = dialect.parse(source)!;
  const dom = document.createElement('div');
  dom.tabIndex = -1;
  document.body.appendChild(dom);
  const cells = model.rows.map(() => Array.from({ length: model.columns }, () => dom.appendChild(document.createElement('td'))));
  const deactivated: boolean[] = [];
  const sel = new TableSelect({
    dom: () => dom,
    cells: () => cells,
    model: () => model,
    dialect: () => dialect,
    deactivate: (defer) => void deactivated.push(defer),
  });
  /** The classes of each cell, row by row, without the "sel-" prefix: "." for a cell without any. */
  const drawn = () =>
    cells.map((row) =>
      row
        .map((td) => {
          const names = [...td.classList].map((n) => n.replace(/^sel-/, '').replace(/^is-selected$/, 'on'));
          return names.length ? names.join('+') : '.';
        })
        .join(' '),
    );
  return { sel, dom, drawn, deactivated };
}

describe('the cell selection of a table', () => {
  it('draws a block with its four edges, whichever corner the selection starts from', () => {
    for (const [anchor, head] of [
      [{ row: 1, col: 1 }, { row: 2, col: 2 }],
      [{ row: 2, col: 2 }, { row: 1, col: 1 }],
    ]) {
      const { sel, dom, drawn } = make(GFM);
      sel.selectCells(anchor, head);
      expect(drawn()).toEqual(['. . .', '. on+top+left on+top+right', '. on+bottom+left on+bottom+right']);
      expect(dom.classList.contains('has-selection')).toBe(true);
    }
  });

  it('closes the cell editor after the key handler, and gives the table the focus', () => {
    const { sel, dom, deactivated } = make(GFM);
    sel.selectCells({ row: 1, col: 0 }, { row: 1, col: 0 });
    expect(deactivated).toEqual([true]);
    expect(document.activeElement).toBe(dom);
  });

  it('draws nothing once the selection is cleared', () => {
    const { sel, dom, drawn } = make(GFM);
    sel.selectCells({ row: 0, col: 0 }, { row: 2, col: 2 });
    sel.clearSelection();
    expect(sel.selection).toBeNull();
    expect(drawn()).toEqual(['. . .', '. . .', '. . .']);
    expect(dom.classList.contains('has-selection')).toBe(false);
  });

  it('selects a whole row or column, and with extend from the anchor of the selection before', () => {
    const { sel } = make(GFM);
    sel.selectLine('row', 1, false);
    expect(sel.selection).toEqual({ anchor: { row: 1, col: 0 }, head: { row: 1, col: 2 } });
    sel.selectLine('row', 2, true);
    expect(sel.selection).toEqual({ anchor: { row: 1, col: 0 }, head: { row: 2, col: 2 } });
    sel.selectLine('col', 2, false);
    expect(sel.selection).toEqual({ anchor: { row: 0, col: 2 }, head: { row: 2, col: 2 } });
    sel.selectLine('col', 0, true);
    expect(sel.selection).toEqual({ anchor: { row: 0, col: 2 }, head: { row: 2, col: 0 } });
  });

  it('copies the cells as tab-separated text, with the escapes of the dialect taken off', async () => {
    const gfm = make(GFM);
    await gfm.sel.copy({ top: 1, bottom: 2, left: 0, right: 1 });
    const csv = make(CSV, csvDialect(','));
    await csv.sel.copy({ top: 1, bottom: 2, left: 1, right: 2 });
    expect(copied).toEqual(['a | pipe\tb\nd\te', '1\twith, comma\n2\tsay "hi"']);
  });
});
