// The tableLongWordCheck group of the test page: npm run harness -- --only tableLongWordCheck.
import { EditorView } from '@codemirror/view';
import { closeDoc, openDoc, settle, showDoc, view } from '../shell/tabs';

/**
 * A long word with no spaces in an open cell wraps inside the cell. With the widths held while editing, it ran
 * out of the column and over the next cells. Typed and pasted, in a small table with empty columns.
 */
export async function tableLongWordCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const word = 'abcdefgh'.repeat(10);
  const text = ['# Long word', '', '|  |  |  | Header |', '| --- | --- | --- | --- |', '|  |  |  | ab |', '|  |  |  | cd |', '', 'After the table.', ''].join('\n');
  const id = `longword-doc-${Date.now() % 100000}`;
  openDoc(id, text, `C:\\Long\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text);
  const view = zb.active()!.view;
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  const cellOf = (row: number, col: number) => view.dom.querySelector<HTMLElement>(`.cm-table-widget td[data-row="${row}"][data-col="${col}"]`);
  // The table is drawn and holds its measured column widths.
  await settle(() => !!cellOf(2, 3) && view.dom.querySelector('.cm-table-widget table')?.classList.contains('is-held') === true);
  const scroller = () => view.dom.querySelector<HTMLElement>('.cm-table-scroll')!;
  const open = async (row: number) => {
    const td = cellOf(row, 3);
    if (!td) return null;
    const r = td.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, clientX: r.right - 6, clientY: r.top + r.height / 2, button: 0 };
    td.dispatchEvent(new MouseEvent('mousedown', at));
    td.dispatchEvent(new MouseEvent('mouseup', at));
    await settle(() => !!td.querySelector('.cm-editor'));
    const ed = td.querySelector<HTMLElement>('.cm-editor');
    return ed ? EditorView.findFromDOM(ed) : null;
  };
  /** The open cell keeps its text inside the cell: one layer of text, no overflow, the column lined up with its header. */
  const inside = (row: number, how: string, fits: boolean) => {
    const td = cellOf(row, 3)!;
    const th = view.dom.querySelector<HTMLElement>('.cm-table-widget th[data-col="3"]')!;
    const cell = td.getBoundingClientRect();
    const head = th.getBoundingClientRect();
    const content = td.querySelector<HTMLElement>('.cm-content')!.getBoundingClientRect();
    const layers = td.firstElementChild!.children.length;
    const s = scroller();
    check(
      content.right <= cell.right + 0.5 && content.left >= cell.left - 0.5 && layers === 1 && Math.abs(head.left - cell.left) < 0.5 && Math.abs(head.right - cell.right) < 0.5 && (!fits || s.scrollWidth <= s.clientWidth + 1),
      `${how}: the long word wraps inside the open cell (text ${Math.round(content.left)} to ${Math.round(content.right)}, cell ${Math.round(cell.left)} to ${Math.round(cell.right)}, ${layers} layer, box ${s.scrollWidth}/${s.clientWidth})`,
    );
  };

  // Typed, one key at a time.
  const typed = await open(1);
  if (typed) {
    for (const ch of word) {
      const at = typed.state.selection.main.head;
      typed.dispatch({ changes: { from: at, insert: ch }, selection: { anchor: at + 1 }, userEvent: 'input.type', scrollIntoView: true });
    }
    await settle();
    // The table fitted its box before, and the held widths keep it so.
    inside(1, 'typed', true);
  } else check(false, 'a click opens the cell editor');

  // Pasted, in the next row.
  const pasted = await open(2);
  if (pasted) {
    const data = new DataTransfer();
    data.setData('text/plain', word);
    pasted.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    await settle(() => pasted.state.doc.toString().includes(word));
    check(pasted.state.doc.toString().includes(word), 'the paste reaches the cell');
    // The widths stay as measured, so the table still fits its box.
    inside(2, 'pasted', true);
  } else check(false, 'a click opens the second cell editor');

  // Closed: the drawn cells show the word once, inside their cells.
  pasted?.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  view.contentDOM.blur();
  // Both cell editors have closed.
  await settle(() => [1, 2].every((r) => !!cellOf(r, 3) && !cellOf(r, 3)!.querySelector('.cm-editor')));
  const drawn = [1, 2].map((r) => {
    const td = cellOf(r, 3)!;
    const content = td.firstElementChild as HTMLElement;
    return { ok: !td.querySelector('.cm-editor') && content.textContent === (r === 1 ? 'ab' : 'cd') + word && content.getBoundingClientRect().right <= td.getBoundingClientRect().right + 0.5, td };
  });
  const head = view.dom.querySelector<HTMLElement>('.cm-table-widget th[data-col="3"]')!.getBoundingClientRect();
  check(
    drawn.every((d) => d.ok) && drawn.every((d) => Math.abs(d.td.getBoundingClientRect().right - head.right) < 0.5),
    `after leaving the cell, each drawn cell shows the word once and inside its column (${drawn.map((d) => `${Math.round(d.td.getBoundingClientRect().width)} px "${(d.td.firstElementChild as HTMLElement).textContent?.slice(0, 12)}..." right ${Math.round((d.td.firstElementChild as HTMLElement).getBoundingClientRect().right)}/${Math.round(d.td.getBoundingClientRect().right)}`).join(', ')})`,
  );
  closeDoc(id);
  await settle();
  return out;
}
