// The cell selection of a table (ARCHITECTURE.md section 12.1): the selected block of cells, how it shows on the grid,
// whole rows and columns, and the copy of the selected cells. The table controller (table-controller.ts) owns the
// grid and the keys, and this part reads the grid through SelectHost.
import * as M from './table-model';

/** What the cell selection reads from its table. The table controller is the host. */
export interface SelectHost {
  /** The widget. It has the focus while cells are selected. */
  dom(): HTMLElement;
  /** The cell elements, by row and column. */
  cells(): HTMLElement[][];
  model(): M.TableModel;
  /** The text format of the source: a GFM table, or a CSV or TSV file (17.4). */
  dialect(): M.TableDialect;
  /** Close the cell editor. With `defer`, its view goes after the key handler that runs now. */
  deactivate(defer: boolean): void;
}

/* Cell selection (12.1) */
export class TableSelect {
  selection: { anchor: M.CellPos; head: M.CellPos } | null = null;

  constructor(private readonly host: SelectHost) {}

  private get dom() {
    return this.host.dom();
  }
  private get cells() {
    return this.host.cells();
  }
  private get model() {
    return this.host.model();
  }
  private get dialect() {
    return this.host.dialect();
  }
  private deactivate(defer: boolean) {
    this.host.deactivate(defer);
  }

  selectCells(anchor: M.CellPos, head: M.CellPos) {
    this.deactivate(true);
    this.selection = { anchor, head };
    this.paintSelection();
    if (document.activeElement !== this.dom) this.dom.focus({ preventScroll: true });
    window.getSelection()?.removeAllRanges();
  }

  clearSelection() {
    if (!this.selection) return;
    this.selection = null;
    this.paintSelection();
  }

  paintSelection() {
    const rect = this.selection ? M.rectOf(this.selection.anchor, this.selection.head) : null;
    this.cells.forEach((row, r) =>
      row.forEach((td, c) => {
        const on = !!rect && M.inRect(rect, r, c);
        td.classList.toggle('is-selected', on);
        td.classList.toggle('sel-top', on && r === rect!.top);
        td.classList.toggle('sel-bottom', on && r === rect!.bottom);
        td.classList.toggle('sel-left', on && c === rect!.left);
        td.classList.toggle('sel-right', on && c === rect!.right);
      }),
    );
    this.dom.classList.toggle('has-selection', !!rect);
  }

  async copy(rect: M.Rect) {
    const text = M.toTSV(this.model, rect, this.dialect.unescape);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
      this.dom.focus({ preventScroll: true });
    }
  }

  selectLine(kind: 'row' | 'col', index: number, extend: boolean) {
    const lastRow = this.model.rows.length - 1;
    const lastCol = this.model.columns - 1;
    const prev = this.selection;
    if (kind === 'row') {
      const from = extend && prev ? prev.anchor.row : index;
      this.selectCells({ row: from, col: 0 }, { row: index, col: lastCol });
    } else {
      const from = extend && prev ? prev.anchor.col : index;
      this.selectCells({ row: 0, col: from }, { row: lastRow, col: index });
    }
  }
}
