// The csvBreakCheck group of the test page: npm run harness -- --only csvBreakCheck.
import { EditorView } from '@codemirror/view';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';

/** Alt+Enter in a CSV field puts in a real line break, and the file quotes the field. */
export async function csvBreakCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const text = 'name,note\nAda,first\n';
  const id = `csvbreak-${Date.now() % 100000}`;
  const cellSelector = '.cm-table-widget [data-row="1"][data-col="1"]';
  openDoc(id, text, `C:\\Csv\\${id}.csv`, 'table');
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text && !!zb.active()?.view.dom.querySelector(cellSelector));
  const view = zb.active()!.view;
  const td = view.dom.querySelector<HTMLElement>(cellSelector)!;
  const b = td.getBoundingClientRect();
  td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.top + b.height / 2, button: 0 }));
  td.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.top + b.height / 2, button: 0 }));
  await settle(() => !!td.querySelector('.cm-editor'));
  const ed = td.querySelector<HTMLElement>('.cm-editor');
  const cv = ed ? EditorView.findFromDOM(ed) : null;
  cv?.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true, cancelable: true }));
  await settle(() => !cv || cv.state.doc.toString().includes('\n'));
  if (cv) {
    const at = cv.state.selection.main.head;
    cv.dispatch({ changes: { from: at, insert: 'second' }, selection: { anchor: at + 6 }, userEvent: 'input.type' });
  }
  await settle(() => view.state.doc.toString().includes('second'));
  check(view.state.doc.toString() === 'name,note\nAda,"first\nsecond"\n', `Alt+Enter in a CSV field adds a line break, and the field gets quotes (${JSON.stringify(view.state.doc.toString())})`);
  cv?.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  // The cell editor has closed and the drawn field shows again.
  await settle(() => !view.dom.querySelector(`${cellSelector} .cm-editor`) && !!view.dom.querySelector(`${cellSelector} .cm-table-cell`));
  check(view.dom.querySelector<HTMLElement>('.cm-table-widget [data-row="1"][data-col="1"] .cm-table-cell')?.textContent === 'first\nsecond', 'the drawn field shows the two lines');
  closeDoc(id);
  await settle();
  return out;
}
