// The menusAndDialogsCheck group of the test page: npm run harness -- --only menusAndDialogsCheck.
import { ui } from '../../src/ui/store';
import { EMBED, MAC, NO_HOST, PRESET, SHELL_KIND, TAURI } from '../env';
import { $, type EditorViewLike, until } from '../kit';
import { active, fakeUntitled, order, windowNote } from '../shell/state';
import { newUntitled, settle, showDoc } from '../shell/tabs';
import { askDialog, openSettings } from '../shell/window';

/** Menus and dialogs (19.6, 18.3.8): the shared menu, the editor menu, the web dialogs, and the cmd modifier. */
export async function menusAndDialogsCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorViewLike } | null; settings: { isOpen: boolean; toggle(): void } } }).zettelblock;
  const labels = () => [...document.querySelectorAll<HTMLElement>('.zb-menu-item')].map((b) => b.querySelector('.zb-menu-label')?.textContent ?? '');
  const item = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.zb-menu-item')].find((b) => b.querySelector('.zb-menu-label')?.textContent === label);
  const rightClick = (el: Element, x: number, y: number) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 }));
  const key = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  const done = () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    if (!EMBED) $('shell-test').textContent = out.join('\n');
    return out;
  };
  if (NO_HOST) {
    check(true, 'no host: the native menus and dialogs stay');
    return done();
  }
  showDoc('sample');
  await settle(() => !!zb.active()?.view);
  const view = zb.active()?.view;
  if (!view) {
    check(false, 'the sample tab shows');
    return done();
  }

  // The editor menu (Tauri) or the native menu (no chrome row). The line is looked up for each click: a new
  // selection can draw it again (the front matter shows its source when the selection covers it), and a click
  // on the old, detached element would reach no handler.
  const lineAt = () => view.contentDOM.querySelector('.cm-line:nth-child(8)') ?? view.contentDOM;
  const line = lineAt();
  const lr = line.getBoundingClientRect();
  view.dispatch({ selection: { anchor: 0 } });
  const native = rightClick(line, lr.left + 4, lr.top + 4);
  await settle(() => !TAURI || !!q('.zb-menu'));
  if (!TAURI) {
    check(native && !q('.zb-menu'), `${SHELL_KIND}: a right-click keeps the native menu (no web menu)`);
  } else {
    check(
      !native &&
        labels().join() ===
          'Undo,Redo,Cut,Copy,Paste,Paste as plain text,Copy as rich text,Find selection,Format,Insert,Select all,Undo agent change,Redo agent change,Agent history…',
      `a right-click in the editor shows Undo, Redo, the edit items, Find selection, Format, Insert, Select all, and the agent items (${labels().join(', ')})`,
    );
    check(item('Cut')?.disabled === true && item('Copy')?.disabled === true, 'Cut and Copy wait for a selection');
    const hint = item('Paste')?.querySelector('.zb-menu-hint')?.textContent;
    check(hint === (MAC ? 'Cmd+V' : 'Ctrl+V'), `the shortcut hints follow the platform (${hint})`);
    item('Select all')?.click();
    await settle(() => !q('.zb-menu'));
    check(view.state.selection.main.from === 0 && view.state.selection.main.to === view.state.doc.length && !q('.zb-menu'), 'Select all selects the text and closes the menu');
    const lr2 = lineAt().getBoundingClientRect();
    rightClick(lineAt(), lr2.left + 4, lr2.top + 4);
    await settle(() => !!q('.zb-menu'));
    check(item('Copy')?.disabled === false, 'with a selection, Copy is on');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle(() => !q('.zb-menu'));
    const end = view.state.doc.length;
    view.dispatch({ selection: { anchor: end } });
    const lr3 = lineAt().getBoundingClientRect();
    rightClick(lineAt(), lr3.left + 4, lr3.top + 4);
    await settle(() => !!item('Paste'));
    item('Paste')?.click();
    await settle(() => view.state.sliceDoc(end, end + 28) === 'Text from the fake clipboard');
    const pasted = view.state.sliceDoc(end, end + 28) === 'Text from the fake clipboard';
    check(pasted, 'Paste inserts the text of clipboardRead');
    if (pasted) view.dispatch({ changes: { from: end, to: end + 28, insert: '' } });
  }

  // The table menu is the same component. CodeMirror draws only the lines in view: scroll to the table first.
  const tableAt = view.state.sliceDoc(0, view.state.doc.length).indexOf(String.fromCharCode(10) + '|');
  if (tableAt >= 0) view.dispatch({ selection: { anchor: tableAt + 1 }, scrollIntoView: true });
  await settle(() => !!view.dom.querySelector('.cm-table-widget td'));
  const cell = view.dom.querySelector<HTMLElement>('.cm-table-widget td');
  check(!!cell, 'the sample table shows');
  if (cell) {
    const cr = cell.getBoundingClientRect();
    rightClick(cell, cr.left + 6, cr.top + 6);
    await settle(() => !!q('.zb-menu'));
    const align = item('Align center');
    check(!!q('.zb-menu') && labels()[0] === 'Insert row above' && align?.getAttribute('role') === 'menuitemradio', 'the table menu uses the shared menu (Align is a radio group)');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle(() => !q('.zb-menu'));
    check(!q('.zb-menu'), 'Esc closes the table menu');
  }

  if (!TAURI) return done();

  // The web dialogs.
  const answer = askDialog({ kind: 'unsavedClose', name: 'Untitled 3' });
  await settle(() => !!q('.zb-dialog'));
  const dlg = q('.zb-dialog');
  const buttonOrder = [...document.querySelectorAll<HTMLElement>('.zb-dialog-button')].map((b) => b.textContent);
  check(!!dlg && q('.zb-dialog-title')?.textContent === 'Save changes?' && q('.zb-dialog-text')?.textContent === 'Do you want to save Untitled 3?', 'unsavedClose shows the save question');
  check(
    buttonOrder.join() === (PRESET.platform === 'windows' ? "Save,Don't save,Cancel" : "Cancel,Don't save,Save"),
    `the buttons follow the platform: ${buttonOrder.join(', ')}`,
  );
  check((document.activeElement as HTMLElement | null)?.dataset.choice === 'save', 'Save has the focus (Enter saves)');
  const before = active;
  key({ key: 'Tab', code: 'Tab', ctrlKey: true });
  await settle();
  check(active === before && !!q('.zb-dialog'), 'the keys stay in the dialog (Ctrl+Tab does nothing behind it)');
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  check((await answer) === 'cancel' && !q('.zb-dialog'), 'Esc answers cancel and closes the dialog');

  // An interactive close of an untitled tab with text asks first, and "Don't save" closes it.
  newUntitled();
  await settle();
  const untitled = active;
  zb.active()?.view.dispatch({ changes: { from: 0, insert: 'Some text' } });
  // The page sends the text of an untitled tab to the Shell a moment later: wait until the Shell has it.
  await until(() => fakeUntitled.get(untitled) === 'Some text', 5000);
  await settle();
  q<HTMLButtonElement>(`.zb-tab[data-tab="${untitled}"] .zb-close`)?.click();
  await settle(() => !!q('.zb-dialog'));
  check(!!q('.zb-dialog') && /Untitled/.test(q('.zb-dialog-text')?.textContent ?? ''), 'the close button of an untitled tab with text asks first');
  [...document.querySelectorAll<HTMLButtonElement>('.zb-dialog-button')].find((b) => b.dataset.choice === 'discard')?.click();
  await settle(() => !order.includes(untitled));
  check(!order.includes(untitled) && !document.querySelector(`.zb-tab[data-tab="${untitled}"]`) && windowNote === 'dialog discard', "Don't save closes the tab");

  // A message above the settings popup: the popup stays, the dialog gets the clicks.
  openSettings('about');
  await settle(() => zb.settings.isOpen);
  const ok = askDialog({ kind: 'message', level: 'error', title: 'Cannot save', text: 'The disk is full.' });
  await settle(() => !!q('.zb-dialog-button'));
  const okButton = q<HTMLButtonElement>('.zb-dialog-button');
  check(okButton?.textContent === 'OK' && document.activeElement === okButton && !q('.zb-dialog-backdrop')!.inert, 'a message shows above the settings popup with the focus on OK');
  okButton?.click();
  check((await ok) === 'ok' && zb.settings.isOpen, 'OK answers ok, and the settings popup stays open');
  zb.settings.toggle();
  await settle(() => !zb.settings.isOpen);

  // The cmd modifier (macOS).
  if (MAC) {
    key({ key: '2', code: 'Digit2', metaKey: true });
    await settle(() => active === ui.tabs.list()[1]?.tabId);
    check(active === ui.tabs.list()[1]?.tabId, 'Cmd+2 goes to the second tab');
    key({ key: '1', code: 'Digit1', ctrlKey: true });
    await settle();
    check(active !== ui.tabs.list()[0]?.tabId, 'Ctrl+1 is not a tab chord on macOS');
    key({ key: ',', code: 'Comma', metaKey: true });
    await settle(() => zb.settings.isOpen);
    check(zb.settings.isOpen, 'Cmd+Comma opens the settings');
    if (zb.settings.isOpen) zb.settings.toggle();
  }
  return done();
}
