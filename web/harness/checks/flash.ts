// The flashCheck group of the test page: npm run harness -- --only flashCheck.
import { EMBED, NO_HOST } from '../env';
import { $, until } from '../kit';
import { fakeSettings } from '../shell/state';
import { settle, showDoc } from '../shell/tabs';
import { request } from '../shell/transport';
import { openSettings } from '../shell/window';

/**
 * Settings, Advanced (3.5): the duration of the highlight on outside and agent changes. The choice goes
 * through updateSettings, the Shell sends it back in "settings", and the editor uses it for the next flash.
 */
export async function flashCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { settings: { isOpen: boolean; toggle(): void }; shellCall(m: string, p: unknown): Promise<unknown> } }).zettelblock;
  const done = () => {
    if (zb.settings.isOpen) zb.settings.toggle();
    if (!EMBED) $('shell-test').textContent = out.join('\n');
    return out;
  };
  if (NO_HOST) {
    check(true, 'no host: no settings popup');
    return done();
  }
  const cssDuration = () => document.documentElement.style.getPropertyValue('--zb-flash-duration');
  const lastFlash = () => [...document.querySelectorAll<HTMLElement>('.zb-view.is-active .cm-flash, .zb-view.is-active .cm-flash-line')].pop() ?? null;
  showDoc('notes');
  openSettings('advanced');
  await settle(() => !!document.querySelector('.zb-view.is-active[data-doc-id="notes"]') && !!document.querySelector('.zb-settings-seg[aria-labelledby="zb-settings-l-flash"] [aria-checked="true"]'));
  const pressed = () => document.querySelector('.zb-settings-seg[aria-labelledby="zb-settings-l-flash"] [aria-checked="true"]')?.textContent;
  check(
    document.querySelector('[data-section="appearance"]')?.getAttribute('aria-current') === 'page' && !!document.querySelector<HTMLDetailsElement>('details.zb-settings-advanced')?.open,
    'Settings opens Appearance with the Advanced area open',
  );
  check(pressed() === `${String(fakeSettings.flashSeconds)} s`, `the row shows the current duration: ${String(pressed())}`);
  check([...document.querySelectorAll('.zb-settings-seg[aria-labelledby="zb-settings-l-flash"] button')].map((b) => b.textContent).join() === 'Off,1 s,2 s,3 s,5 s', 'the choices are Off, 1 s, 2 s, 3 s, and 5 s');

  document.querySelector<HTMLButtonElement>('[data-fk="flash:3"]')!.click();
  await settle(() => fakeSettings.flashSeconds === 3 && cssDuration() === '3s');
  check(fakeSettings.flashSeconds === 3 && pressed() === '3 s', 'a choice sends updateSettings { flashSeconds: 3 }');
  check(cssDuration() === '3s', `the editor uses the new duration: --zb-flash-duration ${cssDuration()}`);
  zb.settings.toggle();
  // At the start: CodeMirror draws decorations only in the visible part of the text.
  await request('insert', { text: 'FLASH CHECK\n', at: 'start' }, 'notes');
  await settle(() => !!lastFlash());
  const flash = lastFlash();
  check(!!flash && getComputedStyle(flash).animationDuration === '3s', `the agent edit flashes for 3 s: ${flash ? getComputedStyle(flash).animationDuration : 'no flash'}`);

  let refused = '';
  try {
    await zb.shellCall('updateSettings', { flashSeconds: 4 });
  } catch (e) {
    refused = e instanceof Error ? e.message : String(e);
  }
  check(/flashSeconds must be one of 0, 1, 2, 3, 5/.test(refused) && fakeSettings.flashSeconds === 3, 'updateSettings refuses 4 seconds and changes nothing');

  await zb.shellCall('updateSettings', { flashSeconds: 0 });
  // The 3 s flash fades out, so this waits up to 5 s for its end.
  await until(() => !lastFlash(), 5000);
  check(!lastFlash(), 'the 3 s flash goes away after the fade');
  await request('insert', { text: 'NO FLASH\n', at: 'start' }, 'notes');
  // The edit is in, and the page has drawn it.
  await settle();
  check(!lastFlash(), 'Off: an agent edit does not flash');

  await zb.shellCall('updateSettings', { flashSeconds: 2 });
  await settle(() => cssDuration() === '2s');
  check(cssDuration() === '2s', 'back to the default of 2 s');
  await request('replace', { oldText: 'NO FLASH\nFLASH CHECK\n', newText: '' }, 'notes');

  // The color of the highlight: Theme by default, a named color uses its see-through -hl variant.
  const flashVar = () => document.documentElement.style.getPropertyValue('--flash');
  openSettings('advanced');
  await settle(() => !!document.querySelector('[data-fk="color:flash:theme"]'));
  check(document.querySelector('[data-fk="color:flash:theme"]')?.getAttribute('aria-checked') === 'true' && flashVar() === '', 'the highlight color is Theme by default');
  const flashColor = () => (fakeSettings.colors as Record<string, string | null>).flash;
  document.querySelector<HTMLButtonElement>('[data-fk="color:flash:blue"]')!.click();
  await settle(() => flashColor() === 'blue' && flashVar() === 'var(--c-blue-hl)');
  check((fakeSettings.colors as Record<string, string | null>).flash === 'blue' && flashVar() === 'var(--c-blue-hl)', `a color sends colors.flash and uses the see-through variant: ${flashVar()}`);
  check(document.querySelector('[data-fk="color:flash:blue"]')?.getAttribute('aria-checked') === 'true', 'the swatch shows chosen');
  document.querySelector<HTMLButtonElement>('[data-fk="color:flash:theme"]')!.click();
  await settle(() => flashColor() === null && flashVar() === '');
  check((fakeSettings.colors as Record<string, string | null>).flash === null && flashVar() === '', 'Theme goes back to the color of the theme');
  return done();
}
