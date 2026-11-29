// The tableFixedWidthCheck group of the test page: npm run harness -- --only tableFixedWidthCheck.
import { EditorView } from '@codemirror/view';
import { tableMenu } from './table-helpers';
import { closeDoc, openDoc, settle, showDoc, view } from '../shell/tabs';

/**
 * Column widths are measured once when a table is drawn, then fixed. Words over 30 characters break inside their column and do not widen it, normal words
 * stay whole.
 */
export async function tableFixedWidthCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const url = `https://example.com/${'a-long-path-segment/'.repeat(8)}end?query=1`;
  const code = `const_value_name_${'that_keeps_going_'.repeat(4)}end`;
  const sentence = 'A normal sentence with ordinary words that wraps nicely between them and never inside one';
  const text = ['# Fixed', '', '| Name | Notes |', '| --- | --- |', '| a | short |', '| b | x |', '', '| Item | Value |', '| --- | --- |', `| url | ${url} |`, `| code | \`${code}\` |`, `| text | ${sentence} |`, '', 'After the tables.', ''].join('\n');
  const id = `fixed-doc-${Date.now() % 100000}`;
  openDoc(id, text, `C:\\Fixed\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text);
  const view = zb.active()!.view;
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  const tables = () => [...view.dom.querySelectorAll<HTMLElement>('.cm-table-widget')];
  const held = (t: HTMLElement | undefined) => t?.querySelector('table')?.classList.contains('is-held') === true;
  // Both tables are drawn and have measured their column widths.
  await settle(() => tables().length === 2 && tables().every(held));
  const widths = (t: HTMLElement) => [...t.querySelectorAll<HTMLElement>('th')].map((th) => Math.round(th.getBoundingClientRect().width));
  const near = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= 1);

  // Typing a long text into a cell and leaving it keeps the widths.
  const first = tables()[0];
  const before = widths(first);
  const td = first.querySelector<HTMLElement>('td[data-row="1"][data-col="1"]')!;
  const r = td.getBoundingClientRect();
  td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: r.right - 4, clientY: r.top + r.height / 2, button: 0 }));
  td.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: r.right - 4, clientY: r.top + r.height / 2, button: 0 }));
  await settle(() => !!first.querySelector('.cm-editor'));
  const ed = first.querySelector<HTMLElement>('.cm-editor');
  const cv = ed ? EditorView.findFromDOM(ed) : null;
  if (cv) {
    const more = ' and then many more words to make this cell much longer than its column was'.repeat(3);
    cv.dispatch({ changes: { from: cv.state.doc.length, insert: more }, selection: { anchor: cv.state.doc.length + more.length }, userEvent: 'input.type' });
    await settle();
  }
  const typing = widths(first);
  cv?.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  view.contentDOM.blur();
  // The cell editor has closed and the table holds its widths.
  await settle(() => !!tables()[0] && !tables()[0].querySelector('.cm-editor') && held(tables()[0]));
  const after = widths(tables()[0]);
  check(!!cv && near(before, typing) && near(before, after), `typing a long text and leaving the cell keeps the measured widths (${before.join('/')}, typing ${typing.join('/')}, after ${after.join('/')})`);

  // A URL and a long code word break inside the Value column. The table fits its box.
  const second = tables()[1];
  const box = second.querySelector<HTMLElement>('.cm-table-scroll')!;
  const cells = [...second.querySelectorAll<HTMLElement>('td[data-col="1"]')];
  const inside = cells.every((c) => (c.firstElementChild as HTMLElement).getBoundingClientRect().right <= c.getBoundingClientRect().right + 0.5);
  const lineHeight = parseFloat(getComputedStyle(cells[0]).lineHeight) || 20;
  check(
    box.scrollWidth <= box.clientWidth + 1 && inside && cells[0].getBoundingClientRect().height > lineHeight * 2 && cells[1].getBoundingClientRect().height > lineHeight * 1.5,
    `a URL and a long code word break inside their column, the table fits its box (box ${box.scrollWidth}/${box.clientWidth}, URL cell ${Math.round(cells[0].getBoundingClientRect().height)} px)`,
  );
  // Normal words stay whole: each word of the sentence is on one line.
  const textNode = [...cells[2].querySelectorAll('*'), cells[2]].flatMap((e) => [...e.childNodes]).find((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.includes('ordinary')) as Text | undefined;
  let broken = '';
  if (textNode) {
    const s = textNode.textContent ?? '';
    for (const m of s.matchAll(/\S+/g)) {
      const range = document.createRange();
      range.setStart(textNode, m.index!);
      range.setEnd(textNode, m.index! + m[0].length);
      if (range.getClientRects().length > 1) broken += `${m[0]} `;
    }
  }
  check(!!textNode && broken === '', `the normal sentence keeps every word whole${broken ? ` (broken: ${broken})` : ''}`);
  // Adding a row measures again, and the table stays fixed.
  await tableMenu(view, 1, 0, 'editor.table.insert_row_below');
  check(tables()[0].querySelector('table')?.classList.contains('is-held') === true, 'after Insert row below the widths are measured again and fixed');
  closeDoc(id);
  await settle();
  return out;
}
