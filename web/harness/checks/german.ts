// The germanCheck group of the test page: npm run harness -- --only germanCheck.
import { openSearchPanel } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import { CATALOGS } from '../../src/i18n';
import { SECTIONS } from '../../src/ui/settings/model';
import { shellCall } from '../../src/ui/store';
import { MAC, TAURI } from '../env';
import { $ } from '../kit';
import { fakeSettings } from '../shell/state';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';
import { request, send } from '../shell/transport';
import { askDialog, askUpdatesAgain, firstStartBar, openSettings, sendUpdate } from '../shell/window';

/**
 * The German UI: switch to German, open every Settings section and the editor menu,
 * and look for English texts that have a German text in the catalog (a text that does not follow
 * the language) and for controls whose German text does not fit. Then back to the system language.
 * The report lists the places, so the texts and the layout can be fixed.
 */
export async function germanCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const en = CATALOGS.en ?? {};
  const de = CATALOGS.de ?? {};
  if (!CATALOGS.de) {
    check(true, 'no German catalog yet (skipped)');
    return out;
  }
  // English texts that should be German: the catalog has them, and the German text differs.
  // A text that is the same in German under some key ("Zoom", "Updates") proves nothing, so it is left out.
  const sameInGerman = new Set(Object.keys(en).filter((k) => de[k] === en[k]).map((k) => en[k]));
  // macOS keeps the key names that its keys show (Cmd, Option, Ctrl) in every language.
  const macKept = MAC ? new Set(['keys.ctrl', 'keys.cmd', 'keys.alt']) : new Set<string>();
  const english = new Map<string, string>();
  for (const [k, v] of Object.entries(en)) if (k in de && de[k] !== v && !/\{/.test(v) && v.length > 2 && !sameInGerman.has(v) && !macKept.has(k)) english.set(v, k);
  const zb = (window as unknown as { zettelblock: { settings: { isOpen: boolean; toggle(): void } } }).zettelblock;
  await shellCall('updateSettings', { language: 'de' });
  await settle(() => document.documentElement.lang === 'de');
  check(document.documentElement.lang === 'de', 'the page language is German');
  const frozen = new Set<string>();
  const clipped = new Set<string>();
  const scan = (root: Element, where: string) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent?.trim() ?? '';
      const key = english.get(text);
      // The Language row names each language in its own language on purpose.
      if (n.parentElement?.closest('[data-row="language"]')) continue;
      if (key && (n.parentElement?.offsetParent ?? null) !== null) frozen.add(`${where}: "${text}" (${key})`);
    }
    for (const el of root.querySelectorAll<HTMLElement>('button, .zb-settings-label, .zb-settings-nav-item, .zb-menu-label, [role="radio"]')) {
      if (el.offsetParent === null) continue;
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible') clipped.add(`${where}: "${el.textContent?.trim()}"`);
    }
    // A placeholder is cut off without any overflow: measure its text against the inner width of the field.
    for (const input of root.querySelectorAll<HTMLInputElement>('input[placeholder]')) {
      if (input.offsetParent === null || !input.placeholder) continue;
      const cs = getComputedStyle(input);
      const ctx2d = document.createElement('canvas').getContext('2d')!;
      ctx2d.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const room = input.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (ctx2d.measureText(input.placeholder).width > room + 1) clipped.add(`${where} (placeholder): "${input.placeholder}"`);
    }
  };
  // The names of controls without visible text count too (aria-label, title).
  const scanNames = (root: Element, where: string) => {
    for (const el of root.querySelectorAll<HTMLElement>('[aria-label], [title]')) {
      for (const text of [el.getAttribute('aria-label'), el.getAttribute('title')]) {
        const key = text ? english.get(text.trim()) : undefined;
        if (key) frozen.add(`${where} (name): "${text}" (${key})`);
      }
    }
  };
  const row = document.querySelector('.zb-chrome');
  if (row) {
    scan(row, 'Tab row');
    scanNames(row, 'Tab row');
  }
  for (const s of SECTIONS) {
    openSettings(s.id);
    await settle(() => document.querySelector(`[data-section="${s.id}"]`)?.getAttribute('aria-current') === 'page');
    const frame = document.querySelector('.zb-settings-dialog');
    if (frame) scanNames(frame, 'Settings frame');
    const dialog = document.querySelector('.zb-settings-dialog');
    if (dialog) scan(dialog, `Settings, ${document.querySelector('.zb-settings-section-title')?.textContent}`);
  }
  check(document.querySelector(`[data-section="keyboard"]`)?.textContent?.trim() === de['settings.model.shortcuts'], `the sections are German ("${document.querySelector('[data-section="keyboard"]')?.textContent?.trim()}")`);
  if (zb.settings.isOpen) zb.settings.toggle();
  await settle(() => !zb.settings.isOpen);
  // The editor menu with its Format submenu.
  const view = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock.active()?.view;
  if (view) {
    const r = view.contentDOM.getBoundingClientRect();
    view.contentDOM.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + 20, button: 2 }));
    await settle(() => !!document.querySelector('.zb-menu'));
    document.querySelector<HTMLElement>('[data-submenu]')?.dispatchEvent(new MouseEvent('mouseenter'));
    await settle(() => document.querySelectorAll('.zb-menu').length > 1);
    for (const m of document.querySelectorAll('.zb-menu')) scan(m, 'Editor menu');
    check(!![...document.querySelectorAll('.zb-menu-label')].find((l) => l.textContent === de['ui.editmenu.bold']), `the Format submenu is German ("${de['ui.editmenu.bold']}")`);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }
  // The other surfaces of the German UI: each one opens in German, is scanned, and closes.
  const esc = async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
  };
  const surface = (sel: string, where: string) => {
    const el = document.querySelector(sel);
    if (!el) {
      check(false, `${where} shows`);
      return;
    }
    scan(el, where);
    scanNames(el, where);
  };
  const zbx = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  // The edit bar after an agent edit, and the History list from it. In a tab of its own, which closes at the
  // end, so the agent round does not stay in a tab that later checks use.
  openDoc('german-check', 'Text for the German check.\n', null, 'markdown');
  showDoc('german-check');
  await settle(() => !!zbx.active()?.view.state.doc.toString().startsWith('Text for the German check.'));
  await request('insert', { text: 'German check line\n', at: 'end' }, 'german-check');
  await settle(() => !!document.querySelector('.zb-agentbar'));
  surface('.zb-agentbar', 'Edit bar');
  [...document.querySelectorAll<HTMLButtonElement>('.zb-agentbar button')].find((b) => b.textContent === de['editor.doc.history'])?.click();
  await settle(() => !!document.querySelector('.zb-history'));
  surface('.zb-history', 'History');
  // The History list takes Esc on its own element, and its Close button ends it for sure.
  document.querySelector<HTMLElement>('[data-fk="history:close"]')?.click();
  await settle(() => !document.querySelector('.zb-history'));
  // Find and replace.
  const nv = zbx.active()?.view;
  if (nv) {
    openSearchPanel(nv);
    await settle(() => !!document.querySelector('.zb-find'));
    document.querySelector<HTMLElement>('.zb-find')?.querySelector<HTMLElement>('[data-fk="find:mode"], .zb-find-replace')?.click();
    surface('.zb-find', 'Find');
    // Esc on the field closes the bar (as in findCheck). Esc on the page does not.
    document.querySelector('.zb-find input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
  }
  closeDoc('german-check');
  await settle();
  // The format toolbar and the link popup in a markdown tab.
  showDoc('sample');
  await settle(() => !!zbx.active()?.view.state.doc.toString().includes('Text can be'));
  const sv = zbx.active()?.view;
  if (sv) {
    sv.focus();
    const at = sv.state.doc.toString().indexOf('Text can be');
    sv.dispatch({ selection: { anchor: at, head: at + 4 } });
    await settle(() => !!document.querySelector('.zb-formatbar'));
    sv.coordsAtPos(0);
    surface('.zb-formatbar', 'Format toolbar');
    sv.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', bubbles: true, cancelable: true, ...(MAC ? { metaKey: true } : { ctrlKey: true }) }));
    await settle(() => !!document.querySelector('.zb-linkpop'));
    surface('.zb-linkpop', 'Link popup');
    await esc();
    // The table menu in a table cell.
    sv.dispatch({ effects: EditorView.scrollIntoView(sv.state.doc.toString().indexOf('| Links |'), { y: 'center' }) });
    await settle(() => !!document.querySelector('.cm-table-widget td'));
    const cell = document.querySelector<HTMLElement>('.cm-table-widget td');
    if (cell) {
      const r = cell.getBoundingClientRect();
      cell.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5, button: 2 }));
      await settle(() => !!document.querySelector('.zb-menu'));
      surface('.zb-menu', 'Table menu');
      await esc();
    }
  }
  // The tab menu.
  const tab = document.querySelector<HTMLElement>('.zb-tab');
  if (tab) {
    const r = tab.getBoundingClientRect();
    tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10, button: 2 }));
    await settle(() => !!document.querySelector('.zb-menu'));
    surface('.zb-menu', 'Tab menu');
    await esc();
  }
  // The web dialogs: an unsaved sheet on close, several on quit, a failed save.
  for (const spec of [
    { kind: 'unsavedClose', name: 'Notizen.md' },
    { kind: 'unsavedQuit', names: ['Notizen.md', 'Liste.md'] },
    { kind: 'saveFailed', path: 'C:/Daten/Notizen.md', error: 'Zugriff verweigert' },
  ]) {
    void askDialog(spec);
    await settle(() => !!document.querySelector('.zb-dialog-backdrop:not([hidden])'));
    surface('.zb-dialog-backdrop:not([hidden])', `Dialog ${spec.kind}`);
    await esc();
  }
  // The first-start card. The update mode comes back afterwards, so later checks see the same state.
  const modeBefore = fakeSettings.updateMode;
  askUpdatesAgain();
  await settle(() => !TAURI || !!firstStartBar()?.isShown);
  if (firstStartBar()?.isShown) {
    surface('.zb-firststart', 'First-start card');
    document.querySelector<HTMLElement>('.zb-fs-close')?.click();
    await settle(() => !firstStartBar()?.isShown);
  }
  fakeSettings.updateMode = modeBefore;
  if (TAURI) {
    sendUpdate({ mode: modeBefore as never });
    send({ type: 'settingsChanged', ...fakeSettings });
  }
  check(frozen.size === 0, `no English text where the catalog has German (${frozen.size})${frozen.size ? `:\n  ${[...frozen].join('\n  ')}` : ''}`);
  check(clipped.size === 0, `no German text cut off in a control (${clipped.size})${clipped.size ? `:\n  ${[...clipped].join('\n  ')}` : ''}`);
  await shellCall('updateSettings', { language: 'system' });
  await settle(() => document.documentElement.lang === 'en');
  check(document.documentElement.lang === 'en', 'back to the system language (English here)');
  $('shell-test').textContent = out.join('\n');
  return out;
}
