// The tab strip of one pane (ARCHITECTURE.md 19.2): the tabs of the pane, scroll
// arrows, the wheel, the drag of a tab (panes.ts shows where it lands), middle-click
// to close, inline rename, and the tab menu. The active tab is reported with
// tabOrder. The Shell owns TabInfo and the tree of the panes.
import { h } from '../widgets/dom';
import { DRAG_START, revealLabel, revealScroll, SPLIT_MENU, tabTooltip, tableItem } from './chromemodel';
import { agentItems, reopenItem } from './editmenu';
import { showMenu, type MenuItem } from '../widgets/menu';
import type { TabInfo } from './state';
import { shellCall, ui } from './store';
import type { PaneHost } from './panes';
import type { ShellError } from '../shell';
import { t as tr } from '../i18n';

/** The room of the tab list around its tabs (.zb-tabs in chrome.css), and the width a tab keeps when there is room. */
const LIST_PADDING = 16;
const TAB_MIN_WIDTH = 96;
const RENAME_ERROR_MS = 4000;

/** The Render HTML switch of a tab (5.1). main.ts knows the documents and sets it. */
export interface RenderHtmlHost {
  get(tabId: string): boolean;
  set(tabId: string, on: boolean): void;
}
let renderHtmlHost: RenderHtmlHost | null = null;

export function setRenderHtmlHost(host: RenderHtmlHost) {
  renderHtmlHost = host;
}

function closeIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M4.5 4.5l7 7M11.5 4.5l-7 7');
  svg.appendChild(path);
  return svg;
}

function chevron(dir: 'left' | 'right') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', dir === 'left' ? 'M10 3.5L5.5 8l4.5 4.5' : 'M6 3.5L10.5 8 6 12.5');
  svg.appendChild(path);
  return svg;
}

interface Press {
  tabId: string;
  pointerId: number;
  startX: number;
  startY: number;
  dragging: boolean;
}

export class TabStrip {
  readonly el: HTMLElement;
  private readonly list: HTMLElement;
  private readonly left: HTMLButtonElement;
  private readonly right: HTMLButtonElement;
  /**
   * The error of a rename, under its tab. It sits in the strip, not in its tab: the tab list scrolls sideways and
   * cuts off whatever reaches below its row.
   */
  private readonly errorEl: HTMLElement;
  private press: Press | null = null;
  private renaming: string | null = null;
  private renameError: { tabId: string; text: string } | null = null;
  private errorTimer: ReturnType<typeof setTimeout> | null = null;
  private lastActive: string | null = null;
  private lastWidth = 0;
  /** Keeps the shown tab in view when the strip changes width. dispose() stops it. */
  private readonly resize: ResizeObserver;
  /** The user moves through the tabs with the keys: the focus stays on the tab when it shows. */
  private keyNav = false;

  constructor(
    readonly paneId: string,
    private readonly panes: PaneHost,
  ) {
    this.left = h('button', { type: 'button', class: 'zb-arrow', 'aria-label': tr('ui.tabstrip.scroll_tabs_left'), title: tr('ui.tabstrip.scroll_tabs_left'), tabindex: -1, on: { click: () => this.scrollToNext(-1) } }, chevron('left'));
    this.right = h('button', { type: 'button', class: 'zb-arrow', 'aria-label': tr('ui.tabstrip.scroll_tabs_right'), title: tr('ui.tabstrip.scroll_tabs_right'), tabindex: -1, on: { click: () => this.scrollToNext(1) } }, chevron('right'));
    this.list = h('div', { class: 'zb-tabs', role: 'tablist', 'aria-label': tr('ui.tabstrip.open_files') });
    this.errorEl = h('span', { class: 'zb-rename-error', role: 'alert', hidden: true });
    this.el = h('div', { class: 'zb-strip' }, this.left, this.list, this.right, this.errorEl);

    this.list.addEventListener('scroll', () => {
      this.updateArrows();
      this.placeError();
    });
    this.list.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    this.list.addEventListener('pointerdown', (e) => {
      this.keyNav = false;
      this.onPointerDown(e);
    });
    this.list.addEventListener('pointermove', (e) => this.onPointerMove(e));
    this.list.addEventListener('pointerup', (e) => this.onPointerUp(e));
    this.list.addEventListener('pointercancel', () => {
      if (this.press?.dragging) this.panes.cancelDrag();
      this.press = null;
    });
    this.list.addEventListener('auxclick', (e) => {
      // Middle-click closes (19.2).
      const id = this.tabIdAt(e.target);
      if (e.button === 1 && id) {
        e.preventDefault();
        this.close(id);
      }
    });
    this.list.addEventListener('dblclick', (e) => {
      const id = this.tabIdAt(e.target);
      if (id && (e.target as HTMLElement).closest('.zb-tab-title')) this.startRename(id);
    });
    this.list.addEventListener('contextmenu', (e) => {
      const id = this.tabIdAt(e.target);
      if (!id) return;
      e.preventDefault();
      e.stopPropagation();
      this.openMenu(id, e.clientX, e.clientY);
    });
    this.list.addEventListener('keydown', (e) => this.onKey(e));
    // A new width: the tab that shows stays in view.
    this.resize = new ResizeObserver(() => {
      this.updateArrows();
      this.placeError();
      const width = this.list.clientWidth;
      if (width === this.lastWidth) return;
      this.lastWidth = width;
      if (this.lastActive) this.reveal(this.lastActive);
    });
    this.resize.observe(this.list);
  }

  /** The pane of this strip closed: stop observing, end a tab drag of this strip, and clear the rename timer. */
  dispose() {
    this.resize.disconnect();
    if (this.press?.dragging) this.panes.cancelDrag();
    this.press = null;
    if (this.errorTimer) clearTimeout(this.errorTimer);
    this.errorTimer = null;
  }

  /** Draw the tabs again from the model. The scroll position stays, and a new active tab scrolls into view. */
  render() {
    // The names of the fixed parts follow the UI language.
    for (const [el, key] of [
      [this.left, 'ui.tabstrip.scroll_tabs_left'],
      [this.right, 'ui.tabstrip.scroll_tabs_right'],
    ] as const) {
      el.setAttribute('aria-label', tr(key));
      el.title = tr(key);
    }
    this.list.setAttribute('aria-label', tr('ui.tabstrip.open_files'));
    const scroll = this.list.scrollLeft;
    const focusedId = (document.activeElement as HTMLElement | null)?.closest?.('.zb-tab')?.getAttribute('data-tab');
    const tabs = ui.tabs.tabsOfPane(this.paneId);
    this.list.replaceChildren(...tabs.map((t) => this.renderTab(t)));
    this.list.scrollLeft = scroll;
    // First the arrows: they change the width that the tab must fit in.
    this.updateArrows();
    const active = tabs.find((t) => t.active)?.tabId ?? null;
    if (active && active !== this.lastActive) this.reveal(active);
    this.lastActive = active;
    if (focusedId) this.tabEl(focusedId)?.focus();
    const input = this.list.querySelector<HTMLInputElement>('.zb-rename');
    input?.focus();
    this.updateArrows();
    this.placeError();
  }

  /** Show the rename error under its tab, or hide it. */
  private placeError() {
    const error = this.renameError;
    const tab = error ? this.tabEl(error.tabId) : null;
    const box = tab?.getBoundingClientRect();
    const list = this.list.getBoundingClientRect();
    if (!error) {
      this.errorEl.hidden = true;
      this.errorEl.textContent = '';
      return;
    }
    // The same text again is no new alert for a screen reader, so a tab that scrolls out and back keeps its text.
    if (this.errorEl.textContent !== error.text) this.errorEl.textContent = error.text;
    // A tab scrolled out of the list's view has no place to show it.
    this.errorEl.hidden = !box || box.right <= list.left || box.left >= list.right;
    if (!box || this.errorEl.hidden) return;
    // Under the tab, but within the strip, so a tab near its right end does not push the popup out of the window.
    // The width is measured at the left edge, where the box takes the width of its text.
    const strip = this.el.getBoundingClientRect();
    this.errorEl.style.left = '0px';
    const left = Math.max(0, Math.min(box.left - strip.left, strip.width - this.errorEl.offsetWidth));
    this.errorEl.style.left = `${left}px`;
  }

  private renderTab(t: TabInfo) {
    const renaming = this.renaming === t.tabId;
    const title = renaming
      ? h('input', {
          class: 'zb-rename',
          value: t.title,
          'aria-label': tr('ui.tabstrip.new_name_for_x', { title: t.title }),
          spellcheck: 'false',
          on: {
            keydown: (e) => this.onRenameKey(e as KeyboardEvent, t),
            blur: (e) => this.commitRename(t, (e.target as HTMLInputElement).value),
            pointerdown: (e) => e.stopPropagation(),
          },
        })
      : h('span', { class: 'zb-tab-title', id: `zb-tab-title-${t.tabId}` }, t.title);
    // A screen reader names the tab by its title (and "Deleted"), not by all its text: without this it read
    // "notes.md Close notes.md". The look does not change.
    const named = renaming ? { 'aria-label': t.title } : { 'aria-labelledby': `zb-tab-title-${t.tabId}${t.deletedOnDisk ? ` zb-tab-deleted-${t.tabId}` : ''}` };
    return h(
      'div',
      {
        class: `zb-tab${t.active ? ' is-active' : ''}${t.dirty ? ' is-dirty' : ''}${t.deletedOnDisk ? ' is-deleted' : ''}`,
        role: 'tab',
        ...named,
        'aria-selected': String(t.active),
        tabindex: t.active ? 0 : -1,
        title: renaming ? false : tabTooltip(t),
        'data-tab': t.tabId,
      },
      title,
      t.deletedOnDisk ? h('span', { class: 'zb-deleted', id: `zb-tab-deleted-${t.tabId}` }, tr('ui.tabstrip.deleted')) : null,
      // An agent changed this tab while it did not show.
      t.changed ? h('span', { class: 'zb-changed', title: tr('ui.tabstrip.changed_by_an_agent') }) : null,
      h(
        'span',
        { class: 'zb-slot' },
        h('span', { class: 'zb-dirty', 'aria-hidden': 'true' }),
        h(
          'button',
          {
            type: 'button',
            class: 'zb-close',
            tabindex: -1,
            'aria-label': tr('ui.tabstrip.close_x', { title: t.title }),
            title: tr('ui.tabstrip.close'),
            on: {
              pointerdown: (e) => e.stopPropagation(),
              click: (e) => {
                e.stopPropagation();
                this.close(t.tabId);
              },
            },
          },
          closeIcon(),
        ),
      ),
    );
  }

  /* Scrolling (19.2: arrows, wheel, the active tab in view). */

  /** An arrow: the next tab that does not show fully comes into view, by the smallest distance. The tab that shows may leave it. */
  private scrollToNext(step: 1 | -1) {
    const left = this.list.scrollLeft;
    const width = this.list.clientWidth;
    const places = this.tabPlaces();
    const next = step > 0 ? places.find((p) => p.left + p.width > left + width + 0.5) : [...places].reverse().find((p) => p.left < left - 0.5);
    if (next) this.list.scrollTo({ left: revealScroll(left, width, next.left, next.width), behavior: 'smooth' });
  }

  /** Each tab in the coordinates of the list's scroll area. The place of the strip in the window does not count. */
  private tabPlaces(): { left: number; width: number }[] {
    const list = this.list.getBoundingClientRect();
    return this.tabRects().map((r) => ({ left: r.left - list.left + this.list.scrollLeft, width: r.width }));
  }

  private onWheel(e: WheelEvent) {
    if (this.list.scrollWidth <= this.list.clientWidth) return;
    e.preventDefault();
    this.list.scrollLeft += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
  }

  private reveal(tabId: string) {
    const el = this.tabEl(tabId);
    if (!el) return;
    // Not offsetLeft: that counts from a positioned parent, the title row of the window when it has several bars.
    const list = this.list.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    this.list.scrollLeft = revealScroll(this.list.scrollLeft, this.list.clientWidth, r.left - list.left + this.list.scrollLeft, r.width);
  }

  private updateArrows() {
    const set = () => this.el.classList.toggle('is-overflowing', this.list.scrollWidth > this.list.clientWidth + 1);
    set();
    // A tab is never wider than the room for it: its name truncates, and the tab and its close button fit.
    if (this.list.clientWidth > 0) {
      this.list.style.setProperty('--zb-tab-min', `${Math.max(40, Math.min(TAB_MIN_WIDTH, this.list.clientWidth - LIST_PADDING))}px`);
      set();
    }
    this.left.disabled = this.list.scrollLeft <= 0;
    this.right.disabled = this.list.scrollLeft + this.list.clientWidth >= this.list.scrollWidth - 1;
  }

  /* Pointer: click activates, a drag past 4 px moves the tab (19.2). */

  private onPointerDown(e: PointerEvent) {
    const id = this.tabIdAt(e.target);
    if (!id || e.button !== 0 || this.renaming === id) return;
    // No pointer capture yet: a click and a double-click must reach the tab title.
    this.press = { tabId: id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, dragging: false };
  }

  private onPointerMove(e: PointerEvent) {
    const p = this.press;
    if (!p || p.pointerId !== e.pointerId) return;
    if (!p.dragging && Math.hypot(e.clientX - p.startX, e.clientY - p.startY) < DRAG_START) return;
    if (!p.dragging) {
      // The drag starts: keep the pointer, also when it leaves the strip or the tab redraws.
      p.dragging = true;
      // A pointer that is already up (or a synthetic event) has no capture, and the drag works without it.
      try {
        this.list.setPointerCapture(e.pointerId);
      } catch {
        /* no active pointer */
      }
      this.el.classList.add('is-dragging');
      // Esc ends the drag in panes.ts: the press ends with it, so the pointer up does nothing.
      this.panes.startDrag(p.tabId, () => this.endPress(e.pointerId));
    }
    this.panes.moveDrag(e.clientX, e.clientY);
  }

  private endPress(pointerId: number) {
    this.press = null;
    this.el.classList.remove('is-dragging');
    if (this.list.hasPointerCapture(pointerId)) this.list.releasePointerCapture(pointerId);
  }

  private onPointerUp(e: PointerEvent) {
    const p = this.press;
    if (!p || p.pointerId !== e.pointerId) return;
    this.endPress(e.pointerId);
    if (p.dragging) this.panes.endDrag();
    else this.activate(p.tabId);
  }

  activate(tabId: string) {
    this.panes.activateTab(tabId);
  }

  private close(tabId: string) {
    void shellCall('closeTab', { tabId }).catch((err: ShellError) => console.warn('[zettelblock] closeTab failed', err));
  }

  /* Keyboard: a tablist with Left and Right (19.2), F2 renames, the menu key opens the tab menu. */

  private onKey(e: KeyboardEvent) {
    if ((e.target as HTMLElement).classList.contains('zb-rename')) return;
    const id = this.tabIdAt(e.target);
    if (!id) return;
    const order = ui.tabs.tabsOfPane(this.paneId).map((t) => t.tabId);
    const i = order.indexOf(id);
    let next: string | undefined;
    if (e.key === 'ArrowRight') next = order[Math.min(order.length - 1, i + 1)];
    else if (e.key === 'ArrowLeft') next = order[Math.max(0, i - 1)];
    else if (e.key === 'Home') next = order[0];
    else if (e.key === 'End') next = order[order.length - 1];
    else if (e.key === 'F2') {
      e.preventDefault();
      this.startRename(id);
      return;
    } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      const r = this.tabEl(id)!.getBoundingClientRect();
      this.openMenu(id, r.left + 8, r.bottom);
      return;
    } else return;
    e.preventDefault();
    if (next && next !== id) {
      this.keyNav = true;
      this.activate(next);
      this.tabEl(next)?.focus();
    }
  }

  /* Rename (14.2): Enter commits, Esc cancels, focus loss commits, and an error shows for 4 s. */

  startRename(tabId: string) {
    const tab = ui.tabs.get(tabId);
    if (!tab?.path) return;
    this.renaming = tabId;
    this.render();
    const input = this.list.querySelector<HTMLInputElement>('.zb-rename');
    if (input) {
      input.focus();
      const dot = input.value.lastIndexOf('.');
      input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
    }
  }

  private onRenameKey(e: KeyboardEvent, t: TabInfo) {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      this.commitRename(t, (e.target as HTMLInputElement).value);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      this.renaming = null;
      this.render();
      this.tabEl(t.tabId)?.focus();
    }
  }

  private commitRename(t: TabInfo, value: string) {
    if (this.renaming !== t.tabId) return;
    this.renaming = null;
    const name = value.trim();
    if (!name || name === t.title) {
      this.render();
      return;
    }
    this.render();
    shellCall('rename', { tabId: t.tabId, name }).then(
      () => this.showRenameError(null),
      (err: ShellError) => this.showRenameError({ tabId: t.tabId, text: err.message }),
    );
  }

  private showRenameError(error: { tabId: string; text: string } | null) {
    this.renameError = error;
    if (this.errorTimer) clearTimeout(this.errorTimer);
    if (error)
      this.errorTimer = setTimeout(() => {
        this.renameError = null;
        this.render();
      }, RENAME_ERROR_MS);
    this.render();
  }

  /* The tab menu (19.2). */

  private openMenu(tabId: string, x: number, y: number) {
    const tab = ui.tabs.get(tabId);
    if (!tab) return;
    const table = tableItem(tab);
    const setMode = (mode: TabInfo['mode']) => () =>
      void shellCall('setViewMode', { tabId, mode }).catch((err: ShellError) => console.warn('[zettelblock] setViewMode failed', err));
    const items: MenuItem[] = [
      { label: tr('ui.tabstrip.rename'), disabled: !tab.path, action: () => this.startRename(tabId) },
      'separator',
      { header: tr('ui.tabstrip.view_as') },
      { label: tr('ui.tabstrip.markdown'), checked: tab.mode === 'markdown', radio: true, action: setMode('markdown') },
      { label: tr('ui.tabstrip.plain_text'), checked: tab.mode === 'plain', radio: true, action: setMode('plain') },
      { label: table.label, checked: tab.mode === 'table', radio: true, disabled: !table.enabled, action: setMode('table') },
      // Render HTML for this tab (5.1): a tab follows the setting until this switch is used.
      ...(renderHtmlHost
        ? [
            {
              label: tr('ui.tabstrip.render_html'),
              checked: tab.mode === 'markdown' && renderHtmlHost.get(tabId),
              disabled: tab.mode !== 'markdown',
              action: () => renderHtmlHost?.set(tabId, !renderHtmlHost.get(tabId)),
            } satisfies MenuItem,
          ]
        : []),
      'separator',
      // The moves of the drag. A Shell with no panes has none.
      ...(ui.tabs.hasLayout
        ? [
            ...SPLIT_MENU.map(({ side, key }): MenuItem => ({ label: tr(key), disabled: !this.panes.canEdge(tabId, this.paneId, side), action: () => this.panes.splitTab(tabId, side) })),
            'separator' as const,
          ]
        : []),
      {
        label: revealLabel(ui.host?.platform ?? 'windows'),
        disabled: !tab.path,
        action: () => void shellCall('revealInFolder', { tabId }).catch(() => undefined),
      },
      { label: tr('ui.tabstrip.copy_path'), disabled: !tab.path, action: () => void navigator.clipboard?.writeText(tab.path ?? '').catch(() => undefined) },
      'separator',
      // Undo agent change and the History list of this tab (3.5).
      ...agentItems(tabId),
      'separator',
      { label: tr('ui.tabstrip.close'), action: () => this.close(tabId) },
      {
        label: tr('ui.tabstrip.close_other_tabs'),
        disabled: ui.tabs.size < 2,
        action: () => void shellCall('closeOtherTabs', { tabId }).catch(() => undefined),
      },
      // Reopen a closed tab.
      reopenItem(),
    ];
    // A screen reader names the menu by its tab.
    showMenu(items, x, y, { returnFocus: this.tabEl(tabId), label: tab.title });
  }

  /** F6 (19.2 Keyboard): the focus goes to the active tab. False when there is no tab. */
  focusActive(): boolean {
    const tabs = ui.tabs.tabsOfPane(this.paneId);
    const active = tabs.find((t) => t.active) ?? tabs[0];
    const el = active ? this.tabEl(active.tabId) : null;
    el?.focus();
    return !!el;
  }

  /** True while the keys move through the tabs and a tab has the focus. A shown document then leaves the focus here. */
  get keyboardActive(): boolean {
    return this.keyNav && this.list.contains(document.activeElement);
  }

  get scrollPlace(): number {
    return this.list.scrollLeft;
  }

  set scrollPlace(left: number) {
    this.list.scrollLeft = left;
  }

  /** The tabs on the screen, in strip order: panes.ts finds the gap at the pointer. */
  tabRects(): DOMRect[] {
    return [...this.list.querySelectorAll<HTMLElement>('.zb-tab')].map((tab) => tab.getBoundingClientRect());
  }

  /* Helpers. */

  private tabIdAt(target: EventTarget | null): string | null {
    return (target as HTMLElement | null)?.closest?.('.zb-tab')?.getAttribute('data-tab') ?? null;
  }

  private tabEl(tabId: string): HTMLElement | null {
    return this.list.querySelector<HTMLElement>(`.zb-tab[data-tab="${CSS.escape(tabId)}"]`);
  }
}
