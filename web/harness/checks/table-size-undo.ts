// The tableSizeUndoCheck group of the test page: npm run harness -- --only tableSizeUndoCheck.
import { EditorView } from '@codemirror/view';
import { dragTableBorder, tableMenu } from './table-helpers';
import { MAC } from '../env';
import { disk } from '../shell/state';
import { closeDoc, openDoc, settle, showDoc, view } from '../shell/tabs';
import { send } from '../shell/transport';

/**
 * Undo and redo of a structural edit give back the column widths and row heights with the text. After undo of an inserted column, each column right of it keeps its own
 * width, not its neighbour's. An agent's edit that adds a column keeps each width with its header.
 */
export async function tableSizeUndoCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const text = ['# Sizes', '', '| A | B | C |', '| --- | --- | --- |', '| a1 | b1 | c1 |', '| a2 | b2 | c2 |', '', 'After the table.', ''].join('\n');
  const id = `sizeundo-doc-${Date.now() % 100000}`;
  openDoc(id, text, `C:\\Sizes\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text);
  const view = zb.active()!.view;
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  // The table is drawn and has measured its column widths.
  await settle(() => view.dom.querySelector('.cm-table-widget table')?.classList.contains('is-held') === true);
  const widths = () => [...view.dom.querySelectorAll<HTMLElement>('.cm-table-widget th')].map((th) => Math.round(th.getBoundingClientRect().width));
  const columns = () => view.dom.querySelectorAll('.cm-table-widget th').length;
  const isText = () => view.state.doc.toString() === text;
  const height = (r: number) => Math.round(view.dom.querySelectorAll<HTMLElement>('.cm-table-widget tr')[r]?.getBoundingClientRect().height ?? 0);
  const near = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= 1);
  const key = (k: string) =>
    (document.activeElement ?? view.contentDOM).dispatchEvent(new KeyboardEvent('keydown', { key: k, code: `Key${k.toUpperCase()}`, ctrlKey: !MAC, metaKey: MAC, bubbles: true, cancelable: true }));

  await dragTableBorder(view, 'col', 0, 50);
  await dragTableBorder(view, 'col', 1, 110);
  await dragTableBorder(view, 'col', 2, 30);
  await dragTableBorder(view, 'row', 2, 40);
  const w = widths();
  const tall = height(2);
  check(view.dom.querySelector('.cm-table-widget table')?.classList.contains('has-widths') === true && w[1] > w[0] && tall > height(1) + 20, `dragged borders give stored sizes (${w.join('/')} px, row 2 ${tall} px)`);

  const insertNew = Math.round(120 * (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--zb-zoom')) || 1));
  check(await tableMenu(view, 1, 1, 'editor.table.insert_column_left'), 'the menu has Insert column left');
  const inserted = widths();
  check(near(inserted, [w[0], insertNew, w[1], w[2]]), `insert a column left of B: the new one gets the default width (${inserted.join('/')})`);
  key('z');
  await settle(() => isText() && columns() === 3);
  check(view.state.doc.toString() === text && near(widths(), w), `Ctrl+Z gives back the text and the widths (${widths().join('/')}, want ${w.join('/')})`);
  key('y');
  await settle(() => columns() === 4);
  check(near(widths(), [w[0], insertNew, w[1], w[2]]), `Ctrl+Y inserts the column again with its widths (${widths().join('/')})`);
  key('z');
  await settle(() => isText() && columns() === 3);

  await tableMenu(view, 1, 1, 'editor.table.delete_columns.one');
  check(near(widths(), [w[0], w[2]]), `delete column B: A and C keep their widths (${widths().join('/')})`);
  key('z');
  await settle(() => isText() && columns() === 3);
  check(view.state.doc.toString() === text && near(widths(), w), `Ctrl+Z of the delete gives back B and its width (${widths().join('/')}, want ${w.join('/')})`);

  await tableMenu(view, 2, 0, 'editor.table.delete_rows.one');
  key('z');
  await settle(() => isText() && view.dom.querySelectorAll('.cm-table-widget tr').length === 3);
  check(view.state.doc.toString() === text && Math.abs(height(2) - tall) <= 1, `Ctrl+Z of a deleted row gives back its height (${height(2)} px, want ${tall})`);

  // An agent adds a column in the middle: the widths stay with their headers.
  const agent = text.replace('| A | B | C |', '| A | X | B | C |').replace('| --- | --- | --- |', '| --- | --- | --- | --- |').replace('| a1 |', '| a1 | x1 |').replace('| a2 |', '| a2 | x2 |');
  disk.set(id, agent);
  send({ type: 'external', docId: id, text: agent });
  await settle(() => view.state.doc.toString() === agent && columns() === 4);
  check(view.state.doc.toString() === agent && near(widths(), [w[0], insertNew, w[1], w[2]]), `an agent's new column X: A, B and C keep their widths (${widths().join('/')})`);
  closeDoc(id);
  await settle();
  return out;
}
