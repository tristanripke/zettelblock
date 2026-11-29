// The column widths and row heights of a table (ARCHITECTURE.md section 12.1): the sizes in the size store of the
// document, their key, the widths measured for a table without stored widths, and how they go on the grid. The
// table controller (table-controller.ts) owns the model, the source and the elements, and this part reads them through
// SizingHost.
import type { EditorView } from '@codemirror/view';
import { contentZoom, zoomPx } from '../zoom';
import { docContext } from './context';
import type * as M from './table-model';
import { copySizes, FIT_MAX, fitSizes, isEmpty, MIN_COLUMN, NEW_COLUMN, tableKey, type ReadonlySizes, type TableSizes } from './table-sizes';

/** What the sizes read from their table. The table controller is the host. */
export interface SizingHost {
  view(): EditorView;
  /** The source text of the table. Its first line is part of the key. */
  source(): string;
  /** The position of the table among the tables of the file. */
  index(): number;
  model(): M.TableModel;
  /** The cell elements, by row and column. */
  cells(): HTMLElement[][];
  /** The text format of the source: a GFM table, or a CSV or TSV file (17.4). */
  dialect(): M.TableDialect;
  table(): HTMLTableElement;
  /** The rounded box that scrolls a wide table sideways. */
  scroller(): HTMLElement;
  /** The widget. Its width is the width of the text column. */
  dom(): HTMLElement;
  /** The cell with the open cell editor, or null. remeasure() reads it to wait for the editor to close. */
  active(): object | null;
}

export class TableSizing {
  /** The key of the sizes in the size store of the document (15). */
  private key: string;
  /** The column widths and row heights, or null when the table has none. */
  private current: TableSizes | null;
  /**
   * The measured column widths (px at 100 % zoom) of a table without stored widths (12.1). They are measured once
   * when the table is drawn: the file opens, a row or column is added or removed, Reset, Render HTML, or the text
   * column gets another width. Then they stay: a click, typing or an agent's text edit never moves a column. They are not stored.
   */
  private heldWidths: number[] | null = null;
  /** The width of the widget at the last measure. The text column changed when it differs. */
  private measuredFor = 0;
  /** The text column changed width while a cell editor was open: measure again when it closes. */
  private measureLater = false;
  readonly resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.onResize());

  constructor(private readonly host: SizingHost) {
    this.key = tableKey(this.index, this.headerLine());
    this.current = this.store().get(this.key) ?? null;
  }

  /** The column widths and row heights, or null when the table has none. Only the methods below change them. */
  get sizes(): ReadonlySizes | null {
    return this.current;
  }

  /** Replace all the sizes, or remove them with null. */
  setSizes(sizes: TableSizes | null) {
    this.current = sizes;
  }

  /** Set the width of a column. The table has sizes (freezeWidths or ensureSizes). */
  setWidth(col: number, px: number) {
    this.current!.w[col] = px;
  }

  /** Set the height of a row, or null for the automatic height. The table has sizes. */
  setHeight(row: number, px: number | null) {
    this.current!.h[row] = px;
  }

  /** Give the table automatic sizes of its shape if it has none. */
  ensureSizes() {
    this.current ??= { w: new Array<number | null>(this.model.columns).fill(null), h: new Array<number | null>(this.model.rows.length).fill(null) };
  }

  /** The sizes edit that the last remapSizes left for the next structural edit, which takes it. */
  takeSizesEdit(): { prev: TableSizes; sizes: TableSizes | null } | null {
    const edit = this.sizesEdit;
    this.sizesEdit = null;
    return edit;
  }

  /** The cells look different or the text column changed: measure again now, or after the open cell editor closes. */
  remeasure() {
    if (this.active) this.measureLater = true;
    else this.measureWidths(true);
  }

  /** The cell editor closed: measure the widths that waited for it. */
  cellClosed() {
    if (this.measureLater) this.measureWidths(true);
  }

  private get view() {
    return this.host.view();
  }
  private get source() {
    return this.host.source();
  }
  private get index() {
    return this.host.index();
  }
  private get model() {
    return this.host.model();
  }
  private get cells() {
    return this.host.cells();
  }
  private get dialect() {
    return this.host.dialect();
  }
  private get table() {
    return this.host.table();
  }
  private get scroller() {
    return this.host.scroller();
  }
  private get dom() {
    return this.host.dom();
  }
  private get active() {
    return this.host.active();
  }

  private store() {
    return this.view.state.facet(docContext).sizes;
  }

  private headerLine(): string {
    return this.source.split('\n', 1)[0];
  }

  /** The key changes when the header text or the position of the table changes. The sizes go with it. */
  updateKey() {
    const next = tableKey(this.index, this.headerLine());
    if (next === this.key) return;
    if (this.current) this.store().rename(this.key, next);
    else this.current = this.store().get(next) ?? null;
    this.key = next;
  }

  /**
   * Put the sizes on the grid: fixed column widths in a colgroup, and row heights on the rows. The
   * sizes are px at 100 % zoom, and zoomPx scales them with the content zoom (zoom.ts).
   */
  applySizes() {
    const columns = this.model.columns;
    const s = this.current ? fitSizes(this.current, columns, this.model.rows.length) : null;
    if (s) this.current = s;
    const stored = s && s.w.some((v) => v !== null) ? s.w.map((v) => v ?? NEW_COLUMN) : null;
    const held = !stored && this.heldWidths?.length === columns ? this.heldWidths : null;
    const widths = stored ?? held;
    this.table.classList.toggle('has-widths', !!stored);
    this.scroller.classList.toggle('has-widths', !!stored);
    this.table.classList.toggle('is-held', !!held);
    let group = this.table.querySelector<HTMLElement>(':scope > colgroup');
    if (widths) {
      if (!group) {
        group = document.createElement('colgroup');
        this.table.prepend(group);
      }
      while (group.children.length < columns) group.appendChild(document.createElement('col'));
      while (group.children.length > columns) group.lastElementChild!.remove();
      widths.forEach((w, c) => ((group!.children[c] as HTMLElement).style.width = zoomPx(w)));
      this.table.style.width = zoomPx(widths.reduce((a, b) => a + b, 0));
    } else {
      group?.remove();
      this.table.style.width = '';
    }
    this.cells.forEach((row, r) => {
      const tr = row[0]?.parentElement;
      const h = s?.h[r];
      if (tr) tr.style.height = h ? zoomPx(h) : '';
    });
  }

  /** Keep the sizes in the store and ask for a view state message. */
  saveSizes() {
    if (isEmpty(this.current)) this.current = null;
    this.store().set(this.key, this.current);
    this.view.state.facet(docContext).sizesChanged();
  }

  get hasSizes(): boolean {
    return !isEmpty(this.current);
  }

  /** Give every column a fixed width: its current width. Then the other columns do not jump. */
  freezeWidths() {
    if (this.current && this.current.w.some((v) => v !== null)) return;
    // Round up: text that just fits its column must not wrap after the freeze.
    const z = contentZoom();
    const w = this.cells[0].map((td) => Math.max(MIN_COLUMN, Math.ceil(td.getBoundingClientRect().width / z) + 1));
    this.current = { w, h: this.current?.h ?? new Array<number | null>(this.model.rows.length).fill(null) };
    this.applySizes();
  }

  /** The width of the widest cell of a column on one line, with the cell padding. */
  naturalWidth(col: number): number {
    let best = MIN_COLUMN;
    for (const row of this.cells) {
      const td = row[col];
      const content = td?.firstElementChild as HTMLElement | null;
      if (!td || !content) continue;
      const old = content.style.cssText;
      content.style.cssText = `${old};display:inline-block;width:max-content;white-space:${this.dialect.kind === 'csv' ? 'pre' : 'nowrap'}`;
      const width = content.getBoundingClientRect().width;
      content.style.cssText = old;
      const cs = getComputedStyle(td);
      // Screen px to px at 100 % zoom, like the stored sizes.
      best = Math.max(best, (width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderRightWidth) + 2) / contentZoom());
    }
    return Math.min(FIT_MAX, Math.ceil(best));
  }

  /** The sizes before and after the remap of the structural edit that comes next. structural() puts them into it. */
  private sizesEdit: { prev: TableSizes; sizes: TableSizes | null } | null = null;

  /** Keep the sizes in step with a structural edit (12.1). */
  remapSizes(remap: (s: TableSizes) => TableSizes) {
    if (!this.current) return;
    const prev = copySizes(this.current);
    this.current = remap(fitSizes(this.current, this.model.columns, this.model.rows.length));
    this.saveSizes();
    this.sizesEdit = { prev, sizes: this.current ? copySizes(this.current) : null };
  }

  /**
   * Measure the automatic column widths once and keep them (heldWidths). With `force`, measure again, else only when
   * there are none yet. The exact widths, not rounded: the cells then wrap as drawn. A table with stored widths has
   * fixed columns already.
   */
  measureWidths(force = false) {
    if (this.current?.w.some((v) => v !== null)) {
      this.heldWidths = null;
      return;
    }
    if (!this.dom.isConnected || (this.heldWidths?.length === this.model.columns && !force)) return;
    this.measureLater = false;
    if (this.heldWidths) {
      this.heldWidths = null;
      this.applySizes();
    }
    const z = contentZoom();
    const w = (this.cells[0] ?? []).map((td) => td.getBoundingClientRect().width / z);
    if (w.length !== this.model.columns || w.some((v) => !(v > 0))) return;
    this.heldWidths = w;
    this.measuredFor = this.dom.getBoundingClientRect().width;
    this.applySizes();
  }

  /** The text column got another width (window, column width, panes): measure again, after the cell editor closes. */
  private onResize() {
    const box = this.dom.getBoundingClientRect();
    const width = box.width;
    if (width <= 0) return;
    // Every change of the drawn size, height too: the estimate of the next widget (TableWidget.estimatedHeight).
    this.view.state.facet(docContext).tableHeights.set(this.key, this.dom.offsetHeight);
    if (!this.heldWidths) return this.measureWidths();
    if (Math.abs(width - this.measuredFor) < 1) return;
    this.remeasure();
  }
}
