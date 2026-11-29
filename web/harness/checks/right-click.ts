// The rightClickCheck group of the test page: npm run harness -- --only rightClickCheck.
import { EditorView } from '@codemirror/view';
import { CATALOGS } from '../../src/i18n';
import { paneOfTab } from '../../src/panes';
import { shellCall } from '../../src/ui/store';
import { MAC, TAURI } from '../env';
import { $ } from '../kit';
import { active, fakeTree } from '../shell/state';
import { closeDoc, newUntitled, openDoc, openSample, resetFakePanes, settle, setViewMode, showDoc, syncFakeTree } from '../shell/tabs';

/**
 * Right-click menus as in a release build. A right-click on selected text opens the editor menu, not only the format toolbar. A release build of the Tauri shell calls preventDefault on every contextmenu
 * event in the capture phase (shell-tauri/app/src/lib.rs), and this check does the same. Then a right-click
 * opens the editor menu with and without a selection, on a link, and in plain text view, and the table
 * menu in a table cell. The format toolbar stays hidden while a menu is open, and the selection stays.
 */
export async function rightClickCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  if (!TAURI) {
    check(true, 'no chrome row: the native menu stays (skipped)');
    return out;
  }
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined; formatBar: { visible: boolean } } }).zettelblock;
  const release = (e: Event) => e.preventDefault();
  document.addEventListener('contextmenu', release, true);
  const labels = () => [...document.querySelectorAll('.zb-menu .zb-menu-label')].map((l) => l.textContent ?? '');
  const menus = () => document.querySelectorAll('.zb-menu').length;
  const menu = () => document.querySelector('.zb-menu:not(.zb-submenu)');
  // The tab with this id shows, and the element of a tab.
  const shows = (id: string) => !!zb.active()?.view.dom.closest(`.zb-view[data-doc-id="${id}"]`);
  const host = (id: string) => document.querySelector<HTMLElement>(`.zb-view[data-doc-id="${id}"]`);
  const closeMenus = async () => {
    const open = menus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    // Esc closes the innermost open menu.
    await settle(() => open === 0 || menus() < open);
  };
  // The events of a right-click on Windows: press, release, then contextmenu.
  const rightClickAt = async (x: number, y: number) => {
    const target = document.elementFromPoint(x, y) ?? document.body;
    const old = menu();
    const o = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2, pointerId: 1, pointerType: 'mouse' };
    target.dispatchEvent(new PointerEvent('pointerdown', { ...o, buttons: 2 }));
    target.dispatchEvent(new MouseEvent('mousedown', { ...o, buttons: 2 }));
    target.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0 }));
    target.dispatchEvent(new MouseEvent('mouseup', { ...o, buttons: 0 }));
    target.dispatchEvent(new MouseEvent('contextmenu', { ...o, buttons: 0 }));
    // A new menu shows: each right-click builds its own, the spelling menu after the Shell's suggestions.
    await settle(() => !!menu() && menu() !== old);
    return target;
  };
  const show = async (v: EditorView, pos: number) => {
    v.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
    await settle();
    v.coordsAtPos(0);
    const c = v.coordsAtPos(pos)!;
    return { x: c.left + 3, y: (c.top + c.bottom) / 2 };
  };
  try {
    openSample('sample');
    await settle(() => shows('sample'));
    setViewMode('markdown', 'sample');
    await settle(() => host('sample')?.dataset.mode === 'markdown');
    const v = zb.active()!.view;
    const doc = v.state.doc.toString();

    // A selection in a paragraph.
    const para = doc.indexOf('Text can be');
    v.focus();
    v.dispatch({ selection: { anchor: para, head: para + 8 } });
    const p1 = await show(v, para + 3);
    await rightClickAt(p1.x, p1.y);
    const l1 = labels();
    check(l1.includes('Cut') && l1.includes('Format') && l1.includes('Select all'), `with a selection, the editor menu opens (${l1.slice(0, 5).join(', ')})`);
    check(!zb.formatBar.visible, 'the format toolbar is hidden while the menu is open');
    check(v.state.selection.main.from === para && v.state.selection.main.to === para + 8, 'the selection stays');
    const menuBox = document.querySelector('.zb-menu')?.getBoundingClientRect();
    check(!!menuBox && Math.abs(menuBox.left - p1.x) < 8, 'the menu opens at the pointer');
    await closeMenus();

    // No selection.
    v.dispatch({ selection: { anchor: para + 2 } });
    const p2 = await show(v, para + 2);
    await rightClickAt(p2.x, p2.y);
    check(labels().includes('Cut') && labels().includes('Paste') && !labels().includes('Spelling'), 'without a selection, the editor menu opens, with no spelling entries on a correct word');
    await closeMenus();

    // On a link label.
    const link = doc.indexOf('[markdown link]') + 3;
    v.dispatch({ selection: { anchor: doc.indexOf('A [markdown link]') } });
    const p3 = await show(v, link);
    await rightClickAt(p3.x, p3.y);
    check(labels().includes('Cut'), 'on a link, the editor menu opens');
    await closeMenus();

    // A table cell: the table menu. The editor draws the table when it comes into view.
    await show(v, doc.indexOf('| Links |'));
    await settle(() => !!document.querySelector('.cm-table-widget td'));
    const cell = document.querySelector<HTMLElement>('.cm-table-widget td');
    if (cell) {
      cell.scrollIntoView({ block: 'center' });
      await settle();
      const r = cell.getBoundingClientRect();
      await rightClickAt(r.left + 6, r.top + r.height / 2);
      check(labels().includes('Insert row above'), `in a table cell, the table menu opens (${labels().slice(0, 3).join(', ')})`);
      await closeMenus();
    } else check(false, 'the sample has a table');

    // A right-click on an underlined word
    // opens the spelling menu, with the suggestions at the top, also when the Shell prevents the event first (as
    // the release build does: then CodeMirror's own handlers do not run).
    // The top 3 suggestions, a Spelling submenu, a divider, the editor menu.
    const lang = () => (document.documentElement.lang === 'de' ? 'de' : 'en');
    const word = (key: string, english: string) => CATALOGS[lang()]?.[key] ?? english;
    const spellFirst = async (root: () => Element | null | undefined, where: string, extra?: (l: string[]) => boolean) => {
      // The spell check underlines the word within 2 s.
      await settle(() => !!root()?.querySelector('.cm-spell'), 2000);
      const mark = root()?.querySelector<HTMLElement>('.cm-spell') ?? null;
      if (!mark) {
        check(false, `${where}: a misspelled word is underlined`);
        return null;
      }
      mark.scrollIntoView({ block: 'center' });
      await settle();
      const r = mark.getBoundingClientRect();
      await rightClickAt(r.left + Math.min(4, r.width / 2), r.top + r.height / 2);
      const l = labels();
      const sep = document.querySelector('.zb-menu .zb-menu-item[data-submenu]')?.nextElementSibling?.classList.contains('zb-menu-sep');
      check(
        l.slice(0, 4).join() === ['the', 'tea', 'ten', word('spell.spell.spelling', 'Spelling')].join() && !!sep && l[4] === word('ui.editmenu.undo', 'Undo') && l.includes(word('ui.editmenu.select_all', 'Select all')) && !zb.formatBar.visible && (extra?.(l) ?? true),
        `${where}: the spelling menu opens - 3 suggestions, Spelling, then the editor menu, with no format toolbar (${l.slice(0, 6).join(', ')}; toolbar ${zb.formatBar.visible})`,
      );
      return l;
    };
    /** Open the Spelling submenu of the open menu, and give its labels. */
    const spellingSub = async () => {
      document.querySelector<HTMLButtonElement>('.zb-menu .zb-menu-item[data-submenu]')?.click();
      await settle(() => !!document.querySelector('.zb-submenu .zb-menu-label'));
      return [...document.querySelectorAll('.zb-submenu .zb-menu-label')].map((s) => s.textContent ?? '');
    };
    const spellDoc = `spell-doc-${Date.now() % 100000}`;
    openDoc(spellDoc, 'A line with teh word.\n\n| A | B |\n| --- | --- |\n| teh | x |\n', `C:\\Spell\\${spellDoc}.md`);
    showDoc(spellDoc);
    await settle(() => shows(spellDoc));
    const sv = () => zb.active()!.view;
    sv().dispatch({ selection: { anchor: 0 }, effects: EditorView.scrollIntoView(0) });
    await spellFirst(() => sv().contentDOM.querySelector('.cm-line'), 'in a markdown tab', (l) => l.includes('Cut') && !l.includes('Add to dictionary'));
    const sub = await spellingSub();
    check(sub.join() === 'the,tea,ten,Add to dictionary,Ignore,Spell check…', `the Spelling submenu: all suggestions, Add to dictionary, Ignore, Spell check (${sub.join(', ')})`);
    await closeMenus();
    await closeMenus();
    await spellFirst(() => sv().contentDOM.querySelector('.cm-line'), 'in a markdown tab, again');
    const before = sv().state.doc.toString();
    [...document.querySelectorAll<HTMLElement>('.zb-menu .zb-menu-item')].find((i) => i.querySelector('.zb-menu-label')?.textContent === 'the')?.click();
    await settle(() => sv().state.doc.toString() !== before && !document.querySelector('.zb-menu'));
    const after = sv().state.doc.toString();
    check(after.startsWith('A line with the word.') && before !== after && !document.querySelector('.zb-menu'), 'a suggestion replaces the word');
    sv().focus();
    sv().contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: !MAC, metaKey: MAC, bubbles: true, cancelable: true }));
    await settle(() => sv().state.doc.toString() !== after);
    check(sv().state.doc.toString() === before, 'the replacement is a user edit: Ctrl+Z takes it back');
    await closeMenus();
    // A table cell: drawn, then as the cell editor.
    await spellFirst(() => sv().dom.querySelector('.cm-table-widget'), 'in a drawn table cell');
    await closeMenus();
    await spellFirst(() => sv().dom.querySelector('.cm-table-widget .cm-editor'), 'in the cell editor of a table');
    await closeMenus();
    // An untitled tab, in a lower pane, in German.
    newUntitled();
    const sheet = active;
    await settle(() => shows(sheet));
    sv().dispatch({ changes: { from: 0, insert: 'Noch einmal teh hier.' } });
    await spellFirst(() => sv().contentDOM, 'in an untitled tab');
    await spellingSub();
    const settings = (window as unknown as { zettelblock: { settings: { isOpen: boolean; toggle(): void } } }).zettelblock.settings;
    [...document.querySelectorAll<HTMLButtonElement>('.zb-submenu .zb-menu-item')].find((b) => b.querySelector('.zb-menu-label')?.textContent === 'Spell check…')?.click();
    await settle(() => settings.isOpen);
    check(settings.isOpen && document.querySelector('[data-section="spell"]')?.getAttribute('aria-current') === 'page', 'Spell check… opens Settings at the spelling section');
    if (settings.isOpen) settings.toggle();
    await settle(() => !settings.isOpen);
    await closeMenus();
    syncFakeTree();
    if (paneOfTab(fakeTree, sheet)!.tabIds.length > 1) await shellCall('paneMoveTab', { tabId: sheet, paneId: paneOfTab(fakeTree, sheet)!.id, side: 'bottom' });
    // The page has the new layout of the panes.
    await settle();
    showDoc(sheet);
    await settle(() => shows(sheet));
    check(!!document.querySelector('.zb-pane-bar:not([hidden])')?.querySelector(`.zb-tab[data-tab="${sheet}"]`), 'the untitled tab is in a lower pane');
    await spellFirst(() => sv().contentDOM, 'in a lower pane');
    await closeMenus();
    await shellCall('updateSettings', { language: 'de' });
    await settle(() => document.documentElement.lang === 'de');
    const addDe = CATALOGS.de?.['spell.spell.add_to_dictionary'] ?? 'Add to dictionary';
    await spellFirst(() => sv().contentDOM, 'in German');
    const subDe = await spellingSub();
    check(subDe.includes(addDe), `in German the Spelling submenu has "${addDe}" (${subDe.join(', ')})`);
    await closeMenus();
    await closeMenus();
    await shellCall('updateSettings', { language: 'system' });
    await settle(() => document.documentElement.lang !== 'de');
    sv().dispatch({ changes: { from: 0, to: sv().state.doc.length, insert: '' } });
    await settle();
    await shellCall('closeTab', { tabId: sheet });
    resetFakePanes();
    await settle(() => !host(sheet));
    closeDoc(spellDoc);
    await settle(() => !host(spellDoc));
    showDoc('sample');
    await settle(() => shows('sample'));

    // Plain text view: the editor menu without Format.
    setViewMode('plain', 'sample');
    await settle(() => host('sample')?.dataset.mode === 'plain');
    const pv = zb.active()!.view;
    pv.focus();
    const p5 = await show(pv, para + 2);
    await rightClickAt(p5.x, p5.y);
    check(labels().includes('Cut') && !labels().includes('Format'), 'in plain text view, the editor menu opens without Format');
    await closeMenus();
    setViewMode('markdown', 'sample');
    await settle(() => host('sample')?.dataset.mode === 'markdown');
  } finally {
    document.removeEventListener('contextmenu', release, true);
  }
  $('shell-test').textContent = out.join('\n');
  return out;
}
