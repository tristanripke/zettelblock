// The controller of a drawn table (ARCHITECTURE.md section 12). It owns the grid, the open cell editor and the routing
// of keys, mouse and menu, and it builds the parts that do the rest (table-render.ts, table-sizing.ts, table-hover.ts,
// table-select.ts, table-edit.ts, table-moves.ts, table-drag.ts and table-cell-write.ts), each through a host of lazy
// members. The widget, the update listener and the scroll rules in table.ts create and reach the controllers.
import { redo, undo } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { EditorState, Transaction, type ChangeSet } from '@codemirror/state';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import { editorUi } from '../editor-ui';
import { flashClearMs, getFlashSeconds } from '../flash';
import { t } from '../i18n';
import { openSpellMenu, spellRefresh } from '../spell/spell';
import { h } from '../widgets/dom';
import { claimContextMenu, closeMenu, contextMenuClaimed, inMenu, showMenu } from '../widgets/menu';
import { openFromElement } from './links';
import { renderHtmlFacet } from './safehtml';
import { cellEdit, focusCell, fromMain } from './table-annotations';
import { cellEditorExtensions, type CellEditorActions } from './table-cell-editor';
import { CellWrite } from './table-cell-write';
import { TableDrag } from './table-drag';
import { TableEdit } from './table-edit';
import { TableHover } from './table-hover';
import { tableMenuItems } from './table-menu';
import * as M from './table-model';
import { TableMoves } from './table-moves';
import { TableRender } from './table-render';
import { TableSelect } from './table-select';
import { TableSizing } from './table-sizing';
import { copySizes, fitLength, matchWidths, type TableSizes } from './table-sizes';
import { setRawTable } from './table-state';

/** The controllers of the drawn tables, and the controller of each widget element. */
export const controllers = new Set<TableController>();
export const byDom = new WeakMap<HTMLElement, TableController>();
/** Views where the next undo or redo moves the focus to the cell at the cursor. */
export const historyFocus = new WeakSet<EditorView>();
/** Views where a table lost a focused cell editor in this update. */
export const lostFocus = new WeakSet<EditorView>();

/* Small SVG icons. They use currentColor, so the theme decides the color. */
const PLUS = '<svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>';
type Place = { offset: number } | { x: number; y: number } | 'start' | 'end';

interface Active {
  row: number;
  col: number;
  view: EditorView;
  /** The range of the cell text in the main document. */
  from: number;
  to: number;
  /** True while the row has no cell at `col` (a short row). The first edit appends it. */
  missing: boolean;
  td: HTMLElement;
}

function emptyModel(): M.TableModel {
  return { rows: [{ cells: [], from: 0, to: 0, closed: true }], aligns: [], columns: 1, indent: '' };
}

export class TableController {
  /* The state of the table */

  readonly dom: HTMLElement;
  /** The box around the scroll box. Its padding is the gutter for the hover controls, which live here. */
  private readonly gutter: HTMLElement;
  /** The rounded, bordered box that scrolls a wide table sideways and clips it (12.1). */
  private readonly scroller: HTMLElement;
  private readonly table: HTMLTableElement;
  private cells: HTMLElement[][] = [];
  private model: M.TableModel;
  private active: Active | null = null;
  /** Set when a rebuild removed a cell editor: 'focus' when it had focus. */
  resync: 'focus' | 'keep' | null = null;
  private changed: HTMLElement[] = [];
  /** True while the table places a caret that must not move the main selection (search). */
  private quiet = false;
  private readonly ui: {
    rowHandle: HTMLElement;
    colHandle: HTMLElement;
    rowInsert: HTMLElement;
    colInsert: HTMLElement;
    line: HTMLElement;
    drop: HTMLElement;
    addRow: HTMLElement;
    addCol: HTMLElement;
    /** The resize zones on a column border and on a row border (12.1). */
    colSize: HTMLElement;
    rowSize: HTMLElement;
  };

  /* The parts (table-*.ts), each built with a host of lazy members */

  /** The drawn cells (table-render.ts). */
  private readonly render = new TableRender({
    view: () => this.view,
    model: () => this.model,
    cells: () => this.cells,
    dialect: () => this.dialect,
    dir: () => this.dir,
    html: () => this.html,
    active: () => this.active,
    tableFrom: () => this.tableFrom(),
  });
  /** The column widths and row heights (table-sizing.ts). The constructor makes it, once the source and the index are set. */
  private readonly sizing: TableSizing;
  /** The cell selection (table-select.ts). */
  private readonly cellSel = new TableSelect({
    dom: () => this.dom,
    cells: () => this.cells,
    model: () => this.model,
    dialect: () => this.dialect,
    deactivate: (defer) => this.deactivate(defer),
  });
  /** The hover controls (table-hover.ts). */
  private readonly controls = new TableHover({
    dom: () => this.dom,
    gutter: () => this.gutter,
    scroller: () => this.scroller,
    table: () => this.table,
    cells: () => this.cells,
    model: () => this.model,
    ui: () => this.ui,
    geometry: () => this.geometry(),
  });
  /** The structural edits (table-edit.ts). */
  private readonly edits = new TableEdit({
    view: () => this.view,
    tableFrom: () => this.tableFrom(),
    source: () => this.source,
    model: () => this.model,
    dialect: () => this.dialect,
    sizing: () => this.sizing,
    cellSel: () => this.cellSel,
    owner: () => this,
  });
  /** The moves between cells (table-moves.ts). */
  private readonly moves = new TableMoves({
    view: () => this.view,
    active: () => this.active,
    activate: (row, col, place) => this.activate(row, col, place),
    deactivate: (defer) => this.deactivate(defer),
    model: () => this.model,
    dialect: () => this.dialect,
    cells: () => this.cells,
    tableFrom: () => this.tableFrom(),
    source: () => this.source,
    edits: () => this.edits,
    sizing: () => this.sizing,
  });
  /** The resize and move drags (table-drag.ts). */
  private readonly drag = new TableDrag({
    dom: () => this.dom,
    table: () => this.table,
    cells: () => this.cells,
    model: () => this.model,
    ui: () => this.ui,
    geometry: () => this.geometry(),
    sizing: () => this.sizing,
    controls: () => this.controls,
    cellSel: () => this.cellSel,
    edits: () => this.edits,
    deactivate: () => this.deactivate(),
  });
  /** The write of the open cell to the main document (table-cell-write.ts). */
  private readonly writes = new CellWrite({
    view: () => this.view,
    active: () => this.active,
    model: () => this.model,
    dialect: () => this.dialect,
    tableFrom: () => this.tableFrom(),
    quiet: () => this.quiet,
    owner: () => this,
  });
  /** What the keys and events of the cell editor do (table-cell-editor.ts). */
  private readonly cellActions: CellEditorActions = {
    update: (u) => this.writes.onCellUpdate(u),
    paste: (e) => this.edits.onPaste(e, this.active ? { row: this.active.row, col: this.active.col } : null),
    moveBy: (delta) => this.moves.moveBy(delta),
    moveDown: () => this.moves.moveDown(),
    moveUp: () => this.moves.moveUp(),
    arrowVertical: (v, dir) => this.moves.arrowVertical(v, dir),
    arrowSide: (v, dir) => this.moves.arrowSide(v, dir),
    selectCell: () => {
      const a = this.active;
      if (a) this.cellSel.selectCells({ row: a.row, col: a.col }, { row: a.row, col: a.col });
    },
    history: (cmd) => {
      historyFocus.add(this.view);
      cmd(this.view);
      historyFocus.delete(this.view);
    },
  };

  /* Construction */

  constructor(
    readonly view: EditorView,
    private source: string,
    private dir: string | null,
    /** The text format of the source: a GFM table, or a CSV or TSV file (17.4). */
    readonly dialect: M.TableDialect = M.gfmDialect,
    /** The position of the table among the tables of the file. */
    private index = 0,
  ) {
    this.html = view.state.facet(renderHtmlFacet);
    this.model = dialect.parse(source) ?? emptyModel();
    this.sizing = new TableSizing({
      view: () => this.view,
      source: () => this.source,
      index: () => this.index,
      model: () => this.model,
      cells: () => this.cells,
      dialect: () => this.dialect,
      table: () => this.table,
      scroller: () => this.scroller,
      dom: () => this.dom,
      active: () => this.active,
    });
    this.dom = h('div', { class: dialect.kind === 'csv' ? 'cm-table-widget is-csv' : 'cm-table-widget' });
    this.dom.tabIndex = -1;
    this.gutter = h('div', { class: 'cm-table-gutter' });
    this.scroller = h('div', { class: 'cm-table-scroll' });
    this.table = h('table', { class: 'cm-table' });
    this.ui = {
      rowHandle: h('div', { class: 'cm-table-handle cm-table-row-handle' }),
      colHandle: h('div', { class: 'cm-table-handle cm-table-col-handle' }),
      rowInsert: h('div', { class: 'cm-table-insert' }),
      colInsert: h('div', { class: 'cm-table-insert' }),
      line: h('div', { class: 'cm-table-insert-line' }),
      drop: h('div', { class: 'cm-table-insert-line cm-table-drop-line' }),
      addRow: h('div', { class: 'cm-table-add cm-table-add-row' }),
      addCol: h('div', { class: 'cm-table-add cm-table-add-col' }),
      colSize: h('div', { class: 'cm-table-resize cm-table-resize-col' }),
      rowSize: h('div', { class: 'cm-table-resize cm-table-resize-row' }),
    };
    // The insert markers and the add bars show a plus icon.
    for (const node of [this.ui.rowInsert, this.ui.colInsert, this.ui.addRow, this.ui.addCol]) node.innerHTML = PLUS;
    this.ui.colSize.title = t('editor.table.col_resize');
    this.ui.rowSize.title = t('editor.table.row_resize');
    this.ui.rowHandle.title = t('editor.table.row_handle');
    this.ui.colHandle.title = t('editor.table.col_handle');
    this.ui.rowInsert.title = t('editor.table.insert_row');
    this.ui.colInsert.title = t('editor.table.insert_column');
    this.ui.addRow.title = t('editor.table.add_row');
    this.ui.addCol.title = t('editor.table.add_column');
    this.scroller.appendChild(this.table);
    this.gutter.append(this.scroller, ...Object.values(this.ui));
    this.dom.appendChild(this.gutter);
    this.build();
    byDom.set(this.dom, this);
    controllers.add(this);
    // The first notice comes when the table is laid out: the first measure.
    this.sizing.resize?.observe(this.dom);

    this.gutter.addEventListener('mousedown', (e) => this.onMouseDown(e));
    this.gutter.addEventListener('mouseenter', () => this.controls.placeHover());
    this.gutter.addEventListener('mousemove', (e) => this.controls.onHover(e));
    this.gutter.addEventListener('mouseleave', () => this.controls.hideHover());
    this.scroller.addEventListener('scroll', () => this.controls.hideHover(), { passive: true });
    this.gutter.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    this.gutter.addEventListener('dblclick', (e) => this.onDoubleClick(e));
    this.dom.addEventListener('keydown', (e) => this.onSelectionKey(e));
    // Ctrl+V on selected cells: the block goes in from the top left cell of the selection.
    this.dom.addEventListener('paste', (e) => {
      if (!this.cellSel.selection) return;
      const r = M.rectOf(this.cellSel.selection.anchor, this.cellSel.selection.head);
      this.edits.onPaste(e, { row: r.top, col: r.left });
    });
    this.dom.addEventListener('focusout', (e) => {
      const next = e.relatedTarget as Node | null;
      if (this.cellSel.selection && !(next && (this.dom.contains(next) || inMenu(next)))) this.cellSel.clearSelection();
    });
  }

  /* Positions and the widget API */

  /** The position of the table start in the main document. */
  tableFrom(): number {
    try {
      return this.view.posAtDOM(this.dom);
    } catch {
      return -1;
    }
  }

  get sourceLength(): number {
    return this.source.length;
  }

  /**
   * True when the syntax tree reaches into the table after this update and did not before it. The tree of an update
   * can end early, and the parser's background work brings the rest later.
   */
  private treeReached(u: ViewUpdate): boolean {
    const before = u.changes.mapPos(syntaxTree(u.startState).length);
    const after = syntaxTree(u.state).length;
    if (after <= before) return false;
    const from = this.tableFrom();
    return from >= 0 && before < from + this.source.length && after > from;
  }

  /**
   * True when a change of the main document reaches into the table, its edges included. A change of a cell's text
   * draws that cell again without underlines (setSource), which brings the next spell drawing on its own. This test
   * is for a change that draws no cell, typing in the open cell above all. The edges count as a safe side: a change
   * right next to the table alters none of its words.
   */
  private touchedBy(changes: ChangeSet): boolean {
    const from = this.tableFrom();
    if (from < 0) return true;
    const to = from + this.source.length;
    let hit = false;
    changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
      if (fromB <= to && toB >= from) hit = true;
    });
    return hit;
  }

  contains(pos: number): boolean {
    if (!this.dom.isConnected) return false;
    const from = this.tableFrom();
    return from >= 0 && pos >= from && pos <= from + this.source.length;
  }

  /** Render HTML in the cells (renderHtmlFacet of the main view, 5.1). */
  private html = true;

  /** The Render HTML switch changed: draw the cells that are not in edit mode again. */
  setHtml(html: boolean) {
    if (html === this.html) return;
    this.html = html;
    const words = this.render.spellWords();
    for (let r = 0; r < this.cells.length; r++) {
      for (let c = 0; c < this.model.columns; c++) {
        if (this.active && this.active.row === r && this.active.col === c) continue;
        this.render.renderStatic(r, c, words(r, c));
      }
    }
    // The cells look different now: measure again.
    this.sizing.remeasure();
  }

  /** The cell element that holds a main document position, or null. */
  cellElementAt(pos: number): HTMLElement | null {
    const base = this.tableFrom();
    if (base < 0) return null;
    const hit = M.cellAt(this.model, pos - base);
    return this.cells[hit.row]?.[hit.col] ?? null;
  }

  /**
   * The top and bottom of the caret of the open cell editor of this table, or null. The open cell is where the user
   * works, so its caret decides also for a scroll request with another position (a format command on the main
   * selection).
   */
  caretRectAt(_pos: number): { top: number; bottom: number; height: number } | null {
    const a = this.active;
    if (!a || !a.view.dom.isConnected) return null;
    const c = a.view.coordsAtPos(a.view.state.selection.main.head);
    return c && c.bottom > c.top ? { top: c.top, bottom: c.bottom, height: c.bottom - c.top } : null;
  }

  /* The source and the update lifecycle: the grid, the sizes, setSource, afterUpdate and destroy */

  private build() {
    this.table.textContent = '';
    const head = this.table.createTHead();
    const body = this.table.createTBody();
    this.cells = this.model.rows.map((_row, r) => {
      const tr = (r === 0 ? head : body).insertRow();
      const out: HTMLElement[] = [];
      for (let c = 0; c < this.model.columns; c++) {
        const td = document.createElement(r === 0 ? 'th' : 'td');
        td.dataset.row = String(r);
        td.dataset.col = String(c);
        td.appendChild(h('div', { class: 'cm-table-cell' }));
        tr.appendChild(td);
        out.push(td);
      }
      return out;
    });
    this.render.applyAligns();
    for (let r = 0; r < this.cells.length; r++) for (let c = 0; c < this.model.columns; c++) this.render.renderStatic(r, c);
    this.sizing.applySizes();
    this.cellSel.paintSelection();
    this.controls.gridChanged();
  }

  /* Column widths and row heights (12.1). They live in the size store of the document, not in the file. */

  /** The widget moved among the tables of the file (a table above was added or removed). */
  setIndex(index: number) {
    if (index === this.index) return;
    this.index = index;
    this.sizing.updateKey();
    this.sizing.applySizes();
  }

  /** "Reset column widths and row heights" (12.1). */
  resetSizes() {
    closeMenu();
    this.sizing.setSizes(null);
    this.sizing.saveSizes();
    this.sizing.applySizes();
    // "Reset" measures the automatic widths again.
    this.sizing.measureWidths(true);
    this.controls.gridChanged();
  }

  /** Double-click on a border: fit the column, or give the row its automatic height. */
  private onDoubleClick(e: MouseEvent) {
    const t = e.target as Element;
    if (this.ui.colSize.contains(t) && this.controls.hover.sizeCol >= 0) {
      e.preventDefault();
      const c = this.controls.hover.sizeCol;
      this.sizing.freezeWidths();
      this.sizing.setWidth(c, this.sizing.naturalWidth(c));
    } else if (this.ui.rowSize.contains(t) && this.controls.hover.sizeRow >= 0) {
      e.preventDefault();
      if (!this.sizing.sizes) return;
      this.sizing.setHeight(this.controls.hover.sizeRow, null);
    } else {
      return;
    }
    this.sizing.applySizes();
    this.sizing.saveSizes();
    this.controls.placeHover();
  }

  /**
   * Undo or redo of a structural edit gave back its sizes (sizesEffect). Before, undo restored the text only, and the
   * widths were cut or filled at the end: the columns right of an inserted column got their neighbours' widths.
   */
  restoreSizes(sizes: TableSizes | null) {
    this.sizing.setSizes(sizes ? copySizes(sizes) : null);
    this.sizing.saveSizes();
    this.sizing.applySizes();
    this.sizing.measureWidths(true);
    this.controls.gridChanged();
  }


  /** The widget got new source text (a cell edit, an agent, the disk, undo). Update in place. */
  setSource(source: string, dir: string | null) {
    const next = this.dialect.parse(source) ?? emptyModel();
    const prev = this.model;
    const dirChanged = dir !== this.dir;
    this.source = source;
    this.dir = dir;
    this.model = next;
    this.sizing.updateKey();
    // An edit from outside the grid (an agent, the disk, undo) changed the columns: the widths follow their headers.
    // A structural edit of the grid remapped them already. Undo and redo of one then give back the exact sizes
    // (sizesEffect), after this.
    if (next.columns !== prev.columns && !this.edits.structuring && this.sizing.sizes?.w.some((v) => v !== null)) {
      const headers = (m: M.TableModel) => Array.from({ length: m.columns }, (_v, c) => m.rows[0]?.cells[c]?.raw ?? '');
      this.sizing.setSizes({ w: matchWidths(headers(prev), fitLength(this.sizing.sizes.w, prev.columns, null), headers(next)), h: this.sizing.sizes.h.slice() });
      this.sizing.saveSizes();
    }
    if (next.rows.length !== prev.rows.length || next.columns !== prev.columns) {
      // The shape changed. Build the grid again. The global update listener
      // opens the cell editor again at the main cursor.
      if (this.active) {
        this.resync = this.active.view.hasFocus ? 'focus' : 'keep';
        this.deactivate(true);
      }
      this.cellSel.selection = null;
      this.build();
      this.changed = [];
      // A row or column more or less: measure again.
      this.sizing.measureWidths(true);
      return;
    }
    for (let r = 0; r < next.rows.length; r++) {
      for (let c = 0; c < next.columns; c++) {
        if (this.active && this.active.row === r && this.active.col === c) continue;
        const a = prev.rows[r].cells[c]?.raw ?? '';
        const b = next.rows[r].cells[c]?.raw ?? '';
        if (a !== b || dirChanged) {
          this.render.renderStatic(r, c);
          if (a !== b) this.changed.push(this.cells[r][c]);
        }
      }
    }
    if (next.aligns.join() !== prev.aligns.join()) this.render.applyAligns();
    this.controls.gridChanged();
  }

  /** Called after each update of the main view. */
  afterUpdate(u: ViewUpdate) {
    // The underlines of the cells change with their text, which a change of the table brings, and with the checker's
    // results, which a refresh brings. A change elsewhere in the document leaves them as they are, so a table skips
    // that work, unless a cell still shows no underlines. The reading of a table line for spelling also comes from the
    // syntax tree, so the underlines follow when the tree newly reaches the table: a spell result can come while the
    // parse is behind. One change elsewhere can alter how a table line is read for spelling (a new link reference
    // definition, for example). When the checker already knows the new text, no refresh comes, and the underlines
    // follow on the next spell result or the next edit in the table.
    const refresh = u.transactions.some((tr) => tr.effects.some((e) => e.is(spellRefresh)));
    if (refresh || this.treeReached(u) || (u.docChanged && (this.render.unmarked || this.touchedBy(u.changes)))) this.render.renderSpell();
    if (this.changed.length) {
      if (getFlashSeconds() > 0 && u.transactions.some((tr) => tr.isUserEvent('input.agent') || tr.isUserEvent('input.external'))) {
        for (const td of this.changed) {
          td.classList.remove('cm-flash');
          void td.offsetWidth;
          td.classList.add('cm-flash');
          setTimeout(() => td.classList.remove('cm-flash'), flashClearMs());
        }
      }
      this.changed = [];
    }
    if (!u.docChanged || !this.active) return;
    if (u.transactions.some((tr) => tr.annotation(cellEdit) === this)) return;
    // A change from somewhere else. Copy the new text of the active cell
    // into the cell editor, with a minimal diff so that the caret stays.
    const a = this.active;
    const base = this.tableFrom();
    const info = this.model.rows[a.row]?.cells[a.col];
    if (base < 0) return;
    a.missing = !info;
    a.from = base + (info?.from ?? 0);
    a.to = base + (info?.to ?? 0);
    const current = a.view.state.doc.toString();
    const raw = info?.raw ?? '';
    if (this.dialect.escape(current, raw).trim() === raw.trim()) return;
    const change = M.minimalChange(current, this.dialect.unescape(raw));
    if (change) a.view.dispatch({ changes: change, annotations: fromMain.of(true) });
  }

  destroy() {
    this.sizing.resize?.disconnect();
    this.drag.endDrag?.();
    if (this.active?.view.hasFocus) lostFocus.add(this.view);
    this.deactivate(true);
    closeMenu();
    controllers.delete(this);
  }

  /* The open cell: the cell editor opens and closes, takes the caret, and enters and leaves the table */

  /** Open the editor in a cell and put the caret there. */
  activate(row: number, col: number, place: Place, focus = true) {
    row = Math.max(0, Math.min(row, this.model.rows.length - 1));
    col = Math.max(0, Math.min(col, this.model.columns - 1));
    if (this.active && this.active.row === row && this.active.col === col) {
      if (focus) this.active.view.focus();
      this.placeCaret(place);
      return;
    }
    this.cellSel.clearSelection();
    this.deactivate();
    const td = this.cells[row]?.[col];
    const base = this.tableFrom();
    if (!td || base < 0) return;
    const info = this.model.rows[row].cells[col];
    // The widths are measured by now. This is for a table that never got a measure (not laid out yet).
    this.sizing.measureWidths();
    const content = td.firstElementChild as HTMLElement;
    content.textContent = '';
    const view = new EditorView({
      parent: content,
      state: EditorState.create({ doc: info ? this.dialect.unescape(info.raw) : '', extensions: cellEditorExtensions({ kind: this.dialect.kind, main: this.view.state }, this.cellActions) }),
    });
    this.active = { row, col, view, from: base + (info?.from ?? 0), to: base + (info?.to ?? 0), missing: !info, td };
    td.classList.add('is-editing');
    document.addEventListener('focusin', this.onFocusIn, true);
    if (focus) view.focus();
    this.placeCaret(place);
    this.revealCell(td);
  }

  /** Scroll the table sideways so that the cell shows. */
  private revealCell(td: HTMLElement) {
    const s = this.scroller;
    if (s.scrollWidth <= s.clientWidth) return;
    // The box clips the table at its edges, so the cell needs no extra margin.
    const left = this.table.offsetLeft + td.offsetLeft;
    const right = left + td.offsetWidth;
    if (left < s.scrollLeft) s.scrollLeft = Math.max(0, left);
    else if (right > s.scrollLeft + s.clientWidth) s.scrollLeft = right - s.clientWidth;
  }

  /**
   * The table and the visible box in the coordinates of the gutter, where the
   * hover controls live. `tl` and `tt` are the table origin, which moves left
   * when the box scrolls. `vl` to `vr` is the visible part of the box.
   */
  private geometry() {
    const s = this.scroller;
    const t = this.table;
    const vl = s.offsetLeft;
    const vt = s.offsetTop;
    return {
      tl: vl + s.clientLeft + t.offsetLeft - s.scrollLeft,
      tt: vt + s.clientTop + t.offsetTop,
      tw: t.offsetWidth,
      th: t.offsetHeight,
      vl,
      vr: vl + s.offsetWidth,
      vt,
      vb: vt + s.offsetHeight,
    };
  }

  /**
   * Show a search match in its cell: open the cell editor without focus and
   * select the match there. The main selection stays on the match, so the
   * next search step goes on from it.
   */
  showMatch(from: number, to: number) {
    const base = this.tableFrom();
    if (base < 0) return;
    const a = M.cellAt(this.model, from - base);
    const b = M.cellAt(this.model, to - base);
    const raw = this.model.rows[a.row]?.cells[a.col]?.raw ?? '';
    const start = this.dialect.displayOffset(raw, a.offset);
    const end = b.row === a.row && b.col === a.col ? this.dialect.displayOffset(raw, b.offset) : this.dialect.unescape(raw).length;
    this.quiet = true;
    try {
      this.activate(a.row, a.col, { offset: start }, false);
      this.active?.view.dispatch({ selection: { anchor: start, head: end } });
    } finally {
      this.quiet = false;
    }
  }

  /** Close the cell editor and show the rendered cell. */
  private deactivate(defer = false) {
    const a = this.active;
    if (!a) return;
    this.active = null;
    document.removeEventListener('focusin', this.onFocusIn, true);
    a.td.classList.remove('is-editing');
    // A key handler of the cell view can cause this. Destroy the view after
    // the handler returns.
    if (defer) queueMicrotask(() => a.view.destroy());
    else a.view.destroy();
    if (this.cells[a.row]?.[a.col] === a.td) this.render.renderStatic(a.row, a.col, defer ? null : this.render.spellWords(a.row, a.row)(a.row, a.col));
    this.sizing.cellClosed();
  }

  private onFocusIn = (e: FocusEvent) => {
    const t = e.target as Node | null;
    if (!this.active || !t) return;
    if (this.active.view.dom.contains(t) || inMenu(t)) return;
    this.deactivate();
  };

  private placeCaret(place: Place) {
    const v = this.active?.view;
    if (!v) return;
    const len = v.state.doc.length;
    let pos: number;
    if (place === 'start') pos = 0;
    else if (place === 'end') pos = len;
    else if ('offset' in place) pos = Math.max(0, Math.min(len, place.offset));
    else pos = v.posAtCoords({ x: place.x, y: place.y }, false) ?? len;
    v.dispatch({ selection: { anchor: pos }, userEvent: 'select' });
  }

  /** Open the editor in the cell that holds a main document position. */
  activateAt(pos: number, focus: boolean) {
    const base = this.tableFrom();
    if (base < 0) return;
    const hit = M.cellAt(this.model, pos - base);
    const raw = this.model.rows[hit.row]?.cells[hit.col]?.raw ?? '';
    this.activate(hit.row, hit.col, { offset: this.dialect.displayOffset(raw, hit.offset) }, focus);
  }

  /** Enter the table from the line above (dir 1) or below (dir -1), at the column under x. */
  enterFrom(dir: 1 | -1, x: number) {
    const row = dir > 0 ? 0 : this.model.rows.length - 1;
    const heads = this.cells[0];
    let col = heads.length - 1;
    for (let c = 0; c < heads.length; c++) {
      if (x < heads[c].getBoundingClientRect().right) {
        col = c;
        break;
      }
    }
    const rect = this.cells[row][col].getBoundingClientRect();
    this.activate(row, col, { x, y: dir > 0 ? rect.top + 8 : rect.bottom - 8 });
  }

  /**
   * A click beside the table, outside the text column: close the cell editor so the cell shows rendered, keep the
   * view where it is, and leave the cell selected, as after the first Esc. A second Esc or Down then leaves below.
   * The view stays, so a click beside a long table does not scroll to its end.
   */
  closeBeside() {
    const a = this.active;
    if (a) this.cellSel.selectCells({ row: a.row, col: a.col }, { row: a.row, col: a.col });
  }

  /** Show the source of this table until the cursor leaves it. */
  editAsMarkdown(at: M.CellPos) {
    const from = this.tableFrom();
    if (from < 0) return;
    const cell = this.model.rows[at.row]?.cells[at.col];
    const anchor = from + (cell ? cell.to : (this.model.rows[at.row]?.to ?? 0));
    closeMenu();
    this.cellSel.clearSelection();
    this.deactivate();
    const main = this.view;
    main.dispatch({ effects: setRawTable.of({ from, to: from + this.source.length }), selection: { anchor }, scrollIntoView: true });
    main.focus();
  }

  /* Routing: keys on selected cells */

  /** Keys while cells are selected. The table element has the focus then. */
  private onSelectionKey(e: KeyboardEvent) {
    if (e.target !== this.dom || !this.cellSel.selection || e.isComposing) return;
    const sel = this.cellSel.selection;
    const rect = M.rectOf(sel.anchor, sel.head);
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key;
    const done = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (mod && !e.altKey) {
      const k = key.toLowerCase();
      if (k === 'c' || k === 'x') {
        done();
        void this.cellSel.copy(rect);
        if (k === 'x') this.edits.clearCells(rect);
      } else if (k === 'z' || k === 'y') {
        done();
        historyFocus.add(this.view);
        (k === 'y' || e.shiftKey ? redo : undo)(this.view);
        historyFocus.delete(this.view);
      } else if (k === 'a') {
        done();
        this.cellSel.selectCells({ row: 0, col: 0 }, { row: this.model.rows.length - 1, col: this.model.columns - 1 });
      }
      return;
    }
    switch (key) {
      case 'Backspace':
        done();
        return this.edits.backspace(rect);
      case 'Delete':
        done();
        return this.edits.clearCells(rect);
      case 'Escape':
        // A second Esc leaves the table to the line below.
        done();
        this.cellSel.clearSelection();
        return this.moves.leave(1);
      case 'Enter':
      case 'F2':
        done();
        return this.activate(sel.head.row, sel.head.col, 'end');
      case 'Tab':
        done();
        this.activate(sel.head.row, sel.head.col, 'end');
        this.moves.moveBy(e.shiftKey ? -1 : 1);
        return;
      case 'ArrowUp':
      case 'ArrowDown':
      case 'ArrowLeft':
      case 'ArrowRight': {
        done();
        const dr = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
        const dc = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0;
        const head = {
          row: Math.max(0, Math.min(this.model.rows.length - 1, sel.head.row + dr)),
          col: Math.max(0, Math.min(this.model.columns - 1, sel.head.col + dc)),
        };
        this.cellSel.selectCells(e.shiftKey ? sel.anchor : head, head);
        return;
      }
    }
    // A printable key replaces the text of the head cell and starts editing.
    if (key.length === 1 && !e.altKey) {
      done();
      const plan = this.writes.planCell(sel.head.row, sel.head.col, this.dialect.escape(key));
      if (!plan?.change) return this.activate(sel.head.row, sel.head.col, 'end');
      this.view.dispatch({
        changes: [plan.change],
        selection: { anchor: plan.to },
        annotations: [focusCell.of(true), Transaction.userEvent.of('input.type')],
      });
    }
  }

  /* Routing: the mouse */

  private cellOf(target: EventTarget | null): M.CellPos | null {
    const td = (target as Element | null)?.closest?.('td, th') as HTMLElement | null;
    if (!td || !this.table.contains(td)) return null;
    return { row: Number(td.dataset.row), col: Number(td.dataset.col) };
  }

  /** The cell at a point. Points outside the table go to the nearest cell. */
  private cellFromPoint(x: number, y: number): M.CellPos {
    const rows = this.cells;
    let row = rows.length - 1;
    for (let r = 0; r < rows.length; r++) {
      if (y < rows[r][0].getBoundingClientRect().bottom) {
        row = r;
        break;
      }
    }
    const head = rows[0];
    let col = head.length - 1;
    for (let c = 0; c < head.length; c++) {
      if (x < head[c].getBoundingClientRect().right) {
        col = c;
        break;
      }
    }
    return { row, col };
  }

  private onMouseDown(e: MouseEvent) {
    if (e.button !== 0) return;
    const t = e.target as HTMLElement;
    const ui = this.ui;
    // A press in a resize zone never opens a cell or starts a cell selection (12.1).
    if (t.closest('.cm-table-resize')) {
      e.preventDefault();
      if (ui.colSize.contains(t) && this.controls.hover.sizeCol >= 0) this.drag.pressResize('col', this.controls.hover.sizeCol, e);
      else if (ui.rowSize.contains(t) && this.controls.hover.sizeRow >= 0) this.drag.pressResize('row', this.controls.hover.sizeRow, e);
      return;
    }
    if (t.closest('.cm-table-handle, .cm-table-insert, .cm-table-add')) {
      e.preventDefault();
      if (ui.rowHandle.contains(t) && this.controls.hover.row >= 0) this.drag.pressHandle('row', this.controls.hover.row, e);
      else if (ui.colHandle.contains(t) && this.controls.hover.col >= 0) this.drag.pressHandle('col', this.controls.hover.col, e);
      else if (ui.rowInsert.contains(t) && this.controls.hover.insertRow >= 0) this.edits.insertRowAt(this.controls.hover.insertRow);
      else if (ui.colInsert.contains(t) && this.controls.hover.insertCol >= 0) this.edits.insertColumnAt(this.controls.hover.insertCol);
      else if (ui.addRow.contains(t)) this.edits.insertRowAt(this.model.rows.length);
      else if (ui.addCol.contains(t)) this.edits.insertColumnAt(this.model.columns);
      return;
    }
    const pos = this.cellOf(t);
    if (!pos) {
      // A click in the free space around the table.
      e.preventDefault();
      return;
    }
    const a = this.active;
    const inEditor = !!a && a.view.dom.contains(t);
    if (inEditor && !e.shiftKey) {
      // The cell editor handles the click. Watch for a drag to other cells.
      this.trackDrag(pos, null);
      return;
    }
    if (!inEditor && openFromElement(this.view, t)) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    if (e.shiftKey) {
      const anchor = this.cellSel.selection?.anchor ?? (a ? { row: a.row, col: a.col } : pos);
      if (a && anchor.row === pos.row && anchor.col === pos.col) {
        const head = a.view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
        if (head != null) a.view.dispatch({ selection: { anchor: a.view.state.selection.main.anchor, head } });
        return;
      }
      this.cellSel.selectCells(anchor, pos);
      this.trackDrag(anchor, null);
      return;
    }
    this.activate(pos.row, pos.col, { x: e.clientX, y: e.clientY });
    this.trackDrag(pos, this.active?.view.state.selection.main.head ?? null);
  }

  /** Follow a drag. Into another cell: select a rectangle. In the same cell: select text. */
  private trackDrag(start: M.CellPos, textAnchor: number | null) {
    const move = (ev: MouseEvent) => {
      if (!(ev.buttons & 1)) return up();
      const cell = this.cellFromPoint(ev.clientX, ev.clientY);
      const same = cell.row === start.row && cell.col === start.col;
      if (!same || this.cellSel.selection) {
        ev.preventDefault();
        const h = this.cellSel.selection?.head;
        if (!h || h.row !== cell.row || h.col !== cell.col) this.cellSel.selectCells(start, cell);
      } else if (textAnchor !== null && this.active) {
        const head = this.active.view.posAtCoords({ x: ev.clientX, y: ev.clientY }, false);
        if (head != null) this.active.view.dispatch({ selection: { anchor: textAnchor, head } });
      }
    };
    const up = () => end();
    this.dom.classList.add('is-dragging');
    const end = this.drag.beginDrag({ mousemove: move, mouseup: up }, false, () => this.dom.classList.remove('is-dragging'));
  }

  /* Routing: the context menu (12.1). Right-click in a cell. Elsewhere the native menu stays. */

  private onContextMenu(e: MouseEvent) {
    // The cell editor already opened the spell menu. (Not defaultPrevented: a release build of the
    // Tauri shell prevents every contextmenu event first.)
    if (contextMenuClaimed(e)) return;
    const at = this.cellOf(e.target);
    if (!at) return;
    claimContextMenu(e);
    e.stopPropagation();
    const spelled = (e.target as Element).closest('.cm-spell');
    if (spelled && !this.active?.view.dom.contains(spelled)) {
      this.activate(at.row, at.col, { x: e.clientX, y: e.clientY });
      const cell = this.active as Active | null;
      const pos = cell?.view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (cell && pos != null) void openSpellMenu(cell.view, pos, e.clientX, e.clientY, true);
      return;
    }
    // A right-click on selected text in the open cell: the text menu (Cut, Copy, Paste, format) wins over the
    // table menu.
    const cell = this.active;
    if (cell && cell.view.dom.contains(e.target as Node)) {
      const sel = cell.view.state.selection.main;
      const pos = cell.view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (!sel.empty && pos != null && pos >= sel.from && pos <= sel.to) {
        // The window UI of the table's own view: a cell view has it only in a markdown table.
        this.view.state.facet(editorUi)?.openMenu(cell.view, e.clientX, e.clientY);
        return;
      }
    }
    const rect = this.edits.targetRect(at);
    if (!this.cellSel.selection && !(this.active && this.active.row === at.row && this.active.col === at.col)) {
      this.activate(at.row, at.col, { x: e.clientX, y: e.clientY });
    }
    const items = tableMenuItems(
      { rect, at, columns: this.model.columns, aligns: this.model.aligns, kind: this.dialect.kind, hasSizes: this.sizing.hasSizes },
      {
        insertRowAt: (index, col) => this.edits.insertRowAt(index, col),
        insertColumnAt: (index, row) => this.edits.insertColumnAt(index, row),
        deleteRows: (r) => this.edits.deleteRows(r),
        deleteColumns: (r) => this.edits.deleteColumns(r),
        resetSizes: () => this.resetSizes(),
        align: (r, align, pos) => this.edits.align(r, align, pos),
        editAsMarkdown: (pos) => this.editAsMarkdown(pos),
      },
    );
    showMenu(items, e.clientX, e.clientY, {
      label: t('ui.menu.table'),
      scroller: this.view.scrollDOM,
      onClose: (refocus) => {
        if (!refocus) return;
        if (this.active) this.active.view.focus();
        else if (this.cellSel.selection) this.dom.focus({ preventScroll: true });
      },
    });
  }

}
