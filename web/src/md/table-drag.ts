// The drags of a table (ARCHITECTURE.md section 12.1): a resize zone on a column or row border changes the size, and a
// row or column handle moves the row or column, with the other selected whole rows or columns. A drag listens on the
// document until the release or Esc, and a table that goes away ends it as cancelled. The table controller
// (table-controller.ts) owns the mouse routing and the drag that selects cells, which also listens through beginDrag
// here, and this part reads the table through DragHost.
import { h } from '../widgets/dom';
import { contentZoom } from '../zoom';
import * as M from './table-model';
import { MIN_COLUMN, MIN_ROW, moveBlock, NEW_COLUMN, type ReadonlySizes, type TableSizes } from './table-sizes';

/** The drags that run now, in every table, and what waits for the last of them to end. */
let running = 0;
const waiting = new Set<() => void>();

function dragEnded() {
  running = Math.max(0, running - 1);
  if (running > 0) return;
  const calls = [...waiting];
  waiting.clear();
  // Each call runs, also when one before it fails, and the first failure is thrown after them all.
  let failure: { error: unknown } | null = null;
  for (const call of calls) {
    try {
      call();
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure) throw failure.error;
}

/**
 * True while a drag in a table runs (a resize, a move or a selection of cells). The drag's ghost is placed in the
 * window's coordinates, so what moves the text, such as the slide of the edit bar, waits for the drag to end.
 */
export function tableDragRunning(): boolean {
  return running > 0;
}

/**
 * Call `fn` once when no table drag runs, at once when none does now. A drag can end inside an editor update (a
 * table that an outside write replaces), so `fn` must not need a view update of its own.
 */
export function afterTableDrag(fn: () => void) {
  if (running === 0) fn();
  else waiting.add(fn);
}

/** The column widths and row heights, as far as the drags change them. */
export interface DragSizing {
  /** The column widths and row heights, or null when the table has none. */
  readonly sizes: ReadonlySizes | null;
  /** Replace all the sizes, or remove them with null. */
  setSizes(sizes: TableSizes | null): void;
  /** Set the width of a column. The table has sizes. */
  setWidth(col: number, px: number): void;
  /** Set the height of a row. The table has sizes. */
  setHeight(row: number, px: number | null): void;
  /** Give the table automatic sizes of its shape if it has none. */
  ensureSizes(): void;
  /** Fix the drawn widths of the columns as their sizes, so one column can change alone. */
  freezeWidths(): void;
  /** Draw the table with the sizes. */
  applySizes(): void;
  /** Keep the sizes for the next time the file opens. */
  saveSizes(): void;
  /** Change the sizes for rows or columns that are added, deleted or moved. */
  remapSizes(remap: (s: TableSizes) => TableSizes): void;
}

/** What the drags read from their table. The table controller is the host. */
export interface DragHost {
  /** The widget. */
  dom(): HTMLElement;
  /** The table element in the scroll box. */
  table(): HTMLTableElement;
  /** The cell elements, by row and column. */
  cells(): HTMLElement[][];
  model(): M.TableModel;
  /** The line that shows where a moved row or column goes. */
  ui(): { readonly drop: HTMLElement };
  /** The box of the table in the gutter, and the visible part of the scroll box (TableController.geometry). */
  geometry(): { tl: number; tt: number; tw: number; th: number; vl: number; vr: number };
  sizing(): DragSizing;
  /** The hover controls: placed again after a resize, hidden while a row or column moves. */
  controls(): { placeHover(): void; hideHover(): void };
  /** The cell selection: a click on a handle selects the line, and a moved block is selected after the drop. */
  cellSel(): {
    readonly selection: { anchor: M.CellPos; head: M.CellPos } | null;
    selectCells(anchor: M.CellPos, head: M.CellPos): void;
    selectLine(kind: 'row' | 'col', index: number, extend: boolean): void;
  };
  /** The structural edits: a drop writes the table again with the moved rows or columns. */
  edits(): { structural(grid: M.Grid, target: M.CellPos | null): void };
  /** Close the cell editor. */
  deactivate(): void;
}

/** The document listeners of one drag (TableDrag.beginDrag). */
interface DragListeners {
  mousemove?: (ev: MouseEvent) => void;
  mouseup?: (ev: MouseEvent) => void;
  keydown?: (ev: KeyboardEvent) => void;
}

interface MoveDrag {
  kind: 'row' | 'col';
  /** The moving block: rows or columns `from` to `to`. */
  from: number;
  to: number;
  ghost: HTMLElement;
  moving: HTMLElement[];
  /** The pointer offset in the lifted copy along the move axis. */
  grab: number;
  /** The fixed screen coordinate of the copy across the move axis. */
  fixed: number;
  /** The drop index (before this row or column), or -1. */
  target: number;
}

export class TableDrag {
  /** Ends the drag that runs now (beginDrag). destroy() calls it, so no listener outlives the table. */
  endDrag: (() => void) | null = null;

  constructor(private readonly host: DragHost) {}

  private get dom() {
    return this.host.dom();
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
  private get sizing() {
    return this.host.sizing();
  }
  private get controls() {
    return this.host.controls();
  }
  private get cellSel() {
    return this.host.cellSel();
  }
  private get edits() {
    return this.host.edits();
  }
  private deactivate() {
    this.host.deactivate();
  }

  /**
   * A press on a resize zone. A drag of 2 px or more changes the size. Esc
   * gives back the old sizes. A press without a drag changes nothing.
   */
  pressResize(kind: 'col' | 'row', index: number, down: MouseEvent) {
    const before = this.sizing.sizes ? { w: this.sizing.sizes.w.slice(), h: this.sizing.sizes.h.slice() } : null;
    let start = 0;
    let moved = false;
    document.body.classList.add('zb-table-resizing', kind === 'col' ? 'is-col' : 'is-row');
    const z = contentZoom();
    const move = (ev: MouseEvent) => {
      // Screen px to px at 100 % zoom, like the stored sizes.
      const delta = (kind === 'col' ? ev.clientX - down.clientX : ev.clientY - down.clientY) / z;
      if (!moved) {
        if (Math.abs(delta) < 2) return;
        moved = true;
        if (kind === 'col') {
          this.sizing.freezeWidths();
          start = this.sizing.sizes!.w[index] ?? NEW_COLUMN;
        } else {
          this.sizing.ensureSizes();
          start = (this.cells[index][0].parentElement as HTMLElement).getBoundingClientRect().height / z;
        }
      }
      ev.preventDefault();
      if (kind === 'col') this.sizing.setWidth(index, Math.max(MIN_COLUMN, Math.round(start + delta)));
      else this.sizing.setHeight(index, Math.max(MIN_ROW, Math.round(start + delta)));
      this.sizing.applySizes();
      this.controls.placeHover();
    };
    const up = (ev: MouseEvent) => {
      ev.preventDefault();
      end(false);
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      end(true);
    };
    // A release keeps the new size. Esc, or a drag that ends early, gives back the old sizes.
    const end = this.beginDrag({ mousemove: move, mouseup: up, keydown: key }, true, (cancelled) => {
      document.body.classList.remove('zb-table-resizing', 'is-col', 'is-row');
      if (!moved) return;
      if (cancelled) this.sizing.setSizes(before);
      else this.sizing.saveSizes();
      this.sizing.applySizes();
      this.controls.placeHover();
    });
  }

  /**
   * Listen on the document for one drag. The returned function ends it, once: it removes the listeners and
   * runs `onEnd`, with `cancelled` true for Esc. A drag that ends from outside (destroy(), for example when an
   * agent write replaces the table, or a new drag) ends as cancelled, so it never leaves a half-done change.
   */
  beginDrag(listeners: DragListeners, capture: boolean, onEnd?: (cancelled: boolean) => void): (cancelled?: boolean) => void {
    // The new drag counts before the one it ends stops counting, so what waits for the drags never runs in between.
    // When the drag before fails to end, the new one does not start, and it stops counting.
    running++;
    try {
      this.endDrag?.();
    } catch (e) {
      dragEnded();
      throw e;
    }
    const entries = Object.entries(listeners) as [string, EventListener][];
    let done = false;
    const end = (cancelled = false) => {
      if (done) return;
      done = true;
      for (const [type, fn] of entries) document.removeEventListener(type, fn, capture);
      if (this.endDrag === cancel) this.endDrag = null;
      // The count goes down also when onEnd fails, else what waits for the end of the drags would wait for good.
      try {
        onEnd?.(cancelled);
      } finally {
        dragEnded();
      }
    };
    const cancel = () => end(true);
    for (const [type, fn] of entries) document.addEventListener(type, fn, capture);
    this.endDrag = cancel;
    return end;
  }

  /**
   * A press on a row or column handle. A click selects the row or column.
   * A drag of 4 px or more moves it (with the other selected whole rows or
   * columns). Esc cancels the drag.
   */
  pressHandle(kind: 'row' | 'col', index: number, down: MouseEvent) {
    const sx = down.clientX;
    const sy = down.clientY;
    let drag: MoveDrag | null = null;
    let cancelled = false;
    const move = (ev: MouseEvent) => {
      if (cancelled) return;
      if (!drag) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        drag = this.startMove(kind, index, sx, sy);
        if (!drag) {
          cancelled = true;
          return;
        }
      }
      ev.preventDefault();
      this.updateMove(drag, ev.clientX, ev.clientY);
    };
    const up = (ev: MouseEvent) => {
      end(false);
      if (cancelled) return;
      if (!drag) return this.cellSel.selectLine(kind, index, down.shiftKey);
      ev.preventDefault();
      this.endMove(drag, true);
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      end(true);
    };
    // Esc, or a drag that ends early, puts the lifted block back where it was.
    const end = this.beginDrag({ mousemove: move, mouseup: up, keydown: key }, true, (wasCancelled) => {
      if (!wasCancelled) return;
      cancelled = true;
      if (drag) this.endMove(drag, false);
    });
  }

  /** Start a move: find the block, lift a copy of it, and dim the original. */
  private startMove(kind: 'row' | 'col', index: number, startX: number, startY: number): MoveDrag | null {
    const rows = this.model.rows.length;
    const cols = this.model.columns;
    let from = index;
    let to = index;
    if (this.cellSel.selection) {
      const r = M.rectOf(this.cellSel.selection.anchor, this.cellSel.selection.head);
      const whole = kind === 'row' ? r.left === 0 && r.right === cols - 1 : r.top === 0 && r.bottom === rows - 1;
      const lo = kind === 'row' ? r.top : r.left;
      const hi = kind === 'row' ? r.bottom : r.right;
      if (whole && index >= lo && index <= hi) {
        from = lo;
        to = hi;
      }
    }
    // GFM needs the header row first: it does not move.
    if (kind === 'row' && from === 0) return null;
    if (kind === 'col' && to - from + 1 >= cols) return null;
    this.deactivate();
    this.controls.hideHover();
    const moving: HTMLElement[] = [];
    this.cells.forEach((row, r) =>
      row.forEach((td, c) => {
        const k = kind === 'row' ? r : c;
        if (k >= from && k <= to) moving.push(td);
      }),
    );
    // The lifted copy: a small table with clones of the moving cells.
    const ghost = h('div', { class: 'cm-table-ghost' });
    const table = h('table');
    ghost.appendChild(table);
    const tableRect = this.table.getBoundingClientRect();
    const firstRect = (kind === 'row' ? this.cells[from][0] : this.cells[0][from]).getBoundingClientRect();
    const copy = (td: HTMLElement, tr: HTMLTableRowElement) => {
      const clone = td.cloneNode(true) as HTMLElement;
      clone.classList.remove('is-moving', 'is-selected', 'is-editing', 'sel-top', 'sel-bottom', 'sel-left', 'sel-right');
      clone.style.width = `${td.getBoundingClientRect().width}px`;
      tr.appendChild(clone);
    };
    if (kind === 'row') {
      for (let r = from; r <= to; r++) {
        const tr = table.insertRow();
        for (const td of this.cells[r]) copy(td, tr);
      }
    } else {
      for (let r = 0; r < rows; r++) {
        const tr = table.insertRow();
        tr.style.height = `${this.cells[r][0].getBoundingClientRect().height}px`;
        for (let c = from; c <= to; c++) copy(this.cells[r][c], tr);
      }
    }
    moving.forEach((td) => td.classList.add('is-moving'));
    this.dom.appendChild(ghost);
    this.dom.classList.add('is-moving-lines');
    const drag: MoveDrag = {
      kind,
      from,
      to,
      ghost,
      moving,
      grab: kind === 'row' ? startY - firstRect.top : startX - firstRect.left,
      fixed: kind === 'row' ? tableRect.left : tableRect.top,
      target: -1,
    };
    this.updateMove(drag, startX, startY);
    return drag;
  }

  /** Follow the pointer: move the lifted copy and show the drop line. */
  private updateMove(drag: MoveDrag, x: number, y: number) {
    const g = drag.ghost.style;
    if (drag.kind === 'row') {
      g.left = `${drag.fixed}px`;
      g.top = `${y - drag.grab}px`;
    } else {
      g.left = `${x - drag.grab}px`;
      g.top = `${drag.fixed}px`;
    }
    const geo = this.geometry();
    const { tl, tt } = geo;
    let k: number;
    if (drag.kind === 'row') {
      // Drop before the first body row whose middle is below the pointer.
      k = this.cells.length;
      for (let r = 1; r < this.cells.length; r++) {
        const b = this.cells[r][0].getBoundingClientRect();
        if (y < b.top + b.height / 2) {
          k = r;
          break;
        }
      }
    } else {
      k = this.model.columns;
      for (let c = 0; c < this.model.columns; c++) {
        const b = this.cells[0][c].getBoundingClientRect();
        if (x < b.left + b.width / 2) {
          k = c;
          break;
        }
      }
    }
    drag.target = k;
    const same = k >= drag.from && k <= drag.to + 1;
    const line = this.ui.drop;
    line.classList.toggle('is-visible', !same);
    if (same) return;
    if (drag.kind === 'row') {
      const prev = this.cells[k - 1][0].parentElement as HTMLElement;
      const left = Math.max(tl, geo.vl);
      Object.assign(line.style, {
        left: `${left}px`,
        top: `${tt + prev.offsetTop + prev.offsetHeight - 1}px`,
        width: `${Math.min(tl + geo.tw, geo.vr) - left}px`,
        height: '2px',
      });
    } else {
      const edge = k < this.model.columns ? tl + this.cells[0][k].offsetLeft : tl + geo.tw;
      // Keep the line inside the visible box.
      const lineX = Math.max(geo.vl + 1, Math.min(edge, geo.vr - 1));
      Object.assign(line.style, { left: `${lineX - 1}px`, top: `${tt}px`, width: '2px', height: `${geo.th}px` });
    }
  }

  /** End a move. On a drop at a new place, rewrite the table and select the moved block. */
  private endMove(drag: MoveDrag, drop: boolean) {
    drag.ghost.remove();
    drag.moving.forEach((td) => td.classList.remove('is-moving'));
    this.ui.drop.classList.remove('is-visible');
    this.dom.classList.remove('is-moving-lines');
    if (!drop || drag.target < 0) return;
    const grid = M.toGrid(this.model);
    const moved =
      drag.kind === 'row' ? M.moveRows(grid, drag.from, drag.to, drag.target) : M.moveColumns(grid, drag.from, drag.to, drag.target);
    if (!moved) return;
    // The sizes move with their rows or columns (12.1). The before index is clamped like in M.moveRows.
    if (drag.kind === 'row') {
      const before = Math.max(1, Math.min(drag.target, this.model.rows.length));
      this.sizing.remapSizes((s) => ({ w: s.w, h: moveBlock(s.h, drag.from, drag.to, before) }));
    } else {
      const before = Math.max(0, Math.min(drag.target, this.model.columns));
      this.sizing.remapSizes((s) => ({ w: moveBlock(s.w, drag.from, drag.to, before), h: s.h }));
    }
    // The main cursor goes to the first moved cell. Then the moved block gets the cell selection.
    this.edits.structural(moved.grid, drag.kind === 'row' ? { row: moved.from, col: 0 } : { row: 0, col: moved.from });
    const n = drag.to - drag.from;
    const lastRow = this.model.rows.length - 1;
    const lastCol = this.model.columns - 1;
    if (drag.kind === 'row') this.cellSel.selectCells({ row: moved.from, col: 0 }, { row: moved.from + n, col: lastCol });
    else this.cellSel.selectCells({ row: 0, col: moved.from }, { row: lastRow, col: moved.from + n });
  }
}
