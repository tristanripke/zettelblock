// The focusCheck group of the test page: npm run harness -- --only focusCheck.
import { EMBED, SHELL_KIND, TAURI } from '../env';
import { $, type EditorViewLike, until } from '../kit';
import { settle, showDoc } from '../shell/tabs';
import { askDialog, askUpdatesAgain, firstStartBar } from '../shell/window';

/**
 * The keyboard and focus pass (19.2 Keyboard): F6 and Shift+F6 between the regions, Esc back to
 * the editor, the Tab order of the row, and the focus in Settings, the dialogs, the menus, and rename.
 * The checks send synthetic keys, so they test the handlers. The browser moves the focus on a real Tab only.
 */
export async function focusCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorViewLike } | null; settings: { isOpen: boolean; toggle(): void } } }).zettelblock;
  const press = (el: Element | null, key: string, init: KeyboardEventInit = {}) =>
    (el ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true, ...init }));
  const focused = () => document.activeElement as HTMLElement | null;
  const activeTab = () => document.querySelector<HTMLElement>('.zb-tab[aria-selected="true"]');
  const tabbable = (root: Element) =>
    [...root.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex]')].filter(
      (el) => el.tabIndex >= 0 && el.getClientRects().length > 0 && !(el as HTMLButtonElement).disabled,
    );
  const done = () => {
    if (!EMBED) $('shell-test').textContent = out.join('\n');
    return out;
  };
  showDoc('sample');
  await settle(() => !!zb.active()?.view);
  let view = zb.active()?.view;
  if (!view) {
    check(false, 'the sample tab shows');
    return done();
  }
  const inEditor = () => !!view?.dom.contains(focused());
  // The harness starts with the first-start card. Close it, so F6 goes from the editor to the tabs.
  if (firstStartBar()?.isShown) document.querySelector<HTMLElement>('.zb-fs-close')?.click();
  view.contentDOM.focus();

  if (!TAURI) {
    press(view.contentDOM, 'F6');
    check(inEditor(), `${SHELL_KIND}: no chrome row, so F6 keeps the focus in the editor`);
    return done();
  }

  // F6 regions and the tab strip.
  press(view.contentDOM, 'F6');
  check(!!activeTab() && focused() === activeTab(), 'F6 in the editor moves the focus to the active tab');
  press(focused(), 'Home');
  await settle();
  const tabs = [...document.querySelectorAll<HTMLElement>('.zb-tab')];
  press(focused(), 'ArrowRight');
  // Wait for the show message of the Shell: the tab must keep the focus after it, and not hand it to the editor.
  await settle();
  check(tabs.length < 2 || (focused()?.dataset.tab === tabs[1].dataset.tab && focused() === activeTab()), 'Home, then Right: the focus stays on the tab that shows');
  press(focused(), 'F6');
  check(!!zb.active()?.view.dom.contains(focused()), 'F6 on a tab goes back to the editor of the active tab');
  showDoc('sample');
  await settle(() => !!zb.active()?.view);
  view = zb.active()?.view;
  view?.contentDOM.focus();
  press(view?.contentDOM ?? null, 'F6', { shiftKey: true });
  check(focused() === activeTab(), 'Shift+F6 goes back from the editor to the tabs');
  press(focused(), 'Escape');
  check(inEditor(), 'Esc on a tab goes back to the editor');

  const row = document.querySelector('.zb-chrome')!;
  const order = tabbable(row).map((el) => (el.classList.contains('zb-tab') ? 'tab' : el.classList.contains('zb-new') ? 'new' : el.classList.contains('zb-cog') ? 'cog' : el.className));
  check(order.join() === 'tab,new,cog', `the Tab order of the row: the active tab, +, the cog, and no window buttons (${order.join(', ')})`);
  const rules = [...document.styleSheets].flatMap((s) => {
    try {
      return [...s.cssRules].map((r) => r.cssText);
    } catch {
      return [];
    }
  });
  const ring = (sel: string) => rules.some((r) => r.split('{')[0].includes(sel));
  check(ring('.zb-tab:focus-visible') && ring('.zb-icon-button:focus-visible'), 'the tabs, +, and the cog show a focus ring (:focus-visible)');
  const cog = document.querySelector<HTMLElement>('.zb-cog')!;
  cog.focus();
  press(cog, 'Escape');
  check(inEditor(), 'Esc on the cog goes back to the editor');

  // Rename: F2, then Esc keeps the focus on the tab.
  press(view?.contentDOM ?? null, 'F6');
  press(focused(), 'F2');
  await settle(() => !!document.querySelector('.zb-rename'));
  const rename = document.querySelector<HTMLInputElement>('.zb-rename');
  check(!!rename && focused() === rename, 'F2 on a tab opens the rename box with the focus');
  press(rename, 'Escape');
  await settle(() => !document.querySelector('.zb-rename'));
  check(!document.querySelector('.zb-rename') && focused() === activeTab(), 'Esc in the rename box cancels, and the focus stays on the tab');

  // The tab menu.
  press(focused(), 'F10', { shiftKey: true });
  await settle(() => !!document.querySelector('.zb-menu'));
  const first = focused();
  check(!!document.querySelector('.zb-menu') && !!first?.classList.contains('zb-menu-item'), 'Shift+F10 on a tab opens the tab menu with the focus on an item');
  press(first, 'F6');
  check(!!document.querySelector('.zb-menu'), 'F6 does nothing while a menu is open');
  press(first, 'ArrowDown');
  check(focused() !== first && !!focused()?.classList.contains('zb-menu-item'), 'Down moves to the next item');
  press(focused(), 'Escape');
  await settle(() => !document.querySelector('.zb-menu'));
  check(!document.querySelector('.zb-menu') && focused() === activeTab(), 'Esc closes the menu, and the focus goes back to the tab');
  press(focused(), 'Escape');

  // The first-start card: it never takes the focus, but F6 reaches it.
  askUpdatesAgain();
  await settle(() => !!firstStartBar()?.isShown);
  view?.contentDOM.focus();
  check(!!firstStartBar()?.isShown && inEditor(), 'the first-start card shows, and the editor keeps the focus');
  press(view?.contentDOM ?? null, 'F6');
  const card = document.querySelector('.zb-firststart');
  check(!!card?.contains(focused()) && (focused() as HTMLInputElement).checked === true, 'F6 moves from the editor to the chosen option of the card');
  press(focused(), 'F6');
  check(focused() === activeTab(), 'F6 on the card goes on to the tabs');
  press(focused(), 'F6');
  press(view?.contentDOM ?? null, 'F6');
  press(focused(), 'Escape');
  await settle(() => !firstStartBar()?.isShown);
  check(!firstStartBar()?.isShown && inEditor(), 'Esc closes the card, and the focus goes back to the editor');

  // Settings: the focus goes in, stays in, and comes back.
  cog.click();
  await settle(() => zb.settings.isOpen && !!document.querySelector('.zb-settings-dialog')?.contains(focused()));
  const dlg = document.querySelector('.zb-settings-dialog');
  check(zb.settings.isOpen && !!dlg?.contains(focused()), 'the cog opens Settings, and the focus goes inside');
  const inside = dlg ? tabbable(dlg) : [];
  const last = inside[inside.length - 1];
  last?.focus();
  press(last ?? null, 'Tab');
  check(!!dlg?.contains(focused()), 'Tab on the last control stays inside Settings');
  inside[0]?.focus();
  press(inside[0] ?? null, 'Tab', { shiftKey: true });
  check(!!dlg?.contains(focused()), 'Shift+Tab on the first control stays inside Settings');
  press(focused(), 'F6');
  check(!!dlg?.contains(focused()), 'F6 does nothing while Settings is open');
  press(focused(), 'Escape');
  await settle(() => !zb.settings.isOpen);
  check(!zb.settings.isOpen && inEditor(), 'Esc closes Settings, and the focus goes back to the editor');

  // A dialog: the main button, the Tab trap, Esc.
  let choice = 'no answer';
  void askDialog({ kind: 'unsavedClose', name: 'Untitled 3' }).then((c) => (choice = c));
  await settle(() => !!document.querySelector('.zb-dialog'));
  const box = document.querySelector('.zb-dialog');
  const buttons = [...document.querySelectorAll<HTMLElement>('.zb-dialog-button')];
  check(focused()?.dataset.choice === 'save', 'a dialog puts the focus on its main button (Save)');
  buttons[buttons.length - 1]?.focus();
  press(focused(), 'Tab');
  check(focused() === buttons[0], 'Tab on the last button wraps to the first');
  press(focused(), 'F6');
  check(!!box?.contains(focused()), 'F6 does nothing while a dialog is open');
  press(focused(), 'Escape');
  await until(() => choice !== 'no answer', 1000);
  await settle();
  check(choice === 'cancel' && inEditor(), `Esc answers cancel, and the focus goes back to the editor (${choice})`);
  return done();
}
