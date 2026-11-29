// The tableHoldCheck group of the test page: npm run harness -- --only tableHoldCheck.
import { EditorView } from '@codemirror/view';
import { MAC } from '../env';
import { closeDoc, openDoc, settle, showDoc, view } from '../shell/tabs';

/**
 * A cell editor keeps the table still. Opening an HTML cell shows its long source, and the columns must not move.
 * Ctrl+Z in a tall cell must not jump to the bottom of the cell. The scroll position changes only when the user or
 * an agent scrolls.
 */
export async function tableHoldCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const filler = (n: number) => Array.from({ length: n }, (_, i) => `Filler paragraph ${i + 1} with some words to fill the line.`).join('\n\n');
  const link = (lang: string, n: number) => `<a href="https://example.com/${lang}/a-long-path/for-item-${n}?ref=table">item ${n}</a>`;
  const body = (lang: string, paras: number) =>
    `<h3>Heading ${lang}</h3>` + Array.from({ length: paras }, (_, i) => `<p>Short text ${i + 1} with ${link(lang, i)} and <strong>bold</strong>.</p>`).join('<br>');
  const text = ['# Hold', '', filler(6), '', '| Row | EN | DE |', '| --- | --- | --- |', '| 1 | Short value | Kurzer Wert |', `| 2 | ${body('en', 3)} | ${body('de', 3)} |`, `| 3 | ${body('en', 5)} | Lang |`, '', filler(30), ''].join('\n');
  const id = `hold-doc-${Date.now() % 100000}`;
  openDoc(id, text, `C:\\Hold\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text);
  const view = zb.active()!.view;
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  // The table is drawn and has measured its column widths.
  await settle(() => view.dom.querySelector('.cm-table-widget table')?.classList.contains('is-held') === true);
  const widths = () => [...view.dom.querySelectorAll<HTMLElement>('.cm-table-widget th')].map((th) => th.getBoundingClientRect().width);
  const rowHeight = (n: number) => view.dom.querySelectorAll<HTMLElement>('.cm-table-widget tr')[n]?.getBoundingClientRect().height ?? 0;
  const cellOf = (row: number, col: number) => view.dom.querySelector<HTMLElement>(`.cm-table-widget td[data-row="${row}"][data-col="${col}"]`);
  const press = async (td: HTMLElement | null, dy = 12) => {
    if (!td) return;
    const r = td.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + dy, button: 0 };
    td.dispatchEvent(new MouseEvent('mousedown', at));
    td.dispatchEvent(new MouseEvent('mouseup', at));
    await settle(() => !!td.querySelector('.cm-editor'));
  };
  const cellView = () => {
    const ed = view.dom.querySelector<HTMLElement>('.cm-table-widget .cm-editor');
    return ed ? EditorView.findFromDOM(ed) : null;
  };
  const near = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 0.5);
  const fmt = (a: number[]) => a.map((v) => Math.round(v)).join('/');

  view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.toString().indexOf('| Row'), { y: 'start', yMargin: 20 }) });
  await settle();
  const before = widths();
  const firstRow = rowHeight(1);
  await press(cellOf(2, 2));
  const cv = cellView();
  check(!!cv && cv.state.doc.toString().startsWith('<h3>Heading de</h3>'), 'a click into the HTML cell opens its source');
  const open = widths();
  check(near(before, open), `the columns keep their widths when the HTML cell opens (${fmt(before)} to ${fmt(open)})`);
  check(Math.abs(rowHeight(1) - firstRow) < 0.5, `the other rows keep their height (${Math.round(firstRow)} to ${Math.round(rowHeight(1))} px)`);
  await press(cellOf(1, 1), 8);
  check(cellView()?.state.doc.toString() === 'Short value' && near(before, widths()), `moving to another cell keeps the widths (${fmt(widths())})`);
  cellView()?.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  view.contentDOM.blur();
  await settle(() => !view.dom.querySelector('.cm-table-widget .cm-editor'));
  const table = view.dom.querySelector<HTMLElement>('.cm-table-widget table');
  check(!!table && table.classList.contains('is-held') && !view.dom.querySelector('.cm-table-widget .cm-editor') && near(before, widths()), 'after leaving the table, the columns keep their measured widths');

  // A tall cell that fits in the window, its top in view and its bottom below the window. Type near its top, then
  // Ctrl+Z and Ctrl+Y.
  const scroller = view.scrollDOM;
  await press(cellOf(3, 1), 40);
  const placeTall = () => {
    const r = cellOf(3, 1)!.getBoundingClientRect();
    const b = scroller.getBoundingClientRect();
    scroller.scrollTop += r.top - (b.bottom - r.height + 100);
  };
  if (cellView()) placeTall();
  await settle();
  const tv = cellView();
  const box = scroller.getBoundingClientRect();
  const tr = cellOf(3, 1)?.getBoundingClientRect();
  check(
    !!tv && !!tr && tr.top > box.top && tr.bottom > box.bottom && tr.height < box.height,
    `the tall cell is open, shorter than the window, its bottom below it (${Math.round(tr?.top ?? 0)} to ${Math.round(tr?.bottom ?? 0)}, window ${Math.round(box.top)} to ${Math.round(box.bottom)})`,
  );
  if (tv) tv.dispatch({ selection: { anchor: 0 } });
  await settle();
  if (tv) {
    const head = tv.state.selection.main.head;
    tv.dispatch({ changes: { from: head, insert: 'typed ' }, selection: { anchor: head + 6 }, userEvent: 'input.type', scrollIntoView: true });
    await settle(() => view.state.doc.toString().includes('typed '));
    const top = scroller.scrollTop;
    const key = (k: string) =>
      (cellView()?.contentDOM ?? view.contentDOM).dispatchEvent(new KeyboardEvent('keydown', { key: k, code: `Key${k.toUpperCase()}`, ctrlKey: !MAC, metaKey: MAC, bubbles: true, cancelable: true }));
    key('z');
    await settle(() => !view.state.doc.toString().includes('typed '));
    check(!view.state.doc.toString().includes('typed ') && Math.abs(scroller.scrollTop - top) < 1, `Ctrl+Z in the tall cell keeps the scroll position (${Math.round(top)} to ${Math.round(scroller.scrollTop)} px)`);
    key('y');
    await settle(() => view.state.doc.toString().includes('typed '));
    check(view.state.doc.toString().includes('typed ') && Math.abs(scroller.scrollTop - top) < 1, `Ctrl+Y in the tall cell keeps the scroll position (${Math.round(top)} to ${Math.round(scroller.scrollTop)} px)`);
  }
  closeDoc(id);
  await settle();
  return out;
}
