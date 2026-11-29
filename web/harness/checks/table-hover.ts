// The tableHoverCheck group of the test page: npm run harness -- --only tableHoverCheck.
import { EditorView } from '@codemirror/view';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';

/** The hover controls of a drawn table, and the parts they are placed against. */
interface Controls {
  widget: HTMLElement;
  gutter: HTMLElement;
  box: HTMLElement;
  table: HTMLTableElement;
  rowHandle: HTMLElement;
  colHandle: HTMLElement;
  rowInsert: HTMLElement;
  colInsert: HTMLElement;
  line: HTMLElement;
  colSize: HTMLElement;
  rowSize: HTMLElement;
  addRow: HTMLElement;
  addCol: HTMLElement;
}

const controlsOf = (widget: HTMLElement): Controls => {
  const q = (s: string) => widget.querySelector<HTMLElement>(s)!;
  // The row marker comes first in the gutter, the column marker second.
  const inserts = widget.querySelectorAll<HTMLElement>('.cm-table-insert');
  return {
    widget,
    gutter: q('.cm-table-gutter'),
    box: q('.cm-table-scroll'),
    table: widget.querySelector('table')!,
    rowHandle: q('.cm-table-row-handle'),
    colHandle: q('.cm-table-col-handle'),
    rowInsert: inserts[0],
    colInsert: inserts[1],
    line: q('.cm-table-insert-line:not(.cm-table-drop-line)'),
    colSize: q('.cm-table-resize-col'),
    rowSize: q('.cm-table-resize-row'),
    addRow: q('.cm-table-add-row'),
    addCol: q('.cm-table-add-col'),
  };
};

/**
 * The hover controls of a table: the row and column handles over a cell, the "+" marker and its guide line at a border
 * between rows or columns, the resize zone near a column's right border or a row's bottom border, and the add bars
 * along the box. None shows once the pointer leaves or the table scrolls sideways, and a resize keeps its zone. Each
 * control is read where the page draws it (its box and its computed display), against the border or the middle of its
 * row or column, in a markdown table, a CSV grid and a table wider than its box, scrolled sideways. In light and dark
 * mode each control stands out from the page background. The controls placed again after an edit under a still
 * pointer are not checked, because that needs the gutter's :hover, which a dispatched event does not set.
 */
export async function tableHoverCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const near = (a: number, b: number) => Math.abs(a - b) <= 2;
  const shown = (e: HTMLElement) => getComputedStyle(e).display !== 'none';
  const box = (e: Element) => e.getBoundingClientRect();
  const midX = (r: DOMRect) => r.left + r.width / 2;
  const midY = (r: DOMRect) => r.top + r.height / 2;
  // The hover runs in the gutter's mousemove handler, so the controls are in place when dispatchEvent returns.
  const move = (c: Controls, x: number, y: number) => c.gutter.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
  const hoverParts = (c: Controls) => ({ 'row handle': c.rowHandle, 'column handle': c.colHandle, 'row "+"': c.rowInsert, 'column "+"': c.colInsert, line: c.line, 'column zone': c.colSize, 'row zone': c.rowSize });
  const shownNames = (c: Controls) => Object.entries(hoverParts(c)).filter(([, e]) => shown(e)).map(([n]) => n);
  const hiddenAll = (c: Controls) => shownNames(c).length === 0;
  const listed = (bad: string[]) => (bad.length ? `: ${bad.slice(0, 4).join('; ')}${bad.length > 4 ? ` and ${bad.length - 4} more` : ''}` : '');

  /** Run the hover cases on one drawn table. */
  const visit = async (name: string, c: Controls) => {
    c.widget.scrollIntoView({ block: 'center' });
    await settle();
    const rows = [...c.table.rows];
    const heads = [...rows[0].cells];
    const view = () => {
      const b = box(c.box);
      const t = box(c.table);
      return { left: Math.max(t.left, b.left), right: Math.min(t.right, b.right), top: t.top, bottom: t.bottom, box: b };
    };

    // (1) Over a cell: the row handle beside its row, left of the box, and the column handle above its column, inside
    // the visible part. A column fully in view has the handle at its middle.
    const cellBad: string[] = [];
    let cellCount = 0;
    const v0 = view();
    const inView = heads.map((h, i) => ({ i, r: box(h) })).filter(({ r }) => r.right > v0.left + 4 && r.left < v0.right - 4);
    const cols = [...new Set([inView[0]?.i, inView[Math.floor(inView.length / 2)]?.i, inView[inView.length - 1]?.i])].filter((i): i is number => i !== undefined);
    for (const r of [1, Math.floor(rows.length / 2), rows.length - 1, 0]) {
      for (const k of cols) {
        const v = view();
        const cell = box(rows[r].cells[k]);
        const x = Math.max(v.left + 2, Math.min(midX(cell), v.right - 2));
        move(c, x, midY(cell));
        cellCount++;
        const rh = box(c.rowHandle);
        const ch = box(c.colHandle);
        const tr = box(rows[r]);
        const th = box(heads[k]);
        const full = th.left >= v.left - 1 && th.right <= v.right + 1;
        const where = `row ${r} col ${k}`;
        if (!shown(c.rowHandle)) cellBad.push(`${where}: no row handle`);
        else if (!near(midY(rh), midY(tr)) || rh.right > v.box.left + 1) cellBad.push(`${where}: row handle at y ${midY(rh).toFixed(0)}, right ${rh.right.toFixed(0)} (row middle ${midY(tr).toFixed(0)}, box left ${v.box.left.toFixed(0)})`);
        if (!shown(c.colHandle)) cellBad.push(`${where}: no column handle`);
        else if ((full && !near(midX(ch), midX(th))) || ch.left < v.left - 1 || ch.right > v.right + 1 || ch.bottom > v.top + 1)
          cellBad.push(`${where}: column handle at x ${midX(ch).toFixed(0)}, bottom ${ch.bottom.toFixed(0)} (column middle ${midX(th).toFixed(0)}, view ${v.left.toFixed(0)} to ${v.right.toFixed(0)}, table top ${v.top.toFixed(0)})`);
        if (shown(c.rowInsert) || shown(c.colInsert) || shown(c.line)) cellBad.push(`${where}: a "+" marker or the line shows`);
      }
    }
    check(cellBad.length === 0, `${name}: over a cell the row and column handles show at its row and column, and no "+" marker shows (${cellCount} cells${listed(cellBad)})`);

    // (2) In the strip left of the box, at the bottom border of each row: the row "+" on that border, and the line along
    // it over the visible width.
    const rowBad: string[] = [];
    for (let k = 1; k <= rows.length; k++) {
      const v = view();
      const edge = box(rows[k - 1]).bottom;
      move(c, v.box.left - 6, edge);
      const ins = box(c.rowInsert);
      const ln = box(c.line);
      if (!shown(c.rowInsert)) rowBad.push(`border ${k}: no row "+"`);
      else if (!near(midY(ins), edge) || ins.right > v.box.left + 1) rowBad.push(`border ${k}: row "+" at y ${midY(ins).toFixed(0)}, right ${ins.right.toFixed(0)} (border ${edge.toFixed(0)})`);
      if (!shown(c.line)) rowBad.push(`border ${k}: no line`);
      else if (!near(midY(ln), edge) || ln.height > 3 || !near(ln.left, v.left) || !near(ln.right, v.right)) rowBad.push(`border ${k}: line at y ${midY(ln).toFixed(0)}, x ${ln.left.toFixed(0)} to ${ln.right.toFixed(0)} (border ${edge.toFixed(0)}, view ${v.left.toFixed(0)} to ${v.right.toFixed(0)})`);
      if (shown(c.rowHandle) || shown(c.colHandle) || shown(c.colInsert)) rowBad.push(`border ${k}: a handle or the column "+" shows`);
    }
    check(rowBad.length === 0, `${name}: at each border between rows the row "+" and the line show on that border (${rows.length} borders${listed(rowBad)})`);

    // (3) Above the table, at each column edge: the column "+" on an edge in view, and the line down it over the table's
    // height. An edge out of view gets no marker.
    const colBad: string[] = [];
    let inEdges = 0;
    for (let k = 0; k <= heads.length; k++) {
      const v = view();
      const t = box(c.table);
      const edge = k < heads.length ? box(heads[k]).left : t.right;
      move(c, edge, t.top - 6);
      if (edge < v.left - 1 || edge > v.right + 1) {
        if (shown(c.colInsert) || shown(c.line)) colBad.push(`edge ${k} out of view: a "+" or the line shows`);
        continue;
      }
      inEdges++;
      const ins = box(c.colInsert);
      const ln = box(c.line);
      if (!shown(c.colInsert)) colBad.push(`edge ${k}: no column "+"`);
      else if (!near(midX(ins), edge) || ins.bottom > t.top + 1) colBad.push(`edge ${k}: column "+" at x ${midX(ins).toFixed(0)}, bottom ${ins.bottom.toFixed(0)} (edge ${edge.toFixed(0)}, table top ${t.top.toFixed(0)})`);
      if (!shown(c.line)) colBad.push(`edge ${k}: no line`);
      else if (!near(midX(ln), edge) || ln.width > 3 || !near(ln.top, t.top) || !near(ln.bottom, t.bottom)) colBad.push(`edge ${k}: line at x ${midX(ln).toFixed(0)}, y ${ln.top.toFixed(0)} to ${ln.bottom.toFixed(0)} (edge ${edge.toFixed(0)}, table ${t.top.toFixed(0)} to ${t.bottom.toFixed(0)})`);
      if (shown(c.rowHandle) || shown(c.colHandle) || shown(c.rowInsert)) colBad.push(`edge ${k}: a handle or the row "+" shows`);
    }
    check(colBad.length === 0, `${name}: at each column edge in view the column "+" and the line show on that edge, and none at an edge out of view (${inEdges} of ${heads.length + 1} edges in view${listed(colBad)})`);

    // (4) Near the right border of a column in view, inside the table: the column's resize zone on that border, over the
    // table's height. A border out of view gets none. Near the bottom border of a row, away from the column borders:
    // the row's resize zone on that border, over the visible width.
    const sizeBad: string[] = [];
    let inBorders = 0;
    const away = cols[0] ?? 0;
    for (let k = 0; k < heads.length; k++) {
      const v = view();
      const t = box(c.table);
      const border = box(heads[k]).right;
      move(c, border - 1, midY(box(rows[1])));
      if (border < v.left || border > v.right + 1) {
        if (shown(c.colSize)) sizeBad.push(`column ${k} out of view: a zone shows`);
        continue;
      }
      inBorders++;
      const z = box(c.colSize);
      if (!shown(c.colSize)) sizeBad.push(`column ${k}: no zone`);
      else if (!near(midX(z), border) || !near(z.top, t.top) || !near(z.bottom, t.bottom)) sizeBad.push(`column ${k}: zone at x ${midX(z).toFixed(0)}, y ${z.top.toFixed(0)} to ${z.bottom.toFixed(0)} (border ${border.toFixed(0)}, table ${t.top.toFixed(0)} to ${t.bottom.toFixed(0)})`);
      if (shown(c.rowSize)) sizeBad.push(`column ${k}: the row zone shows too`);
    }
    for (let r = 0; r < rows.length; r++) {
      const v = view();
      const edge = box(rows[r]).bottom;
      move(c, Math.max(v.left + 12, midX(box(heads[away]))), edge - 1);
      const z = box(c.rowSize);
      if (!shown(c.rowSize)) sizeBad.push(`row ${r}: no zone`);
      else if (!near(midY(z), edge) || !near(z.left, v.left) || !near(z.right, v.right)) sizeBad.push(`row ${r}: zone at y ${midY(z).toFixed(0)}, x ${z.left.toFixed(0)} to ${z.right.toFixed(0)} (border ${edge.toFixed(0)}, view ${v.left.toFixed(0)} to ${v.right.toFixed(0)})`);
      if (shown(c.colSize)) sizeBad.push(`row ${r}: the column zone shows too`);
    }
    check(sizeBad.length === 0, `${name}: near a column's right border in view, or a row's bottom border, its resize zone shows on that border (${inBorders} of ${heads.length} column borders in view, ${rows.length} rows${listed(sizeBad)})`);

    // (5) The pointer right of the table or below it: no handle.
    const outBad: string[] = [];
    const t5 = box(c.table);
    const v5 = view();
    for (const [where, x, y] of [
      ['right', Math.min(t5.right, v5.box.right) + 6, midY(box(rows[1]))],
      ['below', midX(box(heads[away])), t5.bottom + 6],
    ] as const) {
      move(c, x, y);
      if (shown(c.rowHandle) || shown(c.colHandle)) outBad.push(`${where}: ${shown(c.rowHandle) ? 'row' : 'column'} handle shows`);
    }
    check(outBad.length === 0, `${name}: right of the table or below it, no handle shows${listed(outBad)}`);

    // (6) The add bars follow the box: one along its bottom edge, one along its right edge.
    const b6 = view().box;
    const ar = box(c.addRow);
    const ac = box(c.addCol);
    const barsOk = near(ar.left, b6.left) && near(ar.right, b6.right) && near(ar.top, b6.bottom + 4) && near(ac.top, b6.top) && near(ac.bottom, b6.bottom) && near(ac.left, b6.right + 4);
    check(barsOk, `${name}: the add bars lie along the bottom and the right edge of the box (row bar x ${ar.left.toFixed(0)} to ${ar.right.toFixed(0)} at y ${ar.top.toFixed(0)}, column bar y ${ac.top.toFixed(0)} to ${ac.bottom.toFixed(0)} at x ${ac.left.toFixed(0)}, box ${b6.left.toFixed(0)} to ${b6.right.toFixed(0)}, ${b6.top.toFixed(0)} to ${b6.bottom.toFixed(0)})`);

    const over = () => {
      const cell = box(rows[1].cells[away]);
      move(c, Math.max(view().left + 2, midX(cell)), midY(cell));
    };
    // (7) A move with a button down, as in a drag, leaves the handles where they are.
    over();
    const held = box(c.rowHandle).top;
    const other = box(rows[rows.length - 1].cells[away]);
    c.gutter.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: Math.max(view().left + 2, midX(other)), clientY: midY(other), buttons: 1 }));
    check(shown(c.rowHandle) && box(c.rowHandle).top === held, `${name}: a move with a button down leaves the row handle on its row (${held.toFixed(0)} to ${box(c.rowHandle).top.toFixed(0)})`);

    // (8) While a border is resized, the pointer leaving the table keeps the zone. After the resize, leaving hides it.
    const firstIn = heads.findIndex((h) => box(h).right >= view().left && box(h).right <= view().right + 1);
    move(c, box(heads[Math.max(firstIn, 0)]).right - 1, midY(box(rows[1])));
    const zoneBefore = shown(c.colSize);
    document.body.classList.add('zb-table-resizing');
    try {
      c.gutter.dispatchEvent(new MouseEvent('mouseleave', { clientX: 0, clientY: 0 }));
    } finally {
      document.body.classList.remove('zb-table-resizing');
    }
    const kept = shown(c.colSize);
    c.gutter.dispatchEvent(new MouseEvent('mouseleave', { clientX: 0, clientY: 0 }));
    check(zoneBefore && kept && !shown(c.colSize), `${name}: during a resize the pointer leaving the table keeps the resize zone, and after it the zone hides`);

    // (9) The pointer leaves the table: every control hides, from over a cell, a row border, a column edge or a resize
    // zone. A sideways scroll of the box does the same.
    const leaveBad: string[] = [];
    const v9 = view();
    const t9 = box(c.table);
    const edgeIn = heads.map((h) => box(h).left).find((x) => x >= v9.left && x <= v9.right) ?? t9.right;
    const starts: [string, () => void][] = [
      ['a cell', over],
      ['a row border', () => move(c, v9.box.left - 6, box(rows[1]).bottom)],
      ['a column edge', () => move(c, edgeIn, t9.top - 6)],
      ['a resize zone', () => move(c, box(heads[Math.max(firstIn, 0)]).right - 1, midY(box(rows[1])))],
    ];
    for (const [from, go] of starts) {
      go();
      const some = !hiddenAll(c);
      c.gutter.dispatchEvent(new MouseEvent('mouseleave', { clientX: 0, clientY: 0 }));
      if (!some) leaveBad.push(`${from}: nothing showed before`);
      else if (!hiddenAll(c)) leaveBad.push(`${from}: ${shownNames(c).join(', ')} still show`);
    }
    check(leaveBad.length === 0, `${name}: the pointer leaving the table hides every control${listed(leaveBad)}`);
    over();
    const wide = c.box.scrollWidth > c.box.clientWidth + 1;
    if (wide) c.box.scrollLeft += 40;
    else c.box.dispatchEvent(new Event('scroll'));
    await settle(() => hiddenAll(c));
    check(hiddenAll(c), `${name}: a sideways scroll of the table hides every control (${wide ? 'scrolled 40 px' : 'a scroll event'}${hiddenAll(c) ? '' : `, ${shownNames(c).join(', ')} still show`})`);
  };

  // A markdown table of 4 rows and 3 columns, and one of 30 columns that is wider than its box.
  const words = ['north', 'river', 'stone', 'field', 'cloud'];
  const wideCols = 30;
  const text = [
    '# Hover',
    '',
    '| Name | Place | Notes |',
    '| --- | --- | --- |',
    '| Ada | London | first |',
    '| Grace | New York | second line of notes |',
    '| Alan | Wilmslow | third |',
    '',
    'Between the tables.',
    '',
    `| ${Array.from({ length: wideCols }, (_, i) => `Heading ${i + 1}`).join(' | ')} |`,
    `| ${Array.from({ length: wideCols }, () => '---').join(' | ')} |`,
    ...[0, 1, 2].map((r) => `| ${Array.from({ length: wideCols }, (_, i) => `${words[(i + r) % 5]} ${r + 1}`).join(' | ')} |`),
    '',
    'After the tables.',
    '',
  ].join('\n');
  const id = `hover-doc-${Date.now() % 100000}`;
  openDoc(id, text, `C:\\Hover\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text);
  const view = zb.active()!.view;
  // The cursor after the tables, so that no cell editor is open.
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  const widgets = () => [...view.dom.querySelectorAll<HTMLElement>('.cm-table-widget')];
  view.dispatch({ effects: EditorView.scrollIntoView(text.indexOf('| Heading 1 |'), { y: 'center' }) });
  await settle(() => widgets().length === 2 && widgets().every((w) => w.querySelector('table')?.classList.contains('is-held')));
  const [small, wideTable] = widgets().map(controlsOf);
  if (small && wideTable) {
    await visit('markdown table', small);

    // In light and dark mode, each control differs from the page background: the handles by their fill, the "+"
    // markers by their border, the line by its fill.
    const root = document.documentElement;
    const before = root.getAttribute('data-theme');
    const probe = document.createElement('div');
    probe.style.color = 'var(--bg)';
    small.widget.appendChild(probe);
    const rgb = (s: string) => (s.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const apart = (a: string, b: string) => rgb(a).reduce((sum, v, i) => sum + Math.abs(v - (rgb(b)[i] ?? 0)), 0) >= 30;
    const themeBad: string[] = [];
    try {
      for (const mode of ['light', 'dark']) {
        root.setAttribute('data-theme', mode);
        const bg = getComputedStyle(probe).color;
        const parts: [string, string][] = [
          ['row handle', getComputedStyle(small.rowHandle).backgroundColor],
          ['column handle', getComputedStyle(small.colHandle).backgroundColor],
          ['row "+"', getComputedStyle(small.rowInsert).borderTopColor],
          ['column "+"', getComputedStyle(small.colInsert).borderTopColor],
          ['line', getComputedStyle(small.line).backgroundColor],
          ['resize line', getComputedStyle(small.colSize, '::after').backgroundColor],
        ];
        for (const [part, colour] of parts) if (!apart(colour, bg)) themeBad.push(`${mode} ${part} ${colour} on ${bg}`);
      }
    } finally {
      probe.remove();
      if (before === null) root.removeAttribute('data-theme');
      else root.setAttribute('data-theme', before);
    }
    check(themeBad.length === 0, `in light and dark mode the handles, the "+" markers and the line stand out from the page background${listed(themeBad)}`);

    // The wide table, scrolled sideways so that columns are cut on both sides.
    wideTable.widget.scrollIntoView({ block: 'center' });
    await settle();
    const scrollable = wideTable.box.scrollWidth > wideTable.box.clientWidth + 100;
    wideTable.box.scrollLeft = Math.round((wideTable.box.scrollWidth - wideTable.box.clientWidth) / 2) + 17;
    await settle();
    check(scrollable, `the table of ${wideCols} columns is wider than its box (${wideTable.box.scrollWidth} of ${wideTable.box.clientWidth} px), scrolled to ${wideTable.box.scrollLeft} px`);
    await visit('wide table scrolled sideways', wideTable);
  } else check(false, `both markdown tables are drawn (${widgets().length})`);
  closeDoc(id);
  await settle();

  // A CSV grid.
  const csv = 'name,place,notes\nAda,London,first\nGrace,New York,second\nAlan,Wilmslow,third\n';
  const cid = `hover-csv-${Date.now() % 100000}`;
  openDoc(cid, csv, `C:\\Hover\\${cid}.csv`, 'table');
  showDoc(cid);
  await settle(() => zb.active()?.view.state.doc.toString() === csv && !!zb.active()?.view.dom.querySelector('.cm-table-widget table.is-held'));
  const grid = zb.active()?.view.dom.querySelector<HTMLElement>('.cm-table-widget');
  if (grid) await visit('CSV grid', controlsOf(grid));
  else check(false, 'the CSV grid is drawn');
  closeDoc(cid);
  await settle();
  return out;
}
