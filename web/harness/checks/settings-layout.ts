// The settingsLayoutCheck group of the test page: npm run harness -- --only settingsLayoutCheck.
import { CATALOGS } from '../../src/i18n';
import { SECTIONS } from '../../src/ui/settings/model';
import { shellCall } from '../../src/ui/store';
import { focusables } from '../../src/widgets/dom';
import { EMBED, NO_HOST, TAURI } from '../env';
import { $ } from '../kit';
import { setWindowNote, windowNote } from '../shell/state';
import { settle } from '../shell/tabs';
import { openSettings } from '../shell/window';

/**
 * The layout of Settings: a group title shows only when its section has more
 * than one group, the element colors are in Advanced, "Show the logo", and the Agent permissions intro.
 */
export async function settingsLayoutCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { settings: { isOpen: boolean; toggle(): void } } }).zettelblock;
  const done = () => {
    if (zb.settings.isOpen) zb.settings.toggle();
    if (!EMBED) $('shell-test').textContent = out.join('\n');
    return out;
  };
  if (NO_HOST) {
    check(true, 'no host: no settings popup');
    return done();
  }
  const groups = () => [...document.querySelectorAll<HTMLElement>('.zb-settings-content > .zb-settings-group')];
  /** The section that Settings shows. */
  const current = (id: string) => document.querySelector(`[data-section="${id}"]`)?.getAttribute('aria-current') === 'page';
  const titleShown = (g: HTMLElement) => g.querySelector<HTMLElement>('.zb-settings-group-title')!.getBoundingClientRect().width > 1;
  for (const id of ['appearance', 'editor', 'spell', 'files', 'agents', 'permissions', 'keyboard', 'updates', 'about']) {
    openSettings(id);
    await settle(() => current(id));
    const gs = groups();
    const shown = gs.filter(titleShown).length;
    const named = gs.every((g) => g.getAttribute('role') === 'group' && g.getAttribute('aria-label') === g.querySelector('.zb-settings-group-title')?.textContent);
    check(named && (gs.length === 1 ? shown === 0 : shown === gs.length), `${id}: ${gs.length} groups, ${shown} titles on screen, each group keeps its name`);
  }
  // Advanced stays on the appearance page and is collapsed.
  const area = () => document.querySelector<HTMLDetailsElement>('.zb-settings-content > details.zb-settings-advanced');
  const summary = () => area()?.querySelector<HTMLElement>(':scope > summary') ?? null;
  check(!SECTIONS.some((s) => (s.id as string) === 'advanced') && !document.querySelector('[data-section="advanced"]'), 'there is no Advanced section in the list');
  openSettings('appearance');
  await settle(() => current('appearance') && !!area());
  const previews = [...document.querySelectorAll<HTMLElement>('.zb-settings-tile')];
  const previewSizes = previews.map((tile) => {
    const card = tile.querySelector<HTMLElement>('.zb-settings-tile-card')!;
    const padding = getComputedStyle(tile);
    const available = tile.clientWidth - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight);
    return { available, width: card.offsetWidth, lines: [...card.children].map((line) => (line as HTMLElement).offsetWidth) };
  });
  check(previewSizes.length === 4 && previewSizes.every((size) =>
    Math.abs(size.width - size.available) <= 1 && size.lines.length === 3 && size.lines.every((width) => width > 10),
  ), `each theme preview fills its button and shows all three sample lines (${JSON.stringify(previewSizes)})`);
  if (area()?.open) summary()!.click();
  await settle(() => !area()?.open);
  const leaf = document.querySelector('[data-row="leaf"]');
  check(!leaf || (leaf.querySelector('.zb-settings-label')?.textContent === 'Show the logo' && leaf.querySelector('.zb-settings-help')?.textContent === 'The Zettelblock logo at the left of the tab strip.'), 'the logo row says "Show the logo"');
  check(!!area() && !area()!.open && summary()?.textContent === 'Advanced' && area() === document.querySelector('.zb-settings-content')!.lastElementChild, 'Appearance ends with a closed Advanced area');
  check(groups().length === 1 && !titleShown(groups()[0]), 'the area is not a second group: the Look title stays hidden');
  const swatch = document.querySelector<HTMLElement>('[data-fk="color:links:blue"]');
  check(!!swatch && !swatch.checkVisibility() && !focusables(document.querySelector('.zb-settings-content')!).includes(swatch), 'the closed area hides the colors from the eye and from Tab');
  summary()!.click();
  await settle(() => !!area()?.open);
  check(
    !!area()?.open &&
      [...area()!.querySelectorAll<HTMLElement>(':scope > .zb-settings-group')].map((g) => g.getAttribute('aria-label')).join() === 'Element colors,Agent changes' &&
      area()!.querySelectorAll('.zb-settings-color-row[aria-label]').length === 6,
    'open, it shows the six element colors, then the agent changes',
  );
  check(focusables(document.querySelector('.zb-settings-content')!).includes(summary()!), 'the summary takes the focus with Tab');
  summary()!.click();
  await settle(() => !area()?.open);
  zb.settings.toggle();
  await settle(() => !zb.settings.isOpen);
  openSettings('appearance');
  await settle(() => zb.settings.isOpen && current('appearance') && !!area());
  check(!!area() && !area()!.open, 'closed stays closed when Settings opens again (this session only)');
  openSettings('advanced');
  await settle(() => current('appearance') && !!area()?.open);
  check(document.querySelector('[data-section="appearance"]')?.getAttribute('aria-current') === 'page' && !!area()?.open, 'a link to Advanced opens Appearance with the area open');
  // About links to the support page with a plain link, no names and no list. A
  // German user reaches the German pages.
  for (const [language, label, button, website, support, privacy] of [
    ['en', 'Thank-you note', 'Support Zettelblock', 'https://zettelblock.app', 'https://zettelblock.app/support/', 'https://zettelblock.app/privacy/'],
    ['de', 'Dankeskarte', 'Zettelblock unterstützen', 'https://zettelblock.app/de/', 'https://zettelblock.app/de/unterstuetzen/', 'https://zettelblock.app/de/datenschutz/'],
  ] as const) {
    await shellCall('updateSettings', { language });
    openSettings('about');
    await settle(() => current('about') && !!document.querySelector('[data-row="thank-you-note"]'));
    const noteRow = document.querySelector('[data-row="thank-you-note"]');
    check(
      noteRow?.querySelector('.zb-settings-label')?.textContent === label && noteRow?.querySelector('.zb-settings-link')?.textContent === button,
      `${language}: About has the row ${label} with the button ${button}`,
    );
    const opened: string[] = [];
    for (const row of ['website', 'thank-you-note', 'privacy']) {
      setWindowNote('');
      document.querySelector<HTMLButtonElement>(`[data-row="${row}"] .zb-settings-link`)?.click();
      await settle(() => windowNote !== '');
      opened.push(windowNote);
    }
    check(opened.join() === `open ${website},open ${support},open ${privacy}`, `${language}: About opens the website, support and privacy pages of the language (${opened.join()})`);
    // The license (MIT): its name, the short notice, no other license, and the
    // license text inside Settings, from the build itself.
    const licenseRow = document.querySelector('[data-row="license"]');
    const notice = document.querySelector('[data-row="legal-notice"]')?.textContent ?? '';
    check(
      licenseRow?.querySelector('.zb-settings-stack-inline > span')?.textContent === 'MIT' &&
        licenseRow?.querySelectorAll('.zb-settings-link').length === 1 &&
        notice === (CATALOGS[language]?.['settings.sections.legal_notice'] ?? '') &&
        /Tristan Ripke/.test(notice) &&
        !/\b(?:A|L)?GPL\b|\bGNU\b|\bApache\b|\bBSD\b|\bMPL\b|\bCreative Commons\b/i.test(document.querySelector('.zb-settings-content')?.textContent ?? ''),
      `${language}: About names MIT with only View the license, shows the legal notice, and names no other license`,
    );
    setWindowNote('');
    licenseRow?.querySelector<HTMLButtonElement>('[data-fk="license-view"]')?.click();
    await settle(() => !!document.querySelector('.zb-settings-notices-text'));
    const licenseText = document.querySelector('.zb-settings-notices-text')?.textContent ?? '';
    check(/MIT License/.test(licenseText) && /Permission is hereby granted/.test(licenseText) && windowNote === '', `${language}: View the license shows the MIT text inside Settings, with no browser (${licenseText.length} characters)`);
    document.querySelector<HTMLButtonElement>('[data-fk="notices-back"]')?.click();
    await settle(() => !!document.querySelector('[data-row="license"]'));
    check(!!document.querySelector('[data-row="license"]'), `${language}: Back returns to About`);
    if (TAURI) {
      openSettings('updates');
      await settle(() => current('updates'));
      setWindowNote('');
      document.querySelector<HTMLButtonElement>('[data-row="update-mode"] .zb-settings-link')?.click();
      await settle(() => windowNote !== '');
      check(windowNote === `open ${privacy}#updates`, `${language}: the update choices open the updates part of that privacy page (${windowNote})`);
    }
  }
  await shellCall('updateSettings', { language: 'system' });
  await settle();
  openSettings('permissions');
  await settle(() => current('permissions'));
  const helps =[...document.querySelectorAll('.zb-settings-content .zb-settings-help.zb-settings-group-help')].map((e) => e.textContent ?? '');
  check(helps.length === 2 && /^Choose what coding agents may do through Zettelblock\./.test(helps[0]) && /^The switches do not stop an agent/.test(helps[1]), 'Agent permissions has the two paragraphs at the top');
  const last = document.querySelector('.zb-settings-content')?.lastElementChild;
  check(!!last && last.classList.contains('zb-settings-group'), 'no text after the last group of switches');
  // The help line under the file types table needs more space above it.
  openSettings('files');
  await settle(() => current('files') && !!document.querySelector('[data-group="file-types"] table'));
  const typesGroup = document.querySelector('[data-group="file-types"]');
  const typesTable = typesGroup?.querySelector('table')?.getBoundingClientRect();
  const typesHelp = typesGroup?.querySelector(':scope > .zb-settings-group-help')?.getBoundingClientRect();
  const helpGap = typesTable && typesHelp ? Math.round(typesHelp.top - typesTable.bottom) : -1;
  check(helpGap >= 12, `Files: the help line keeps a gap under the file types table (${helpGap} px)`);
  // Reset all sits at the very top, above the list, right aligned.
  openSettings('keyboard');
  await settle(() => current('keyboard') && !!document.querySelector('[data-fk="keys-reset-all"]'));
  const content = document.querySelector<HTMLElement>('.zb-settings-content')!;
  const resetAll = content.querySelector<HTMLElement>('[data-fk="keys-reset-all"]');
  const list = content.querySelector<HTMLElement>('.zb-settings-keylist');
  // The search field comes first, and Reset all is on the same line, at the right.
  const controls = [...content.querySelectorAll<HTMLElement>('button:not([hidden]), input, select, textarea')];
  check(
    !!resetAll && !!list && controls[0]?.dataset.fk === 'keys-filter' && controls[1] === resetAll && resetAll.getBoundingClientRect().bottom <= list.getBoundingClientRect().top &&
      Math.abs(resetAll.getBoundingClientRect().right - list.getBoundingClientRect().right) <= 2,
    'Shortcuts: the search field, then Reset all, above the list, right aligned',
  );
  // Updates is its own group in the settings.
  openSettings('updates');
  await settle(() => current('updates'));
  check(document.querySelector('[data-section="updates"]')?.getAttribute('aria-current') === 'page' && !!content.querySelector('[data-row], .zb-settings-help'), 'Updates is its own section');
  openSettings('about');
  await settle(() => current('about'));
  check(!content.querySelector('[data-fk^="update"]') && !!content.querySelector('[data-row="version"]'), 'About has no update controls, but the version');
  return done();
}
