// The undoScrollCheck group of the test page: npm run harness -- --only undoScrollCheck.
import { EditorView } from '@codemirror/view';
import { MAC } from '../env';
import { closeDoc, openDoc, settle, showDoc, view } from '../shell/tabs';

/**
 * Undo and redo of a table edit keep the view at the table. Also a
 * plain edit in the middle of a long document, for comparison.
 */
export async function undoScrollCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const filler = (n: number, word: string) => Array.from({ length: n }, (_, i) => `${word} paragraph ${i + 1} with some words to fill the line.`).join('\n\n');
  const text = ['# Long', '', filler(60, 'Before'), '', '| Name | Value |', '| --- | --- |', '| alpha | one |', '| beta | two |', '', 'Middle line to edit.', '', filler(60, 'After'), ''].join('\n');
  const id = `undo-doc-${Date.now() % 100000}`;
  openDoc(id, text, `C:\\Undo\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text);
  const view = zb.active()!.view;
  const scroller = view.scrollDOM;
  const key = (target: HTMLElement, k: string) =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: `Key${k.toUpperCase()}`, ctrlKey: !MAC, metaKey: MAC, bubbles: true, cancelable: true }));
  // The main cursor stays where the user last was, here at the end, as after reading down to it.
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  await settle();

  // A table cell: bring the table into view, open a cell, type.
  const tableAt = view.state.doc.toString().indexOf('| alpha');
  view.dispatch({ effects: EditorView.scrollIntoView(tableAt, { y: 'center' }) });
  const findTd = () => [...view.dom.querySelectorAll<HTMLElement>('.cm-table-widget td')].find((c) => c.textContent === 'one');
  await settle(() => !!findTd());
  const td = findTd();
  if (td) {
    const r = td.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, clientX: r.right - 4, clientY: r.top + r.height / 2, button: 0 };
    td.dispatchEvent(new MouseEvent('mousedown', at));
    td.dispatchEvent(new MouseEvent('mouseup', at));
    await settle(() => !!td.querySelector('.cm-editor'));
  }
  const cellView = () => {
    const ed = view.dom.querySelector<HTMLElement>('.cm-table-widget .cm-editor');
    return ed ? EditorView.findFromDOM(ed) : null;
  };
  const cv = cellView();
  check(!!cv && cv.state.doc.toString() === 'one', 'a click opens the cell editor');
  if (cv) {
    cv.dispatch({ changes: { from: cv.state.doc.length, insert: ' more' }, selection: { anchor: cv.state.doc.length + 5 }, userEvent: 'input.type' });
    await settle(() => view.state.doc.toString().includes('| alpha | one more |'));
    const top = scroller.scrollTop;
    key(cv.contentDOM, 'z');
    // The edit is undone and the cell editor is open again.
    await settle(() => view.state.doc.toString().includes('| alpha | one |') && !!cellView());
    const afterUndo = scroller.scrollTop;
    const undone = view.state.doc.toString().includes('| alpha | one |');
    const inCell = cellView()?.hasFocus || document.activeElement?.closest('.cm-table-widget .cm-editor') !== null;
    check(undone && Math.abs(afterUndo - top) < 80, `Ctrl+Z of a cell edit undoes it and keeps the view at the table (scroll ${Math.round(top)} to ${Math.round(afterUndo)} px)`);
    check(!!inCell && cellView()?.state.doc.toString() === 'one', `after Ctrl+Z the cursor is back in the cell (${cellView()?.state.doc.toString() ?? 'no cell editor'})`);
    const focused = cellView()?.contentDOM ?? view.contentDOM;
    key(focused, 'y');
    await settle(() => view.state.doc.toString().includes('| alpha | one more |'));
    const afterRedo = scroller.scrollTop;
    check(view.state.doc.toString().includes('| alpha | one more |') && Math.abs(afterRedo - top) < 80, `Ctrl+Y redoes it and keeps the view at the table (scroll ${Math.round(top)} to ${Math.round(afterRedo)} px)`);
  }

  // A table taller than the window, edited near its top. The edited cell stays in view, with the cursor in it.
  const tallId = `${id}-tall`;
  const rows = Array.from({ length: 80 }, (_, i) => `| row${i} | value ${i} |`);
  const tallText = ['# Tall', '', filler(20, 'Before'), '', '| Name | Value |', '| --- | --- |', ...rows, '', filler(20, 'After'), ''].join('\n');
  openDoc(tallId, tallText, `C:\\Undo\\${tallId}.md`);
  showDoc(tallId);
  await settle(() => zb.active()?.view.state.doc.toString() === tallText);
  const tv = zb.active()!.view;
  const tallScroller = tv.scrollDOM;
  const headAt = tv.state.doc.toString().indexOf('| Name');
  tv.dispatch({ selection: { anchor: tv.state.doc.length } });
  tv.dispatch({ effects: EditorView.scrollIntoView(headAt, { y: 'start', yMargin: 40 }) });
  const tallCell = () => [...tv.dom.querySelectorAll<HTMLElement>('.cm-table-widget td')].find((c) => c.textContent?.startsWith('value 1') && c.textContent.length <= 'value 1 more'.length && !c.textContent.startsWith('value 1'.concat('0')));
  const visible = (el: HTMLElement | undefined) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const box = tallScroller.getBoundingClientRect();
    return r.bottom > box.top && r.top < box.bottom;
  };
  // The table top has scrolled into view with the cell near it.
  await settle(() => visible(tallCell()));
  const tc = tallCell();
  check(!!tc && visible(tc) && tv.dom.querySelector('.cm-table-widget')!.getBoundingClientRect().height > tallScroller.clientHeight, 'the tall table is taller than the window, and the cell near its top shows');
  if (tc) {
    const r = tc.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, clientX: r.right - 4, clientY: r.top + r.height / 2, button: 0 };
    tc.dispatchEvent(new MouseEvent('mousedown', at));
    tc.dispatchEvent(new MouseEvent('mouseup', at));
    await settle(() => !!tc.querySelector('.cm-editor'));
  }
  const tallEditor = () => tv.dom.querySelector<HTMLElement>('.cm-table-widget .cm-editor');
  const tallDoc = () => tv.state.doc.toString();
  const tcv = (() => {
    const ed = tv.dom.querySelector<HTMLElement>('.cm-table-widget .cm-editor');
    return ed ? EditorView.findFromDOM(ed) : null;
  })();
  if (tcv) {
    tcv.dispatch({ changes: { from: tcv.state.doc.length, insert: ' more' }, selection: { anchor: tcv.state.doc.length + 5 }, userEvent: 'input.type' });
    await settle(() => tallDoc().includes('| row1 | value 1 more |'));
    const before = tallScroller.scrollTop;
    key(tcv.contentDOM, 'z');
    await settle(() => tallDoc().includes('| row1 | value 1 |') && !!tallEditor());
    const ed = tv.dom.querySelector<HTMLElement>('.cm-table-widget .cm-editor');
    check(
      tv.state.doc.toString().includes('| row1 | value 1 |') && Math.abs(tallScroller.scrollTop - before) < 80 && visible(ed ?? undefined),
      `Ctrl+Z in a tall table keeps the edited cell in view (scroll ${Math.round(before)} to ${Math.round(tallScroller.scrollTop)} px, cell editor in view ${visible(ed ?? undefined)})`,
    );
    key(ed?.querySelector<HTMLElement>('.cm-content') ?? tv.contentDOM, 'y');
    await settle(() => tallDoc().includes('| row1 | value 1 more |') && !!tallEditor());
    const ed2 = tv.dom.querySelector<HTMLElement>('.cm-table-widget .cm-editor');
    check(
      tv.state.doc.toString().includes('| row1 | value 1 more |') && Math.abs(tallScroller.scrollTop - before) < 80 && visible(ed2 ?? undefined),
      `Ctrl+Y in a tall table keeps the edited cell in view (scroll ${Math.round(before)} to ${Math.round(tallScroller.scrollTop)} px)`,
    );
    // After leaving the table: the text above gets the cursor, then Ctrl+Z brings the edited cell back into view.
    const above = tv.state.doc.toString().indexOf('Before paragraph 20');
    tv.focus();
    tv.dispatch({ selection: { anchor: above } });
    await settle();
    key(tv.contentDOM, 'z');
    await settle(() => tallDoc().includes('| row1 | value 1 |') && !!tallEditor());
    const ed3 = tv.dom.querySelector<HTMLElement>('.cm-table-widget .cm-editor');
    check(tv.state.doc.toString().includes('| row1 | value 1 |') && visible(ed3 ?? undefined), `Ctrl+Z after leaving the table shows the edited cell, not the end of the table (scroll ${Math.round(tallScroller.scrollTop)} px)`);
  } else check(false, 'a click opens a cell editor in the tall table');
  closeDoc(tallId);
  await settle();
  showDoc(id);
  await settle(() => zb.active()?.view === view);

  // A plain line in the middle: type, undo, redo.
  view.focus();
  const lineAt = view.state.doc.toString().indexOf('Middle line');
  view.dispatch({ selection: { anchor: lineAt }, effects: EditorView.scrollIntoView(lineAt, { y: 'center' }) });
  await settle();
  view.dispatch({ changes: { from: lineAt, insert: 'Edited ' }, selection: { anchor: lineAt + 7 }, userEvent: 'input.type' });
  await settle();
  const edited = () => view.state.doc.toString().includes('Edited Middle line');
  const top2 = scroller.scrollTop;
  key(view.contentDOM, 'z');
  await settle(() => !edited());
  const u2 = scroller.scrollTop;
  key(view.contentDOM, 'y');
  await settle(edited);
  const r2 = scroller.scrollTop;
  check(Math.abs(u2 - top2) < 80 && Math.abs(r2 - top2) < 80, `in a plain line, Ctrl+Z and Ctrl+Y keep the view (${Math.round(top2)}, ${Math.round(u2)}, ${Math.round(r2)} px)`);
  closeDoc(id);
  await settle();
  return out;
}
