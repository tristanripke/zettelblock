// What's new (ARCHITECTURE.md 19.5). On the first start after an update (the Shell
// sends `host.updatedFrom`, 19.4), a modal shows the release notes of the new version on the left and a
// promo slot on the right, a modal with the same sizing and behavior as the Settings modal. Esc and the × close it. A changed privacy notice shows a box in the
// notes, and as a small plain card on its own when the setting `whatsNew` is off and on later starts,
// until the user opens its link or closes it. About, What's new opens the modal again. The notes and the
// promo come from publishing/release-notes in the build, so nothing needs the network (only the links open
// the website).
import { language, onLanguage, t } from '../i18n';
import type { ShellError } from '../shell';
import {
  CHANGELOG_URL,
  inlineMarkdown,
  notesFor,
  pendingPrivacyNotes,
  promoFor,
  PRIVACY_CHANGES_URL,
  PRIVACY_PAGE_URL,
  splitPrivacyLine,
  whatsNewOnStart,
  type InlinePart,
  type Promo,
  type ReleaseNotes,
} from '../whatsnew';
import { focusables, h } from '../widgets/dom';
import { onUi, shellCall, ui } from './store';
import './whatsnew.css';

/** The notes of every version in the build, by path. */
let files: Readonly<Record<string, string>> = import.meta.glob<string>('../../../publishing/release-notes/[0-9]*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
});
/** The promo slot (promo.<lang>.md) and the images it may use, bundled by the build. */
const PROMO_FILES: Readonly<Record<string, string>> = import.meta.glob<string>('../../../publishing/release-notes/promo.*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const PROMO_IMAGES: Readonly<Record<string, string>> = import.meta.glob<string>('../../../publishing/release-notes/*.{svg,webp}', {
  query: '?url',
  import: 'default',
  eager: true,
});
let promoFiles: Readonly<Record<string, string>> = PROMO_FILES;
/** True when the build has a promo file (the harness panel shows a sample promo only without one). */
export const BUILD_HAS_PROMO = Object.keys(PROMO_FILES).length > 0;
let promoImages: Readonly<Record<string, string>> = PROMO_IMAGES;

/** For the harness: other notes files (null: the files of the build). */
const buildFiles = files;
export function setReleaseNotesForTest(test: Record<string, string> | null) {
  files = test ?? buildFiles;
}
/** For the harness: other promo files and images (null: the files of the build). */
export function setPromoForTest(test: { files: Record<string, string>; images: Record<string, string> } | null) {
  promoFiles = test ? test.files : PROMO_FILES;
  promoImages = test ? test.images : PROMO_IMAGES;
}

type Mode = 'none' | 'privacy' | 'full';

/** The window frame above the modal: the title row and the resize edges stay usable and are not dimmed. */
export interface ModalFrame {
  /** The frame's elements in the page, or none when the page draws no title row. */
  frameElements(): HTMLElement[];
  /** The bottom of the title row in the viewport, where the backdrop starts. */
  frameBottom(): number;
  /** Block the tabs and buttons of the title row, while its window controls and drag area stay usable. */
  blockTabs(on: boolean): void;
}

/**
 * The elements that make the page inert apart from `keep`: each child of `parent`, and inside a child that holds a
 * kept element, its children in the same way. A web dialog (19.6) can open above the modal and stays usable.
 */
function inertTargets(parent: Element, keep: readonly Element[]): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const el of parent.children) {
    if (!(el instanceof HTMLElement) || el.inert || keep.includes(el) || el.classList.contains('zb-dialog-backdrop')) continue;
    if (keep.some((k) => el.contains(k))) out.push(...inertTargets(el, keep));
    else out.push(el);
  }
  return out;
}

/** The What's new of the window, for About, What's new. */
let instance: WhatsNewCard | null = null;

/** True when the build has notes for the running version (About shows its row only then). */
export function hasWhatsNew(): boolean {
  return instance?.notes() != null;
}

/** About, What's new: show the modal. */
export function openWhatsNew(): boolean {
  return instance?.open() ?? false;
}

export class WhatsNewCard {
  /** The small card of the privacy note alone, at the bottom right. */
  readonly el: HTMLElement;
  /** The modal of the whole What's new: the backdrop and the dialog in it. */
  readonly backdrop: HTMLElement;
  readonly dialog: HTMLElement;
  /** The start decision is made once, when the host and the settings are known. */
  private decided = false;
  private mode: Mode = 'none';
  private error: string | null = null;
  /** The privacy note: it waits for its link or a close. */
  private privacy: ReleaseNotes | null = null;
  /** More than one unseen note: the update skipped a version with its own change. */
  private privacyEarlier = false;
  /** The notes the user closed or opened in this run (the Shell keeps them across runs). */
  private readonly acknowledged = new Set<string>();
  /** The elements that the modal made inert, so close() gives back only those. */
  private inertByUs: HTMLElement[] = [];

  constructor(private opts: { container: HTMLElement; onClose: () => void; blocked: () => boolean; frame?: ModalFrame }) {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      this.close();
    };
    this.el = h('section', { class: 'zb-whatsnew', role: 'region', 'aria-labelledby': 'zb-wn-title', hidden: true });
    this.el.addEventListener('keydown', onEsc);
    opts.container.after(this.el);
    this.dialog = h('section', { class: 'zb-wn-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'zb-wn-title' });
    this.backdrop = h('div', { class: 'zb-wn-backdrop', hidden: true }, this.dialog);
    this.backdrop.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') this.trapTab(e);
      else onEsc(e);
    });
    document.body.appendChild(this.backdrop);
    // The focus stays in the modal while it is open, and the rest of the page is inert then.
    document.addEventListener('focusin', (e) => {
      if (this.isModal && e.target instanceof Element && !this.dialog.contains(e.target) && !e.target.closest('.zb-dialog-backdrop'))
        setTimeout(() => this.isModal && this.focusFirst(), 0);
    });
    instance = this;
    onUi((topic) => {
      if (topic === 'host' || topic === 'settings') this.check();
    });
    onLanguage(() => {
      if (this.isShown) this.render();
    });
  }

  /** The card or the modal shows. */
  get isShown(): boolean {
    return !this.el.hidden || !this.backdrop.hidden;
  }

  /** The modal shows: the editor keys wait, as with Settings. */
  get isModal(): boolean {
    return !this.backdrop.hidden;
  }

  /** The notes of the running version in the UI language, or null. */
  notes(): ReleaseNotes | null {
    return notesFor(files, ui.host?.version, language());
  }

  /** The promo slot in the UI language, or null (no promo file in the build). */
  promo(): Promo | null {
    return promoFor(promoFiles, promoImages, language());
  }

  /**
   * Decide once whether this start shows What's new: after an update, with notes for the version. The
   * first-start card goes first, and main.ts calls check again when it closes.
   */
  check() {
    if (this.decided || !ui.host || ui.settings === null || this.opts.blocked()) return;
    this.decided = true;
    const setting = ui.settings.whatsNew !== false;
    const notes = this.notes();
    this.privacy = this.waitingPrivacy(notes);
    this.mode = whatsNewOnStart(notes, ui.host.updatedFrom, setting, this.privacy !== null);
    if (this.mode !== 'none') this.show();
  }

  /**
   * The privacy note that waits: with a Shell that keeps host.privacyNoticeSeen, on every start until the
   * user acts on it. With a host that does not keep it, only on the first start after the update.
   */
  private waitingPrivacy(notes: ReleaseNotes | null): ReleaseNotes | null {
    const host = ui.host;
    this.privacyEarlier = false;
    if (!host) return null;
    // From the last note the user acted on, or else from the version before the update, so
    // an update over several versions still finds a change in a skipped version.
    const since = host.privacyNoticeSeen ?? (notes && host.updatedFrom && host.updatedFrom !== notes.version ? host.updatedFrom : null);
    if (since === null) return null;
    const waiting = pendingPrivacyNotes(files, host.version, since, language());
    const note = waiting[0] ?? null;
    this.privacyEarlier = waiting.length > 1;
    return note && !this.acknowledged.has(note.version) ? note : null;
  }

  /** About, What's new: the whole modal, also when the setting is off, with the privacy note of this version. */
  open(): boolean {
    const notes = this.notes();
    if (!notes) return false;
    if (this.mode === 'privacy') this.hideCard();
    this.mode = 'full';
    this.privacy = this.privacy ?? (notes.privacyChanged ? notes : null);
    this.show();
    return true;
  }

  /**
   * F6 (19.2 Keyboard) reaches the small card, but it never takes the focus by itself. The modal takes the
   * focus when it opens and keeps it.
   */
  focus(): boolean {
    if (this.isModal) return this.focusFirst();
    if (this.el.hidden) return false;
    const el = this.el.querySelector<HTMLElement>('.zb-fs-link') ?? this.el.querySelector<HTMLElement>('button');
    el?.focus();
    return !!el;
  }

  /** For the test page: forget the start decision, as at the next start. */
  reset() {
    this.decided = false;
    this.mode = 'none';
    this.privacy = null;
    this.privacyEarlier = false;
    this.acknowledged.clear();
    this.hideCard();
    this.hideModal();
  }

  private show() {
    this.error = null;
    this.render();
    if (this.mode === 'full') {
      this.backdrop.style.top = `${this.opts.frame?.frameBottom() ?? 0}px`;
      this.backdrop.hidden = false;
      this.setPageInert(true);
      this.focusFirst();
    } else this.el.hidden = false;
  }

  close() {
    const hadFocus = this.el.contains(document.activeElement) || this.isModal;
    // Closing closes the privacy note too: the × and Esc count.
    this.acknowledge();
    this.hideCard();
    this.hideModal();
    if (hadFocus) this.opts.onClose();
  }

  /** A closed card keeps no hidden buttons in the page (it shares the zb-fs- classes of the first-start card). */
  private hideCard() {
    this.el.hidden = true;
    this.el.replaceChildren();
  }

  private hideModal() {
    if (this.backdrop.hidden) return;
    this.backdrop.hidden = true;
    this.dialog.replaceChildren();
    this.setPageInert(false);
  }

  private setPageInert(on: boolean) {
    if (on) {
      this.inertByUs = inertTargets(document.body, [this.backdrop, ...(this.opts.frame?.frameElements() ?? [])]);
      for (const el of this.inertByUs) el.inert = true;
    } else {
      for (const el of this.inertByUs) el.inert = false;
      this.inertByUs = [];
    }
    this.opts.frame?.blockTabs(on);
  }

  private focusFirst(): boolean {
    const first = focusables(this.dialog)[0];
    first?.focus({ preventScroll: true });
    return !!first;
  }

  /** Tab and Shift+Tab go round inside the modal. */
  private trapTab(e: KeyboardEvent) {
    const list = focusables(this.dialog);
    if (list.length === 0) return;
    const i = list.indexOf(document.activeElement as HTMLElement);
    const next = e.shiftKey ? (i <= 0 ? list.length - 1 : i - 1) : i === list.length - 1 ? 0 : i + 1;
    e.preventDefault();
    list[next].focus();
  }

  private render() {
    const notes = this.notes();
    if (!notes) {
      this.hideCard();
      this.hideModal();
      return;
    }
    const lang = language();
    // The privacy note: the heading "The privacy
    // notice changed", then <privacy_line>, then the "Privacy notice" link on its own line. In the modal it is
    // a framed box with its own heading, at the top of the notes and first in the tab order. The note alone
    // shows the heading as the title row with the ×. The link of the line moves to its own line. Without
    // one, it links the privacy page.
    const p = this.privacy;
    const split = p?.privacyLine ? splitPrivacyLine(p.privacyLine) : null;
    const alone = this.mode === 'privacy';
    const sentence = split?.text ?? '';
    // The catalog text is the heading, without a final full stop when it has one.
    const noticeHeading = t('ui.whatsnew.the_privacy_policy_changed').replace(/[.]\s*$/, '');
    const pageLink = split?.link ?? { text: t('settings.sections.privacy_notice'), href: PRIVACY_PAGE_URL[lang] };
    const privacy = p
      ? h(
          alone ? 'div' : 'section',
          { class: 'zb-wn-privacy', 'data-fk': 'wn:privacy', 'aria-labelledby': alone ? undefined : 'zb-wn-privacy-title' },
          alone ? null : h('h3', { class: 'zb-wn-privacy-title', id: 'zb-wn-privacy-title' }, noticeHeading),
          sentence ? h('p', { class: 'zb-wn-privacy-line' }, this.inline(inlineMarkdown(sentence), 'wn:privacy-inline')) : null,
          // An update over several changes shows the newest, and this line links the change log of the privacy notice.
          this.privacyEarlier
            ? h(
                'p',
                { class: 'zb-wn-privacy-earlier' },
                h(
                  'button',
                  { type: 'button', class: 'zb-fs-link zb-wn-inline-link', 'data-fk': 'wn:privacy-changes', on: { click: () => this.readPrivacy(PRIVACY_CHANGES_URL[lang]) } },
                  t('ui.whatsnew.earlier_changes_are_in_the'),
                ),
              )
            : null,
          h(
            'div',
            { class: 'zb-wn-privacy-actions' },
            h('button', { type: 'button', class: 'zb-fs-link', 'data-fk': 'wn:privacy-link', title: pageLink.href, on: { click: () => this.readPrivacy(pageLink.href) } }, pageLink.text),
          ),
        )
      : null;
    const close = h(
      'button',
      {
        type: 'button',
        class: 'zb-fs-close',
        'data-fk': 'wn:close',
        'aria-label': t('ui.whatsnew.close'),
        title: t('ui.whatsnew.close_esc'),
        on: { click: () => this.close() },
      },
      closeGlyph(),
    );
    const error = this.error ? h('p', { class: 'zb-fs-error', role: 'alert' }, this.error) : null;
    const nodes = (list: (Node | null)[]) => list.filter((n): n is Node => n !== null);

    if (alone) {
      // The note alone: a plain small card, the title row with the ×, the change, the link.
      const noticeTitle = h('h2', { class: 'zb-fs-title', id: 'zb-wn-title' }, noticeHeading);
      this.el.dataset.mode = this.mode;
      this.el.replaceChildren(...nodes([noticeTitle, privacy, error, close]));
      return;
    }

    // The modal: the notes on the left (the title row, the privacy box, the highlights, All changes), the
    // promo slot on the right. On a narrow window the two stack, notes first (whatsnew.css).
    const notesColumn = h(
      'div',
      { class: 'zb-wn-notes' },
      ...nodes([
        h('h2', { class: 'zb-fs-title', id: 'zb-wn-title' }, t('ui.whatsnew.whats_new_in', { version: notes.version })),
        privacy,
        h('ul', { class: 'zb-wn-list' }, notes.highlights.map((text, i) => h('li', null, this.inline(inlineMarkdown(text), `wn:link-${i}`)))),
        h('button', { type: 'button', class: 'zb-fs-link zb-wn-all', 'data-fk': 'wn:all', on: { click: () => void this.openLink(CHANGELOG_URL[lang]) } }, t('ui.whatsnew.all_changes')),
        error,
      ]),
    );
    const promo = this.promo();
    const promoColumn = promo
      ? h(
          'aside',
          { class: 'zb-wn-promo', 'data-fk': 'wn:promo' },
          // An ad for another product says so: "Ad", and who makes it.
          promo.ad
            ? h(
                'p',
                { class: 'zb-wn-promo-ad' },
                h('span', { class: 'zb-wn-promo-ad-label' }, t('ui.whatsnew.ad')),
                ' ',
                t('ui.whatsnew.from_the_maker_of_zettelblock'),
              )
            : null,
          // A light and a dark image, and whatsnew.css shows the one of the theme. The image is decoration: the text says it all.
          ...(promo.imageLight && promo.imageLight === promo.imageDark
            ? [h('img', { class: 'zb-wn-promo-image', src: promo.imageLight, alt: '', draggable: 'false' })]
            : [
                promo.imageLight ? h('img', { class: 'zb-wn-promo-image is-light', src: promo.imageLight, alt: '', draggable: 'false' }) : null,
                promo.imageDark ? h('img', { class: 'zb-wn-promo-image is-dark', src: promo.imageDark, alt: '', draggable: 'false' }) : null,
              ]),
          h('p', { class: 'zb-wn-promo-text' }, this.inline(inlineMarkdown(promo.text), 'wn:promo-inline')),
          h('button', { type: 'button', class: 'zb-wn-promo-button', 'data-fk': 'wn:promo-button', title: promo.url, on: { click: () => void this.openLink(promo.url) } }, promo.label),
        )
      : null;
    this.dialog.dataset.mode = this.mode;
    this.dialog.classList.toggle('has-promo', !!promoColumn);
    this.dialog.replaceChildren(h('div', { class: 'zb-wn-layout' }, ...nodes([notesColumn, promoColumn])), close);
  }

  /** The "Privacy notice" link (or the change log link): the page opens, the note is done, the rest stays. */
  private readPrivacy(url: string = PRIVACY_PAGE_URL[language()]) {
    void this.openLink(url);
    this.acknowledge();
    if (this.mode === 'privacy') this.close();
    else this.render();
  }

  /** The user closed or opened the privacy note: the Shell stores it, so the next start shows it no more. */
  private acknowledge() {
    const p = this.privacy;
    if (!p) return;
    this.privacy = null;
    this.privacyEarlier = false;
    this.acknowledged.add(p.version);
    if (ui.host?.privacyNoticeSeen === undefined) return;
    ui.host.privacyNoticeSeen = p.version;
    void shellCall('privacyNoticeSeen', { version: p.version }).catch((e) => console.warn('[zettelblock] privacyNoticeSeen failed', e));
  }

  /** DOM nodes for inline markdown: text, bold, code, and links that open in the browser. Never HTML. */
  private inline(parts: InlinePart[], fk: string): Node[] {
    return parts.map((p) => {
      if (p.kind === 'bold') return h('strong', null, p.text);
      if (p.kind === 'code') return h('code', null, p.text);
      if (p.kind === 'link') {
        return h('button', { type: 'button', class: 'zb-fs-link zb-wn-inline-link', 'data-fk': fk, title: p.href, on: { click: () => void this.openLink(p.href) } }, p.text);
      }
      return document.createTextNode(p.text);
    });
  }

  private async openLink(target: string) {
    try {
      await shellCall('openExternal', { target });
    } catch (e) {
      this.error = (e as ShellError).message ?? String(e);
      this.render();
    }
  }
}

function closeGlyph() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M4 4l8 8M12 4l-8 8');
  svg.appendChild(path);
  return svg;
}
