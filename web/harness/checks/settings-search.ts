// The settingsSearchCheck group of the test page: npm run harness -- --only settingsSearchCheck.
import { MAC } from '../env';
import { $ } from '../kit';
import { theme, themeName } from '../shell/state';
import { settle } from '../shell/tabs';
import { send } from '../shell/transport';
import { openSettings } from '../shell/window';

/**
 * The Settings search: the field above the sections, matching by
 * label and keyword, live controls in the results, Advanced that opens, Shortcuts with its filter,
 * the jump to a section, the keys, and the empty result.
 */
export async function settingsSearchCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { settings: { isOpen: boolean; toggle(): void } } }).zettelblock;
  const q = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel);
  const visible = (el: Element | null) => !!el && !(el as HTMLElement).closest('[hidden]') && (el as HTMLElement).offsetParent !== null;
  const press = (target: EventTarget | null, init: KeyboardEventInit) => target?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  openSettings('editor');
  await settle(() => !!q('[data-fk="settings-search"]') && q('[data-section="editor"]')?.getAttribute('aria-current') === 'page');
  const field = () => q<HTMLInputElement>('[data-fk="settings-search"]');
  const live = () => q('.zb-settings-side [aria-live]')?.textContent ?? '';
  const results = () => [...document.querySelectorAll<HTMLElement>('.zb-settings-result')].map((r) => r.dataset.result);
  const type = async (text: string) => {
    const el = field()!;
    el.focus();
    el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  const f = field();
  const nav = q('.zb-settings-nav');
  check(!!f && !!nav && f.getBoundingClientRect().bottom <= nav.getBoundingClientRect().top && f.getAttribute('aria-label') === 'Search settings', 'the search field sits above the sections and has a name');
  // The magnifier: inside the field at its start, before the placeholder, muted, decoration only.
  const iconFits = (field: HTMLInputElement | null) => {
    const icon = field?.parentElement?.querySelector<SVGElement>('.zb-settings-search-icon');
    if (!field || !icon) return false;
    const fb = field.getBoundingClientRect();
    const ib = icon.getBoundingClientRect();
    const textStart = fb.left + parseFloat(getComputedStyle(field).paddingLeft);
    return (
      icon.getAttribute('aria-hidden') === 'true' &&
      ib.width > 10 &&
      ib.left > fb.left &&
      ib.right <= textStart - 4 &&
      Math.abs((ib.top + ib.bottom) / 2 - (fb.top + fb.bottom) / 2) < 1.5 &&
      getComputedStyle(icon).color !== getComputedStyle(field).backgroundColor &&
      !/[^\p{L}\p{N}\s.,…]/u.test(field.placeholder)
    );
  };
  const iconModes: string[] = [];
  for (const mode of ['light', 'dark'] as const) {
    send({ type: 'theme', mode, name: themeName });
    await settle();
    if (iconFits(field())) iconModes.push(mode);
  }
  send({ type: 'theme', mode: theme, name: themeName });
  check(iconModes.length === 2, `a magnifier sits at the start of the search field, before the placeholder (${iconModes.join(', ')})`);
  openSettings('keyboard');
  await settle(() => !!q('[data-fk="keys-filter"]'));
  check(iconFits(q<HTMLInputElement>('[data-fk="keys-filter"]')), 'the Shortcuts search field has the magnifier too');
  openSettings('editor');
  await settle(() => q('[data-section="editor"]')?.getAttribute('aria-current') === 'page');
  q<HTMLElement>('[data-section="editor"]')?.focus();
  press(document.activeElement, { key: 'f', code: 'KeyF', ...(MAC ? { metaKey: true } : { ctrlKey: true }) });
  await settle(() => document.activeElement === field());
  check(document.activeElement === field(), `${MAC ? 'Cmd' : 'Ctrl'}+F in Settings goes to the search field`);

  await type('night');
  check(results().join() === 'appearance' && visible(q('.zb-settings-result [data-row="mode"]')) && live() === '1 setting matches.', `a keyword finds its row: "night" finds Mode (${results().join()}; ${live()})`);
  await type('zoom');
  check(q('.zb-settings-result [data-row="zoom"] .zb-settings-mark')?.textContent === 'Zoom', 'the match is marked in the label');
  check(results().includes('keyboard') && results().includes('permissions'), `shortcuts and agent permissions are searchable too (${results().join()})`);
  check(!q('.zb-settings-nav [aria-current="page"]'), 'no section shows as current while the results show');

  // Live controls in the results.
  await type('logo');
  const sw = () => q<HTMLButtonElement>('.zb-settings-result [data-fk="leaf"]');
  const before = sw()?.getAttribute('aria-checked');
  sw()?.click();
  await settle(() => sw()?.getAttribute('aria-checked') !== before);
  check(!!before && sw()?.getAttribute('aria-checked') !== before && field()?.value === 'logo' && results().join() === 'appearance', 'a switch in the results changes the setting, and the results stay');
  sw()?.click();
  await settle(() => sw()?.getAttribute('aria-checked') === before);

  // Advanced opens for a match in it.
  await type('highlight duration');
  const adv = q<HTMLDetailsElement>('.zb-settings-result .zb-settings-advanced');
  check(!!adv && adv.open && visible(q('.zb-settings-result [data-row="flash"]')), 'a match inside Advanced opens it in the results');
  q<HTMLButtonElement>('[data-fk="result:appearance"]')?.click();
  await settle(() => !q('.zb-settings-result'));
  const flashRow = q('[data-row="flash"]');
  check(!q('.zb-settings-result') && q<HTMLDetailsElement>('.zb-settings-advanced')?.open === true && !!flashRow?.classList.contains('zb-settings-flash-row') && field()?.value === '', 'the section name opens Appearance with Advanced open and the row highlighted');

  // Shortcuts: a match opens the section with the same filter.
  await type('bold');
  check(visible(q('.zb-settings-result [data-row="key:bold"]')), 'an action name finds its shortcut row');
  q<HTMLButtonElement>('[data-fk="result:keyboard"]')?.click();
  await settle(() => !q('.zb-settings-result') && !!q('[data-fk="keys-filter"]'));
  const shown = [...document.querySelectorAll<HTMLElement>('.zb-settings-key-row')].filter((r) => !r.hidden).map((r) => r.dataset.label);
  check(q<HTMLInputElement>('[data-fk="keys-filter"]')?.value === 'bold' && shown.join() === 'Bold', `Shortcuts opens with the filter "bold" (${shown.join(', ')})`);

  // Agent permissions.
  await type('rename');
  check(visible(q('.zb-settings-result [data-row="perm:rename"]')), 'an agent permission row is searchable');

  // Keys: Down into the results, Esc clears, a second Esc closes.
  await type('logo');
  press(field(), { key: 'ArrowDown', code: 'ArrowDown' });
  await settle(() => document.activeElement !== field());
  check(!!document.activeElement && !!q('.zb-settings-content')?.contains(document.activeElement), 'Down moves from the field into the results');
  await type('xyzzy');
  const none = q('.zb-settings-search-none');
  check(!!none && none.textContent === 'No setting matches "xyzzy".' && live() === 'No setting matches "xyzzy".', 'no match says so, also to screen readers');
  press(field(), { key: 'Escape', code: 'Escape' });
  await settle(() => field()?.value === '');
  check(zb.settings.isOpen && field()?.value === '' && !q('.zb-settings-result') && !!q('.zb-settings-section-title') && document.activeElement === field(), 'Esc clears the search and shows the section again');
  press(field(), { key: 'Escape', code: 'Escape' });
  await settle(() => !zb.settings.isOpen);
  check(!zb.settings.isOpen, 'a second Esc closes Settings');
  if (zb.settings.isOpen) zb.settings.toggle();
  $('shell-test').textContent = out.join('\n');
  return out;
}
