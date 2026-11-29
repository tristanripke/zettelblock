// The contextMenuCheck group of the test page: npm run harness -- --only contextMenuCheck.
import { EditorView } from '@codemirror/view';
import { MAC, TAURI } from '../env';
import { $ } from '../kit';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';

/**
 * The new items of the editor menu:
 * Undo and Redo, Paste as plain text, Copy as rich text, Find selection, the link items, and Insert.
 */
export async function contextMenuCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  if (!TAURI) {
    check(true, 'no chrome row: the native menu stays (skipped)');
    return out;
  }
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  openDoc('menu-check', 'one **two** three\n\nsee [site](https://zettelblock.app) here\n\nfind me and find me again\n', null, 'markdown');
  showDoc('menu-check');
  const host = () => document.querySelector('.zb-view[data-doc-id="menu-check"]');
  await settle(() => !!zb.active()?.view.dom.closest('.zb-view[data-doc-id="menu-check"]'));
  const v = zb.active()!.view;
  const text = () => v.state.doc.toString();
  const at = (s: string) => text().indexOf(s);
  const items = () => [...document.querySelectorAll<HTMLButtonElement>('.zb-menu-item')];
  const item = (label: string) => items().find((b) => b.querySelector('.zb-menu-label')?.textContent === label) ?? null;
  const menu = () => document.querySelector('.zb-menu:not(.zb-submenu)');
  const open = async (pos: number) => {
    v.coordsAtPos(0);
    const c = v.coordsAtPos(pos)!;
    const target = document.elementFromPoint(c.left + 2, (c.top + c.bottom) / 2) ?? v.contentDOM;
    const old = menu();
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: c.left + 2, clientY: (c.top + c.bottom) / 2, button: 2 }));
    // A new menu shows: each right-click builds its own.
    await settle(() => !!menu() && menu() !== old);
  };
  const close = async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle(() => !document.querySelector('.zb-menu'));
  };
  // Record what a copy puts on the clipboard. A scripted click is no user action, so the browser would
  // not fire the copy event: the check plays the browser's part and reads what the page wrote.
  const copied = async (run: () => void) => {
    const data: Record<string, string> = {};
    const exec = document.execCommand.bind(document);
    document.execCommand = (command: string) => {
      if (command !== 'copy') return exec(command);
      const dt = new DataTransfer();
      document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true }));
      for (const format of dt.types) data[format] = dt.getData(format);
      return true;
    };
    try {
      run();
      // The page has written to the clipboard.
      await settle(() => Object.keys(data).length > 0);
    } finally {
      document.execCommand = exec;
    }
    return data;
  };
  try {
    v.focus();
    // Undo and Redo.
    await open(1);
    check(item('Undo')?.disabled === true && item('Redo')?.disabled === true, 'Undo and Redo are off with nothing to take back');
    await close();
    v.dispatch({ changes: { from: 0, insert: 'NEW ' } });
    await open(1);
    check(item('Undo')?.disabled === false, 'after an edit, Undo is on');
    item('Undo')?.click();
    await settle(() => !text().startsWith('NEW '));
    check(!text().startsWith('NEW '), 'Undo takes the edit back');
    await open(1);
    item('Redo')?.click();
    await settle(() => text().startsWith('NEW '));
    check(text().startsWith('NEW '), 'Redo does it again');
    v.dispatch({ changes: { from: 0, to: 4, insert: '' } });

    // Copy as rich text: HTML and plain text on the clipboard.
    v.dispatch({ selection: { anchor: 0, head: at(' three') + 6 } });
    await open(2);
    const rich = await copied(() => item('Copy as rich text')?.click());
    check(rich['text/html'] === '<p>one <strong>two</strong> three</p>' && rich['text/plain'] === 'one **two** three', `Copy as rich text puts HTML and the markdown on the clipboard (${rich['text/html'] ?? 'none'})`);

    // Paste as plain text.
    const end = text().length;
    v.dispatch({ selection: { anchor: end } });
    await open(1);
    check(!!item('Paste as plain text') && item('Paste as plain text')?.querySelector('.zb-menu-hint')?.textContent === (MAC ? 'Cmd+Shift+V' : 'Ctrl+Shift+V'), 'Paste as plain text shows its chord');
    item('Paste as plain text')?.click();
    // The page reads the clipboard through the Shell, then pastes.
    await settle(() => text().endsWith('Text from the fake clipboard'));
    check(text().endsWith('Text from the fake clipboard'), 'Paste as plain text inserts the text of the clipboard');
    v.dispatch({ changes: { from: end, to: text().length, insert: '' } });

    // Find selection.
    const first = at('find me');
    v.dispatch({ selection: { anchor: first, head: first + 7 } });
    await open(first + 2);
    item('Find selection')?.click();
    await settle(() => document.querySelector<HTMLInputElement>('.zb-find input')?.value === 'find me');
    const field = document.querySelector<HTMLInputElement>('.zb-find input');
    const sel = v.state.selection.main;
    check(field?.value === 'find me' && sel.from === text().indexOf('find me', first + 1), `Find selection opens Find with the text and goes to the next match (${field?.value}, ${sel.from})`);
    field?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle(() => !document.querySelector('.zb-find'));

    // The link items.
    v.dispatch({ selection: { anchor: 0 } });
    await open(at('[site]') + 2);
    const linkLabels = ['Open link', 'Copy link address', 'Edit link…', 'Remove link'];
    check(linkLabels.every((l) => !!item(l)), 'on a link, the menu has Open link, Copy link address, Edit link and Remove link');
    const address = await copied(() => item('Copy link address')?.click());
    check(address['text/plain'] === 'https://zettelblock.app', 'Copy link address copies the address');
    await open(at('[site]') + 2);
    item('Edit link…')?.click();
    await settle(() => !!document.querySelector('[data-fk="link:url"]'));
    const url = document.querySelector<HTMLInputElement>('[data-fk="link:url"]');
    check(url?.value === 'https://zettelblock.app' && document.activeElement === url, 'Edit link opens the link popup in its edit form');
    url?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle(() => !document.querySelector('[data-fk="link:url"]'));
    await open(at('[site]') + 2);
    item('Remove link')?.click();
    await settle(() => text().includes('see site here'));
    check(text().includes('see site here'), 'Remove link keeps the text');
    await open(at('one') + 1);
    check(!item('Open link'), 'without a link, the link items do not show');
    await close();

    // Insert: a horizontal rule, a table, a code block.
    const insert = async (label: string) => {
      v.dispatch({ selection: { anchor: text().length } });
      await open(at('find me') + 1);
      item('Insert')?.click();
      await settle(() => !!item(label));
      const before = text();
      item(label)?.click();
      await settle(() => text() !== before);
    };
    await insert('Horizontal rule');
    check(/\n---\n$/.test(text()), 'Insert, Horizontal rule adds a rule at the cursor');
    await insert('Table');
    check(text().includes('| --- | --- |'), 'Insert, Table adds a table');
    await insert('Code block');
    check(/```\n\n```\n$/.test(text()), 'Insert, Code block adds a code block with the cursor inside');
  } finally {
    await close();
    closeDoc('menu-check');
    await settle(() => !host());
  }
  $('shell-test').textContent = out.join('\n');
  return out;
}
