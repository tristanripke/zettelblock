// The tablePasteCheck group of the test page: npm run harness -- --only tablePasteCheck.
import { EditorView } from '@codemirror/view';
import { MAC } from '../env';
import { closeDoc, openDoc, settle, showDoc, view } from '../shell/tabs';

/**
 * A block of cells pastes cell by cell into a table, and becomes a new table on a normal line.
 */
export async function tablePasteCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const paste = (target: HTMLElement, text: string, html?: string) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    if (html) data.setData('text/html', html);
    target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  };
  const text = ['# Paste', '', '| A | B |', '| --- | --- |', '| 1 | 2 |', '', 'Before the end', '', 'Last line.', ''].join('\n');
  const id = `paste-doc-${Date.now() % 100000}`;
  openDoc(id, text, `C:\\Paste\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text);
  const view = zb.active()!.view;
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  const cell = (r: number, c: number) => view.dom.querySelector<HTMLElement>(`.cm-table-widget [data-row="${r}"][data-col="${c}"]`);
  await settle(() => !!cell(1, 1));
  const open = async (r: number, c: number) => {
    const td = cell(r, c)!;
    const b = td.getBoundingClientRect();
    td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.top + b.height / 2, button: 0 }));
    td.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.top + b.height / 2, button: 0 }));
    await settle(() => !!td.querySelector('.cm-content'));
    return td.querySelector<HTMLElement>('.cm-content');
  };
  const isText = () => view.state.doc.toString() === text;
  const key = (k: string) =>
    (document.activeElement ?? view.contentDOM).dispatchEvent(new KeyboardEvent('keydown', { key: k, code: `Key${k.toUpperCase()}`, ctrlKey: !MAC, metaKey: MAC, bubbles: true, cancelable: true }));
  const tableText = () => view.state.doc.toString().split('\n\nBefore')[0];

  // A spreadsheet block into the open cell (1, 0): three columns and two rows, so a column and a row are added.
  const c1 = await open(1, 0);
  if (c1) paste(c1, 'x\ty|z\tw\np\tq\tr\n');
  await settle(() => !isText());
  const t1 = tableText();
  check(t1.includes('| x ') && t1.includes('y\\|z') && t1.includes('| p ') && t1.includes('| r ') && view.dom.querySelectorAll('.cm-table-widget th').length === 3, `a spreadsheet block fills cells from the open cell, adds a column and a row, escapes the pipe (${JSON.stringify(t1.split('\n').slice(2))})`);
  key('z');
  await settle(isText);
  check(view.state.doc.toString() === text, 'one Ctrl+Z takes the whole paste back');

  // Comma-separated lines onto a selected cell (Esc in an open cell selects it).
  const c2 = await open(1, 1);
  c2?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settle(() => !!view.dom.querySelector('.cm-table-widget .is-selected'));
  const widget = view.dom.querySelector<HTMLElement>('.cm-table-widget')!;
  const selected = !!widget.querySelector('.is-selected');
  paste(widget, 'n1,n2\nn3,n4');
  await settle(() => !isText());
  const t2 = tableText();
  check(selected && /\| 1 +\| n1 +\| n2 +\|/.test(t2) && t2.includes('| n3 ') && t2.includes('| n4 '), `comma-separated lines fill from the selected cell (${JSON.stringify(t2.split('\n').slice(2))})`);
  key('z');
  await settle(isText);

  // An HTML table from a web page into a cell.
  const c3 = await open(1, 1);
  if (c3) paste(c3, 'h1 h2', '<table><tr><td>v1</td><td>v<br>2</td></tr></table>');
  await settle(() => !isText());
  check(/\| 1 +\| v1 +\| v<br>2 +\|/.test(tableText()), `an HTML table fills cells, a <br> stays a line break (${JSON.stringify(tableText().split('\n').slice(2))})`);
  key('z');
  await settle(isText);
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  view.contentDOM.blur();
  await settle();

  // On a normal line: a new table with a blank line around it.
  const at = view.state.doc.toString().indexOf('Before the end') + 'Before the end'.length;
  view.focus();
  view.dispatch({ selection: { anchor: at } });
  paste(view.contentDOM, 'Name\tAge\nAnn\t30\n');
  await settle(() => view.state.doc.toString().includes('Name'));
  const doc = view.state.doc.toString();
  check(doc.includes('Before the end\n\n| Name | Age |\n| ---- | --- |\n| Ann  | 30  |\n\nLast line.'), `a spreadsheet block on a normal line becomes a table with blank lines around it (${JSON.stringify(doc.slice(doc.indexOf('Before'), doc.indexOf('Last') + 5))})`);
  key('z');
  await settle(() => !view.state.doc.toString().includes('Name'));
  // One line, or sentences with commas, stay a normal paste.
  view.dispatch({ selection: { anchor: at } });
  paste(view.contentDOM, 'a\tb');
  await settle();
  paste(view.contentDOM, 'Hello, world\nAgain, here');
  await settle();
  const plain = view.state.doc.toString();
  check(!plain.includes('| a |') && !plain.includes('| Hello') && view.dom.querySelectorAll('.cm-table-widget').length === 1, 'one line of cells or sentences with commas stay a normal paste');
  closeDoc(id);
  await settle();
  return out;
}
