// The shortcutsCheck group of the test page: npm run harness -- --only shortcutsCheck.
import { $ } from '../kit';
import { settle } from '../shell/tabs';
import { openSettings } from '../shell/window';

/**
 * Settings, Shortcuts: the name, the search by name and by keys, a change
 * inside the filtered list, the empty result, the clear button, and Esc.
 */
export async function shortcutsCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { settings: { isOpen: boolean; toggle(): void } } }).zettelblock;
  const q = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel);
  openSettings('keyboard');
  await settle(() => q('[data-section="keyboard"]')?.getAttribute('aria-current') === 'page' && !!q('[data-fk="keys-filter"]'));
  check(q('[data-section="keyboard"]')?.textContent?.trim() === 'Shortcuts' && q('.zb-settings-section-title')?.textContent === 'Shortcuts', 'the section is named Shortcuts');
  const field = () => q<HTMLInputElement>('[data-fk="keys-filter"]');
  const shown = () => [...document.querySelectorAll<HTMLElement>('.zb-settings-key-row')].filter((r) => !r.hidden).map((r) => r.dataset.label ?? '');
  const total = document.querySelectorAll('.zb-settings-key-row').length;
  const f = field();
  const reset = q('[data-fk="keys-reset-all"]');
  check(!!f && f.getAttribute('aria-label') !== null && q('.zb-settings-search-count')?.getAttribute('aria-live') === 'polite', 'a search field with a name and a live result count for screen readers');
  if (f && reset) {
    const a = f.getBoundingClientRect();
    const b = reset.getBoundingClientRect();
    check(Math.abs(a.top + a.height / 2 - (b.top + b.height / 2)) < 4 && b.left > a.right && b.right > (q('.zb-settings-keylist')?.getBoundingClientRect().right ?? 0) - 2, 'the search field is at the top left, Reset all at the top right');
  }
  const type = async (text: string) => {
    const el = field()!;
    el.focus();
    el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
  };
  await type('bold');
  check(shown().join() === 'Bold' && document.activeElement === field() && field()?.value === 'bold', '"bold" shows only Bold, and the field keeps the focus and the text');
  await type('Ctrl + B');
  check(shown().includes('Bold') && !shown().includes('Italic'), `"Ctrl + B" finds Bold by its keys (${shown().join(', ')})`);
  await type('ctrl+shift+.');
  check(shown().join() === 'Quote', `"ctrl+shift+." finds Quote (${shown().join(', ')})`);
  await type('heading');
  check(shown().length === 6, `"heading" finds the six headings (${shown().length})`);

  // A change inside the filtered list: record a new chord for Bold, then reset it.
  const keysOf = (label: string) => [...document.querySelectorAll<HTMLElement>('.zb-settings-key-row')].find((r) => r.dataset.label === label)?.dataset.chord;
  await type('bold');
  q<HTMLButtonElement>('[data-fk="key:bold:change"]')?.click();
  await settle(() => !!q('[data-row="key:bold"] .zb-settings-recording'));
  document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', code: 'KeyB', ctrlKey: true, altKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  await settle(() => keysOf('Bold') === 'ctrl+alt+shift+b');
  check(keysOf('Bold') === 'ctrl+alt+shift+b' && shown().join() === 'Bold' && field()?.value === 'bold', `a new chord for Bold works inside the filtered list, and the filter stays (${keysOf('Bold')})`);
  q<HTMLButtonElement>('[data-fk="key:bold:reset"]')?.click();
  await settle(() => keysOf('Bold') === 'ctrl+b');
  check(keysOf('Bold') === 'ctrl+b', 'Reset gives Bold its default back');

  await type('zzzz');
  const empty = q('.zb-settings-search-empty');
  check(shown().length === 0 && !!empty && !empty.hidden && empty.textContent === 'No shortcut matches "zzzz".', 'no match says so');
  check(q('.zb-settings-search-count')?.textContent === '0 shortcuts match.', 'the count says 0 for screen readers');
  const clear = q<HTMLButtonElement>('[data-fk="keys-filter-clear"]');
  check(!!clear && !clear.hidden, 'the clear button shows while there is text');
  clear?.click();
  await settle(() => field()?.value === '' && shown().length === total);
  check(shown().length === total && field()?.value === '' && document.activeElement === field() && q<HTMLElement>('[data-fk="keys-filter-clear"]')?.hidden === true, 'the clear button shows all again and keeps the focus in the field');

  await type('italic');
  field()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  await settle(() => field()?.value === '');
  check(zb.settings.isOpen && shown().length === total && field()?.value === '' && document.activeElement === field(), 'Esc clears the search and keeps Settings open');
  field()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
  await settle(() => !zb.settings.isOpen);
  check(!zb.settings.isOpen, 'a second Esc closes Settings');
  if (zb.settings.isOpen) zb.settings.toggle();
  $('shell-test').textContent = out.join('\n');
  return out;
}
