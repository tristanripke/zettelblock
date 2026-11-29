// The tableWaysOutCheck group of the test page: npm run harness -- --only tableWaysOutCheck.
import { EditorView } from '@codemirror/view';
import { closeDoc, openDoc, settle, showDoc, view } from '../shell/tabs';

/**
 * The ways out of a table. Each lands below a blank line, so typed text does not become a row.
 */
export async function tableWaysOutCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  let n = 0;
  const load = async (text: string) => {
    const id = `out-doc-${Date.now() % 100000}-${++n}`;
    openDoc(id, text, `C:\\Out\\${id}.md`);
    showDoc(id);
    await settle(() => zb.active()?.view.state.doc.toString() === text);
    const view = zb.active()!.view;
    view.dispatch({ selection: { anchor: 0 } });
    await settle(() => !!view.dom.querySelector('.cm-table-widget td'));
    return { id, view };
  };
  const open = async (view: EditorView, r: number, c: number) => {
    const td = view.dom.querySelector<HTMLElement>(`.cm-table-widget [data-row="${r}"][data-col="${c}"]`)!;
    const b = td.getBoundingClientRect();
    td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.top + b.height / 2, button: 0 }));
    td.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.top + b.height / 2, button: 0 }));
    await settle(() => !!td.querySelector('.cm-content'));
    return td.querySelector<HTMLElement>('.cm-content');
  };
  const press = async (target: Element | null, key: string) => {
    target?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    await settle();
  };
  const type = (view: EditorView, s: string) => {
    const at = view.state.selection.main.head;
    view.dispatch({ changes: { from: at, insert: s }, selection: { anchor: at + s.length }, userEvent: 'input.type' });
  };
  const rows = (view: EditorView) => view.dom.querySelectorAll('.cm-table-widget tr').length;
  const table = '| A | B |\n| --- | --- |\n| 1 | 2 |';

  // Down from the last row of a table that ends the file: a blank line, then the cursor. Typing makes a paragraph.
  let { id, view } = await load(`# Out\n\n${table}`);
  await press(await open(view, 1, 1), 'ArrowDown');
  type(view, 'after');
  await settle();
  check(view.state.doc.toString() === `# Out\n\n${table}\n\nafter` && rows(view) === 2, `Down from the last row lands below a blank line, and typed text is a paragraph (${JSON.stringify(view.state.doc.toString().slice(-20))})`);
  closeDoc(id);

  // Down when a blank line and a paragraph follow: the cursor goes to the paragraph, the file does not change.
  ({ id, view } = await load(`${table}\n\nText below.\n`));
  await press(await open(view, 1, 0), 'ArrowDown');
  const head = view.state.selection.main.head;
  check(view.state.doc.toString() === `${table}\n\nText below.\n` && head === view.state.doc.toString().indexOf('Text below.'), 'with a blank line and text below, Down goes to the text and changes nothing');
  closeDoc(id);

  // Esc, then Esc again on the selected cell.
  ({ id, view } = await load(`# Out\n\n${table}`));
  const cell = await open(view, 1, 0);
  await press(cell, 'Escape');
  const widget = view.dom.querySelector<HTMLElement>('.cm-table-widget')!;
  const selected = !!widget.querySelector('.is-selected');
  await press(widget, 'Escape');
  check(selected && view.state.doc.toString().endsWith(`${table}\n\n`) && view.state.selection.main.head === view.state.doc.length && !view.dom.querySelector('.cm-table-widget .cm-editor'), 'Esc selects the cell, a second Esc leaves the table to a line below a blank line');
  closeDoc(id);

  // Enter in the last row adds a row. Enter in that empty row removes it and leaves the table.
  ({ id, view } = await load(`# Out\n\n${table}`));
  await press(await open(view, 1, 0), 'Enter');
  const added = rows(view);
  await press(view.dom.querySelector('.cm-table-widget .cm-content'), 'Enter');
  // The row edits write the table in its tidy form, so compare the shape: two rows, then a blank line, then the cursor.
  const left = view.state.doc.toString();
  check(added === 3 && rows(view) === 2 && /\| 1 +\| 2 +\|\n\n$/.test(left) && view.state.selection.main.head === left.length, `Enter adds a row, Enter in the empty new row removes it and leaves the table (rows ${added} then ${rows(view)}, ${JSON.stringify(left.slice(-16))})`);
  closeDoc(id);

  // A click below a table that ends the file.
  ({ id, view } = await load(`# Out\n\n${table}`));
  const below = view.dom.querySelector<HTMLElement>('.cm-table-widget')!.getBoundingClientRect();
  view.contentDOM.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: below.left + 40, clientY: below.bottom + 30, button: 0 }));
  await settle();
  check(view.state.doc.toString() === `# Out\n\n${table}\n\n` && view.state.selection.main.head === view.state.doc.length && !view.dom.querySelector('.cm-table-widget .cm-editor'), 'a click below a table at the end of the file puts the cursor on a new line below a blank line');
  closeDoc(id);

  // The safety net: typing or pasting on the empty line right under a table.
  ({ id, view } = await load(`${table}\n`));
  view.focus();
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  type(view, 'typed');
  await settle();
  const typed = view.state.doc.toString();
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: `${table}\n` }, selection: { anchor: table.length + 1 } });
  await settle();
  view.dispatch({ changes: { from: view.state.doc.length, insert: 'pasted' }, selection: { anchor: view.state.doc.length + 6 }, userEvent: 'input.paste' });
  await settle();
  const pasted = view.state.doc.toString();
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: `${table}\n` }, selection: { anchor: table.length + 1 } });
  await settle();
  type(view, '| 3 | 4 |');
  await settle();
  check(typed === `${table}\n\ntyped` && pasted === `${table}\n\npasted` && view.state.doc.toString() === `${table}\n| 3 | 4 |`, `typing or pasting right under a table gets a blank line first, a | row stays (${JSON.stringify([typed.slice(-8), pasted.slice(-9)])})`);
  closeDoc(id);
  await settle();
  return out;
}
