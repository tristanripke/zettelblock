// The settings popup (ARCHITECTURE.md 19.5): a modal dialog in the middle of
// the window, about 80 % of it (it follows the window size), with a dimmed backdrop, a close button, the
// sections on the left, and a focus trap. Esc, the close button, a click on
// the backdrop, or the settings chord close it, and the focus then goes back to
// the editor.
import './settings.css';
import { normalizeChord, chordFromEvent } from '../../keys';
import { readPalette, type PaletteMessage } from '../../palette';
import { focusables, h } from '../../widgets/dom';
import { currentSettings, onUi, setSettings, shellCall, ui } from '../store';
import { isSectionId, SECTIONS, updateDot, type SectionId } from './model';
import { SettingsLocal, type SettingsCtx } from './context';
import { applyGroupTitleRule, closeIcon, searchIcon } from './parts';
import { setAdvancedOpen } from './appearance';
import { keyboardKey } from './keyboard';
import { SECTION_RENDER } from './sections';
import { filterSection } from './search';
import { hasText, t } from '../../i18n';

export interface SettingsModalOptions {
  /** Called after the popup closed: the editor takes the focus back. */
  onClose(): void;
  /**
   * The sections to show, in the order of SECTIONS. Default: all. A host
   * without a Shell can leave out Agents, Files, or About.
   */
  sections?: readonly SectionId[];
}

export class SettingsModal {
  private readonly backdrop: HTMLDivElement;
  private readonly dialog: HTMLDivElement;
  private readonly nav: HTMLElement;
  private readonly content: HTMLElement;
  private readonly title: HTMLElement;
  /** The last section stays selected for the session (19.5). */
  private section: SectionId;
  private sections: readonly (typeof SECTIONS)[number][];
  private readonly local = new SettingsLocal();
  private palette: PaletteMessage | null = null;
  private pressOnBackdrop = false;
  /** True while the user drags a slider: a redraw would end the drag. */
  private dragging = false;
  private redrawWaiting = false;
  private openState = false;
  /** The Settings search (19.5): while it has text, the main pane shows the results. */
  private query = '';
  private readonly searchField: HTMLInputElement;
  private readonly searchClear: HTMLButtonElement;
  private readonly searchCount: HTMLElement;
  private flashTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: SettingsModalOptions) {
    const chosen = options.sections ? SECTIONS.filter((s) => options.sections!.includes(s.id)) : SECTIONS;
    this.sections = chosen.length > 0 ? chosen : SECTIONS;
    this.section = this.sections[0].id;
    this.title = h('h2', { class: 'zb-settings-title', id: 'zb-settings-title' }, t('settings.modal.settings'));
    this.nav = h('nav', { class: 'zb-settings-nav', 'aria-label': t('settings.modal.settings_sections') });
    this.content = h('div', { class: 'zb-settings-content', id: 'zb-settings-content', tabindex: -1 });
    this.searchField = h('input', {
      type: 'text',
      class: 'zb-settings-search-input',
      'data-fk': 'settings-search',
      placeholder: t('settings.modal.search_settings'),
      'aria-label': t('settings.modal.search_settings'),
      'aria-controls': 'zb-settings-content',
      autocomplete: 'off',
      spellcheck: 'false',
      on: { input: () => this.setQuery(this.searchField.value) },
    });
    this.searchClear = h(
      'button',
      {
        type: 'button',
        class: 'zb-settings-search-clear',
        'data-fk': 'settings-search-clear',
        'aria-label': t('settings.modal.clear_the_search'),
        title: t('settings.modal.clear_esc'),
        hidden: true,
        on: {
          click: () => {
            this.setQuery('');
            this.searchField.focus();
          },
        },
      },
      closeIcon(),
    );
    this.searchCount = h('div', { class: 'zb-settings-sr-only', role: 'status', 'aria-live': 'polite' });
    const side = h(
      'div',
      { class: 'zb-settings-side' },
      h('div', { class: 'zb-settings-search zb-settings-side-search', role: 'search' }, searchIcon(), this.searchField, this.searchClear),
      this.searchCount,
      this.nav,
    );
    this.dialog = h(
      'div',
      { class: 'zb-settings-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'zb-settings-title' },
      h(
        'header',
        { class: 'zb-settings-head' },
        this.title,
        h('button', { type: 'button', class: 'zb-settings-close', 'aria-label': t('settings.modal.close_settings'), title: t('settings.modal.close_esc'), on: { click: () => this.close() } }, closeIcon()),
      ),
      h('div', { class: 'zb-settings-body' }, side, this.content),
    );
    this.backdrop = h('div', { class: 'zb-settings-backdrop', hidden: true }, this.dialog);

    // A click on the backdrop closes the popup. Both the press and the release
    // must be on the backdrop, so a drag that starts in the dialog does not close it.
    this.backdrop.addEventListener('mousedown', (e) => (this.pressOnBackdrop = e.target === this.backdrop));
    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop && this.pressOnBackdrop) this.close();
      this.pressOnBackdrop = false;
    });
    // All keys go to the popup while it is open, also when the focus is on the page body.
    document.addEventListener(
      'keydown',
      (e) => {
        if (this.openState && !e.isComposing) this.onKey(e);
      },
      true,
    );
    this.content.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).matches('input[type=range]')) this.dragging = true;
    });
    window.addEventListener('pointerup', () => {
      if (!this.dragging) return;
      this.dragging = false;
      if (this.redrawWaiting) this.render();
    });
    // The focus stays inside the popup while it is open (19.5). The rest of the
    // page is inert then, and this guard catches what inert does not cover.
    document.addEventListener('focusin', (e) => {
      // A web dialog (19.6) above the popup keeps its focus.
      if (this.openState && e.target instanceof Element && !this.dialog.contains(e.target) && !e.target.closest('.zb-dialog-backdrop'))
        setTimeout(() => this.openState && this.focusNav(), 0);
    });
    document.body.appendChild(this.backdrop);

    onUi((topic) => {
      if (topic === 'settings' || topic === 'update' || topic === 'host' || topic === 'window') {
        // The theme can change: the tiles and swatches read the palette again.
        if (topic === 'settings') this.palette = null;
        if (topic === 'host' && ui.host?.settingsSections) this.setSections(ui.host.settingsSections);
        if (this.openState) this.render();
        this.renderNav();
      }
    });
  }

  /**
   * Show only these sections, in the order of SECTIONS. Null shows all. A host
   * without a Shell sets them with `host.settingsSections`.
   */
  setSections(ids: readonly string[] | null) {
    const chosen = ids ? SECTIONS.filter((s) => ids.includes(s.id)) : SECTIONS;
    this.sections = chosen.length > 0 ? chosen : SECTIONS;
    if (!this.sections.some((s) => s.id === this.section)) this.section = this.sections[0].id;
    this.renderNav();
    if (this.openState) this.render();
  }

  get isOpen(): boolean {
    return this.openState;
  }

  toggle() {
    if (this.openState) this.close();
    else void this.open();
  }

  async open(section?: SectionId) {
    if (section && this.sections.some((s) => s.id === section)) this.section = section;
    if (this.openState) {
      this.render();
      return;
    }
    this.openState = true;
    this.local.clear();
    this.palette = null;
    this.backdrop.hidden = false;
    document.documentElement.classList.add('zb-settings-open');
    this.setPageInert(true);
    this.render();
    this.focusNav();
    // The Shell also sends the settings with `settingsChanged`. Ask once in case none came yet.
    if (!ui.settings) {
      try {
        setSettings(await shellCall('getSettings'));
      } catch (e) {
        this.local.errors.set('load', e instanceof Error ? e.message : String(e));
        this.render();
      }
    }
  }

  close() {
    if (!this.openState) return;
    this.openState = false;
    this.local.clear();
    this.clearQuery();
    this.backdrop.hidden = true;
    document.documentElement.classList.remove('zb-settings-open');
    this.setPageInert(false);
    this.options.onClose();
  }

  /** The elements that this popup made inert, so close() gives back only those. */
  private inertByUs: HTMLElement[] = [];

  private setPageInert(on: boolean) {
    if (on) {
      this.inertByUs = [...document.body.children].filter(
        // A web dialog (19.6) can open above the popup, and it stays usable.
        (el): el is HTMLElement => el instanceof HTMLElement && el !== this.backdrop && !el.inert && !el.classList.contains('zb-dialog-backdrop'),
      );
      for (const el of this.inertByUs) el.inert = true;
    } else {
      for (const el of this.inertByUs) el.inert = false;
      this.inertByUs = [];
    }
  }

  /* Drawing. */

  private ctx(): SettingsCtx {
    return {
      s: currentSettings(),
      host: ui.host,
      window: ui.window,
      update: ui.update,
      dark: document.documentElement.dataset.theme === 'dark',
      palette: () => (this.palette ??= readPalette()),
      call: shellCall,
      local: this.local,
      rerender: () => this.render(),
      close: () => this.close(),
      setError: (key, message) => {
        if (message === null) this.local.errors.delete(key);
        else this.local.errors.set(key, message);
        this.render();
      },
      apply: async (patch, key) => {
        try {
          setSettings(await shellCall('updateSettings', patch));
          this.local.errors.delete(key);
          this.render();
          return true;
        } catch (e) {
          this.local.errors.set(key, e instanceof Error ? e.message : String(e));
          this.render();
          return false;
        }
      },
      setPermissions: async (patch, key) => {
        try {
          setSettings(await shellCall('setAgentPermissions', patch));
          this.local.errors.delete(key);
          this.render();
          return true;
        } catch (e) {
          this.local.errors.set(key, e instanceof Error ? e.message : String(e));
          this.render();
          return false;
        }
      },
    };
  }

  private renderNav() {
    const dot = updateDot(ui.update);
    this.nav.replaceChildren(
      ...this.sections.map((s) =>
        h(
          'button',
          {
            type: 'button',
            class: 'zb-settings-nav-item',
            // While the results show, no section is the current page.
            'aria-current': s.id === this.section && !this.query ? 'page' : false,
            'aria-controls': 'zb-settings-content',
            'data-section': s.id,
            on: { click: () => this.select(s.id) },
          },
          s.title,
          s.id === 'updates' && dot ? h('span', { class: 'zb-settings-dot', 'aria-label': t('settings.modal.an_update_is_available') }) : null,
        ),
      ),
    );
  }

  private select(id: SectionId) {
    // A section from the navigation ends the search.
    const searching = this.query !== '';
    this.clearQuery();
    if (id === this.section && !searching) return;
    this.section = id;
    this.local.recording = null;
    this.local.conflict = null;
    this.local.reading = null;
    this.render();
    this.content.scrollTop = 0;
    this.nav.querySelector<HTMLElement>(`[data-section="${id}"]`)?.focus();
  }

  /** The texts of the frame (title, close button, search, navigation) in the UI language. */
  private applyTexts() {
    this.title.textContent = t('settings.modal.settings');
    this.nav.setAttribute('aria-label', t('settings.modal.settings_sections'));
    // The side column is narrow: the visible hint is short ("Search"), the name for screen readers says all.
    this.searchField.placeholder = hasText('settings.modal.search_placeholder') ? t('settings.modal.search_placeholder') : t('settings.modal.search_settings');
    this.searchField.setAttribute('aria-label', t('settings.modal.search_settings'));
    this.searchClear.setAttribute('aria-label', t('settings.modal.clear_the_search'));
    this.searchClear.title = t('settings.modal.clear_esc');
    const close = this.dialog.querySelector<HTMLElement>('.zb-settings-close');
    close?.setAttribute('aria-label', t('settings.modal.close_settings'));
    if (close) close.title = t('settings.modal.close_esc');
  }

  /** Draw the current section again. The focus stays on the same control (`data-fk`). */
  render() {
    if (!this.openState) return;
    this.applyTexts();
    if (this.dragging) {
      this.redrawWaiting = true;
      return;
    }
    this.redrawWaiting = false;
    const active = document.activeElement as HTMLElement | null;
    const focusKey = active && this.content.contains(active) ? active.dataset.fk : undefined;
    const scroll = this.content.scrollTop;
    // Inner scroll areas (the licenses, the release notes) keep their place too.
    const inner = new Map([...this.content.querySelectorAll<HTMLElement>('[data-scroll]')].map((el) => [el.dataset.scroll!, el.scrollTop]));
    this.renderNav();
    const meta = this.sections.find((s) => s.id === this.section) ?? this.sections[0];
    const loadError = this.local.errors.get('load');
    if (this.query && ui.settings) this.renderResults();
    else {
      const body: Node[] = ui.settings
        ? SECTION_RENDER[this.section](this.ctx())
        : [h('div', { class: loadError ? 'zb-settings-error' : 'zb-settings-muted' }, loadError ?? t('settings.modal.loading_the_settings'))];
      applyGroupTitleRule(body);
      this.content.replaceChildren(h('h3', { class: 'zb-settings-section-title' }, meta.title), ...body);
    }
    this.content.scrollTop = scroll;
    for (const el of this.content.querySelectorAll<HTMLElement>('[data-scroll]')) el.scrollTop = inner.get(el.dataset.scroll!) ?? 0;
    if (focusKey) this.content.querySelector<HTMLElement>(`[data-fk="${CSS.escape(focusKey)}"]`)?.focus();
  }

  private focusNav() {
    this.nav.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
  }

  /* The Settings search (19.5). */

  /** The first matching row of each section in the last results, for the highlight after a jump. */
  private firstRows = new Map<SectionId, { row: string | null; advanced: boolean }>();

  private setQuery(text: string) {
    this.query = text.trim() ? text : '';
    if (this.searchField.value !== text) this.searchField.value = text;
    this.searchClear.hidden = !text;
    if (!this.query) this.searchCount.textContent = '';
    this.content.scrollTop = 0;
    this.render();
  }

  private clearQuery() {
    this.query = '';
    this.searchField.value = '';
    this.searchClear.hidden = true;
    this.searchCount.textContent = '';
  }

  /**
   * The results: each section that has a match, under its name, with only the matching rows. The
   * rows are the live controls of the sections. The name of a section opens the section.
   */
  private renderResults() {
    const ctx = this.ctx();
    const q = this.query.trim();
    const parts: Node[] = [h('h3', { class: 'zb-settings-section-title' }, t('settings.modal.search_results'))];
    let total = 0;
    this.firstRows.clear();
    for (const meta of this.sections) {
      const body = SECTION_RENDER[meta.id](ctx);
      applyGroupTitleRule(body);
      const block = h(
        'section',
        { class: 'zb-settings-result', 'data-result': meta.id, 'aria-label': meta.title },
        h(
          'h4',
          { class: 'zb-settings-result-title' },
          h(
            'button',
            { type: 'button', class: 'zb-settings-result-link', 'data-fk': `result:${meta.id}`, title: t('settings.modal.open_x', { title: meta.title }), on: { click: () => this.openFromSearch(meta.id, q) } },
            meta.title,
          ),
        ),
        ...body,
      );
      const r = filterSection(block, meta.id, meta.title, q);
      if (r.count === 0) continue;
      total += r.count;
      const first = r.firstRow ? block.querySelector(`[data-row="${CSS.escape(r.firstRow)}"]`) : null;
      this.firstRows.set(meta.id, { row: r.firstRow, advanced: !!first?.closest('.zb-settings-advanced') });
      parts.push(block);
    }
    if (total === 0) parts.push(h('div', { class: 'zb-settings-muted zb-settings-search-none' }, t('settings.modal.no_setting_matches_x', { q })));
    this.searchCount.textContent = total === 0 ? t('settings.modal.no_setting_matches_x', { q }) : total === 1 ? t('settings.modal.1_setting_matches') : t('settings.modal.x_settings_match', { total });
    this.content.replaceChildren(...parts);
  }

  /** A section name in the results: open the section and show the first matching row for a moment. */
  private openFromSearch(id: SectionId, q: string) {
    const first = this.firstRows.get(id);
    const rowKey = first?.row ?? null;
    this.clearQuery();
    // Shortcuts opens with the same text in its own filter.
    if (id === 'keyboard') this.local.keyFilter = q;
    this.section = id;
    // Advanced opens when the row sits in it (setAdvancedOpen keeps the state for the next drawing).
    if (first?.advanced) setAdvancedOpen(true);
    this.render();
    this.content.scrollTop = 0;
    const row = rowKey ? this.content.querySelector<HTMLElement>(`[data-row="${CSS.escape(rowKey)}"]`) : null;
    if (row) {
      row.scrollIntoView({ block: 'center' });
      row.classList.add('zb-settings-flash-row');
      clearTimeout(this.flashTimer);
      this.flashTimer = setTimeout(() => row.classList.remove('zb-settings-flash-row'), 1600);
      (focusables(row)[0] ?? this.content).focus({ preventScroll: true });
    } else this.nav.querySelector<HTMLElement>(`[data-section="${id}"]`)?.focus();
  }

  /* Keys: the recorder, Esc, the settings chord, the arrows in the navigation, and the focus trap. */

  private onKey(e: KeyboardEvent) {
    if (keyboardKey(this.ctx(), e)) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (this.local.conflict) {
        this.local.conflict = null;
        this.render();
      } else if (this.local.reading) {
        this.local.reading = null;
        this.render();
      } else if (this.query || this.searchField.value) {
        // The first Esc clears the search, and the next one closes Settings.
        this.setQuery('');
        this.searchField.focus();
      } else this.close();
      return;
    }
    const chord = chordFromEvent(e);
    // Ctrl+F (Cmd+F on macOS) in Settings goes to the search field.
    if (chord === 'ctrl+f' || chord === 'cmd+f') {
      e.preventDefault();
      e.stopPropagation();
      this.searchField.focus();
      this.searchField.select();
      return;
    }
    // Down in the search field goes to the first control of the results.
    if (e.key === 'ArrowDown' && e.target === this.searchField && this.query) {
      const first = focusables(this.content)[0];
      if (first) {
        e.preventDefault();
        first.focus();
      }
      return;
    }
    const settingsChord = normalizeChord(currentSettings().keymap.settings);
    if (chord && settingsChord && chord === settingsChord) {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      return;
    }
    const navItem = (e.target as HTMLElement).closest?.('.zb-settings-nav-item') as HTMLElement | null;
    if (navItem && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const list = this.sections;
      const i = list.findIndex((s) => s.id === navItem.dataset.section);
      const next = list[(i + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length];
      this.select(next.id);
      return;
    }
    if (e.key === 'Tab') {
      const items = focusables(this.dialog);
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  /** The section for the test page and the Shell. */
  show(section: string) {
    this.clearQuery();
    // Advanced is a closed area of Appearance (19.5): a link to it opens Appearance with the area open.
    if (section === 'advanced') {
      setAdvancedOpen(true);
      void this.open('appearance');
    } else if (isSectionId(section)) void this.open(section);
  }
}
