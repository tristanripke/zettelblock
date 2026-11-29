// The tableScrollRuleCheck group of the test page: npm run harness -- --only tableScrollRuleCheck.
import { EditorView } from '@codemirror/view';
import { MAC } from '../env';
import { disk } from '../shell/state';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';
import { send } from '../shell/transport';

/**
 * The scroll rule: nothing moves the scroll position except scroll, an agent's scroll, and the caret-visible step for
 * the user's own typing and arrows. A table with many rows of long cells, far taller than its line estimate,
 * at 175 %. In rows near the top, from row 14 on, in the middle and near the end, each edit keeps the edited cell
 * where it is on screen. Before the drawn height was the estimate, an edit below the first screen of the table
 * scrolled to the end of the document. An undo whose table is out of view brings in the
 * table top, not its end.
 */
export async function tableScrollRuleCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const long = 'Some long words that make a tall cell, as in a table of web page copy with many paragraphs. '.repeat(7);
  const filler = Array.from({ length: 30 }, (_, i) => `Filler paragraph ${i} with some words.`).join('\n\n');
  const rows = Array.from({ length: 70 }, (_, i) => `| r${i} | <p>a teh word, ${long}</p><br><p>${long}</p> |`);
  const text = ['# Rule', '', 'Intro.', '', '| A | B |', '| --- | --- |', ...rows, '', filler, ''].join('\n');
  const id = `rule-${Date.now() % 100000}`;
  send({ type: 'settings', zoom: 1.75 });
  openDoc(id, text, `C:\\Rule\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text);
  const view = zb.active()!.view;
  const scroller = view.scrollDOM;
  view.dispatch({ selection: { anchor: 0 } });
  // The table is drawn and has measured its column widths.
  await settle(() => view.dom.querySelector('.cm-table-widget table')?.classList.contains('is-held') === true);
  const widget = () => view.dom.querySelector<HTMLElement>('.cm-table-widget')!;
  const cellOf = (row: number) => widget().querySelector<HTMLElement>(`[data-row="${row}"][data-col="1"]`)!;
  const cv = (row: number) => {
    const ed = cellOf(row)?.querySelector<HTMLElement>('.cm-editor');
    return ed ? EditorView.findFromDOM(ed) : null;
  };
  const mod = MAC ? { metaKey: true } : { ctrlKey: true };
  const tall = widget().getBoundingClientRect().height;
  const estimate = (rows.length + 2) * 38 + 34;
  check(tall > estimate * 3, `the table is much taller than its line estimate (${Math.round(tall)} px, estimate ${estimate} px)`);
  const moved: string[] = [];
  for (const row of [2, 14, 35, 66]) {
    // The cell near the top of the window.
    scroller.scrollTop += cellOf(row).getBoundingClientRect().top - scroller.getBoundingClientRect().top - 120;
    await settle();
    // The cell against the top of the scroller: a bar that opens above the editor moves the box, not the view.
    const where = () => Math.round(cellOf(row).getBoundingClientRect().top - scroller.getBoundingClientRect().top);
    /** Run `act`, wait until the page has handled it (and `done` holds), then note any move of the view. */
    const step = async (name: string, act: () => unknown, done: () => boolean = () => true) => {
      const top = scroller.scrollTop;
      const at = where();
      await act();
      // A step whose condition never holds fails, instead of passing with a view that did not move.
      if (!(await settle(done))) moved.push(`row ${row} ${name}: did not settle`);
      if (Math.abs(scroller.scrollTop - top) >= 1 || Math.abs(where() - at) >= 1) moved.push(`row ${row} ${name}: scroll ${Math.round(top)}->${Math.round(scroller.scrollTop)}`);
    };
    const key = (k: string, o: KeyboardEventInit = {}) => cv(row)?.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
    await step('open', () => {
      const b = cellOf(row).getBoundingClientRect();
      cellOf(row).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: b.left + 30, clientY: b.top + 30, button: 0 }));
      cellOf(row).dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: b.left + 30, clientY: b.top + 30, button: 0 }));
    }, () => !!cv(row));
    if (!cv(row)) {
      moved.push(`row ${row}: no cell editor`);
      continue;
    }
    await step('typing', () => {
      const v = cv(row)!;
      const at = v.state.selection.main.head;
      v.dispatch({ changes: { from: at, insert: 'x' }, selection: { anchor: at + 1 }, userEvent: 'input.type', scrollIntoView: true });
    });
    await step('Backspace', () => key('Backspace'));
    await step('Delete', () => {
      cv(row)!.dispatch({ selection: { anchor: 3 } });
      key('Delete');
    });
    await step('paste', () => {
      const data = new DataTransfer();
      data.setData('text/plain', 'pasted');
      cv(row)!.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await step('Alt+Enter', () => key('Enter', { altKey: true }));
    await step('bold', () => {
      cv(row)!.dispatch({ selection: { anchor: 3, head: 6 } });
      key('b', mod);
    });
    await step('spelling fix', async () => {
      const sp = cellOf(row).querySelector<HTMLElement>('.cm-editor .cm-spell');
      if (!sp) return;
      const b = sp.getBoundingClientRect();
      sp.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 3, clientY: b.top + 3, button: 2 }));
      // The spelling menu opens when its suggestions have come.
      await settle(() => !!document.querySelector('.zb-menu-item'));
      document.querySelector<HTMLElement>('.zb-menu-item')?.click();
    });
    await step('undo', () => key('z', mod));
    await step('redo', () => key('y', mod));
    await step('agent edit', async () => {
      const doc = view.state.doc.toString();
      const next = doc.replace(`| r${row} |`, `| r${row} agent |`);
      disk.set(id, next);
      send({ type: 'external', docId: id, text: next });
    }, () => view.state.doc.toString().includes(`| r${row} agent |`));
    await step('close (Esc)', () => key('Escape'), () => !cv(row));
    widget().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
  }
  check(moved.length === 0, `in rows 2, 14, 35 and 66: open, typing, Backspace, Delete, paste, Alt+Enter, bold, a spelling fix, undo, redo, an agent edit and close keep the view${moved.length ? ` (moved: ${moved.slice(0, 6).join(', ')})` : ''}`);

  // Undo with the edited rows far below: the view comes to the table top, not its end.
  view.focus();
  view.dispatch({ selection: { anchor: 0 }, effects: EditorView.scrollIntoView(0, { y: 'start' }) });
  // Before the undo, the view shows the first line, far above the edited rows deep in the table: else the check after
  // it could pass with a view that never moved.
  const atFirstLine = () => {
    const first = view.coordsAtPos(0);
    const port = scroller.getBoundingClientRect();
    return !!first && first.top >= port.top && first.bottom <= port.bottom;
  };
  check(await settle(atFirstLine), 'before the undo from far above, the view shows the first line');
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ...mod, bubbles: true, cancelable: true }));
  await settle();
  const w = view.dom.querySelector<HTMLElement>('.cm-table-widget');
  const box = scroller.getBoundingClientRect();
  const r = w?.getBoundingClientRect();
  check(!!r && r.bottom > box.top && r.top < box.bottom && !(r.bottom <= box.bottom + 2 && r.top < box.top - 1000), `an undo of a table edit from far above brings the table in, not its end (table ${Math.round(r?.top ?? 0)} to ${Math.round(r?.bottom ?? 0)}, window ${Math.round(box.top)} to ${Math.round(box.bottom)})`);
  send({ type: 'settings', zoom: 1 });
  closeDoc(id);
  await settle();
  return out;
}
