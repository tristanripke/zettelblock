// The keynavCheck group of the test page: npm run harness -- --only keynavCheck.
import { EditorView } from '@codemirror/view';
import { MAC } from '../env';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';
import { send } from '../shell/transport';
import { askDialog } from '../shell/window';

/**
 * Focus rings only in keyboard navigation (ARCHITECTURE 19.11). A focus that the
 * app sets itself draws no ring. Tab starts the mode, the ring shows. A pointer press ends it. For each place the
 * check proves the ring is there for the mode: the focused element looks different with the mode on.
 */
export async function keynavCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as {
    zettelblock: {
      active(): { view: EditorView } | undefined;
      shellCall(m: string, p: Record<string, unknown>): Promise<unknown>;
      ui: { settings: { mode?: string } | null };
    };
  }).zettelblock;
  const root = document.documentElement;
  const on = () => root.classList.contains('zb-keynav');
  const look = (el: Element) => {
    const s = getComputedStyle(el);
    return `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}|${s.boxShadow}|${s.backgroundColor}`;
  };
  /** The look of the focused element without and with the mode, the mode left as it was. */
  const looks = () => {
    const el = document.activeElement!;
    const was = on();
    root.classList.remove('zb-keynav');
    const off = look(el);
    root.classList.add('zb-keynav');
    const withMode = look(el);
    root.classList.toggle('zb-keynav', was);
    return { off, withMode, now: look(el), el };
  };
  const press = () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
  const key = (k: string, o: KeyboardEventInit = {}) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
  const mod = MAC ? { metaKey: true } : { ctrlKey: true };
  const name = (el: Element) => `${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).split(' ')[0]}`;
  /** No ring now, a ring with the mode. */
  const noRingYet = (what: string) => {
    const l = looks();
    check(!on() && l.now === l.off && l.withMode !== l.off, `${what}: ${name(l.el)} has the focus with no ring (the mode is ${on() ? 'on' : 'off'}, ring for the mode: ${l.withMode !== l.off})`);
  };
  const ringAfterTab = (what: string) => {
    key('Tab');
    const l = looks();
    check(on() && l.now === l.withMode && l.now !== l.off, `${what}: after Tab, ${name(l.el)} shows the ring`);
  };

  const id = `kn-${Date.now() % 100000}`;
  openDoc(id, '# Keys\n\nSome text.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n', `C:\\Keys\\${id}.md`);
  showDoc(id);
  // The tab with this id shows.
  const shows = (doc: string) => !!zb.active()?.view.dom.closest(`.zb-view[data-doc-id="${doc}"]`);
  const dialogFocus = () => !!document.activeElement?.closest('.zb-dialog');
  await settle(() => shows(id) && !!zb.active()?.view.dom.querySelector('.cm-table-widget'));
  const view = zb.active()!.view;
  press();
  view.focus();
  view.dispatch({ selection: { anchor: 3 } });
  await settle();

  // 1. The unsaved-close question by Ctrl+W: Save has the focus, no ring. Tab: the ring. A click: gone. The harness
  // closes the tab at Ctrl+W, so a tab of its own.
  openDoc(`${id}-w`, 'Untitled text\n', null);
  showDoc(`${id}-w`);
  await settle(() => shows(`${id}-w`));
  zb.active()?.view.focus();
  key('w', mod);
  // The fake Shell has answered the chord: it reads the tab, then asks.
  await settle();
  // The Tauri preset asks by itself (closeWithQuestion). Else ask as the Shell does.
  if (!document.querySelector('.zb-dialog')) void askDialog({ kind: 'unsavedClose', name: 'Untitled 3' });
  await settle(dialogFocus);
  check(!!document.activeElement?.closest('.zb-dialog'), 'Ctrl+W: the question has the focus');
  noRingYet('Ctrl+W question');
  ringAfterTab('Ctrl+W question');
  document.querySelector('.zb-dialog-text')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
  check(!on(), 'Ctrl+W question: a click ends the mode, the ring goes');
  key('Escape');
  await settle(() => !document.querySelector('.zb-dialog'));
  check(!document.querySelector('.zb-dialog'), 'Ctrl+W question: Esc closes it');
  closeDoc(`${id}-w`);
  showDoc(id);
  await settle(() => shows(id) && !document.querySelector(`.zb-view[data-doc-id="${id}-w"]`));

  // 2. The same question by the mouse (the close button of the tab).
  view.focus();
  key('Tab'); // A Tab in the editor indents: that is typing, the mode stays off.
  check(!on(), 'Tab in the editor (indent): no mode');
  const closeButton = document.querySelector<HTMLElement>('.zb-tab.is-active .zb-close');
  closeButton?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
  void askDialog({ kind: 'unsavedClose', name: 'Untitled 3' });
  await settle(dialogFocus);
  noRingYet('close button question');
  // Enter on the focused button is the browser's own click (unchanged). A script's Enter does not click, so click.
  document.querySelector<HTMLElement>('.zb-dialog-button:not(.primary)')?.click();
  await settle(() => !document.querySelector('.zb-dialog'));
  check(!document.querySelector('.zb-dialog'), 'close button question: the answer closes it');

  // 3. A right-click menu: the first item has the focus with no highlight. An arrow key shows it.
  view.focus();
  const line = view.contentDOM.querySelector<HTMLElement>('.cm-line');
  const lb = line!.getBoundingClientRect();
  press();
  line!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: lb.left + 10, clientY: lb.top + 5, button: 2 }));
  await settle(() => !!document.activeElement?.closest('.zb-menu'));
  check(!!document.activeElement?.closest('.zb-menu'), 'menu: the first item has the focus');
  noRingYet('menu');
  key('ArrowDown');
  const ml = looks();
  check(on() && ml.now !== ml.off, 'menu: after an arrow key, the item shows the highlight');
  key('Escape');
  await settle(() => !document.querySelector('.zb-menu'));

  // 4. Settings.
  press();
  send({ type: 'command', action: 'settings' });
  await settle(() => !!document.activeElement?.closest('.zb-settings-dialog'));
  check(!!document.activeElement?.closest('.zb-settings-dialog'), 'Settings: the focus is in Settings');
  noRingYet('Settings');
  ringAfterTab('Settings');
  // A text field shows where typing goes by its own border in the highlight colour. A click gives that border and no
  // ring, and keyboard navigation adds the ring, in light and dark.
  const field = document.querySelector<HTMLInputElement>('.zb-settings-dialog .zb-settings-search-input')!;
  const savedMode = zb.ui.settings?.mode ?? 'system';
  for (const mode of ['light', 'dark'] as const) {
    await zb.shellCall('updateSettings', { mode });
    await settle(() => root.dataset.theme === mode);
    press();
    field.blur();
    const idle = getComputedStyle(field).borderTopColor;
    const probe = document.createElement('i');
    probe.style.color = 'var(--accent)';
    field.parentElement!.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    field.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    field.focus();
    const clicked = getComputedStyle(field);
    check(
      !on() && clicked.borderTopColor === accent && idle !== accent && clicked.outlineStyle === 'none',
      `${mode}: a click in the search field of Settings gives its highlight border and no ring (border ${clicked.borderTopColor}, ring ${clicked.outlineStyle} ${clicked.outlineWidth})`,
    );
    key('Tab');
    const tabbed = getComputedStyle(field);
    check(
      on() && document.activeElement === field && tabbed.borderTopColor === accent && tabbed.outlineStyle !== 'none' && parseFloat(tabbed.outlineWidth) > 0,
      `${mode}: in keyboard navigation the search field shows its highlight border and the ring (ring ${tabbed.outlineStyle} ${tabbed.outlineWidth})`,
    );
  }
  await zb.shellCall('updateSettings', { mode: savedMode });
  press();
  key('Escape');
  await settle(() => !root.classList.contains('zb-settings-open'));

  // 5. The tab strip.
  press();
  document.querySelector<HTMLElement>('.zb-tab.is-active')?.focus();
  noRingYet('tab strip');
  ringAfterTab('tab strip');

  // 6. Table cells: Tab goes to the next cell, which is no navigation, and the table draws no ring either way.
  press();
  const td = view.dom.querySelector<HTMLElement>('.cm-table-widget td')!;
  const b = td.getBoundingClientRect();
  td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.top + 5, button: 0 }));
  td.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.top + 5, button: 0 }));
  // The click puts the focus in the cell.
  await settle(() => !!document.activeElement?.closest('.cm-table-widget'));
  key('Tab');
  await settle();
  const widget = view.dom.querySelector<HTMLElement>('.cm-table-widget')!;
  root.classList.add('zb-keynav');
  const tableWith = look(widget);
  root.classList.remove('zb-keynav');
  check(!on() && look(widget) === tableWith, 'table cells: Tab goes to the next cell with no mode, and the table looks the same in both');
  key('Escape');

  // 7. Every ring of the app waits for the mode.
  const loose: string[] = [];
  const walk = (rules: CSSRuleList, sheet: string) => {
    for (const r of Array.from(rules)) {
      if (r instanceof CSSStyleRule && r.selectorText.includes(':focus-visible')) {
        // The selectors of the list, split at the commas outside brackets.
        const parts: string[] = [];
        let depth = 0;
        let start = 0;
        for (let i = 0; i < r.selectorText.length; i++) {
          const ch = r.selectorText[i];
          if (ch === '(') depth++;
          else if (ch === ')') depth--;
          else if (ch === ',' && depth === 0) {
            parts.push(r.selectorText.slice(start, i));
            start = i + 1;
          }
        }
        parts.push(r.selectorText.slice(start));
        for (const sel of parts) {
          if (sel.includes(':focus-visible') && !sel.includes('zb-keynav')) loose.push(`${sheet}: ${sel.trim()}`);
        }
      }
      if ('cssRules' in r && (r as CSSGroupingRule).cssRules) walk((r as CSSGroupingRule).cssRules, sheet);
    }
  };
  for (const s of Array.from(document.styleSheets)) {
    const owner = s.ownerNode as HTMLElement | null;
    const src = owner?.dataset?.viteDevId ?? s.href ?? '';
    if (src.includes('/harness/')) continue;
    try {
      walk(s.cssRules, src.split('/').slice(-2).join('/'));
    } catch {
      /* a sheet of another origin */
    }
  }
  check(loose.length === 0, `every focus ring of the app starts with .zb-keynav${loose.length ? ` (not: ${loose.slice(0, 6).join(' / ')})` : ''}`);
  press();
  closeDoc(id);
  await settle(() => !document.querySelector(`.zb-view[data-doc-id="${id}"]`));
  return out;
}
