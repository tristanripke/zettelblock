// The tableTextMenuCheck group of the test page: npm run harness -- --only tableTextMenuCheck.
import { EditorView } from '@codemirror/view';
import { CATALOGS } from '../../src/i18n';
import { until } from '../kit';
import { closeDoc, openDoc, settle, showDoc, view } from '../shell/tabs';

/**
 * A right-click on selected text in an open cell shows the text menu, not the table menu. Elsewhere the table menu stays.
 */
export async function tableTextMenuCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const text = '# Menu\n\n| A | B |\n| --- | --- |\n| some words here | x |\n\nAfter.\n';
  const id = `textmenu-${Date.now() % 100000}`;
  openDoc(id, text, `C:\\Menu\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text);
  const view = zb.active()!.view;
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  await settle(() => !!view.dom.querySelector('.cm-table-widget [data-row="1"][data-col="0"]'));
  /** Click into a cell of the table widget, so its cell editor opens. */
  const clickCell = (td: HTMLElement) => {
    const b = td.getBoundingClientRect();
    td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.top + b.height / 2, button: 0 }));
    td.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.top + b.height / 2, button: 0 }));
  };
  const td = view.dom.querySelector<HTMLElement>('.cm-table-widget [data-row="1"][data-col="0"]')!;
  clickCell(td);
  await settle(() => !!td.querySelector('.cm-editor'));
  const cv = EditorView.findFromDOM(td.querySelector<HTMLElement>('.cm-editor')!)!;
  const labels = () => [...document.querySelectorAll<HTMLElement>('.zb-menu-item .zb-menu-label')].map((l) => l.textContent ?? '');
  /** Right-click at `pos` in the cell editor `cell`, and return the labels of the menu that opens. */
  const right = async (cell: EditorView, pos: number) => {
    const c = cell.coordsAtPos(pos)!;
    const target = document.elementFromPoint(c.left + 1, (c.top + c.bottom) / 2) ?? cell.contentDOM;
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: c.left + 1, clientY: (c.top + c.bottom) / 2, button: 2 }));
    await settle(() => labels().length > 0);
    const got = labels();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle(() => !document.querySelector('.zb-menu'));
    return got;
  };
  const copy = CATALOGS.en?.['ui.editmenu.copy'] ?? 'Copy';
  const insert = CATALOGS.en?.['editor.table.insert_row_above'] ?? 'Insert row above';
  cv.dispatch({ selection: { anchor: 0, head: 4 } });
  const onSelection = await right(cv, 2);
  check(onSelection.includes(copy) && !onSelection.includes(insert), `on selected text in a cell: the text menu (${onSelection.slice(0, 4).join(', ')})`);
  cv.dispatch({ selection: { anchor: 0, head: 4 } });
  const offSelection = await right(cv, 10);
  check(offSelection.includes(insert), `elsewhere in the cell: the table menu (${offSelection.slice(0, 2).join(', ')})`);
  cv.dispatch({ selection: { anchor: 6 } });
  const noSelection = await right(cv, 6);
  check(noSelection.includes(insert), 'with no selection: the table menu');
  closeDoc(id);
  await settle();

  // The same three right-clicks in a cell of a CSV tab. A CSV cell holds plain text, not markdown: its text menu
  // has no Format and no Insert submenu, and it offers the same items as a cell of a markdown table.
  const csvText = 'Name,Note\nAda,some words here\nBob,x\n';
  const csvId = `textmenu-csv-${Date.now() % 100000}`;
  const cellSelector = '.cm-table-widget [data-row="1"][data-col="1"]';
  openDoc(csvId, csvText, `C:\\Menu\\${csvId}.csv`);
  showDoc(csvId);
  const csvShown = await until(() => zb.active()?.view.state.doc.toString() === csvText && !!zb.active()?.view.dom.querySelector(cellSelector));
  const csvTd = zb.active()?.view.dom.querySelector<HTMLElement>(cellSelector);
  if (!csvShown || !csvTd) {
    check(false, 'CSV: the table view shows the cell "some words here"');
  } else {
    clickCell(csvTd);
    const cellOpen = await until(() => !!csvTd.querySelector('.cm-editor'));
    const csvCell = cellOpen ? EditorView.findFromDOM(csvTd.querySelector<HTMLElement>('.cm-editor')!) : null;
    if (!csvCell) {
      check(false, 'CSV: a click on the cell opens its cell editor');
    } else {
      const format = CATALOGS.en?.['ui.editmenu.format'] ?? 'Format';
      const insertMenu = CATALOGS.en?.['ui.editmenu.insert'] ?? 'Insert';
      csvCell.dispatch({ selection: { anchor: 0, head: 4 } });
      const csvOn = await right(csvCell, 2);
      check(csvOn.includes(copy) && !csvOn.includes(insert), `CSV, on selected text in a cell: the text menu (${csvOn.slice(0, 4).join(', ')})`);
      check(!csvOn.includes(format) && !csvOn.includes(insertMenu), 'CSV, on selected text in a cell: no Format and no Insert submenu');
      check(csvOn.join('|') === onSelection.join('|'), `CSV, on selected text in a cell: the same ${csvOn.length} items as in a markdown table cell`);
      csvCell.dispatch({ selection: { anchor: 0, head: 4 } });
      const csvOff = await right(csvCell, 10);
      check(csvOff.includes(insert), `CSV, elsewhere in the cell: the table menu (${csvOff.slice(0, 2).join(', ')})`);
      csvCell.dispatch({ selection: { anchor: 6 } });
      const csvNone = await right(csvCell, 6);
      check(csvNone.includes(insert), 'CSV, with no selection: the table menu');
    }
  }
  closeDoc(csvId);
  return out;
}
