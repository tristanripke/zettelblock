// @vitest-environment happy-dom
// The drags of a table (md/table-drag.ts) with a host of their own: a resize from a border zone with its dead zone,
// its smallest sizes, the stored size on release and the old size back on Esc, and a row or column handle with its
// dead zone, the click that selects the line, the drop that moves it with its sizes, and Esc that puts it back.
import { afterEach, describe, expect, it } from 'vitest';
import { afterTableDrag, TableDrag, tableDragRunning } from '../src/md/table-drag';
import * as M from '../src/md/table-model';
import { MIN_COLUMN, MIN_ROW, type TableSizes } from '../src/md/table-sizes';

const SOURCE = ['| A | B | C |', '| --- | --- | --- |', '| a1 | b1 | c1 |', '| a2 | b2 | c2 |'].join('\n');

afterEach(() => {
  document.body.replaceChildren();
  document.body.className = '';
});

/** The drags of a 3 by 3 table, and what they did. */
function make() {
  const model = M.gfmDialect.parse(SOURCE)!;
  const dom = document.body.appendChild(document.createElement('div'));
  const table = dom.appendChild(document.createElement('table'));
  const cells = model.rows.map(() => {
    const tr = table.appendChild(document.createElement('tr'));
    return Array.from({ length: model.columns }, () => tr.appendChild(document.createElement('td')));
  });
  const calls: string[] = [];
  const sizing = {
    sizes: { w: [100, 200, 300], h: [null, 30, 40] } as TableSizes | null,
    saved: 0,
    setSizes(sizes: TableSizes | null) {
      this.sizes = sizes;
    },
    setWidth(col: number, px: number) {
      this.sizes!.w[col] = px;
    },
    setHeight(row: number, px: number | null) {
      this.sizes!.h[row] = px;
    },
    ensureSizes() {
      this.sizes ??= { w: [null, null, null], h: [null, null, null] };
    },
    freezeWidths() {},
    applySizes() {},
    saveSizes() {
      this.saved++;
    },
    remapSizes(remap: (s: TableSizes) => TableSizes) {
      this.sizes = remap(this.sizes!);
    },
  };
  const drag = new TableDrag({
    dom: () => dom,
    table: () => table,
    cells: () => cells,
    model: () => model,
    ui: () => ({ drop: dom.appendChild(document.createElement('div')) }),
    geometry: () => ({ tl: 0, tt: 0, tw: 0, th: 0, vl: 0, vr: 0 }),
    sizing: () => sizing,
    controls: () => ({ placeHover() {}, hideHover: () => void calls.push('hideHover') }),
    cellSel: () => ({
      selection: null,
      selectCells: (a, h) => void calls.push(`selectCells ${a.row},${a.col} ${h.row},${h.col}`),
      selectLine: (kind, index, extend) => void calls.push(`selectLine ${kind} ${index} ${extend}`),
    }),
    edits: () => ({ structural: (grid, target) => void calls.push(`structural ${grid.cells.map((r) => r[0]).join(',')} at ${target?.row},${target?.col}`) }),
    deactivate: () => void calls.push('deactivate'),
  });
  return { drag, sizing, calls, dom };
}

const mouse = (type: string, x: number, y: number, init: MouseEventInit = {}) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, buttons: 1, ...init });
const move = (x: number, y: number) => document.body.dispatchEvent(mouse('mousemove', x, y));
const up = (x: number, y: number) => document.body.dispatchEvent(mouse('mouseup', x, y));
const esc = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

describe('the drags of a table', () => {
  it('resize a column after a 2 px dead zone, never below the smallest width, and store it on release', () => {
    const t = make();
    t.drag.pressResize('col', 1, mouse('mousedown', 100, 0));
    move(101, 0);
    expect(t.sizing.sizes!.w, 'a 1 px nudge changes nothing').toEqual([100, 200, 300]);
    move(150, 0);
    expect(t.sizing.sizes!.w[1]).toBe(250);
    move(-500, 0);
    expect(t.sizing.sizes!.w[1]).toBe(MIN_COLUMN);
    expect(t.sizing.saved, 'nothing stored while the drag runs').toBe(0);
    up(-500, 0);
    expect(t.sizing.saved).toBe(1);
    expect(document.body.classList.contains('zb-table-resizing')).toBe(false);
  });

  it('resize a row never below the smallest height', () => {
    const t = make();
    t.drag.pressResize('row', 1, mouse('mousedown', 0, 100));
    move(0, 105);
    expect(t.sizing.sizes!.h[1]).toBe(MIN_ROW);
    move(0, 160);
    expect(t.sizing.sizes!.h[1]).toBe(60);
    up(0, 160);
    expect(t.sizing.saved).toBe(1);
  });

  it('give back the old sizes on Esc, and store nothing for a press without a drag', () => {
    const t = make();
    t.drag.pressResize('col', 0, mouse('mousedown', 100, 0));
    move(180, 0);
    esc();
    expect(t.sizing.sizes!.w).toEqual([100, 200, 300]);
    t.drag.pressResize('col', 0, mouse('mousedown', 100, 0));
    move(101, 0);
    up(101, 0);
    expect(t.sizing.sizes!.w).toEqual([100, 200, 300]);
    expect(t.sizing.saved).toBe(0);
  });

  it('select the row or column on a handle click, with Shift to extend, and start no move within 4 px', () => {
    const t = make();
    t.drag.pressHandle('row', 1, mouse('mousedown', 10, 10));
    move(12, 11);
    up(12, 11);
    t.drag.pressHandle('col', 2, mouse('mousedown', 10, 10, { shiftKey: true }));
    up(10, 10);
    expect(t.calls).toEqual(['selectLine row 1 false', 'selectLine col 2 true']);
  });

  it('move a row on a drop past the others, with its height, and select it', () => {
    const t = make();
    t.drag.pressHandle('row', 1, mouse('mousedown', 10, 10));
    move(10, 40);
    up(10, 40);
    expect(t.calls).toEqual(['deactivate', 'hideHover', 'structural A,a2,a1 at 2,0', 'selectCells 2,0 2,2']);
    expect(t.sizing.sizes!.h).toEqual([null, 40, 30]);
    expect(t.dom.querySelector('.cm-table-ghost'), 'the lifted copy is gone').toBeNull();
    expect(t.dom.querySelectorAll('.is-moving').length, 'no cell stays dimmed').toBe(0);
  });

  it('move a column on a drop past the others, with its width, and select it', () => {
    const t = make();
    t.drag.pressHandle('col', 0, mouse('mousedown', 10, 10));
    move(40, 10);
    up(40, 10);
    expect(t.calls).toEqual(['deactivate', 'hideHover', 'structural B,b1,b2 at 0,2', 'selectCells 0,2 2,2']);
    expect(t.sizing.sizes!.w).toEqual([200, 300, 100]);
  });

  it('end a running drag as cancelled when a new one starts', () => {
    const t = make();
    t.drag.pressResize('col', 0, mouse('mousedown', 100, 0));
    move(180, 0);
    expect(t.sizing.sizes!.w[0]).toBe(180);
    t.drag.pressHandle('row', 1, mouse('mousedown', 10, 10));
    expect(t.sizing.sizes!.w[0], 'the resize gave back its size').toBe(100);
    move(10, 11);
    up(10, 11);
    expect(t.sizing.sizes!.w[0], 'the old drag no longer follows the pointer').toBe(100);
    expect(t.calls).toEqual(['selectLine row 1 false']);
  });

  it('tell while a drag runs in any table, and call what waits once the last one ends', () => {
    const a = make();
    const b = make();
    const calls: string[] = [];
    afterTableDrag(() => calls.push('at once'));
    expect([tableDragRunning(), calls]).toEqual([false, ['at once']]);
    a.drag.pressResize('col', 0, mouse('mousedown', 100, 0));
    b.drag.pressHandle('row', 1, mouse('mousedown', 10, 10));
    afterTableDrag(() => calls.push('after'));
    expect(tableDragRunning()).toBe(true);
    // A new drag in the same table ends the one before, so it counts once.
    a.drag.pressResize('col', 1, mouse('mousedown', 100, 0));
    esc();
    expect([tableDragRunning(), calls], 'Esc ends the drag of each table').toEqual([false, ['at once', 'after']]);
    up(100, 0);
    expect(calls, 'the call runs once').toEqual(['at once', 'after']);
  });

  it('keep what waits waiting when a new drag in the same table ends the one before', () => {
    const t = make();
    const calls: string[] = [];
    t.drag.pressResize('col', 0, mouse('mousedown', 100, 0));
    afterTableDrag(() => calls.push('after'));
    t.drag.pressHandle('row', 1, mouse('mousedown', 10, 10));
    expect([tableDragRunning(), calls], 'the new drag runs, and nothing ran in between').toEqual([true, []]);
    up(10, 10);
    expect([tableDragRunning(), calls]).toEqual([false, ['after']]);
  });

  it('end the count when the table goes in the middle of a drag, also when the drag\'s own end fails', () => {
    const t = make();
    t.drag.pressResize('col', 0, mouse('mousedown', 100, 0));
    // What the controller's destroy calls, when an outside write replaces the table during the drag.
    t.drag.endDrag?.();
    expect(tableDragRunning()).toBe(false);
    const end = t.drag.beginDrag({}, false, () => {
      throw new Error('a failing end');
    });
    expect(tableDragRunning()).toBe(true);
    expect(() => end()).toThrow('a failing end');
    expect(tableDragRunning()).toBe(false);
    // The same failing end, when a new drag ends the drag before it: the new drag does not start and does not count.
    t.drag.beginDrag({}, false, () => {
      throw new Error('a failing end');
    });
    expect(() => t.drag.beginDrag({}, false)).toThrow('a failing end');
    expect(tableDragRunning()).toBe(false);
  });

  it('run every waiting call at the end of the drags, also after one that fails', () => {
    const t = make();
    const calls: string[] = [];
    const end = t.drag.beginDrag({}, false);
    afterTableDrag(() => {
      throw new Error('a failing call');
    });
    afterTableDrag(() => calls.push('after'));
    expect(() => end()).toThrow('a failing call');
    expect([tableDragRunning(), calls]).toEqual([false, ['after']]);
  });

  it('put a lifted row back on Esc', () => {
    const t = make();
    t.drag.pressHandle('row', 1, mouse('mousedown', 10, 10));
    move(10, 40);
    esc();
    up(10, 40);
    expect(t.calls).toEqual(['deactivate', 'hideHover']);
    expect(t.sizing.sizes!.h).toEqual([null, 30, 40]);
    expect(t.dom.querySelector('.cm-table-ghost')).toBeNull();
    expect(t.dom.querySelectorAll('.is-moving').length, 'no cell stays dimmed').toBe(0);
  });
});
