// The write of the open cell to the main document (ARCHITECTURE.md section 12): each edit in the cell editor goes to
// the main document as a change of that cell's text range only, and a caret move in the cell moves the main
// selection with it. A cell that a short row does not have yet is appended on the first edit. The table controller
// (table-controller.ts) opens and closes the cell editor, and this part reads the table through CellWriteHost.
import { Transaction } from '@codemirror/state';
import type { EditorView, ViewUpdate } from '@codemirror/view';
import { cellEdit, fromMain } from './table-annotations';
import * as M from './table-model';

/**
 * The open cell editor. The table controller owns the object. The write keeps its range in the main document up to
 * date (from, to) and clears missing once the cell exists.
 */
export interface CellWriteActive {
  readonly row: number;
  readonly col: number;
  readonly view: EditorView;
  /** The range of the cell text in the main document. */
  from: number;
  to: number;
  /** True while the row has no cell at `col` (a short row). The first edit appends it. */
  missing: boolean;
}

/** What the write of the open cell reads from its table. The table controller is the host. */
export interface CellWriteHost {
  /** The main view. */
  view(): EditorView;
  /** The open cell editor, or null. */
  active(): CellWriteActive | null;
  model(): M.TableModel;
  /** The text format of the source: a GFM table, or a CSV or TSV file (17.4). */
  dialect(): M.TableDialect;
  /** The position of the table start in the main document, or -1 when the table is not in it. */
  tableFrom(): number;
  /** True while the table places a caret that must not move the main selection (a search match). */
  quiet(): boolean;
  /** The controller of this table, the value of cellEdit on the transactions that the table makes. */
  owner(): object;
}

export class CellWrite {
  constructor(private readonly host: CellWriteHost) {}

  private get view() {
    return this.host.view();
  }
  private get active() {
    return this.host.active();
  }
  private get model() {
    return this.host.model();
  }
  private get dialect() {
    return this.host.dialect();
  }
  private tableFrom() {
    return this.host.tableFrom();
  }
  private get quiet() {
    return this.host.quiet();
  }

  onCellUpdate(u: ViewUpdate) {
    const a = this.active;
    if (!a || u.view !== a.view) return;
    if (u.transactions.some((tr) => tr.annotation(fromMain))) return;
    if (u.docChanged) this.pushEdit(u);
    else if (u.selectionSet && !this.quiet) this.pushSelection();
  }

  /** Plan a write of raw text into a cell range of the main document. */
  private planWrite(from: number, to: number, raw: string): { change: M.TextEdit | null; from: number; to: number } {
    const doc = this.view.state.doc;
    const lo = Math.max(0, from - 1);
    const hi = Math.min(doc.length, to + 1);
    const plan = this.dialect.planCellWrite(doc.sliceString(lo, hi), from - lo, to - lo, raw);
    const change = plan.change ? { from: plan.change.from + lo, to: plan.change.to + lo, insert: plan.change.insert } : null;
    return { change, from: plan.from + lo, to: plan.to + lo };
  }

  /** Plan a write into cell (row, col). A short row gets the missing cells. */
  planCell(row: number, col: number, raw: string): { change: M.TextEdit | null; from: number; to: number } | null {
    const base = this.tableFrom();
    const info = this.model.rows[row];
    if (base < 0 || !info) return null;
    const cell = info.cells[col];
    if (cell) return this.planWrite(base + cell.from, base + cell.to, raw);
    if (!raw) return null;
    return this.dialect.planAppendCell(info, base + info.to, col, raw);
  }

  /** The raw text of a cell in the model, or undefined. */
  private rawOf(row: number, col: number): string | undefined {
    return this.model.rows[row]?.cells[col]?.raw;
  }

  /** Send the edit of the cell editor to the main document. */
  private pushEdit(u: ViewUpdate) {
    const a = this.active!;
    const raw = this.dialect.escape(a.view.state.doc.toString(), this.rawOf(a.row, a.col));
    const plan = a.missing ? this.planCell(a.row, a.col, raw) : this.planWrite(a.from, a.to, raw);
    if (!plan) return;
    const head = a.view.state.selection.main.head;
    let event = 'input';
    for (const tr of u.transactions) event = tr.annotation(Transaction.userEvent) ?? event;
    this.view.dispatch({
      changes: plan.change ? [plan.change] : [],
      selection: { anchor: plan.from + this.dialect.rawOffset(raw, head) },
      annotations: [cellEdit.of(this.host.owner()), Transaction.userEvent.of(event)],
    });
    a.from = plan.from;
    a.to = plan.to;
    if (plan.change) a.missing = false;
  }

  /** Move the main selection to the caret of the cell editor. */
  private pushSelection() {
    const a = this.active!;
    const raw = this.dialect.escape(a.view.state.doc.toString(), this.rawOf(a.row, a.col));
    let pos: number;
    if (a.missing) {
      const base = this.tableFrom();
      pos = base + (this.model.rows[a.row]?.to ?? 0);
    } else {
      pos = Math.min(a.to, a.from + this.dialect.rawOffset(raw, a.view.state.selection.main.head));
    }
    const main = this.view.state.selection.main;
    if (main.empty && main.head === pos) return;
    this.view.dispatch({ selection: { anchor: pos }, annotations: [cellEdit.of(this.host.owner()), Transaction.addToHistory.of(false)] });
  }
}
