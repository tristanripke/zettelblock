// The hover controls of a table (ARCHITECTURE.md section 12.1): which row and column handle, insert marker and resize
// zone the pointer is near, and where these controls and the add bars show in the gutter. The table controller
// (table-controller.ts) owns the elements and the grid, and this part reads them through HoverHost.
import type * as M from './table-model';

interface Hover {
  row: number;
  col: number;
  insertRow: number;
  insertCol: number;
  /** The column whose right border is under the pointer, or -1. */
  sizeCol: number;
  /** The row whose bottom border is under the pointer, or -1. */
  sizeRow: number;
}
const NO_HOVER: Hover = { row: -1, col: -1, insertRow: -1, insertCol: -1, sizeCol: -1, sizeRow: -1 };
/** The distance from a border, in pixels, in which a drag resizes (12.1). */
const RESIZE_ZONE = 4;

/** The hover controls in the gutter. The table controller makes them. */
export interface HoverUi {
  rowHandle: HTMLElement;
  colHandle: HTMLElement;
  rowInsert: HTMLElement;
  colInsert: HTMLElement;
  line: HTMLElement;
  addRow: HTMLElement;
  addCol: HTMLElement;
  colSize: HTMLElement;
  rowSize: HTMLElement;
}

/** What the hover controls read from their table. The table controller is the host. */
export interface HoverHost {
  /** The widget. */
  dom(): HTMLElement;
  /** The box around the scroll box. Its padding is the gutter, where the controls live. */
  gutter(): HTMLElement;
  /** The rounded box that scrolls a wide table sideways. */
  scroller(): HTMLElement;
  table(): HTMLTableElement;
  /** The cell elements, by row and column. */
  cells(): HTMLElement[][];
  model(): M.TableModel;
  ui(): HoverUi;
  /** The table and the visible part of the scroll box, in the coordinates of the gutter. */
  geometry(): { tl: number; tt: number; tw: number; th: number; vl: number; vr: number; vt: number; vb: number };
}

/* Hover affordances: handles, insert markers, and the add bars. */
export class TableHover {
  hover: Hover = { ...NO_HOVER };

  constructor(private readonly host: HoverHost) {}

  private get dom() {
    return this.host.dom();
  }
  private get gutter() {
    return this.host.gutter();
  }
  private get scroller() {
    return this.host.scroller();
  }
  private get table() {
    return this.host.table();
  }
  private get cells() {
    return this.host.cells();
  }
  private get model() {
    return this.host.model();
  }
  private get ui() {
    return this.host.ui();
  }
  private geometry() {
    return this.host.geometry();
  }

  /** Move the hover controls after the grid changed under a still pointer. */
  gridChanged() {
    requestAnimationFrame(() => {
      if (this.dom.isConnected && this.gutter.matches(':hover')) this.placeHover();
    });
  }

  onHover(e: MouseEvent) {
    if (e.buttons) return;
    const table = this.table;
    // The visible part of the table: the box clips a wide table.
    const box = this.scroller.getBoundingClientRect();
    const full = table.getBoundingClientRect();
    const t = { left: Math.max(full.left, box.left), right: Math.min(full.right, box.right), top: full.top, bottom: full.bottom };
    const x = e.clientX;
    const y = e.clientY;
    const trs = this.cells.map((row) => row[0].parentElement as HTMLElement);
    const heads = this.cells[0];
    let row = -1;
    let col = -1;
    for (let r = 0; r < trs.length; r++) {
      const b = trs[r].getBoundingClientRect();
      if (y >= b.top && y < b.bottom) row = r;
    }
    for (let c = 0; c < heads.length; c++) {
      const b = heads[c].getBoundingClientRect();
      if (x >= b.left && x < b.right && x >= t.left && x < t.right) col = c;
    }
    let insertRow = -1;
    let insertCol = -1;
    const NEAR = 7;
    // The strip for row controls is the gutter left of the box. It does not scroll.
    if (x < box.left) {
      for (let k = 1; k <= trs.length; k++) {
        if (Math.abs(y - trs[k - 1].getBoundingClientRect().bottom) <= NEAR) insertRow = k;
      }
    }
    if (y < t.top) {
      for (let k = 0; k <= heads.length; k++) {
        const edge = k < heads.length ? heads[k].getBoundingClientRect().left : full.right;
        // Only the borders in the visible part of the box get a marker.
        if (edge < t.left - 1 || edge > t.right + 1) continue;
        if (Math.abs(x - edge) <= NEAR) insertCol = k;
      }
    }
    if (x > t.right || y > t.bottom) row = col = -1;
    // Resize zones: near the right border of a column, or near the bottom border of a row, inside the visible box.
    let sizeCol = -1;
    let sizeRow = -1;
    if (y >= t.top && y <= t.bottom) {
      for (let c = 0; c < heads.length; c++) {
        const edge = heads[c].getBoundingClientRect().right;
        if (edge < t.left || edge > t.right + 1) continue;
        if (Math.abs(x - edge) <= RESIZE_ZONE) sizeCol = c;
      }
    }
    if (sizeCol < 0 && x >= t.left && x <= t.right) {
      for (let r = 0; r < trs.length; r++) {
        if (Math.abs(y - trs[r].getBoundingClientRect().bottom) <= RESIZE_ZONE) sizeRow = r;
      }
    }
    this.hover = { row: insertRow >= 0 ? -1 : row, col: insertCol >= 0 ? -1 : col, insertRow, insertCol, sizeCol, sizeRow };
    this.placeHover();
  }

  placeHover() {
    const { rowHandle, colHandle, rowInsert, colInsert, line, addRow, addCol } = this.ui;
    const g = this.geometry();
    const { tl, tt, tw, th } = g;
    // The visible width of the table inside the box.
    const left = Math.max(tl, g.vl);
    const right = Math.min(tl + tw, g.vr);
    const h = this.hover;
    const show = (node: HTMLElement, on: boolean, css?: Partial<CSSStyleDeclaration>) => {
      node.classList.toggle('is-visible', on);
      if (on && css) Object.assign(node.style, css);
    };
    const tr = h.row >= 0 ? (this.cells[h.row][0].parentElement as HTMLElement) : null;
    // Row controls sit in the gutter left of the box. They do not scroll sideways.
    const strip = g.vl;
    show(rowHandle, !!tr, tr ? { left: `${strip - 11}px`, top: `${tt + tr.offsetTop + tr.offsetHeight / 2 - 9}px` } : undefined);
    const hc = h.col >= 0 ? this.cells[0][h.col] : null;
    // A column handle stays above the visible part of its column.
    const handleX = hc ? Math.max(left, Math.min(tl + hc.offsetLeft + hc.offsetWidth / 2, right) - 9) : 0;
    show(colHandle, !!hc, hc ? { left: `${Math.min(handleX, right - 18)}px`, top: `${tt - 10}px` } : undefined);
    const rowEdge = (k: number) => {
      const r = this.cells[k - 1][0].parentElement as HTMLElement;
      return tt + r.offsetTop + r.offsetHeight;
    };
    const colEdge = (k: number) => (k < this.model.columns ? tl + this.cells[0][k].offsetLeft : tl + tw);
    show(rowInsert, h.insertRow >= 0, h.insertRow >= 0 ? { left: `${strip - 15}px`, top: `${rowEdge(h.insertRow) - 7}px` } : undefined);
    show(colInsert, h.insertCol >= 0, h.insertCol >= 0 ? { left: `${colEdge(h.insertCol) - 7}px`, top: `${tt - 14}px` } : undefined);
    if (h.insertRow >= 0) show(line, true, { left: `${left}px`, top: `${rowEdge(h.insertRow) - 1}px`, width: `${right - left}px`, height: '2px' });
    else if (h.insertCol >= 0) show(line, true, { left: `${colEdge(h.insertCol) - 1}px`, top: `${tt}px`, width: '2px', height: `${th}px` });
    else show(line, false);
    // The resize lines (12.1): on the right border of a column, or on the bottom border of a row.
    const sizeTd = h.sizeCol >= 0 ? this.cells[0][h.sizeCol] : null;
    const sizeX = sizeTd ? tl + sizeTd.offsetLeft + sizeTd.offsetWidth : 0;
    show(this.ui.colSize, !!sizeTd && sizeX >= g.vl && sizeX <= g.vr + 1, { left: `${sizeX - 5}px`, top: `${tt}px`, height: `${th}px` });
    const sizeTr = h.sizeRow >= 0 ? (this.cells[h.sizeRow][0].parentElement as HTMLElement) : null;
    show(this.ui.rowSize, !!sizeTr, sizeTr ? { left: `${left}px`, top: `${tt + sizeTr.offsetTop + sizeTr.offsetHeight - 5}px`, width: `${right - left}px` } : undefined);
    // The add bars follow the box, not the table, so they stay in view.
    Object.assign(addRow.style, { left: `${g.vl}px`, top: `${g.vb + 4}px`, width: `${g.vr - g.vl}px` });
    Object.assign(addCol.style, { left: `${g.vr + 4}px`, top: `${g.vt}px`, height: `${g.vb - g.vt}px` });
  }

  hideHover() {
    // A resize drag keeps its zone and line until it ends.
    if (document.body.classList.contains('zb-table-resizing')) return;
    this.hover = { ...NO_HOVER };
    for (const node of [this.ui.rowHandle, this.ui.colHandle, this.ui.rowInsert, this.ui.colInsert, this.ui.line, this.ui.colSize, this.ui.rowSize]) node.classList.remove('is-visible');
  }
}
