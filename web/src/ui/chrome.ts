// The chrome row of the window (ARCHITECTURE.md 19.1 to 19.3): from left to
// right the room for the macOS traffic lights, the window controls on the
// left (Linux), the leaf, the tab strip with the + button, the empty drag
// area, the cog, and the window controls on the right. It shows only after
// the first windowState: a Shell that draws its own strip sends none.
import { chordFromEvent, fixedTabChord, normalizeChord } from '../keys';
import { h } from '../widgets/dom';
import { controlsLayout, customTitleBar, doubleClickAction, showLeaf, STRIP_HEIGHT, tabForDigit } from './chromemodel';
import { reportCaptionRect, watchCaptionRow } from './caption';
import { renderControls } from './controls';
import { LEAF_PATH } from './leaf';
import { chordHint, reopenItem } from './editmenu';
import { closeMenu, showMenu, type MenuItem } from '../widgets/menu';
import { updateDot } from './settings/model';
import type { PaneHost } from './panes';
import { currentSettings, onUi, shellCall, ui } from './store';
import './chrome.css';
import { t } from '../i18n';

export interface ChromeOptions {
  /** The editor container (#app). The row goes right before it. */
  container: HTMLElement;
  /** The cog and the settings chord. */
  toggleSettings(): void;
  /** Esc in the row (19.2 Keyboard): the focus goes back to the editor. */
  focusEditor(): void;
  /** The panes: one bar for each pane along the top, with its tab strip. */
  panes: PaneHost;
}

type Edge = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';
const EDGES: Edge[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];

/**
 * The handlers of a primary press that hands the window to the system: a move from the drag area or the leaf, or a
 * resize from an edge zone. The press's default goes, so it selects no text and moves no focus, while a double-click
 * and a right-click keep their own events.
 *
 * A mouse press starts on mousedown, the event whose default is the text selection, so one handler starts the press
 * and prevents that default. mousedown also fires for every press, while a web view that misses the release of a
 * press fires no pointerdown for the next one. Touch and pen start on pointerdown, whose preventDefault keeps their
 * compatibility mouse events away.
 */
export function windowPress(start: (e: MouseEvent) => void): Record<'mousedown' | 'pointerdown', (e: Event) => void> {
  return {
    mousedown: (e) => {
      const m = e as MouseEvent;
      if (m.button !== 0) return;
      m.preventDefault();
      start(m);
    },
    pointerdown: (e) => {
      const p = e as PointerEvent;
      if (p.pointerType === 'mouse' || p.button !== 0) return;
      p.preventDefault();
      start(p);
    },
  };
}

function leafIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 256 256');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', LEAF_PATH);
  path.setAttribute('fill-rule', 'evenodd');
  svg.appendChild(path);
  return svg;
}

function icon(d: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  svg.appendChild(path);
  return svg;
}

/**
 * The cog of the settings: a gear with even teeth around the center of the
 * 16 x 16 box, and a round hole. The code computes it, so each tooth has the
 * same shape and the icon stays round at every zoom (a hand-drawn outline
 * looked bent next to the round Linux buttons).
 */
export function gearPath(teeth = 8, outer = 6.6, inner = 4.9, hole = 2.1): string {
  const step = (Math.PI * 2) / teeth;
  const tip = step * 0.2;
  const base = step * 0.3;
  const p = (angle: number, r: number) => `${(8 + r * Math.cos(angle)).toFixed(2)} ${(8 + r * Math.sin(angle)).toFixed(2)}`;
  const points: string[] = [];
  for (let i = 0; i < teeth; i++) {
    const a = i * step - Math.PI / 2;
    points.push(p(a - base, inner), p(a - tip, outer), p(a + tip, outer), p(a + base, inner));
  }
  const h = hole.toFixed(2);
  return `M${points.join('L')}Z M${(8 + hole).toFixed(2)} 8a${h} ${h} 0 1 0 ${(-2 * hole).toFixed(2)} 0a${h} ${h} 0 1 0 ${(2 * hole).toFixed(2)} 0z`;
}
const COG = gearPath();

/** The parts of the title row that a modal blocks: the tab strips, the + buttons and the cog. The window controls, the drag areas and the logo stay usable. */
export function tabParts(row: HTMLElement): HTMLElement[] {
  return [...row.querySelectorAll<HTMLElement>('.zb-bar > :not(.zb-drag), .zb-cog')];
}

export class Chrome {
  private readonly row: HTMLElement;
  private readonly edges: HTMLElement;
  private leftParts: HTMLElement[] = [];
  private rightParts: HTMLElement[] = [];
  private mounted = false;
  /** A modal blocks the tabs (blockTabs). The row keeps them blocked when it draws again. */
  private tabsBlocked = false;

  constructor(private readonly options: ChromeOptions) {
    this.row = h('header', { class: 'zb-chrome', style: `height:${STRIP_HEIGHT}px` });
    // Esc on a tab, the + button, or the cog goes back to the editor. The rename box and the menus handle their own Esc.
    this.row.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || (e.target as HTMLElement).classList.contains('zb-rename')) return;
      e.preventDefault();
      this.options.focusEditor();
    });
    this.edges = h(
      'div',
      { class: 'zb-edges', 'aria-hidden': 'true' },
      EDGES.map((edge) =>
        h('div', {
          class: `zb-edge zb-edge-${edge}`,
          on: windowPress(() => void shellCall('windowCommand', { action: 'startResize', edge }).catch(() => undefined)),
        }),
      ),
    );
    onUi((topic) => {
      if (topic === 'window' || topic === 'host' || topic === 'settings' || topic === 'tabs' || topic === 'update') this.render();
    });
  }

  get active(): boolean {
    return ui.chromeActive;
  }

  /** True when the node is in the chrome row or the tab bar of a lower pane (the F6 region "tabs"). */
  contains(node: Node | null): boolean {
    return !!node && (this.row.contains(node) || this.options.panes.barContains(node));
  }

  /** The window frame for a modal (ModalFrame of whatsnew.ts): the title row and the resize edges, once they show. */
  frameElements(): HTMLElement[] {
    return this.mounted && ui.chromeActive ? [this.row, this.edges] : [];
  }

  /** The bottom of the title row in the viewport, or 0 without one. */
  frameBottom(): number {
    return this.mounted && ui.chromeActive ? this.row.getBoundingClientRect().bottom : 0;
  }

  /** While a modal shows, the tabs and buttons of the row take no input. */
  blockTabs(on: boolean) {
    this.tabsBlocked = on;
    for (const el of tabParts(this.row)) el.inert = on;
  }

  /** The width that the title row takes from the first and the last pane along the top. */
  rowReserve(): { left: number; right: number } {
    const width = (parts: HTMLElement[]) => parts.reduce((sum, part) => sum + part.getBoundingClientRect().width, 0);
    return { left: width(this.leftParts), right: width(this.rightParts) };
  }

  /** True while the user moves through the tabs with the keys (Left, Right, Home, End). */
  get keyboardActive(): boolean {
    return this.options.panes.keyboardActive;
  }

  /** F6: the focus goes to the active tab, or to the + button when no tab is open. */
  focusStrip(): boolean {
    if (!ui.chromeActive) return false;
    if (this.options.panes.focusedStrip?.focusActive()) return true;
    const plus = this.row.querySelector<HTMLElement>('.zb-new');
    plus?.focus();
    return !!plus;
  }

  private mount() {
    if (this.mounted) return;
    this.mounted = true;
    const parent = this.options.container.parentElement ?? document.body;
    parent.classList.add('zb-has-chrome');
    parent.insertBefore(this.row, this.options.container);
    watchCaptionRow(this.row);
    document.body.appendChild(this.edges);
  }

  /** Draw the row again from the window state, the settings, and the tabs. */
  render() {
    if (!ui.chromeActive) return;
    this.mount();
    const w = ui.window;
    const platform = ui.host?.platform ?? 'windows';
    const custom = customTitleBar(w);
    const layout = controlsLayout(platform, w);
    const controls = renderControls(layout, w);
    const settings = currentSettings();
    const leaf = custom && showLeaf(settings.showLogo, platform, w);
    const dot = updateDot(ui.update);
    // replaceChildren below moves the focused element, and a moved element loses the focus. Note the
    // control here, and give the focus back to the same control after the render. The rename box re-focuses itself.
    const prev = document.activeElement instanceof HTMLElement && this.row.contains(document.activeElement) ? document.activeElement : null;
    const keep = !prev || prev.classList.contains('zb-rename') ? null : prev.closest('.zb-tab') ? 'tab' : prev.classList.contains('zb-new') ? '.zb-new' : prev.classList.contains('zb-cog') ? '.zb-cog' : null;
    // The Linux styles use the accent color of the desktop where it has one (19.3).
    if (w.accentColor) document.documentElement.style.setProperty('--zb-accent', w.accentColor);
    else document.documentElement.style.removeProperty('--zb-accent');

    const drag = () =>
      h('div', {
        class: 'zb-drag',
        'data-drag': custom ? 'true' : 'false',
        on: custom
          ? {
              ...windowPress((e) => this.onDragPress(e)),
              dblclick: () => this.onDoubleClick(),
              contextmenu: (e) => this.onDragMenu(e as MouseEvent),
            }
          : { contextmenu: (e) => this.onDragMenu(e as MouseEvent) },
      });

    const isPart = (n: HTMLElement | null): n is HTMLElement => n !== null;
    const leftParts = [
        platform === 'macos' && custom && w.insetLeft > 0 ? h('div', { class: 'zb-inset', style: `width:${w.insetLeft}px` }) : null,
        layout.side === 'left' ? controls : null,
        // The logo acts like the empty title bar around it. It shows only with the
        // page's own title bar, so it always has the handlers of the drag area.
        leaf
          ? h(
              'div',
              {
                class: 'zb-leaf',
                title: 'Zettelblock',
                'data-drag': 'true',
                on: {
                  ...windowPress((e) => this.onDragPress(e)),
                  dblclick: () => this.onDoubleClick(),
                  contextmenu: (e) => this.onDragMenu(e as MouseEvent),
                },
              },
              leafIcon(),
            )
          : null,
    ].filter(isPart);
    const rightParts = [
        h(
          'button',
          {
            type: 'button',
            class: 'zb-icon-button zb-cog',
            'aria-label': dot ? t('ui.chrome.settings_an_update_is_available') : t('ui.chrome.settings'),
            title: t('ui.chrome.settings'),
            on: { click: () => this.options.toggleSettings() },
          },
          icon(COG),
          dot ? h('span', { class: 'zb-cog-dot', 'aria-hidden': 'true' }) : null,
        ),
        layout.side === 'right' ? controls : null,
    ].filter(isPart);
    this.leftParts = leftParts;
    this.rightParts = rightParts;

    // One bar for each pane along the top, over its pane. The leaf, the cog and the window buttons stay outside
    // the bars with their full width: the bars
    // share what is left. With one pane the bars have no box of their own (chrome.css), so the row is as it was.
    const panes = this.options.panes;
    const rowPanes = panes.rowPanes();
    // Moving a strip into a new bar loses its scroll place: the bar would jump back to its first tab.
    const restoreScroll = panes.keepStripScroll();
    const bars = new Map<string, HTMLElement>();
    rowPanes.forEach((paneId) => {
      const bar = h('div', { class: 'zb-bar', 'data-pane': paneId });
      const strip = panes.strip(paneId);
      bar.append(...(strip ? [strip.el] : []), panes.newSheetButton(paneId), drag());
      bars.set(paneId, bar);
    });
    const barArea = h('div', { class: 'zb-bars' }, ...bars.values());
    this.row.replaceChildren(...leftParts, barArea, ...rightParts);
    if (this.tabsBlocked) this.blockTabs(true);
    panes.attachRow(this.row, barArea, bars);
    // After attachRow: the bars have their widths now. A wider list would cut the place back to 0.
    restoreScroll();
    panes.refresh();
    if (keep && !this.row.contains(document.activeElement)) {
      if (keep === 'tab') panes.focusedStrip?.focusActive();
      else this.row.querySelector<HTMLElement>(keep)?.focus({ preventScroll: true });
    }
    this.edges.hidden = !(platform === 'linux' && custom && w.edgeResize && !w.maximized && !w.fullscreen && !w.tiled);
    // Snap layouts (Windows 11): the Shell needs the place of the maximize button.
    reportCaptionRect();
  }

  /* The drag area (19.2). */

  /** A primary press on the drag area or the leaf (windowPress). The second press of a double-click moves nothing. */
  private onDragPress(e: MouseEvent) {
    if (e.detail > 1) return;
    closeMenu();
    void shellCall('windowCommand', { action: 'startDrag' }).catch(() => undefined);
  }

  private onDoubleClick() {
    const a = doubleClickAction(ui.window);
    if (!a) return;
    if (a.action === 'showMenu') {
      const r = this.row.getBoundingClientRect();
      void shellCall('windowCommand', { action: 'showMenu', x: Math.round(r.left + 8), y: Math.round(r.bottom) }).catch(() => undefined);
    } else void shellCall('windowCommand', { action: a.action }).catch(() => undefined);
  }

  /**
   * The menu of the empty title bar (19.3), the same on every platform: New sheet and Reopen closed tab, then the
   * window items when the page draws the title bar. With the system title bar, the system draws them.
   * Alt+Space still opens the system menu on Windows.
   */
  private onDragMenu(e: MouseEvent) {
    e.preventDefault();
    const w = ui.window;
    const platform = ui.host?.platform ?? 'windows';
    const win = (action: 'minimize' | 'maximize' | 'restore' | 'close') =>
      void shellCall('windowCommand', { action }, action === 'close' ? { timeoutMs: 0 } : undefined).catch((err) => console.warn('[zettelblock] windowCommand failed', err));
    const items: MenuItem[] = [
      { label: t('ui.chrome.new_sheet'), hint: chordHint('newTab'), action: () => void shellCall('new').catch((err) => console.warn('[zettelblock] new failed', err)) },
      reopenItem(),
    ];
    if (customTitleBar(w)) {
      items.push(
        'separator',
        { label: t('ui.chrome.minimize'), disabled: w.fullscreen, action: () => win('minimize') },
        w.maximized || w.fullscreen
          ? { label: platform === 'macos' ? t('ui.chrome.zoom') : t('ui.chrome.restore'), action: () => win('restore') }
          : { label: platform === 'macos' ? t('ui.chrome.zoom') : t('ui.chrome.maximize'), action: () => win('maximize') },
        { label: t('ui.chrome.close_window'), hint: platform === 'windows' ? 'Alt+F4' : undefined, action: () => win('close') },
      );
    }
    showMenu(items, e.clientX, e.clientY, { returnFocus: null, label: t('ui.menu.window') });
  }

  /**
   * The chords that the web layer owns once the chrome shows (19.4 Keys): next and previous tab,
   * Ctrl+1 to Ctrl+9, and the settings. Returns true when it used the key.
   */
  handleKey(e: KeyboardEvent): boolean {
    if (!ui.chromeActive || e.isComposing) return false;
    const order = ui.tabs.list().map((t) => t.tabId);
    const digit = fixedTabChord(e);
    let target: string | null = null;
    // ctrl+N, or cmd+N on macOS.
    if (digit) target = tabForDigit(order, Number(digit.slice(-1)));
    else {
      const chord = chordFromEvent(e);
      if (!chord) return false;
      const keymap = currentSettings().keymap;
      if (chord === normalizeChord(keymap.nextTab)) target = ui.tabs.neighbor(1);
      else if (chord === normalizeChord(keymap.previousTab)) target = ui.tabs.neighbor(-1);
      else if (chord === normalizeChord(keymap.settings)) {
        e.preventDefault();
        e.stopPropagation();
        this.options.toggleSettings();
        return true;
      } else return false;
    }
    e.preventDefault();
    e.stopPropagation();
    if (target) this.options.panes.activateTab(target);
    return true;
  }
}
