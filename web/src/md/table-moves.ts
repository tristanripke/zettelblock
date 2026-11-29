// The moves between the cells of a table with the keys of the cell editor (ARCHITECTURE.md section 12.1): Tab and
// Shift+Tab, Enter and Shift+Enter, the arrow keys at the edge of a cell, and the way out of the table to the line
// above or below it. The table controller (table-controller.ts) owns the cell editor and its keymap, and this part
// reads the table through MoveHost.
import type { EditorView } from '@codemirror/view';
import * as M from './table-model';
import { removeRange, type TableSizes } from './table-sizes';

/** Where the caret goes in a cell that opens: at its start or end, or at a point on the screen. */
export type MovePlace = { x: number; y: number } | 'start' | 'end';

/** The open cell editor, as far as the moves read it. */
export interface MoveActive {
  readonly row: number;
  readonly col: number;
  readonly view: EditorView;
}

/** What the moves between cells read from their table. The table controller is the host. */
export interface MoveHost {
  view(): EditorView;
  /** The open cell editor, or null. */
  active(): MoveActive | null;
  /** Open the editor in cell (row, col) with the caret at `place`. */
  activate(row: number, col: number, place: MovePlace): void;
  /** Close the cell editor. With `defer`, its view goes after the key handler that runs now. */
  deactivate(defer: boolean): void;
  model(): M.TableModel;
  /** The text format of the source: a GFM table, or a CSV or TSV file (17.4). */
  dialect(): M.TableDialect;
  /** The cell elements, by row and column. */
  cells(): HTMLElement[][];
  /** The position of the table start in the main document, or -1 when the table is not in it. */
  tableFrom(): number;
  /** The text of the table in the main document. */
  source(): string;
  /** The structural edits: Tab after the last cell and Enter in the last row add a row. */
  edits(): { structural(grid: M.Grid, target: M.CellPos | null): void };
  /** The column widths and row heights: Enter in an empty last row removes the row and its height. */
  sizing(): { remapSizes(remap: (s: TableSizes) => TableSizes): void };
}

export class TableMoves {
  constructor(private readonly host: MoveHost) {}

  private get view() {
    return this.host.view();
  }
  private get active() {
    return this.host.active();
  }
  private activate(row: number, col: number, place: MovePlace) {
    this.host.activate(row, col, place);
  }
  private deactivate(defer: boolean) {
    this.host.deactivate(defer);
  }
  private get model() {
    return this.host.model();
  }
  private get dialect() {
    return this.host.dialect();
  }
  private get cells() {
    return this.host.cells();
  }
  private tableFrom() {
    return this.host.tableFrom();
  }
  private get source() {
    return this.host.source();
  }
  private get edits() {
    return this.host.edits();
  }
  private get sizing() {
    return this.host.sizing();
  }

  /* Moves between cells (12.1 keys) */

  moveBy(delta: number): boolean {
    const a = this.active;
    if (!a) return false;
    const cols = this.model.columns;
    const rows = this.model.rows.length;
    const index = a.row * cols + a.col + delta;
    if (index < 0) return true;
    if (index >= rows * cols) {
      this.edits.structural(M.insertRow(M.toGrid(this.model), rows), { row: rows, col: 0 });
      return true;
    }
    this.activate(Math.floor(index / cols), index % cols, 'end');
    return true;
  }

  moveDown(): boolean {
    const a = this.active;
    if (!a) return false;
    const rows = this.model.rows.length;
    if (a.row + 1 < rows) this.activate(a.row + 1, a.col, 'end');
    else if (this.dialect.kind === 'gfm' && a.row > 0 && this.isEmptyRow(a.row) && a.view.state.doc.length === 0) {
      // A CSV grid is the whole file, with no line to go to: Enter there adds a row.
      // Enter in an empty last row removes it and leaves the table, like leaving a list. The first Enter in a filled last row adds a row.
      const row = a.row;
      this.deactivate(true);
      this.sizing.remapSizes((s) => ({ w: s.w, h: removeRange(s.h, row, row) }));
      this.edits.structural(M.deleteRows(M.toGrid(this.model), row, row), null);
      this.leave(1);
    } else this.edits.structural(M.insertRow(M.toGrid(this.model), rows), { row: rows, col: a.col });
    return true;
  }

  /** True when every cell of the row is empty. */
  private isEmptyRow(row: number): boolean {
    const cells = this.model.rows[row]?.cells ?? [];
    return cells.every((c) => c.raw.trim() === '');
  }

  moveUp(): boolean {
    const a = this.active;
    if (a && a.row > 0) this.activate(a.row - 1, a.col, 'end');
    return true;
  }

  arrowVertical(v: EditorView, dir: 1 | -1): boolean {
    const a = this.active;
    const sel = v.state.selection.main;
    if (!a || !sel.empty) return false;
    const here = v.coordsAtPos(sel.head);
    const edge = v.coordsAtPos(dir < 0 ? 0 : v.state.doc.length);
    if (here && edge && (dir < 0 ? here.top - edge.top > 2 : edge.bottom - here.bottom > 2)) return false;
    const row = a.row + dir;
    if (row < 0 || row >= this.model.rows.length) {
      this.leave(dir);
      return true;
    }
    const target = this.cells[row][a.col].getBoundingClientRect();
    const x = here ? here.left : target.left;
    this.activate(row, a.col, { x, y: dir < 0 ? target.bottom - 8 : target.top + 8 });
    return true;
  }

  arrowSide(v: EditorView, dir: 1 | -1): boolean {
    const a = this.active;
    const sel = v.state.selection.main;
    if (!a || !sel.empty) return false;
    if (dir < 0 ? sel.head > 0 : sel.head < v.state.doc.length) return false;
    const cols = this.model.columns;
    const index = a.row * cols + a.col + dir;
    if (index < 0 || index >= this.model.rows.length * cols) {
      this.leave(dir);
      return true;
    }
    this.activate(Math.floor(index / cols), index % cols, dir < 0 ? 'end' : 'start');
    return true;
  }

  /** Leave the table: put the main cursor on the line above or below it. */
  leave(dir: 1 | -1) {
    // A CSV grid is the whole document. There is no text to go to.
    if (this.dialect.kind === 'csv') return;
    const main = this.view;
    const from = this.tableFrom();
    if (from < 0) return;
    const to = from + this.source.length;
    const doc = main.state.doc;
    if (dir < 0) {
      if (from > 0) main.dispatch({ selection: { anchor: from - 1 }, scrollIntoView: true });
      else main.dispatch({ changes: { from: 0, insert: '\n' }, selection: { anchor: 0 }, scrollIntoView: true, userEvent: 'input' });
    } else {
      // Downward the cursor lands on a line with a blank line between it and the table: a line right under a table
      // belongs to it in markdown, so text typed there became a row. A missing blank line is added now, never when the file opens.
      const next = to < doc.length ? doc.lineAt(to + 1) : null;
      const after = next && next.number < doc.lines ? doc.line(next.number + 1) : null;
      if (next && next.text.trim() === '' && after) main.dispatch({ selection: { anchor: after.from }, scrollIntoView: true });
      else if (next && next.text.trim() === '') main.dispatch({ changes: { from: next.to, insert: '\n' }, selection: { anchor: next.to + 1 }, scrollIntoView: true, userEvent: 'input' });
      else if (next) main.dispatch({ changes: { from: to, insert: '\n' }, selection: { anchor: next.from + 1 }, scrollIntoView: true, userEvent: 'input' });
      else main.dispatch({ changes: { from: to, insert: '\n\n' }, selection: { anchor: to + 2 }, scrollIntoView: true, userEvent: 'input' });
    }
    main.focus();
  }
}
