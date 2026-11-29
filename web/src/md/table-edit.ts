// The structural edits of a table (ARCHITECTURE.md section 12.2): rows and columns that are added, deleted or pasted,
// the alignment of columns, and cells that are cleared. A structural edit writes the whole table again in the
// normalized form, as one undo step that also holds the column widths and row heights it changed. The table
// controller (table-controller.ts) owns the grid, the keys and the menu, and this part reads the table through
// EditHost.
import { isolateHistory } from '@codemirror/commands';
import { Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { closeMenu } from '../widgets/menu';
import { clipboardBlock, gfmCell, type CellBlock } from './pastegrid';
import { cellEdit, focusCell } from './table-annotations';
import * as M from './table-model';
import { fitLength, fitSizes, insertAt, NEW_COLUMN, removeRange, sizesEffect, type TableSizes } from './table-sizes';

/** The column widths and row heights, as far as the structural edits change them. */
export interface EditSizing {
  /** Take the sizes before and after the last remapSizes, for the undo step of the next structural edit. */
  takeSizesEdit(): { prev: TableSizes; sizes: TableSizes | null } | null;
  /** Change the sizes for rows or columns that are added, deleted or moved. */
  remapSizes(remap: (s: TableSizes) => TableSizes): void;
}

/** What the structural edits read from their table. The table controller is the host. */
export interface EditHost {
  view(): EditorView;
  /** The position of the table start in the main document, or -1 when the table is not in it. */
  tableFrom(): number;
  /** The text of the table in the main document. */
  source(): string;
  model(): M.TableModel;
  /** The text format of the source: a GFM table, or a CSV or TSV file (17.4). */
  dialect(): M.TableDialect;
  sizing(): EditSizing;
  /** The cell selection. */
  cellSel(): { readonly selection: { anchor: M.CellPos; head: M.CellPos } | null };
  /** The controller of this table, the value of cellEdit on the transactions that the table makes. */
  owner(): object;
}

export class TableEdit {
  /** True while structural() dispatches: the sizes are remapped already, so setSource leaves them alone. */
  structuring = false;

  constructor(private readonly host: EditHost) {}

  private get view() {
    return this.host.view();
  }
  private tableFrom() {
    return this.host.tableFrom();
  }
  private get source() {
    return this.host.source();
  }
  private get model() {
    return this.host.model();
  }
  private get dialect() {
    return this.host.dialect();
  }
  private get sizing() {
    return this.host.sizing();
  }
  private get cellSel() {
    return this.host.cellSel();
  }

  /* Structural edits (12.2): rewrite the table in the normalized form. */

  structural(grid: M.Grid, target: M.CellPos | null) {
    const sizesEdit = this.sizing.takeSizesEdit();
    const from = this.tableFrom();
    if (from < 0) return;
    // Undo gives back the selection from before the edit. Put it in the
    // table first, so that undo comes back to the table.
    const head = this.view.state.selection.main.head;
    if (head < from || head > from + this.source.length) {
      const r = Math.max(0, Math.min(target?.row ?? 0, this.model.rows.length - 1));
      const cell = this.model.rows[r].cells[Math.max(0, Math.min(target?.col ?? 0, this.model.rows[r].cells.length - 1))];
      this.view.dispatch({
        selection: { anchor: from + (cell ? cell.from : this.model.rows[r].from) },
        annotations: [cellEdit.of(this.host.owner()), Transaction.addToHistory.of(false)],
      });
    }
    const next = this.dialect.serialize(grid, this.model.indent);
    const model = this.dialect.parse(next);
    let anchor: number | undefined;
    if (target && model) {
      const r = Math.max(0, Math.min(target.row, model.rows.length - 1));
      const c = Math.max(0, Math.min(target.col, model.columns - 1));
      const cell = model.rows[r].cells[c];
      anchor = from + (cell ? cell.to : model.rows[r].to);
    }
    const change = M.minimalChange(this.source, next, from);
    closeMenu();
    this.structuring = true;
    try {
      this.view.dispatch({
        changes: change ? [change] : [],
        selection: anchor === undefined ? undefined : { anchor },
        // The sizes go into the same undo step as the text (sizesHistory).
        effects: sizesEdit ? [sizesEffect.of({ from, sizes: sizesEdit.sizes, prev: sizesEdit.prev })] : [],
        // A structural edit is its own undo step.
        annotations: [focusCell.of(anchor !== undefined), Transaction.userEvent.of('input.table'), isolateHistory.of('full')],
      });
    } finally {
      this.structuring = false;
    }
  }

  /** Rows and columns that a menu command or a key works on. */
  targetRect(at: M.CellPos): M.Rect {
    if (this.cellSel.selection) {
      const rect = M.rectOf(this.cellSel.selection.anchor, this.cellSel.selection.head);
      if (M.inRect(rect, at.row, at.col)) return rect;
    }
    return { top: at.row, bottom: at.row, left: at.col, right: at.col };
  }

  insertRowAt(index: number, col = 0) {
    const at = Math.max(1, Math.min(index, this.model.rows.length));
    this.sizing.remapSizes((s) => ({ w: s.w, h: insertAt(s.h, at, null) }));
    this.structural(M.insertRow(M.toGrid(this.model), index), { row: Math.max(1, index), col });
  }

  insertColumnAt(index: number, row = 0) {
    const at = Math.max(0, Math.min(index, this.model.columns));
    this.sizing.remapSizes((s) => ({ w: insertAt(s.w, at, s.w.some((v) => v !== null) ? NEW_COLUMN : null), h: s.h }));
    this.structural(M.insertColumn(M.toGrid(this.model), index), { row, col: index });
  }

  deleteRows(rect: M.Rect) {
    const from = Math.max(1, rect.top);
    if (from > rect.bottom) return;
    this.sizing.remapSizes((s) => ({ w: s.w, h: removeRange(s.h, from, rect.bottom) }));
    const grid = M.deleteRows(M.toGrid(this.model), from, rect.bottom);
    this.structural(grid, { row: Math.min(from, grid.cells.length - 1), col: rect.left });
  }

  deleteColumns(rect: M.Rect) {
    if (this.model.columns <= 1) return;
    // Like M.deleteColumns: when the range covers all columns, the first column stays.
    const last = Math.min(rect.right, this.model.columns - 1);
    const first = rect.left <= 0 && last >= this.model.columns - 1 ? 1 : rect.left;
    this.sizing.remapSizes((s) => ({ w: removeRange(s.w, first, last), h: s.h }));
    const grid = M.deleteColumns(M.toGrid(this.model), rect.left, rect.right);
    this.structural(grid, { row: rect.top, col: Math.min(rect.left, grid.aligns.length - 1) });
  }

  /**
   * Paste a block of cells from cell `at` on: each value into its own cell, with rows and columns added when the
   * block is larger, as one undo step. A value's line break becomes <br> in a markdown table, a pipe gets its backslash.
   */
  private pasteBlock(rows: CellBlock, at: M.CellPos) {
    const width = Math.max(0, ...rows.map((r) => r.length));
    const grid = M.toGrid(this.model);
    const columns = Math.max(grid.aligns.length, at.col + width);
    const total = Math.max(grid.cells.length, at.row + rows.length);
    const cells = grid.cells.map((r) => fitLength(r, columns, ''));
    while (cells.length < total) cells.push(new Array<string>(columns).fill(''));
    rows.forEach((r, i) => r.forEach((v, j) => (cells[at.row + i][at.col + j] = this.dialect.kind === 'gfm' ? gfmCell(v) : this.dialect.escape(v))));
    this.sizing.remapSizes((s) => fitSizes(s, columns, total));
    this.structural({ cells, aligns: fitLength(grid.aligns, columns, null) }, { row: at.row + rows.length - 1, col: at.col + width - 1 });
  }

  /** A paste in the open cell or on selected cells: a block of cells goes cell by cell. One value stays a normal paste. */
  onPaste(e: ClipboardEvent, at: M.CellPos | null): boolean {
    if (!at || !e.clipboardData) return false;
    const text = e.clipboardData.getData('text/plain');
    const rows = clipboardBlock(text, e.clipboardData.getData('text/html')) ?? (this.cellSel.selection && text ? [[text.replace(/\r?\n$/, '')]] : null);
    if (!rows) return false;
    e.preventDefault();
    this.pasteBlock(rows, at);
    return true;
  }

  align(rect: M.Rect, align: M.Align, at: M.CellPos) {
    this.structural(M.setAlign(M.toGrid(this.model), rect.left, rect.right, align), at);
  }

  /** Clear the text of cells. Each cell changes only in its own range. */
  clearCells(rect: M.Rect) {
    const base = this.tableFrom();
    if (base < 0) return;
    const changes = M.planClear(this.model, rect).map((c) => ({ from: c.from + base, to: c.to + base, insert: '' }));
    if (changes.length) this.view.dispatch({ changes, userEvent: 'delete.cells' });
  }

  backspace(rect: M.Rect) {
    const plan = M.backspacePlan(rect, this.model.rows.length, this.model.columns);
    if (plan.kind === 'clear') return this.clearCells(rect);
    if (plan.kind === 'columns') return this.deleteColumns(rect);
    let grid = M.toGrid(this.model);
    if (plan.clearHeader) grid.cells[0] = grid.cells[0].map(() => '');
    if (plan.from <= plan.to) this.sizing.remapSizes((s) => ({ w: s.w, h: removeRange(s.h, plan.from, plan.to) }));
    grid = M.deleteRows(grid, plan.from, plan.to);
    this.structural(grid, { row: Math.min(plan.from, grid.cells.length - 1), col: 0 });
  }
}
