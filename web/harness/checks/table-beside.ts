// The tableBesideCheck group of the test page: npm run harness -- --only tableBesideCheck.
import { EditorView } from '@codemirror/view';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';

/**
 * A click in the page margin beside a table, with a cell open, closes the cell editor and keeps the view still, also
 * for a cell near the top of a tall table. The cell stays selected, so a second Esc leaves below. A double-click does the
 * same and does not select the document.
 */
export async function tableBesideCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const rows = Array.from({ length: 60 }, (_, i) => `| r${i} | v${i} |`);
  const text = ['# Beside', '', '| A | B |', '| --- | --- |', ...rows, '', 'After the table.', ''].join('\n');
  const id = `beside-${Date.now() % 100000}`;
  openDoc(id, text, `C:\\Beside\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text);
  const view = zb.active()!.view;
  const scroller = view.scrollDOM;
  view.dispatch({ selection: { anchor: 0 } });
  const widget = () => view.dom.querySelector<HTMLElement>('.cm-table-widget')!;
  const cell = () => widget().querySelector<HTMLElement>('[data-row="3"][data-col="1"]')!;
  // The table is drawn and has measured its column widths.
  await settle(() => view.dom.querySelector('.cm-table-widget table')?.classList.contains('is-held') === true);
  // The table top in view, the table taller than the window.
  scroller.scrollTop += widget().getBoundingClientRect().top - scroller.getBoundingClientRect().top - 40;
  await settle();
  const open = async () => {
    const b = cell().getBoundingClientRect();
    cell().dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.top + b.height / 2, button: 0 }));
    cell().dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.top + b.height / 2, button: 0 }));
    await settle(() => !!widget().querySelector('.cm-editor'));
    return !!widget().querySelector('.cm-editor');
  };
  const content = view.contentDOM.getBoundingClientRect();
  const box = scroller.getBoundingClientRect();
  const click = async (x: number, detail = 1) => {
    const b = cell().getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, clientX: x, clientY: b.top + b.height / 2, button: 0, detail };
    scroller.dispatchEvent(new MouseEvent('mousedown', o));
    scroller.dispatchEvent(new MouseEvent('mouseup', o));
    if (detail === 2) scroller.dispatchEvent(new MouseEvent('dblclick', o));
    // The click has closed the cell editor.
    await settle(() => !widget().querySelector('.cm-editor'));
  };
  const left = (box.left + content.left) / 2;
  const right = (content.right + box.right) / 2;
  check(content.left - box.left > 20 && box.right - content.right > 20 && widget().getBoundingClientRect().height > scroller.clientHeight, `a tall table, and margins to click in (${Math.round(content.left - box.left)} and ${Math.round(box.right - content.right)} px)`);
  // Each margin click: the cell editor closes, the cell shows rendered and selected, the view and the file stay.
  const still = (top: number) => !widget().querySelector('.cm-editor') && cell().classList.contains('is-selected') && Math.abs(scroller.scrollTop - top) < 1 && view.state.doc.toString() === text;
  let top = scroller.scrollTop;
  const opened = await open();
  if (cell().querySelector('.cm-content')) {
    const cv = EditorView.findFromDOM(cell().querySelector<HTMLElement>('.cm-editor')!)!;
    cv.dispatch({ changes: { from: cv.state.doc.length, insert: 'x' }, selection: { anchor: cv.state.doc.length + 1 }, userEvent: 'input.type' });
    cv.dispatch({ changes: { from: cv.state.doc.length - 1, to: cv.state.doc.length }, userEvent: 'delete.backward' });
    await settle();
  }
  top = scroller.scrollTop;
  await click(right);
  check(opened && still(top), `a click right of the table closes the cell near the top, the view stays (scroll ${Math.round(top)} to ${Math.round(scroller.scrollTop)} px)`);
  await open();
  top = scroller.scrollTop;
  await click(left);
  check(still(top), `a click left of the table does the same (scroll ${Math.round(top)} to ${Math.round(scroller.scrollTop)} px)`);
  await open();
  top = scroller.scrollTop;
  await click(right);
  await click(right, 2);
  check(still(top) && view.state.selection.main.empty, `a double-click beside the table does the same and selects nothing (scroll ${Math.round(top)} to ${Math.round(scroller.scrollTop)} px)`);
  // The selected cell: a second Esc leaves below.
  widget().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settle(() => !widget().querySelector('.is-selected'));
  check(view.state.selection.main.head === view.state.doc.toString().indexOf('After the table.') && !widget().querySelector('.is-selected'), 'then Esc leaves the table below');
  // Beside normal text a click in the margin acts as on any line: the text stays, and the cursor goes to that line.
  view.dispatch({ selection: { anchor: 0 }, effects: EditorView.scrollIntoView(0) });
  // The first line is drawn and inside the scroller.
  await settle(() => {
    const c = view.coordsAtPos(0);
    const s = scroller.getBoundingClientRect();
    return !!c && c.top >= s.top - 0.5 && c.bottom <= s.bottom + 0.5;
  });
  const head = view.dom.querySelector<HTMLElement>('.cm-line')!.getBoundingClientRect();
  scroller.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: right, clientY: head.top + head.height / 2, button: 0 }));
  await settle();
  check(view.state.doc.toString() === text && view.state.selection.main.head <= '# Beside'.length, 'beside normal text a margin click keeps the text and puts the cursor on that line');
  closeDoc(id);
  await settle();
  return out;
}
