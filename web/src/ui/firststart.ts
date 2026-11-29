// The first-start question about updates (ARCHITECTURE.md 19.5). While
// `updateMode` is null, a small card at the bottom right asks once, with
// Automatic updates preselected (Notify on a copy that cannot install updates itself). It does not
// take the focus, so the user can type. "Confirm" sets `updateMode`. The close
// button sets nothing, so Zettelblock does not check for updates and asks again at
// the next start. No update check goes online before Confirm. The texts are a short notice here, and the
// details (server, country, data) on the privacy page.
import type { ShellError } from '../shell';
import { h } from '../widgets/dom';
import { shownUpdateMode, updateChoices, UPDATE_PRIVACY_URL, type UpdateMode, type ZettelblockSettings } from './settings/model';
import { onUi, setSettings, shellCall, ui } from './store';
import './firststart.css';
import { language, t } from '../i18n';


/** True when the card asks: the Shell has an updater and the user did not answer yet. */
export function needsFirstStart(settings: ZettelblockSettings | null): boolean {
  return settings !== null && settings.updateMode === null;
}

export class FirstStartBar {
  readonly el: HTMLElement;
  /** The choice the user picked, or null for the preselection. */
  private picked: UpdateMode | null = null;
  /** The user closed the card: it stays away until the next start. */
  private dismissed = false;
  private busy = false;
  private error: string | null = null;
  private asked = false;

  constructor(private opts: { container: HTMLElement; onClose: () => void; onHidden?: () => void }) {
    this.el = h('section', { class: 'zb-firststart', role: 'region', 'aria-labelledby': 'zb-fs-title', hidden: true });
    this.el.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      this.close();
    });
    opts.container.after(this.el);
    onUi((topic) => {
      if (topic === 'host') void this.loadSettings();
      if (topic === 'settings' || topic === 'host') this.update();
      // Whether this copy installs updates itself comes with the update state, which can follow the card.
      if (topic === 'update' && !this.el.hidden) this.render();
    });
    this.update();
  }

  /** The choice that Confirm stores: the user's, else Automatic, each as this copy shows it. */
  private get choice(): UpdateMode {
    return shownUpdateMode(this.picked ?? 'automatic', ui.update);
  }

  get isShown(): boolean {
    return !this.el.hidden;
  }

  /** F6 (19.2 Keyboard): the focus goes to the chosen option. The card never takes the focus by itself. */
  focus(): boolean {
    if (this.el.hidden) return false;
    const el = this.el.querySelector<HTMLElement>('input[type="radio"]:checked') ?? this.el.querySelector<HTMLElement>('button');
    el?.focus();
    return !!el;
  }

  /** For the test page: forget a close, as at the next start. */
  reset() {
    this.dismissed = false;
    this.picked = null;
    this.error = null;
    this.el.hidden = true;
    this.update();
  }

  /** A Shell with `host` may send no `settingsChanged` at start, so ask once. */
  private async loadSettings() {
    if (ui.settings !== null || this.asked) return;
    this.asked = true;
    try {
      setSettings(await shellCall('getSettings'));
    } catch {
      // No settings, no question: Zettelblock does not check for updates.
    }
  }

  private update() {
    const show = !this.dismissed && needsFirstStart(ui.settings);
    const wasShown = !this.el.hidden;
    if (show && this.el.hidden) this.render();
    this.el.hidden = !show;
    // The What's new card waits for this card (19.5).
    if (wasShown && !show) this.opts.onHidden?.();
  }

  private close() {
    const hadFocus = this.el.contains(document.activeElement);
    this.dismissed = true;
    this.el.hidden = true;
    if (hadFocus) this.opts.onClose();
    this.opts.onHidden?.();
  }

  private async confirm() {
    if (this.busy) return;
    this.busy = true;
    this.error = null;
    this.render();
    const hadFocus = this.el.contains(document.activeElement);
    try {
      setSettings(await shellCall('updateSettings', { updateMode: this.choice }));
      this.busy = false;
      this.update();
      if (hadFocus && this.el.hidden) this.opts.onClose();
    } catch (e) {
      this.busy = false;
      this.error = (e as ShellError).message ?? String(e);
      this.render();
    }
  }

  private render() {
    const focusKey = this.el.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.fk : undefined;
    const parts: (Node | null)[] = [
      h('h2', { class: 'zb-fs-title', id: 'zb-fs-title' }, t('ui.firststart.updates')),
      h(
        'div',
        { class: 'zb-fs-choices', role: 'radiogroup', 'aria-labelledby': 'zb-fs-title' },
        updateChoices(ui.update).map((c) =>
          h(
            'label',
            { class: 'zb-fs-choice' },
            h('input', {
              type: 'radio',
              name: 'zb-fs-mode',
              value: c.value,
              checked: c.value === this.choice,
              'data-fk': `fs:${c.value}`,
              on: { change: () => (this.picked = c.value) },
            }),
            h('span', { class: 'zb-fs-choice-label' }, c.label),
          ),
        ),
      ),
      this.error ? h('p', { class: 'zb-fs-error', role: 'alert' }, this.error) : null,
      // One footer row: the privacy link on the left,
      // in line with the radio buttons, and Confirm on the right, both centered on the same line.
      h(
        'div',
        { class: 'zb-fs-footer' },
        h('button', { type: 'button', class: 'zb-fs-link', 'data-fk': 'fs:privacy', on: { click: () => void this.openPrivacy() } }, t('ui.firststart.privacy_notice')),
        h('button', { type: 'button', class: 'zb-fs-confirm', 'data-fk': 'fs:confirm', disabled: this.busy, on: { click: () => void this.confirm() } }, t('ui.firststart.confirm')),
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'zb-fs-close',
          'data-fk': 'fs:close',
          'aria-label': t('ui.firststart.close_zettelblock_stays_offline_and'),
          title: t('ui.firststart.close_ask_again_at_the'),
          on: { click: () => this.close() },
        },
        closeGlyph(),
      ),
    ];
    this.el.replaceChildren(...parts.filter((p): p is Node => p !== null));
    // A focused choice that this drawing leaves out (Automatic on a copy that cannot install) hands the focus to the
    // checked one.
    if (focusKey) (this.el.querySelector<HTMLElement>(`[data-fk="${CSS.escape(focusKey)}"]`) ?? this.el.querySelector<HTMLElement>('input[type="radio"]:checked'))?.focus();
  }

  private async openPrivacy() {
    try {
      await shellCall('openExternal', { target: UPDATE_PRIVACY_URL[language()] });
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
