// The whatsNewCheck group of the test page: npm run harness -- --only whatsNewCheck.
import { EditorView } from '@codemirror/view';
import { tabParts } from '../../src/ui/chrome';
import { BUILD_HAS_PROMO, setPromoForTest, setReleaseNotesForTest } from '../../src/ui/whatsnew';
import { PRESET, TAURI } from '../env';
import { $ } from '../kit';
import { SAMPLE_PROMO } from '../promo-sample';
import { fakePrivacySeen, fakeSettings, fakeUpdate, setFakePrivacySeen, setWindowNote, windowNote } from '../shell/state';
import { settle } from '../shell/tabs';
import { send } from '../shell/transport';
import { openSettings } from '../shell/window';

export async function whatsNewCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  type Card = { isShown: boolean; el: HTMLElement; reset(): void; check(): void };
  const zb = (window as unknown as {
    zettelblock: {
      whatsNew: Card;
      firstStart: { isShown: boolean; reset(): void };
      settings: { isOpen: boolean; toggle(): void };
      chrome: { render(): void };
      shellCall(m: string, p: Record<string, unknown>): Promise<unknown>;
      active(): { view: EditorView } | undefined;
    };
  }).zettelblock;
  const notes = (lang: 'en' | 'de', privacy: boolean) =>
    [
      '---',
      'version: 0.1.0',
      'date: 2026-11-15',
      `privacy_changed: ${privacy}`,
      privacy ? 'privacy_line: The update check names the server country.' : 'privacy_line: ""',
      '---',
      ...(lang === 'en'
        ? ['- Line numbers beside the text.', '- A **word count** at the bottom of the tab.', '- Paste keeps the formatting of a web page.']
        : ['- Zeilennummern neben dem Text.', '- Eine **Wortanzahl** unten im Tab.', '- Einfügen behält die Formatierung einer Webseite.']),
    ].join('\n');
  const useNotes = (privacy: boolean) => setReleaseNotesForTest({ 'x/0.1.0.en.md': notes('en', privacy), 'x/0.1.0.de.md': notes('de', privacy) });
  // What shows: the modal of the whole What's new, or the small card of the privacy note alone.
  const modal = () => document.querySelector<HTMLElement>('.zb-wn-backdrop:not([hidden]) .zb-wn-dialog');
  const small = () => document.querySelector<HTMLElement>('.zb-whatsnew:not([hidden])');
  const card = () => modal() ?? small() ?? document.querySelector<HTMLElement>('.zb-whatsnew');
  const shown = () => !!modal() || !!small();
  const items = () => [...(card()?.querySelectorAll('.zb-wn-list li') ?? [])].map((li) => li.textContent);
  const click = (fk: string) => card()?.querySelector<HTMLButtonElement>(`[data-fk="${fk}"]`)?.click();
  // The close button has equal distance to the top and right.
  const closeGaps = () => {
    const k = card()!.getBoundingClientRect();
    const c = card()!.querySelector('[data-fk="wn:close"]')!.getBoundingClientRect();
    return { top: c.top - k.top, right: k.right - c.right };
  };
  // A new start: the host message as the Shell sends it, with privacyNoticeSeen when the fake Shell keeps it.
  const startAs = async (updatedFrom: string | null) => {
    zb.whatsNew.reset();
    send({
      type: 'host',
      platform: PRESET.platform,
      version: '0.1.0',
      fileUrlBase: PRESET.fileUrlBase,
      instance: 'harness',
      updatedFrom,
      ...(fakePrivacySeen !== null ? { privacyNoticeSeen: fakePrivacySeen } : {}),
    });
    await settle();
  };
  const saved = { updateMode: fakeSettings.updateMode, whatsNew: fakeSettings.whatsNew };
  try {
    useNotes(false);
    // The layout checks below hold with or without promo files in the build.
    setPromoForTest(SAMPLE_PROMO);
    await startAs(null);
    check(!shown(), 'the first start after an install shows no card');

    // The first-start card goes first, and the What's new card follows when it closes.
    if (TAURI) {
      fakeSettings.updateMode = null;
      send({ type: 'settingsChanged', ...fakeSettings });
      zb.firstStart.reset();
      await startAs('0.0.9');
      check(zb.firstStart.isShown && !shown(), 'while the first-start card shows, the What s new card waits');
      document.querySelector<HTMLButtonElement>('.zb-firststart [data-fk="fs:close"]')?.click();
      await settle(() => !zb.firstStart.isShown);
    } else await startAs('0.0.9');
    check(shown(), 'the first start after an update shows the card');
    check(card()?.querySelector('h2')?.textContent === "What's new in 0.1.0", `the title names the version (${card()?.querySelector('h2')?.textContent})`);
    check(
      items().join('|') === 'Line numbers beside the text.|A word count at the bottom of the tab.|Paste keeps the formatting of a web page.',
      `the highlights are plain text (${items().join('|')})`,
    );
    check(!card()?.querySelector('.zb-wn-privacy'), 'no privacy line when the policy did not change');
    // What's new is a modal with the same sizing and behavior as the Settings modal.
    check(
      !!modal() && card()?.getAttribute('role') === 'dialog' && card()?.getAttribute('aria-modal') === 'true' && card()!.contains(document.activeElement),
      'What s new is a modal dialog, and the focus goes into it',
    );
    // The width grows with the window up to 720 px, and the height follows the content: the taller column, up to
    // the window. So one of the two columns is filled by its content, and "All changes" sits at the bottom of the
    // notes column, also when the promo beside it is the taller one.
    const box = card()!.getBoundingClientRect();
    // The backdrop starts below the page's title row, and the modal sits in the middle of the backdrop.
    const area = document.querySelector<HTMLElement>('.zb-wn-backdrop')!.getBoundingClientRect();
    const modalWidth = Math.min(Math.max(0.6 * innerWidth, 600), 720, innerWidth - 64);
    const filled = (column: HTMLElement | null, first: Element | null | undefined, last: Element | null | undefined) => {
      if (!column || !first || !last) return false;
      const c = column.getBoundingClientRect();
      const s = getComputedStyle(column);
      return Math.abs(first.getBoundingClientRect().top - c.top - parseFloat(s.paddingTop)) < 2 && Math.abs(c.bottom - last.getBoundingClientRect().bottom - parseFloat(s.paddingBottom)) < 2;
    };
    const notesColumn = card()!.querySelector<HTMLElement>('.zb-wn-notes');
    const promoColumn = card()!.querySelector<HTMLElement>('.zb-wn-promo');
    const allLink = card()!.querySelector<HTMLElement>('.zb-wn-all');
    const promoFilled = filled(promoColumn, promoColumn?.firstElementChild, promoColumn?.lastElementChild);
    const notesFilled = filled(notesColumn, notesColumn?.firstElementChild, allLink) && !!allLink && allLink.getBoundingClientRect().top - card()!.querySelector('.zb-wn-list')!.getBoundingClientRect().bottom < 20;
    const pinned = !!notesColumn && !!allLink && Math.abs(notesColumn.getBoundingClientRect().bottom - parseFloat(getComputedStyle(notesColumn).paddingBottom) - allLink.getBoundingClientRect().bottom) < 2;
    check(
      Math.abs(box.width - modalWidth) < 3 &&
        box.height <= area.height - 64 + 1 &&
        (promoFilled || notesFilled) &&
        pinned &&
        Math.abs((box.left + box.right) / 2 - innerWidth / 2) < 2 &&
        Math.abs((box.top + box.bottom) / 2 - (area.top + area.bottom) / 2) < 2,
      `the modal is at most 720 px wide, as tall as its taller column with All changes at the bottom of the notes, and sits in the middle of the backdrop (${box.width.toFixed(0)}x${box.height.toFixed(0)}, promo filled ${promoFilled}, notes filled ${notesFilled}, link at the bottom ${pinned})`,
    );
    check(Math.abs(closeGaps().top - closeGaps().right) < 0.5, `the × of the modal has the same distance to the top and the right (${closeGaps().top} and ${closeGaps().right} px)`);
    const editor = document.querySelector<HTMLElement>('#app');
    check(!!editor?.closest('[inert]') || !!editor?.inert, 'the page behind the modal is inert');
    // The page's title row stays above the backdrop, undimmed: its window controls and its drag area answer, and its
    // tabs, + and the cog take no input, also after the row draws again.
    const row = document.querySelector<HTMLElement>('.zb-chrome');
    const blocked = () => (row ? tabParts(row).map((el) => !!el.closest('[inert]')) : []);
    if (row && row.getClientRects().length > 0) {
      const r = row.getBoundingClientRect();
      check(Math.abs(area.top - r.bottom) < 1 && !row.closest('[inert]'), `the backdrop starts below the title row, which stays usable (backdrop top ${area.top.toFixed(0)}, row bottom ${r.bottom.toFixed(0)} px)`);
      const live = [...row.querySelectorAll<HTMLElement>('.zb-controls button, .zb-drag')].filter((el) => el.getBoundingClientRect().width > 0);
      const answers = (el: HTMLElement) => {
        const b = el.getBoundingClientRect();
        const hit = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
        return !!hit && el.contains(hit) && !el.closest('[inert]');
      };
      check(live.length > 0 && live.every(answers), `the window controls and the drag area answer above the modal (${live.filter(answers).length} of ${live.length})`);
      check(blocked().length >= 2 && blocked().every(Boolean), `the tabs, + and the cog of the title row take no input (${blocked().join(', ')})`);
      zb.chrome.render();
      check(blocked().length >= 2 && blocked().every(Boolean), 'the title row keeps them blocked when it draws again');
    } else check(area.top === 0 && area.bottom === innerHeight, `without the page's title row the backdrop covers the whole window (${area.top}, ${area.bottom})`);
    setWindowNote('');
    click('wn:all');
    await settle();
    check(windowNote === 'open https://zettelblock.app/changelog/', `All changes opens the changelog (${windowNote})`);
    click('wn:close');
    await settle();
    check(
      !shown() && card()?.childElementCount === 0 && !editor?.closest('[inert]') && !blocked().some(Boolean),
      'one click closes the modal, it keeps no hidden buttons, and the page and the tabs are usable again',
    );
    zb.whatsNew.check();
    check(!shown(), 'the card shows once a start');

    // The setting off: no card, unless the privacy notice changed. First a Shell that does not keep
    // privacyNoticeSeen: the note shows once, after the update.
    await zb.shellCall('updateSettings', { whatsNew: false });
    await startAs('0.0.9');
    check(!shown(), 'with the setting off, an update shows no card');
    useNotes(true);
    await startAs('0.0.9');
    // What the note says. The note alone shows it as a title and a line, so join them.
    // The heading is the title row of the note alone, and the box heading in the modal.
    const privacyText = () => {
      const line = card()?.querySelector('.zb-wn-privacy-line')?.textContent ?? '';
      const heading = card()?.dataset.mode === 'privacy' ? card()?.querySelector('h2')?.textContent : card()?.querySelector('.zb-wn-privacy-title')?.textContent;
      return heading ? `${heading}: ${line}` : line;
    };
    check(
      shown() && card()?.dataset.mode === 'privacy' && card()?.querySelector('h2')?.textContent === 'The privacy notice changed' && privacyText() === 'The privacy notice changed: The update check names the server country.',
      `with the setting off, a changed privacy notice still shows (${privacyText()})`,
    );
    // The note alone is a plain card. So: the title row
    // with the ×, then the change at the full width, then the Privacy notice link on the left. No inner box.
    const rowOk = () => {
      const link = card()?.querySelector<HTMLElement>('[data-fk="wn:privacy-link"]');
      const x = card()?.querySelector<HTMLElement>('[data-fk="wn:close"]');
      const title = card()?.querySelector<HTMLElement>('h2');
      const text = card()?.querySelector<HTMLElement>('.zb-wn-privacy-line');
      const box = card()?.querySelector<HTMLElement>('.zb-wn-privacy');
      if (!link || !x || !title || !text || !box) return false;
      const l = link.getBoundingClientRect();
      const c = x.getBoundingClientRect();
      const h = title.getBoundingClientRect();
      const t = text.getBoundingClientRect();
      const k = card()!.getBoundingClientRect();
      const inner = k.width - parseFloat(getComputedStyle(card()!).paddingLeft) - parseFloat(getComputedStyle(card()!).paddingRight) - 2;
      const style = getComputedStyle(box);
      const plain = style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.borderLeftStyle === 'none' && style.borderTopStyle === 'none' && parseFloat(style.paddingLeft) === 0;
      return (
        plain &&
        Math.abs((h.top + h.bottom) / 2 - (c.top + c.bottom) / 2) < 4 &&
        c.left >= h.right - 1 &&
        t.top >= h.bottom - 1 &&
        Math.abs(t.width - inner) < 2 &&
        l.top >= t.bottom - 1 &&
        Math.abs(l.left - t.left) < 2
      );
    };
    check(
      card()?.querySelector('[data-fk="wn:privacy-link"]')?.textContent === 'Privacy notice' &&
        !card()?.querySelector('[data-fk="wn:privacy-close"]') &&
        !/Read it|Close/.test(card()?.textContent ?? '') &&
        rowOk(),
      'the note alone: the title row with the ×, the change at the full width, the Privacy notice link below it',
    );
    check(Math.abs(closeGaps().top - closeGaps().right) < 0.5, `the × of the note alone has the same distance to the top and the right (${closeGaps().top} and ${closeGaps().right} px)`);
    setWindowNote('');
    click('wn:privacy-link');
    await settle();
    check(windowNote === 'open https://zettelblock.app/privacy/' && !shown(), `Privacy notice opens the privacy page and closes the note (${windowNote})`);

    // A Shell that keeps privacyNoticeSeen: the note shows on every start until the user opens its link or closes it.
    setFakePrivacySeen('0.0.9');
    await startAs('0.0.9');
    check(shown() && card()?.dataset.mode === 'privacy', 'the note shows after the update');
    await startAs(null);
    check(shown() && card()?.dataset.mode === 'privacy', 'and again on the next start, while the user did not act on it');
    click('wn:close');
    await settle();
    check(!shown() && fakePrivacySeen === '0.1.0', `Close tells the Shell (${fakePrivacySeen})`);
    await startAs(null);
    check(!shown(), 'after Close, the next start shows no note');
    setFakePrivacySeen('0.0.9');
    await startAs(null);
    click('wn:privacy-link');
    await settle();
    check(!shown() && fakePrivacySeen === '0.1.0', 'opening the Privacy notice link counts too');
    // An update over two versions with their own change: the newest note, and a line about the earlier ones.
    setReleaseNotesForTest({ 'x/0.0.9.en.md': notes('en', true).replace('version: 0.1.0', 'version: 0.0.9'), 'x/0.1.0.en.md': notes('en', true) });
    setFakePrivacySeen('0.0.8');
    await startAs('0.0.8');
    check(
      card()?.querySelector('.zb-wn-privacy-earlier')?.textContent === 'Earlier changes are in the change log of the privacy notice.' &&
        privacyText().startsWith('The privacy notice changed: The update check'),
      'an update over two changes shows the newest note and points to the change log',
    );
    click('wn:close');
    await settle();
    check(fakePrivacySeen === '0.1.0', 'Close marks the newest note as seen');
    // An update from an older version past a privacy change, with an older Shell
    // that does not keep privacyNoticeSeen: the change of the skipped version shows all the same.
    setFakePrivacySeen(null);
    const skipped = notes('en', true).replace('version: 0.1.0', 'version: 0.0.9');
    setReleaseNotesForTest({ 'x/0.0.9.en.md': skipped, 'x/0.1.0.en.md': notes('en', false) });
    await startAs('0.0.8');
    check(
      shown() && card()?.dataset.mode === 'privacy' && privacyText().startsWith('The privacy notice changed: The update check') && !card()?.querySelector('.zb-wn-privacy-earlier'),
      'an update from 0.0.8 past the change of 0.0.9 shows that change, also without privacyNoticeSeen',
    );
    click('wn:close');
    setReleaseNotesForTest({ 'x/0.0.9.en.md': skipped, 'x/0.1.0.en.md': notes('en', true) });
    await startAs('0.0.8');
    setWindowNote('');
    card()?.querySelector<HTMLButtonElement>('[data-fk="wn:privacy-changes"]')?.click();
    await settle();
    check(windowNote === 'open https://zettelblock.app/privacy/#changes' && !shown(), `the earlier-changes line opens the change log of the privacy notice (${windowNote})`);
    useNotes(true);
    setFakePrivacySeen('0.1.0');
    await startAs('0.0.9');
    check(!shown(), 'a fresh install (seen is the installed version) shows no note');

    // The privacy line ends with its own link. The link moves to the row below the text.
    setFakePrivacySeen('0.0.9');
    setReleaseNotesForTest({
      'x/0.1.0.en.md': notes('en', true).replace(
        'privacy_line: The update check names the server country.',
        'privacy_line: Update checks now go to update.zettelblock.app. [Privacy notice](https://zettelblock.app/privacy/#updates)',
      ),
    });
    await startAs(null);
    check(
      privacyText() === 'The privacy notice changed: Update checks now go to update.zettelblock.app.' && !card()?.querySelector('.zb-wn-privacy-line button') && rowOk(),
      `the link of the line sits in the row, not in the text (${privacyText()})`,
    );
    setWindowNote('');
    click('wn:privacy-link');
    await settle();
    check(windowNote === 'open https://zettelblock.app/privacy/#updates', `the row link opens the address of the line (${windowNote})`);

    // With the setting on: the title row with the × first, then the privacy box at the
    // full width of the card, then the highlights. No Close in the row of the box (the card has ×).
    setFakePrivacySeen('0.0.9');
    await zb.shellCall('updateSettings', { whatsNew: true });
    await startAs('0.0.9');
    const notesCol = card()?.querySelector<HTMLElement>('.zb-wn-notes');
    const order = [...(notesCol?.children ?? [])].map((e) => (e.tagName === 'H2' ? 'title' : e.classList.contains('zb-wn-privacy') ? 'privacy' : e.tagName === 'UL' ? 'list' : e.classList.contains('zb-wn-all') ? 'all' : e.tagName));
    check(shown() && !!modal() && order.join() === 'title,privacy,list,all', `the notes are the title, the privacy box, the highlights, All changes (${order.join()})`);
    const titleBox = card()?.querySelector('h2')?.getBoundingClientRect();
    const closeBox = card()?.querySelector('[data-fk="wn:close"]')?.getBoundingClientRect();
    const privacyBox = card()?.querySelector('.zb-wn-privacy')?.getBoundingClientRect();
    const inner = notesCol ? notesCol.clientWidth - parseFloat(getComputedStyle(notesCol).paddingLeft) - parseFloat(getComputedStyle(notesCol).paddingRight) : 0;
    check(
      !!titleBox && !!closeBox && !!privacyBox && Math.abs((titleBox.top + titleBox.bottom) / 2 - (closeBox.top + closeBox.bottom) / 2) < 4 && closeBox.left >= titleBox.right && privacyBox.top >= titleBox.bottom - 1,
      'the × sits in the title row, and the privacy box below the title',
    );
    check(!!privacyBox && Math.abs(privacyBox.width - inner) < 2, `the privacy box takes the full width of the notes (${privacyBox?.width.toFixed(0)} of ${inner.toFixed(0)} px)`);
    // The privacy notice box has rounded corners and a green border, not a left side bar.
    const boxStyle = getComputedStyle(card()!.querySelector('.zb-wn-privacy')!);
    const accentProbe = document.createElement('i');
    accentProbe.style.color = 'var(--accent)';
    card()!.append(accentProbe);
    const accent = getComputedStyle(accentProbe).color;
    accentProbe.remove();
    const sides = (['Top', 'Right', 'Bottom', 'Left'] as const).map((side) => `${boxStyle[`border${side}Width`]} ${boxStyle[`border${side}Style`]} ${boxStyle[`border${side}Color`]}`);
    check(
      boxStyle.borderTopLeftRadius === boxStyle.borderBottomRightRadius && parseFloat(boxStyle.borderTopLeftRadius) >= 6 && boxStyle.boxShadow === 'none' && sides.every((s) => s === `1px solid ${accent}`),
      `the privacy box has round corners and a thin accent border on all four sides, with no bar (${boxStyle.borderTopLeftRadius}, ${sides[0]})`,
    );
    // The text keeps the place it had beside the bar: 13 px from the left edge of the box.
    const boxHeading = card()?.querySelector('.zb-wn-privacy-title')?.getBoundingClientRect();
    check(!!boxHeading && !!privacyBox && Math.abs(boxHeading.left - privacyBox.left - 13) < 0.5, `the text of the privacy box starts 13 px from its left edge (${boxHeading && privacyBox ? boxHeading.left - privacyBox.left : 'none'} px)`);
    check(!!card()?.querySelector('[data-fk="wn:privacy-link"]') && !card()?.querySelector('[data-fk="wn:privacy-close"]'), 'in the whole card the row has the link only');
    // A framed box with its own heading, first in the tab order, no promo styling in it.
    const firstFocus = [...(card()?.querySelectorAll<HTMLElement>('button, a[href]') ?? [])][0];
    check(
      card()?.querySelector('.zb-wn-privacy > h3.zb-wn-privacy-title')?.textContent === 'The privacy notice changed' &&
        firstFocus?.dataset.fk === 'wn:privacy-link' &&
        document.activeElement === firstFocus &&
        !card()?.querySelector('.zb-wn-privacy .zb-wn-promo-button'),
      'the privacy box has its own heading, and its link is the first control and has the focus',
    );
    setPromoForTest(SAMPLE_PROMO);
    await startAs('0.0.9');
    click('wn:promo-button');
    await settle();
    check(!!card()?.querySelector('.zb-wn-privacy') && fakePrivacySeen === '0.0.9', 'a click on the promo button does not count as seen');
    setPromoForTest(null);
    click('wn:privacy-link');
    await settle();
    check(shown() && !card()?.querySelector('.zb-wn-privacy') && !!card()?.querySelector('h2') && fakePrivacySeen === '0.1.0', 'the Privacy notice link ends the note, and the highlights stay');
    click('wn:close');
    // The × of the whole card counts too, with one click.
    setFakePrivacySeen('0.0.9');
    await startAs('0.0.9');
    check(shown() && !!card()?.querySelector('.zb-wn-privacy'), 'the note shows again in the whole card');
    click('wn:close');
    await settle();
    check(!shown() && fakePrivacySeen === '0.1.0', 'one click on the × of the card marks the note as seen');
    await startAs(null);
    check(!shown(), 'and the next start shows no note');
    setFakePrivacySeen(null);

    // German notes and links.
    useNotes(false);
    await zb.shellCall('updateSettings', { language: 'de' });
    await startAs('0.0.9');
    check(items()[0] === 'Zeilennummern neben dem Text.', `German shows the German notes (${items()[0]})`);
    setWindowNote('');
    click('wn:all');
    await settle();
    check(windowNote === 'open https://zettelblock.app/de/aenderungen/', `the German link opens the German changelog (${windowNote})`);
    click('wn:close');
    await zb.shellCall('updateSettings', { language: 'system' });

    // The modal keeps the focus (Tab goes round inside), and Esc closes it.
    zb.active()?.view.focus();
    await startAs('0.0.9');
    const inModal = [...(card()?.querySelectorAll<HTMLElement>('button') ?? [])];
    inModal[inModal.length - 1]?.focus();
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true }));
    await settle();
    check(!!card()?.contains(document.activeElement) && document.activeElement !== inModal[inModal.length - 1], 'Tab on the last control goes round to the first, and the focus stays in the modal');
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    await settle();
    // Not view.hasFocus: it is false while the pane itself has no focus.
    check(!shown() && document.activeElement === zb.active()?.view.contentDOM, 'Esc closes the modal and the focus goes back to the text');

    // Settings: the switch in Updates, and About, What's new (also with the setting off).
    await zb.shellCall('updateSettings', { whatsNew: false });
    openSettings('updates');
    await settle(() => document.querySelector('[data-section="updates"]')?.getAttribute('aria-current') === 'page');
    check(document.querySelector('[data-row="whatsnew"] [data-fk="whatsnew"]')?.getAttribute('aria-checked') === 'false', 'Settings, Updates has the switch');
    openSettings('about');
    await settle(() => document.querySelector('[data-section="about"]')?.getAttribute('aria-current') === 'page');
    document.querySelector<HTMLButtonElement>('[data-fk="whatsnew-open"]')?.click();
    await settle(() => !zb.settings.isOpen);
    check(!zb.settings.isOpen && shown() && card()?.dataset.mode === 'full', 'About, What s new closes Settings and shows the whole card, also with the setting off');
    click('wn:close');
    setReleaseNotesForTest({});
    openSettings('about');
    await settle(() => document.querySelector('[data-section="about"]')?.getAttribute('aria-current') === 'page');
    check(!document.querySelector('[data-row="whatsnew-open"]'), 'without notes for the version, About has no What s new row');
    if (zb.settings.isOpen) zb.settings.toggle();

    // The promo slot: from promo.json next to the release notes, on the right of the
    // notes, with an image, a short text and one button. Without promo.json the notes take the whole modal.
    useNotes(false);
    setPromoForTest(SAMPLE_PROMO);
    await zb.shellCall('updateSettings', { whatsNew: true });
    await startAs('0.0.9');
    const promo = () => card()?.querySelector<HTMLElement>('.zb-wn-promo');
    const notesBox = () => card()?.querySelector<HTMLElement>('.zb-wn-notes')?.getBoundingClientRect();
    const pb = promo()?.getBoundingClientRect();
    check(
      !!promo() && !!pb && !!notesBox() && pb.left >= notesBox()!.right - 1 && Math.abs(pb.top - notesBox()!.top) < 2 &&
        !!promo()?.querySelector('img.zb-wn-promo-image[src^="data:image/svg"]') && (promo()?.querySelector('.zb-wn-promo-text')?.textContent?.trim().length ?? 0) > 0,
      'the promo sits on the right of the notes, with its image, its text and its button',
    );
    setWindowNote('');
    click('wn:promo-button');
    await settle();
    check(windowNote === 'open https://zettelblock.app/support/' && shown(), `the promo button opens its address and the modal stays (${windowNote})`);
    // A narrow modal: the notes first, the promo below them.
    card()!.style.width = '560px';
    await settle();
    const nb = notesBox();
    const stacked = promo()?.getBoundingClientRect();
    const notesEl = card()?.querySelector<HTMLElement>('.zb-wn-notes');
    const fits = (el?: HTMLElement | null) => !!el && el.scrollHeight <= el.clientHeight + 1;
    check(
      !!nb && !!stacked && stacked.top >= nb.bottom - 1 && Math.abs(stacked.left - nb.left) < 2 && fits(notesEl) && fits(promo()),
      'on a narrow modal the promo moves below the notes, and each keeps the height of its content',
    );
    card()!.style.width = '';
    click('wn:close');
    // The promo button stays on one line. The labels of the build, from the narrowest
    // modal with two columns (583 px, so 581 px inside its border) to the largest.
    if (BUILD_HAS_PROMO) {
      setPromoForTest(null);
      for (const language of ['en', 'de'] as const) {
        await zb.shellCall('updateSettings', { language });
        await startAs('0.0.9');
        for (const width of [583, 600, 720]) {
          card()!.style.width = `${width}px`;
          await settle();
          const button = promo()?.querySelector<HTMLElement>('.zb-wn-promo-button');
          const area = promo();
          if (!button || !area) {
            check(false, `${language} ${width} px: the promo button shows`);
            continue;
          }
          const label = document.createRange();
          label.selectNodeContents(button);
          const lines = new Set([...label.getClientRects()].map((r) => Math.round(r.top))).size;
          const b = button.getBoundingClientRect();
          const a = area.getBoundingClientRect();
          const inside = b.left >= a.left + 31 && b.right <= a.right - 31;
          const notesWidth = notesBox()?.width ?? 0;
          check(
            lines === 1 && b.height === 32 && inside && a.left >= (notesBox()?.right ?? Infinity) - 1 && notesWidth >= 300,
            `${language} ${width} px: "${button.textContent}" is on one line in the promo column (${lines} line, button ${b.width.toFixed(0)}, column ${a.width.toFixed(0)}, notes ${notesWidth.toFixed(0)} px)`,
          );
        }
        card()!.style.width = '';
        click('wn:close');
      }
      setPromoForTest(SAMPLE_PROMO);
    }
    await zb.shellCall('updateSettings', { language: 'de' });
    await startAs('0.0.9');
    setWindowNote('');
    click('wn:promo-button');
    await settle();
    check(promo()?.querySelector('.zb-wn-promo-button')?.textContent === 'Zettelblock unterstützen' && windowNote === 'open https://zettelblock.app/de/unterstuetzen/', `German shows the German promo (${windowNote})`);
    click('wn:close');
    await zb.shellCall('updateSettings', { language: 'system' });
    // An ad for another product says so: front matter ad: true.
    setPromoForTest({ files: { 'x/promo.en.md': SAMPLE_PROMO.files['x/promo.en.md'].replace('\n---\n\n', '\nad: true\n---\n\n') }, images: SAMPLE_PROMO.images });
    await startAs('0.0.9');
    check(/^Ad From the maker of Zettelblock$/.test(promo()?.querySelector('.zb-wn-promo-ad')?.textContent ?? ''), `an ad shows "Ad" and who makes it (${promo()?.querySelector('.zb-wn-promo-ad')?.textContent})`);
    click('wn:close');
    await zb.shellCall('updateSettings', { language: 'system' });
    setPromoForTest({ files: {}, images: {} });
    await startAs('0.0.9');
    // With no image and an ad bundled, the What's new modal should just render the release notes.
    const notesOnly = (what: string) => {
      const dialog = card()!.getBoundingClientRect();
      const notes = card()!.querySelector<HTMLElement>('.zb-wn-notes')!;
      const list = card()!.querySelector('.zb-wn-all')!.getBoundingClientRect();
      const width = Math.min(560, innerWidth - 64);
      check(
        !promo() && !card()!.classList.contains('has-promo') && Math.abs(notes.getBoundingClientRect().width - dialog.width) < 3 && Math.abs(dialog.width - width) < 2 && notes.scrollHeight <= notes.clientHeight + 1 && dialog.bottom - list.bottom < 40,
        `${what}: only the notes, in one column ${width} px wide and as tall as the notes (${dialog.width.toFixed(0)}x${dialog.height.toFixed(0)})`,
      );
    };
    notesOnly('no promo file in the build');
    click('wn:close');
    // The file is there, but its images are not in the build.
    setPromoForTest({ files: SAMPLE_PROMO.files, images: {} });
    await startAs('0.0.9');
    notesOnly('a promo file with no bundled image');
    click('wn:close');

    // The notes of an available update (latest.json, 18.8): German with notes_de, else English.
    const update = { ...fakeUpdate, state: 'available', version: '0.2.0', notes: '- **New.** English notes.', notesDe: '- **Neu.** Deutsche Hinweise.' };
    send({ type: 'updateState', ...update });
    await zb.shellCall('updateSettings', { language: 'de' });
    openSettings('updates');
    await settle(() => !!document.querySelector('.zb-settings-notes'));
    const notesText = () => document.querySelector('.zb-settings-notes')?.textContent ?? '';
    check(notesText().includes('Deutsche Hinweise') && !notesText().includes('English'), `German shows notes_de of the update (${notesText()})`);
    send({ type: 'updateState', ...update, notesDe: null });
    await settle();
    check(notesText().includes('English notes'), `without notes_de, German shows the English notes (${notesText()})`);
    await zb.shellCall('updateSettings', { language: 'system' });
    send({ type: 'updateState', ...fakeUpdate });
  } finally {
    if (zb.settings.isOpen) zb.settings.toggle();
    setReleaseNotesForTest(null);
    setPromoForTest(null);
    setFakePrivacySeen(null);
    Object.assign(fakeSettings, saved);
    send({ type: 'settingsChanged', ...fakeSettings });
    send({ type: 'host', platform: PRESET.platform, version: '0.1.0', fileUrlBase: PRESET.fileUrlBase, instance: 'harness' });
    zb.whatsNew.reset();
    zb.firstStart.reset();
    await settle();
  }
  $('shell-test').textContent = out.join('\n');
  return out;
}
