// Helpers that the table check groups share: drag a border of a table, and run an item of the table menu.
import { EditorView } from '@codemirror/view';
import { CATALOGS } from '../../src/i18n';
import { settle } from '../shell/tabs';

/** Drag the right border of column `col` (or the bottom border of row `row`) of the first drawn table by `delta` px. */
export async function dragTableBorder(view: EditorView, kind: 'col' | 'row', index: number, delta: number) {
  const widget = view.dom.querySelector<HTMLElement>('.cm-table-widget')!;
  const gutter = widget.querySelector<HTMLElement>('.cm-table-gutter')!;
  const ths = [...widget.querySelectorAll<HTMLElement>('th')];
  const trs = [...widget.querySelectorAll<HTMLElement>('tr')];
  const x = kind === 'col' ? ths[index].getBoundingClientRect().right - 1 : ths[0].getBoundingClientRect().left + 12;
  const y = kind === 'col' ? ths[index].getBoundingClientRect().top + 8 : trs[index].getBoundingClientRect().bottom - 1;
  gutter.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
  const zone = widget.querySelector<HTMLElement>(kind === 'col' ? '.cm-table-resize-col' : '.cm-table-resize-row')!;
  // The hover shows the resize zone of that border.
  await settle(() => zone.classList.contains('is-visible'));
  zone.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
  const to = { clientX: kind === 'col' ? x + delta : x, clientY: kind === 'row' ? y + delta : y };
  document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, ...to, buttons: 1 }));
  document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, ...to, button: 0 }));
  // The drag has ended.
  await settle(() => !document.body.classList.contains('zb-table-resizing'));
}

/** Run a table menu item on the cell at (row, col) of the first drawn table. */
export async function tableMenu(view: EditorView, row: number, col: number, key: string) {
  const td = view.dom.querySelector<HTMLElement>(`.cm-table-widget [data-row="${row}"][data-col="${col}"]`)!;
  const r = td.getBoundingClientRect();
  td.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 8, clientY: r.top + 8, button: 2 }));
  await settle(() => !!document.querySelector('.zb-menu-item'));
  const label = CATALOGS.en?.[key] ?? key;
  const item = [...document.querySelectorAll<HTMLElement>('.zb-menu-item')].find((i) => i.querySelector('.zb-menu-label')?.textContent === label);
  item?.click();
  // The click closes the menu and runs the item.
  await settle(() => !item?.isConnected);
  return !!item;
}
