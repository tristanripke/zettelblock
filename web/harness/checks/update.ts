// The updateCheck group of the test page: npm run harness -- --only updateCheck.
import { CATALOGS } from '../../src/i18n';
import { shellCall, ui } from '../../src/ui/store';
import { EMBED, NO_HOST, SHELL_KIND, TAURI } from '../env';
import { $ } from '../kit';
import { fakeSettings, windowNote } from '../shell/state';
import { settle } from '../shell/tabs';
import { send } from '../shell/transport';
import { askUpdatesAgain, openSettings, sendUpdate, showUpdateState, UPDATE_BASE } from '../shell/window';

/**
 * The footer row of the first-start card: the link and Confirm are children of one row, the link
 * starts at the left edge of the radio buttons, Confirm ends at the right content edge, and the
 * vertical centers of the link text and the button agree within 1 px.
 */
function footerAligned(card: HTMLElement): boolean {
  const row = card.querySelector('.zb-fs-footer');
  const link = row?.querySelector('.zb-fs-link');
  const confirm = row?.querySelector('.zb-fs-confirm');
  const radio = card.querySelector('.zb-fs-choice input');
  if (!row || !link || !confirm || !radio) return false;
  const l = link.getBoundingClientRect();
  const c = confirm.getBoundingClientRect();
  const r = radio.getBoundingClientRect();
  const content = card.getBoundingClientRect().right - parseFloat(getComputedStyle(card).paddingRight) - parseFloat(getComputedStyle(card).borderRightWidth);
  const centers = Math.abs((l.top + l.bottom) / 2 - (c.top + c.bottom) / 2);
  return Math.abs(l.left - r.left) <= 1 && Math.abs(c.right - content) <= 1 && centers <= 1 && l.right < c.left;
}

/** The first-start bar, the dot, each update state, the release notes, and the licenses view (19.5). */
export async function updateCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel);
  const modal = () => (window as unknown as { zettelblock?: { settings?: { isOpen: boolean; toggle(): void } } }).zettelblock?.settings;
  const done = () => {
    if (modal()?.isOpen) modal()!.toggle();
    if (!EMBED) $('shell-test').textContent = out.join('\n');
    return out;
  };
  const bar = q<HTMLElement>('.zb-firststart');
  if (!TAURI) {
    check(!bar || bar.hidden === true, `${SHELL_KIND}: no first-start bar (no updateMode, no updater)`);
    // The licenses view is the same in every Shell with a settings popup.
    if (!NO_HOST) await licensesPart(check, q);
    return done();
  }

  // The first-start question.
  askUpdatesAgain();
  await settle(() => !!bar && !bar.hidden);
  check(!!bar && !bar.hidden, 'the bar asks while updateMode is null');
  check(q<HTMLInputElement>('.zb-firststart input[value="automatic"]')?.checked === true, 'Automatic is preselected');
  check(!bar!.contains(document.activeElement), 'the bar does not take the focus, so typing goes on');
  // A background pane can hold the slide-in animation on its first frame: measure without it.
  bar!.style.animation = 'none';
  const b = bar!.getBoundingClientRect();
  bar!.style.animation = '';
  // The small card at the bottom right of the window, over the editor. In the
  // harness the window is the editor area left of the panel (harness.css).
  const stageRight = document.getElementById('stage')!.getBoundingClientRect().right;
  check(Math.abs(stageRight - b.right - 16) <= 1 && Math.abs(window.innerHeight - b.bottom - 16) <= 1, 'a small card at the bottom right');
  check(b.width <= 321 && b.height <= 300, `it stays small: ${Math.round(b.width)} x ${Math.round(b.height)} px`);
  // Each label says that the app goes online.
  const labels = [...bar!.querySelectorAll('.zb-fs-choice-label')].map((l) => l.textContent).join(' / ');
  check(
    q('.zb-fs-title')?.textContent === 'Updates' &&
      labels === 'Automatically check for updates online and install them / Notify me when there is an update available online / Manually check for updates online' &&
      q('.zb-fs-confirm')?.textContent === 'Confirm',
    `the final texts: Updates; ${labels}; Confirm`,
  );
  check(
    q('.zb-fs-link')?.textContent === 'Privacy notice' && !/GitHub|USA|IP address|update server/.test(bar!.textContent ?? ''),
    'under the choices only the link "Privacy notice" (the details are on the privacy page)',
  );
  // The privacy notice link lines up visually with the confirm button.
  check(footerAligned(bar!), 'the link and Confirm share one footer row: link left, in line with the radios, and both centered on one line');
  q<HTMLButtonElement>('.zb-fs-link')!.click();
  await settle();
  check(windowNote === 'open https://zettelblock.app/privacy/#updates', 'Privacy notice opens the updates part of the privacy page');
  await shellCall('updateSettings', { language: 'de' });
  await settle();
  q<HTMLButtonElement>('.zb-fs-link')?.click();
  await settle();
  check(windowNote === 'open https://zettelblock.app/de/datenschutz/#updates', `in German it opens the German page (${windowNote})`);
  await shellCall('updateSettings', { language: 'system' });
  await settle();
  q<HTMLButtonElement>('.zb-fs-close')!.click();
  await settle(() => bar!.hidden === true);
  check(bar!.hidden === true && fakeSettings.updateMode === null, 'the close button hides it and sets nothing (offline)');
  askUpdatesAgain();
  await settle(() => bar!.hidden !== true);
  check(bar!.hidden !== true, 'it asks again at the next start');
  q<HTMLInputElement>('.zb-firststart input[value="notify"]')!.click();
  q<HTMLButtonElement>('.zb-fs-confirm')!.click();
  await settle();
  check(fakeSettings.updateMode === 'notify' && bar!.hidden === true, 'Confirm sets the chosen mode (Notify me) and hides the bar');
  askUpdatesAgain();
  await settle(() => bar!.hidden !== true);
  q<HTMLButtonElement>('.zb-fs-confirm')!.click();
  await settle();
  check(fakeSettings.updateMode === 'automatic', 'Confirm without a change sets Automatic');

  // The dot and the states.
  showUpdateState(3);
  await settle(() => !!q('.zb-settings-notes .md'));
  check(!!q('.zb-cog-dot') && !!q('.zb-settings-nav-item[data-section="updates"] .zb-settings-dot') && !q('.zb-settings-nav-item[data-section="about"] .zb-settings-dot'), 'available: a dot on the cog and on Updates');
  const notes = q('.zb-settings-notes .md');
  check(!!notes?.querySelector('.md-h2') && notes.querySelectorAll('li').length === 3 && !!notes.querySelector('code') && !!notes.querySelector('strong'), 'the release notes render as markdown');
  check(
    !!notes && !notes.querySelector('img, script, [href], [src]') && /Screenshot of the new tab strip/.test(notes.textContent ?? '') && /Raw HTML shows as text/.test(notes.textContent ?? ''),
    'the notes load nothing: images show their alt text, HTML shows as text, links have no href',
  );
  const links = [...(notes?.querySelectorAll<HTMLElement>('.md-link') ?? [])];
  links[0]?.click();
  await settle();
  check(links.length === 1 && windowNote === 'open https://zettelblock.app/releases/0.2.0', 'an https link opens in the browser, and a javascript: link is plain text');
  check(q('[data-fk="update-go"]')?.textContent === 'Download and restart', 'available: "Download and restart"');
  showUpdateState(4);
  await settle(() => !!q('.zb-settings-progress'));
  check(q('.zb-settings-progress')?.getAttribute('aria-valuenow') === '40' && !q('[data-fk="update-go"]'), 'downloading: a slim progress bar at 40 %');
  check(!!q('.zb-cog-dot') && !!q('.zb-settings-nav-item[data-section="updates"] .zb-settings-dot'), 'downloading: the dot stays on the cog and on Updates');
  showUpdateState(5);
  await settle();
  check(q('[data-fk="update-go"]')?.textContent === 'Restart to update' && !!q('.zb-cog-dot'), 'ready: "Restart to update", the dot stays');
  showUpdateState(6);
  await settle(() => !!q('[data-fk="update-retry"]'));
  check(!!q('[data-fk="update-retry"]') && !q('.zb-cog-dot'), 'error: one calm line with "Try again", no dot');
  // The Shell's error code gives the catalog text in the UI language. Without a known code, the Shell's text.
  const errorLine = () => q('.zb-settings-error')?.firstChild?.textContent ?? '';
  for (const language of ['en', 'de'] as const) {
    await shellCall('updateSettings', { language });
    for (const [code, key] of [
      ['unreachable', 'settings.sections.update_error_unreachable'],
      ['noUpdate', 'settings.sections.update_error_no_update'],
      ['badSignature', 'settings.sections.update_error_bad_signature'],
      ['failed', 'settings.sections.update_error_failed'],
    ] as const) {
      sendUpdate({ ...UPDATE_BASE, lastCheck: new Date().toISOString(), state: 'error', error: 'Shell English text.', errorCode: code });
      await settle();
      const want = CATALOGS[language]?.[key];
      check(!!want && errorLine() === want, `${language} error ${code}: the catalog text (${errorLine()})`);
    }
  }
  sendUpdate({ ...UPDATE_BASE, lastCheck: new Date().toISOString(), state: 'error', error: 'Shell English text.', errorCode: 'somethingNew' });
  await settle();
  check(errorLine() === 'Shell English text.', `an unknown error code shows the Shell's text (${errorLine()})`);
  await shellCall('updateSettings', { language: 'system' });
  await settle();
  showUpdateState(7);
  await settle(() => !!q('[data-fk="link:Get it on zettelblock.app"]'));
  check(!q('[data-fk="update-go"]') && !!q('[data-fk="link:Get it on zettelblock.app"]'), 'no installer: the link "Get it on zettelblock.app" instead of a button');
  await noInstallerChoices(check, q, bar!);
  showUpdateState(2);
  await settle(() => !!q('.zb-settings-ok'));
  check(!q('.zb-cog-dot') && /up to date/.test(q('.zb-settings-ok')?.textContent ?? ''), 'up to date: no dot');

  await licensesPart(check, q);
  showUpdateState(0);
  return done();
}

/**
 * A copy that cannot install updates itself behaves the same in Automatic and Notify, so it offers only Notify and
 * Manual. Settings shows a stored Automatic as Notify, with the help for this copy. The first-start card shows the
 * two choices with Notify preselected, also when the update state comes after the card.
 */
async function noInstallerChoices(check: (ok: boolean, text: string) => void, q: <T extends HTMLElement = HTMLElement>(sel: string) => T | null, bar: HTMLElement) {
  const radios = (sel: string) => [...document.querySelectorAll<HTMLInputElement>(sel)];
  const values = (list: HTMLInputElement[]) => list.map((r) => `${r.value || r.dataset.fk}${r.checked ? '*' : ''}`).join(', ');
  const saved = fakeSettings.updateMode;
  try {
    // Settings, Updates, with a stored Automatic: the update state without an installer is the current one.
    await settle(() => ui.update?.canInstall === false);
    fakeSettings.updateMode = 'automatic';
    send({ type: 'settingsChanged', ...fakeSettings });
    openSettings('updates');
    await settle(() => !!q('[data-fk="update-mode:notify"]'));
    const inSettings = radios('[data-fk^="update-mode:"]');
    const help = CATALOGS.en?.['settings.sections.zettelblock_checks_at_start_and_2_noinstall'] ?? '';
    const rowText = q('[data-row="update-mode"]')?.textContent ?? '';
    check(
      !q('[data-fk="update-mode:automatic"]') && inSettings.length === 2 && q<HTMLInputElement>('[data-fk="update-mode:notify"]')?.checked === true && fakeSettings.updateMode === 'automatic',
      `no installer, Settings: only Notify and Manual, and a stored Automatic shows as Notify (${inSettings.map((r) => `${r.dataset.fk}${r.checked ? '*' : ''}`).join(', ')})`,
    );
    check(!!help && rowText.includes(help), 'no installer, Settings: Notify says where the new version is (the help for a copy without an installer)');

    // The first-start card after the update state: two choices, Notify preselected.
    askUpdatesAgain();
    await settle(() => bar.hidden !== true);
    const after = radios('.zb-firststart input[type="radio"]');
    check(!bar.hidden && values(after) === 'notify*, manual', `no installer, the first-start card: Notify and Manual, Notify preselected (${values(after)})`);

    // The update state after the card: the card shows three choices, then two, and Confirm stores Notify.
    sendUpdate({ canInstall: true });
    await settle(() => ui.update?.canInstall === true);
    askUpdatesAgain();
    await settle(() => bar.hidden !== true && radios('.zb-firststart input[type="radio"]').length === 3);
    const before = values(radios('.zb-firststart input[type="radio"]'));
    sendUpdate({ canInstall: false });
    await settle(() => radios('.zb-firststart input[type="radio"]').length === 2);
    const later = values(radios('.zb-firststart input[type="radio"]'));
    q<HTMLButtonElement>('.zb-fs-confirm')?.click();
    await settle(() => bar.hidden === true);
    check(
      before === 'automatic*, notify, manual' && later === 'notify*, manual' && fakeSettings.updateMode === 'notify',
      `no installer, when the update state comes after the card: the card turns to Notify and Manual, and Confirm stores Notify (${before}, then ${later}, stored ${fakeSettings.updateMode})`,
    );
  } finally {
    sendUpdate({ canInstall: true });
    fakeSettings.updateMode = saved;
    send({ type: 'settingsChanged', ...fakeSettings });
    await settle();
  }
}

/** The licenses view in About: markdown, scrollable, keeps its place on a redraw, Back. */
async function licensesPart(check: (ok: boolean, text: string) => void, q: <T extends HTMLElement = HTMLElement>(sel: string) => T | null) {
  openSettings('about');
  await settle(() => !!q('[data-fk="notices"]'));
  q<HTMLButtonElement>('[data-fk="notices"]')?.click();
  await settle(() => !!q('.zb-settings-notices-text'));
  const view = q('.zb-settings-notices-text');
  check(!!view?.querySelector('.md h4') && view.querySelectorAll('pre').length === 4, 'the third-party licenses render as markdown (headings, license blocks)');
  if (view) {
    view.scrollTop = 120;
    const before = view.scrollTop;
    send({ type: 'settingsChanged', ...fakeSettings });
    await settle();
    check(before > 0 && q('.zb-settings-notices-text')?.scrollTop === before, 'the licenses view keeps its scroll place when the popup redraws');
  }
  q<HTMLButtonElement>('[data-fk="notices-back"]')?.click();
  await settle(() => !q('.zb-settings-notices-text'));
  check(!q('.zb-settings-notices-text') && !!q('[data-fk="notices"]'), 'Back returns to About');
}
