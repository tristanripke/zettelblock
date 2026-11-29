// The tableHtmlCheck group of the test page: npm run harness -- --only tableHtmlCheck.
import { EditorView } from '@codemirror/view';
import { CATALOGS } from '../../src/i18n';
import { shellCall } from '../../src/ui/store';
import { closeDoc, openDoc, settle, showDoc, view } from '../shell/tabs';

/**
 * HTML inside table cells, with a whole HTML body in each cell. The drawn cell renders it, the cell editor and "Edit as markdown" show the
 * source, and Render HTML off shows the source everywhere. The text is made up.
 */
export async function tableHtmlCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const body = (lang: string) =>
    `<h2>Ideas ${lang}</h2><br><p>Looking for a gift? Start with the <a href="https://example.com/${lang}/classic">classic shoe</a> and go from there. ${'More words for a long cell. '.repeat(6)}</p><br><br><h2>For everyone ${lang}</h2><br><p>Something for <strong>each</strong> person.</p>`;
  const text = ['# Copy', '', '| Row | EN | DE |', '| --- | --- | --- |', '| 1 | Short value | Kurzer Wert |', `| 2 | ${body('en')} | ${body('de')} |`, '', 'After the table.', ''].join('\n');
  const id = `tablehtml-doc-${Date.now() % 100000}`;
  openDoc(id, text, `C:\\Html\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text);
  const view = zb.active()!.view;
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  const htmlCell = () => [...view.dom.querySelectorAll<HTMLElement>('.cm-table-widget td')].find((c) => c.textContent?.startsWith('Ideas en'));
  // The table is drawn with the HTML body rendered in its cell.
  await settle(() => !!htmlCell()?.querySelector('.cm-html-block.is-cell'));
  const td = htmlCell();
  const block = td?.querySelector<HTMLElement>('.cm-html-block.is-cell');
  const h2 = block?.querySelector<HTMLElement>('h2');
  check(!!block && block.querySelectorAll('h2').length === 2 && block.querySelectorAll('p').length === 2 && !!block.querySelector('br') && !/<\/?(h2|p|br|a)\b/.test(td?.textContent ?? ''), 'a drawn cell with an HTML body renders its headings, paragraphs and breaks');
  const style = h2 ? getComputedStyle(h2) : null;
  const cellSize = td ? parseFloat(getComputedStyle(td).fontSize) : 0;
  const lineHeading = view.dom.querySelector<HTMLElement>('.cm-line.cm-h1');
  check(
    !!style && parseFloat(style.fontSize) > cellSize * 1.15 && style.borderBottomStyle !== 'solid' && !!lineHeading && style.color === getComputedStyle(lineHeading).color && style.fontWeight === getComputedStyle(lineHeading).fontWeight,
    `a heading in a cell is a heading in the editor's look, scaled to the cell, with no rule under it (${style?.fontSize} for ${cellSize}px)`,
  );
  const link = block?.querySelector<HTMLElement>('.cm-rendered-link');
  check(link?.dataset.linkTarget === 'https://example.com/en/classic', 'a link in the cell keeps its target');
  check(!document.querySelector('.zb-outline') || ![...document.querySelectorAll('.zb-outline *')].some((e) => e.textContent?.includes('Ideas en')), 'a heading in a cell is no document heading');
  // The cell editor is the source: also when it opens from the table menu, without the keyboard focus.
  if (td) {
    const r = td.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, clientX: r.right - 6, clientY: r.top + 12, button: 0 };
    td.dispatchEvent(new MouseEvent('mousedown', at));
    td.dispatchEvent(new MouseEvent('mouseup', at));
    await settle(() => !!td.querySelector('.cm-editor'));
  }
  const ed = view.dom.querySelector<HTMLElement>('.cm-table-widget .cm-editor');
  const cv = ed ? EditorView.findFromDOM(ed) : null;
  check(!!cv && cv.state.doc.toString().startsWith('<h2>Ideas en</h2><br><p>') && !ed!.querySelector('.cm-br, .cm-html-block'), 'the cell editor shows the source of the cell, with no rendered break');
  cv?.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  view.contentDOM.blur();
  // The cell editor has closed and the cell is drawn again.
  await settle(() => !view.dom.querySelector('.cm-table-widget .cm-editor') && !!htmlCell());
  // Edit as markdown: the table source, with every tag as text.
  const sourceLine = () => [...view.contentDOM.querySelectorAll<HTMLElement>('.cm-line')].find((l) => l.textContent?.startsWith('| 2 |'));
  const tdAgain = htmlCell();
  if (tdAgain) {
    const r = tdAgain.getBoundingClientRect();
    tdAgain.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10, button: 2 }));
    await settle(() => !!document.querySelector('.zb-menu-item'));
    const label = CATALOGS.en?.['editor.table.edit_as_markdown'] ?? 'Edit as markdown';
    [...document.querySelectorAll<HTMLElement>('.zb-menu-item')].find((i) => i.querySelector('.zb-menu-label')?.textContent === label)?.click();
    await settle(() => !!sourceLine());
  }
  const rawLine = sourceLine();
  check(!!rawLine && !rawLine.querySelector('.cm-br') && (rawLine.textContent ?? '').includes('</h2><br><p>'), 'Edit as markdown shows the table source, <br> as text too');
  // Back to the drawn table, then Render HTML off.
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  view.contentDOM.blur();
  await settle();
  closeDoc(id);
  await settle();
  openDoc(id, text, `C:\\Html\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text && !!zb.active()?.view.dom.querySelector('.cm-table-widget td'));
  await shellCall('updateSettings', { renderHtml: false });
  const sourceCell = () => [...zb.active()!.view.dom.querySelectorAll<HTMLElement>('.cm-table-widget td')].find((c) => c.textContent?.startsWith('<h2>Ideas en'));
  await settle(() => !!sourceCell());
  const offCell = sourceCell();
  check(!!offCell && !offCell.querySelector('.cm-html-block, br, h2'), 'with Render HTML off, the cell shows its source');
  await shellCall('updateSettings', { renderHtml: true });
  await settle();
  closeDoc(id);
  await settle();
  return out;
}
