// The table editor (ARCHITECTURE.md section 12). A table is a block widget
// that always shows a grid. A click in a cell opens a small CodeMirror view
// in that cell. Each edit in the cell goes to the main document as a change
// of that cell's text range only, so the main undo history and the agent
// diffs stay small. Structural edits (rows, columns, alignment) rewrite the
// whole table in the normalized form.
//
// The main selection follows the caret in the cell. Thus undo and redo bring
// the caret back to the cell, the view state includes it, and agents see it.
//
// This module holds the widget, the update listener and the scroll rules of the tables. The controller of each drawn
// table is in table-controller.ts.
import { EditorState, Prec, type Extension, type Transaction } from '@codemirror/state';
import { BlockType, EditorView, keymap, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view';
import '../table.css';
import { docContext } from './context';
import * as M from './table-model';
import { syntaxTree } from '@codemirror/language';
import { sizesEffect, sizesHistory, tableKey } from './table-sizes';
import { rawTableField } from './table-state';
import { cellEdit, focusCell } from './table-annotations';
import { byDom, controllers, historyFocus, lostFocus, TableController } from './table-controller';

/**
 * True for a main transaction that a table made: a cell edit, a typed key on a cell selection, a structural edit, or
 * the clearing of selected cells.
 */
export function isTableEdit(tr: Transaction): boolean {
  return tr.annotation(cellEdit) !== undefined || tr.annotation(focusCell) !== undefined || tr.isUserEvent('input.table') || tr.isUserEvent('delete.cells');
}

/* The widget */

export class TableWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly dir: string | null,
    readonly dialect: M.TableDialect = M.gfmDialect,
    /** The position of the table among the tables of the file (the key of its sizes, 15). */
    readonly index = 0,
    /** Render HTML in the cells (5.1). A change draws the cells again. */
    readonly html = true,
    /** The last drawn heights of the tables of this document (DocContext.tableHeights). Not part of eq. */
    readonly heights?: Map<string, number>,
  ) {
    super();
  }
  eq(other: TableWidget) {
    return other.source === this.source && other.dir === this.dir && other.dialect === this.dialect && other.index === this.index && other.html === this.html;
  }
  toDOM(view: EditorView) {
    return new TableController(view, this.source, this.dir, this.dialect, this.index).dom;
  }
  updateDOM(dom: HTMLElement, view: EditorView) {
    const c = byDom.get(dom);
    if (!c || c.view !== view || c.dialect !== this.dialect) return false;
    c.setIndex(this.index);
    c.setSource(this.source, this.dir);
    c.setHtml(this.html);
    return true;
  }
  destroy(dom: HTMLElement) {
    byDom.get(dom)?.destroy();
  }
  /**
   * The height CodeMirror counts for the table until it measures it again: the last drawn height of this table. A
   * change to the table text makes a new widget, and CodeMirror used this estimate between the edit and its next
   * measure. The old estimate (38 px a source line) was far too low for a table with tall cells (2,846 px for one of
   * 38,212). With the view below that height, CodeMirror took the line after the table as the place to hold still,
   * and after measuring the real height it scrolled to the end of the document. The line estimate stays for a table that was never drawn.
   */
  get estimatedHeight() {
    const drawn = this.heights?.get(tableKey(this.index, this.source.split('\n', 1)[0]));
    return drawn ?? this.source.split('\n').length * 38 + 34;
  }
  ignoreEvent() {
    return true;
  }
}

/**
 * The sizes that a structural edit, or its undo or redo, carries (sizesEffect). A drawn table takes them at once. A
 * table out of view has no controller: its entry in the size store changes, and it shows them when it is drawn.
 */
function applySizesEffects(u: ViewUpdate, list: TableController[]) {
  u.transactions.forEach((tr, i) => {
    for (const e of tr.effects) {
      if (!e.is(sizesEffect)) continue;
      // The effect is in the document of its transaction: map it through the later ones of this update.
      let from = e.value.from;
      for (const later of u.transactions.slice(i + 1)) from = later.changes.mapPos(from, 1);
      const c = list.find((x) => x.tableFrom() === from);
      if (c) {
        c.restoreSizes(e.value.sizes);
        continue;
      }
      const state = u.state;
      if (from < 0 || from > state.doc.length) continue;
      const line = state.doc.lineAt(from);
      const starts: number[] = [];
      syntaxTree(state).iterate({
        enter(node) {
          if (node.name !== 'Table') return;
          starts.push(state.doc.lineAt(node.from).from);
          return false;
        },
      });
      const index = starts.indexOf(line.from);
      if (index < 0) continue;
      const ctx = state.facet(docContext);
      ctx.sizes.set(tableKey(index, line.text), e.value.sizes);
      ctx.sizesChanged();
    }
  });
}

/**
 * After each main update: copy foreign changes into the open cell editor,
 * and move the focus into a cell when the main cursor goes into a table
 * (arrow keys, undo, a structural edit, a restored view state).
 */
const tableListener = EditorView.updateListener.of((u) => {
  const list = [...controllers].filter((c) => c.view === u.view);
  for (const c of list) c.afterUpdate(u);
  applySizesEffects(u, list);
  const sel = u.state.selection.main;
  const own = u.transactions.some((tr) => tr.annotation(cellEdit));
  const wantFocus = u.transactions.some((tr) => tr.annotation(focusCell));
  const history = historyFocus.has(u.view) && u.transactions.some((tr) => tr.isUserEvent('undo') || tr.isUserEvent('redo'));
  if (history) historyFocus.delete(u.view);
  const resync = list.find((c) => c.resync)?.resync ?? (lostFocus.has(u.view) ? 'focus' : null);
  lostFocus.delete(u.view);
  for (const c of list) c.resync = null;
  const search = u.transactions.some((tr) => tr.isUserEvent('select.search'));
  if (search && !sel.empty) {
    list.find((c) => c.contains(sel.from))?.showMatch(sel.from, sel.to);
    return;
  }
  if (wantFocus || history || resync) {
    const focus = wantFocus || history || resync === 'focus';
    const target = list.find((c) => c.contains(sel.head));
    if (target) target.activateAt(sel.head, focus);
    else if (focus) u.view.focus();
    return;
  }
  if (!own && sel.empty && u.view.hasFocus && (u.selectionSet || u.focusChanged)) {
    const target = list.find((c) => c.contains(sel.head));
    if (target) target.activateAt(sel.head, true);
  }
});

/**
 * ArrowUp and ArrowDown in the main view. CodeMirror moves the cursor over a
 * block widget, so these keys go into the table when the move crosses it.
 */
function enterVertical(view: EditorView, dir: 1 | -1): boolean {
  const sel = view.state.selection.main;
  if (!sel.empty) return false;
  const next = view.moveVertically(sel, dir > 0);
  for (const c of controllers) {
    if (c.view !== view || !c.dom.isConnected) continue;
    const from = c.tableFrom();
    if (from < 0) continue;
    const to = from + c.sourceLength;
    const crosses = dir > 0 ? sel.head < from && next.head >= from : sel.head > to && next.head <= to;
    if (!crosses) continue;
    const x = view.coordsAtPos(sel.head)?.left ?? 0;
    c.enterFrom(dir, x);
    return true;
  }
  return false;
}

/**
 * A scroll to a position inside a table with no drawn grid that handles it (the table is out of view, or being
 * drawn again). CodeMirror would scroll to the far edge of the whole table block, which put the view at the bottom
 * of the table. Now a table that shows keeps the view still,
 * and one out of view comes in by its top, never its end. False for a position outside a table.
 */
function tableBlockScroll(view: EditorView, pos: number, options: { yMargin?: unknown }): boolean {
  const block = view.lineBlockAt(pos);
  if (block.type === BlockType.Text) return false;
  let table = false;
  for (let n: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(view.state).resolveInner(pos, 1); n && !table; n = n.parent) table = n.name === 'Table';
  if (!table) return false;
  const box = view.scrollDOM.getBoundingClientRect();
  const top = view.documentTop + block.top;
  if (top + block.height > box.top && top < box.bottom) return true;
  const margin = typeof options.yMargin === 'number' ? options.yMargin : 5;
  view.scrollDOM.scrollTop += top - box.top - margin;
  return true;
}

/**
 * Scroll a position inside a drawn table into view by its cell. CodeMirror sees the table as one block and scrolled
 * to the block's far edge: after Ctrl+Z or Ctrl+Y on a cell near the top of a table taller than the window, the view
 * jumped to the bottom of the table. Now it moves only as far as the cell needs. With the cell editor open, only as far as
 * its caret needs: a tall cell whose bottom was out of view made the view jump to that bottom.
 */
const tableScroll = EditorView.scrollHandler.of((view, range, options) => {
  const target = [...controllers].find((c) => c.view === view && c.contains(range.head));
  const cell = target?.cellElementAt(range.head);
  if (!target || !cell) return tableBlockScroll(view, range.head, options);
  const box = view.scrollDOM.getBoundingClientRect();
  const r = target.caretRectAt(range.head) ?? cell.getBoundingClientRect();
  const margin = typeof options.yMargin === 'number' ? options.yMargin : 5;
  const top = box.top + margin;
  const bottom = box.bottom - margin;
  // An explicit place (find, the outline, a restored view) keeps its meaning. Else the view scrolls only as far as needed. A cell
  // taller than the window that shows in part is in view: nothing moves (the scroll rule, ARCHITECTURE 5).
  if (options.y === 'start') view.scrollDOM.scrollTop -= top - r.top;
  else if (r.height > bottom - top) {
    if (r.bottom <= top || r.top >= bottom) view.scrollDOM.scrollTop -= top - r.top;
  }
  else if (options.y === 'end') view.scrollDOM.scrollTop += r.bottom - bottom;
  else if (options.y === 'center') view.scrollDOM.scrollTop += (r.top + r.bottom) / 2 - (box.top + box.bottom) / 2;
  else if (r.top < top) view.scrollDOM.scrollTop -= top - r.top;
  else if (r.bottom > bottom) view.scrollDOM.scrollTop += r.bottom - bottom;
  return true;
});

/** True when a table of the syntax tree ends at `pos` (the end of its last row line). */
function tableEndsAt(state: EditorState, pos: number): boolean {
  for (let n: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (n.name === 'Table') return state.doc.lineAt(n.to).to === pos;
  }
  return false;
}

/**
 * Text typed or pasted on an empty line right under a table would join the table as a row (GFM). The line first
 * gets a blank line above it, in the same step. A line that starts with `|` is a row added by hand
 * (Edit as markdown) and stays.
 */
const belowTableGuard = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.annotation(cellEdit)) return tr;
  if (!['input.type', 'input.paste', 'input.drop', 'input.complete'].some((e) => tr.isUserEvent(e))) return tr;
  const start = tr.startState;
  let at: number | null = null;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if (at !== null || inserted.length === 0) return;
    const line = start.doc.lineAt(fromA);
    if (line.number === 1 || line.text.trim() !== '' || toA > line.to) return;
    const text = inserted.toString();
    if (text.trim() === '' || text.trimStart().startsWith('|')) return;
    const above = start.doc.line(line.number - 1);
    if (above.text.trim() !== '' && tableEndsAt(start, above.to)) at = line.from;
  });
  if (at === null) return tr;
  return [tr, { changes: { from: tr.changes.mapPos(at, -1), insert: '\n' }, sequential: true }];
});

/**
 * A click in the empty space below a table that ends the file puts the cursor on a new line there, with a blank line
 * between. Before, the click landed at the end of the file, inside the table, and opened its last cell.
 */
const clickBelowTable = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || view.state.readOnly) return false;
    const doc = view.state.doc;
    const c = [...controllers].find((x) => x.view === view && x.dom.isConnected && x.tableFrom() >= 0 && x.tableFrom() + x.sourceLength === doc.length);
    if (!c || c.dialect.kind !== 'gfm' || e.clientY <= c.dom.getBoundingClientRect().bottom) return false;
    e.preventDefault();
    view.dispatch({ changes: { from: doc.length, insert: '\n\n' }, selection: { anchor: doc.length + 2 }, scrollIntoView: true, userEvent: 'input' });
    view.focus();
    return true;
  },
});

/**
 * A click in the page margin beside a table (left or right of the text column, at the height of the table) closes
 * the cell editor and keeps the view still (closeBeside). Before, the editor mapped such a click to the nearest
 * place in the table block: with several cells on screen it stayed in the table, and a double-click selected the
 * whole document. A double-click there does the same as a click.
 */
const besideTable = ViewPlugin.define((view) => {
  const tableAt = (e: MouseEvent): TableController | null => {
    if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return null;
    // Only the empty margin itself: not the text, the line numbers, or anything else in the scroller.
    if (e.target !== view.scrollDOM) return null;
    const content = view.contentDOM.getBoundingClientRect();
    if (e.clientX >= content.left && e.clientX <= content.right) return null;
    for (const c of controllers) {
      if (c.view !== view || !c.dom.isConnected) continue;
      const r = c.dom.getBoundingClientRect();
      if (e.clientY >= r.top && e.clientY <= r.bottom) return c;
    }
    return null;
  };
  const down = (e: MouseEvent) => {
    const c = tableAt(e);
    if (!c) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    c.closeBeside();
  };
  const dbl = (e: MouseEvent) => {
    if (!tableAt(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  view.scrollDOM.addEventListener('mousedown', down, true);
  view.scrollDOM.addEventListener('dblclick', dbl, true);
  return {
    destroy() {
      view.scrollDOM.removeEventListener('mousedown', down, true);
      view.scrollDOM.removeEventListener('dblclick', dbl, true);
    },
  };
});

/** The extensions for the main view. */
export const tableEditing: Extension = [
  besideTable,
  rawTableField,
  tableListener,
  tableScroll,
  sizesHistory,
  belowTableGuard,
  clickBelowTable,
  Prec.high(
    keymap.of([
      { key: 'ArrowDown', run: (v) => enterVertical(v, 1) },
      { key: 'ArrowUp', run: (v) => enterVertical(v, -1) },
    ]),
  ),
];
