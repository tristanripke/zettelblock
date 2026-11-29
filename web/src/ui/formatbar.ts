// The format toolbar near a selection (ARCHITECTURE.md 5). Two groups with a thin
// divider: inline (bold, italic, strikethrough, highlight, inline code, link, clear formatting) and
// block (text style menu with normal text and headings 1 to 6, bullet list, numbered list, task list,
// quote). One icon set, one size, one hover and one pressed state. A button is "on" (aria-pressed) when
// all of the selection already has its format. On a narrow window the last buttons move into a
// "More" menu. The bar sits above the selection and flips below it when there is no room.
//
// It shows while the editor has the focus and a selection in a markdown view, and not while the mouse
// button is down. Settings, Editor can turn it off (the setting `formatToolbar`). Keyboard: Alt+F10
// moves the focus to it, the arrow keys, Home and End move between its buttons, Esc goes back to the
// text. The buttons keep the selection of the editor.
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';
import { blockActive, clearInline, headingLevel, inlineActive, INLINE_FORMATS, type BlockFormat, type FormatAction, type InlineFormat } from '../format';
import { fill, hasText, t } from '../i18n';
import { h } from '../widgets/dom';
import { placeAt, selectionBox, type SelectionBox } from './linkpopup';
import { menuOpen, showMenu, type MenuItem } from '../widgets/menu';
import './popover.css';

export interface FormatBarHost {
  run(view: EditorView, action: FormatAction): void;
  isMarkdown(view: EditorView): boolean;
  enabled(): boolean;
  /** The chord of an action as the user reads it ("Ctrl+B"), or null. */
  hint(action: FormatAction): string | null;
  /** True while another popup (the link popup, a menu) owns the place. */
  busy(): boolean;
}

/** A text of the catalog, or the English text until the catalog has the key. */
function tx(key: string, english: string, values?: Record<string, string>): string {
  return hasText(key) ? t(key, values) : fill(english, values);
}

/* Icons: 24 x 24, stroke 2, from one set (Lucide, ISC license, as in md/icons.ts). */
const ICONS: Readonly<Record<string, string>> = {
  bold: '<path d="M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8"/>',
  italic: '<line x1="19" x2="10" y1="4" y2="4"/><line x1="14" x2="5" y1="20" y2="20"/><line x1="15" x2="9" y1="4" y2="20"/>',
  strikethrough: '<path d="M16 4H9a3 3 0 0 0-2.83 4"/><path d="M14 12a4 4 0 0 1 0 8H6"/><line x1="4" x2="20" y1="12" y2="12"/>',
  highlight: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
  inlineCode: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  clear: '<path d="M4 7V4h16v3"/><path d="M5 20h6"/><path d="M13 4 8 20"/><path d="m15 15 5 5"/><path d="m20 15-5 5"/>',
  heading: '<path d="M6 12h12"/><path d="M6 20V4"/><path d="M18 20V4"/>',
  bulletList: '<line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/>',
  numberedList: '<line x1="10" x2="21" y1="6" y2="6"/><line x1="10" x2="21" y1="12" y2="12"/><line x1="10" x2="21" y1="18" y2="18"/><path d="M4 6h1v4"/><path d="M4 10h2"/><path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/>',
  taskList: '<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>',
  quote: '<path d="M17 6H3"/><path d="M21 12H8"/><path d="M21 18H8"/><path d="M3 12v6"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
};

function icon(name: string, cls = 'zb-fb-icon'): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name];
  return svg;
}

/** One button of the bar: what it does, its name, and whether it can be "on". */
interface Item {
  id: string;
  label: () => string;
  /** The format action, for the chord in the tooltip and for the More menu. */
  action: FormatAction | null;
  run: (view: EditorView) => void;
  /** True when all of the selection has the format. Undefined for a button without an "on" state. */
  on?: (view: EditorView) => boolean;
  group: 'inline' | 'block';
}

const HEADINGS: readonly { level: number; action: BlockFormat; key: string; english: string }[] = [
  { level: 0, action: 'normalText', key: 'ui.editmenu.normal_text', english: 'Normal text' },
  ...[1, 2, 3, 4, 5, 6].map((n) => ({ level: n, action: `heading${n}` as BlockFormat, key: `ui.editmenu.heading_${n}`, english: `Heading ${n}` })),
];

let host: FormatBarHost | null = null;

/** main.ts sets the host once. */
export function setFormatBarHost(next: FormatBarHost) {
  host = next;
}

/** Run a format action the same way as its chord (the Format menu uses it). */
export function runFormatAction(view: EditorView, action: FormatAction) {
  host?.run(view, action);
}

/** Clear formatting (5): remove the inline formats of the selection, as one undo step. */
export function runClearFormatting(view: EditorView) {
  const tr = clearInline(view.state);
  if (tr) view.dispatch(tr);
  view.focus();
}

const INLINE_KEYS: Readonly<Record<InlineFormat, string>> = {
  bold: 'ui.formatbar.bold',
  italic: 'ui.formatbar.italic',
  strikethrough: 'ui.formatbar.strikethrough',
  highlight: 'ui.formatbar.highlight',
  inlineCode: 'ui.formatbar.inline_code',
};

function items(): Item[] {
  const run = (action: FormatAction) => (view: EditorView) => host?.run(view, action);
  const block = (action: BlockFormat, key: string): Item => ({
    id: action,
    label: () => t(key),
    action,
    run: run(action),
    on: (v) => blockActive(v.state, action),
    group: 'block',
  });
  return [
    ...INLINE_FORMATS.map((f): Item => ({ id: f, label: () => t(INLINE_KEYS[f]), action: f, run: run(f), on: (v) => inlineActive(v.state, f), group: 'inline' })),
    { id: 'link', label: () => t('ui.formatbar.link'), action: 'link', run: run('link'), group: 'inline' },
    { id: 'clear', label: () => tx('ui.formatbar.clear_formatting', 'Clear formatting'), action: null, run: runClearFormatting, group: 'inline' },
    { id: 'heading', label: () => tx('ui.formatbar.text_style', 'Text style'), action: null, run: () => undefined, group: 'block' },
    block('bulletList', 'ui.editmenu.bullet_list'),
    block('numberedList', 'ui.editmenu.numbered_list'),
    block('taskList', 'ui.editmenu.task_list'),
    block('quote', 'ui.editmenu.quote'),
  ];
}

class FormatBar {
  el: HTMLElement | null = null;
  view: EditorView | null = null;
  pointerDown = false;
  /** A narrower room than the window, for the choices page and the harness (the "More" menu). */
  maxWidth: number | null = null;
  /**
   * True while the bar's own menu (text style, More) is open. The bar then stays, with the selection,
   * although the menu has the focus.
   */
  private ownMenu = false;
  private list: Item[] = [];
  private more: HTMLButtonElement | null = null;
  private divider: HTMLElement | null = null;

  /** Show, move or hide the bar for the state of `view`. Not during an editor update: it reads the layout. */
  sync(view: EditorView) {
    this.apply(view, this.measure(view));
  }

  /** Place the bar again when its view moved on the page (also during an editor update: it waits for the measure). */
  follow(view: EditorView) {
    if (this.view === view) view.requestMeasure({ key: PLACE, read: (v) => this.measure(v), write: (box, v) => this.apply(v, box) });
  }

  /** The read step: the selection box when the bar must show, else null. */
  measure(view: EditorView): SelectionBox | null {
    const focusInBar = !!this.el && this.el.contains(document.activeElement);
    // The text keeps the focus inside the page also while the window is in the background.
    const textFocus = view.hasFocus || document.activeElement === view.contentDOM;
    const ownMenu = this.ownMenu && this.view === view;
    const show =
      !!host &&
      host.enabled() &&
      (ownMenu || !host.busy()) &&
      !this.pointerDown &&
      (textFocus || ownMenu || (focusInBar && this.view === view)) &&
      !view.state.selection.main.empty &&
      host.isMarkdown(view);
    // A selection out of view has no box: the bar hides.
    return show ? selectionBox(view) : null;
  }

  /** The write step: show the bar next to the box, or hide it. */
  apply(view: EditorView, box: SelectionBox | null) {
    if (!box) {
      if (this.view === view || !this.view) this.hide();
      return;
    }
    if (!this.el) this.el = this.build();
    this.view = view;
    if (!this.el.isConnected) document.body.appendChild(this.el);
    this.el.hidden = false;
    this.refresh(view);
    this.fit();
    // Above the text when there is room, so the bar does not cover the next lines. Else below.
    placeAt(this.el, box, 8, 'above');
  }

  /** The "on" state and the names of the buttons, for the current selection. */
  private refresh(view: EditorView) {
    if (!this.el) return;
    for (const item of this.list) {
      const b = this.button(item.id);
      if (!b) continue;
      if (item.id === 'heading') {
        const level = headingLevel(view.state);
        b.setAttribute('aria-pressed', String(!!level));
        b.querySelector('.zb-fb-level')!.textContent = level ? `${level}` : '';
      } else if (item.on) b.setAttribute('aria-pressed', String(item.on(view)));
    }
  }

  /**
   * A narrow window: the last buttons move into the "More" menu until the bar fits, the block group
   * first. The divider shows only while both groups have a visible button.
   */
  private fit() {
    const el = this.el;
    if (!el || !this.more) return;
    const buttons = this.list.map((i) => this.button(i.id)!).filter(Boolean);
    for (const b of buttons) b.hidden = false;
    this.more.hidden = true;
    const room = Math.min(window.innerWidth - 8, this.maxWidth ?? Infinity);
    if (el.offsetWidth > room) {
      this.more.hidden = false;
      for (let i = buttons.length - 1; i >= 0 && el.offsetWidth > room; i--) buttons[i].hidden = true;
    }
    const visible = (g: Item['group']) => this.list.some((i) => i.group === g && !this.button(i.id)?.hidden);
    if (this.divider) this.divider.hidden = !(visible('inline') && visible('block'));
    // One tab stop: the first visible button.
    const shown = this.buttons();
    shown.forEach((b, i) => (b.tabIndex = i === 0 ? 0 : -1));
  }

  hide() {
    if (this.el) this.el.hidden = true;
    this.view = null;
  }

  /** Drop the built bar, so the next show builds it in the UI language. */
  reset() {
    this.el?.remove();
    this.el = null;
    this.view = null;
  }

  get visible(): boolean {
    return !!this.el && !this.el.hidden && this.el.isConnected;
  }

  /** Alt+F10: the focus goes to the first button. */
  focus(): boolean {
    if (!this.visible) return false;
    this.buttons()[0]?.focus();
    return true;
  }

  /** The buttons that show, in order (the More button last). */
  private buttons(): HTMLButtonElement[] {
    return this.el ? [...this.el.querySelectorAll<HTMLButtonElement>('button')].filter((b) => !b.hidden) : [];
  }

  private button(id: string): HTMLButtonElement | null {
    return this.el?.querySelector<HTMLButtonElement>(`[data-fk="format:${id}"]`) ?? null;
  }

  /** The tooltip: the name and the chord ("Bold, Ctrl+B"). */
  private title(item: Item): string {
    const keys = item.action ? host?.hint(item.action) : null;
    return keys ? tx('ui.formatbar.name_and_keys', '{name}, {keys}', { name: item.label(), keys }) : item.label();
  }

  /** The text style menu: normal text and headings 1 to 6, the current one checked. */
  private openHeadings(anchor: HTMLElement) {
    const view = this.view;
    if (!view) return;
    const level = headingLevel(view.state);
    const r = anchor.getBoundingClientRect();
    const entries: MenuItem[] = HEADINGS.map((hd) => ({
      label: tx(hd.key, hd.english),
      hint: host?.hint(hd.action) ?? undefined,
      checked: level === hd.level,
      radio: true,
      action: () => host?.run(view, hd.action),
    }));
    this.openOwnMenu(view, entries, r, anchor);
  }

  /**
   * Open a menu of the bar under its button. The bar and the selection stay while it is open. When it
   * closes, the text gets the focus back and the bar stays for the next action.
   */
  private openOwnMenu(view: EditorView, entries: MenuItem[], r: DOMRect, anchor: HTMLElement) {
    this.ownMenu = true;
    showMenu(entries, r.left, r.bottom + 4, {
      // A screen reader names the menu by the button that opened it.
      label: anchor.getAttribute('aria-label') ?? undefined,
      onClose: (refocus) => {
        this.ownMenu = false;
        if (refocus) view.focus();
        // The bar shows the new state (an applied heading is "on" now).
        if (this.view === view) setTimeout(() => this.sync(view), 0);
      },
    });
  }

  /** The More menu: the buttons that do not fit, with their chords. */
  private openMore(anchor: HTMLElement) {
    const view = this.view;
    if (!view) return;
    const hidden = this.list.filter((i) => this.button(i.id)?.hidden);
    const entries: MenuItem[] = [];
    for (const item of hidden) {
      if (item.id === 'heading') {
        const level = headingLevel(view.state);
        entries.push({
          label: item.label(),
          submenu: HEADINGS.map((hd) => ({ label: tx(hd.key, hd.english), hint: host?.hint(hd.action) ?? undefined, checked: level === hd.level, radio: true, action: () => host?.run(view, hd.action) })),
        });
        continue;
      }
      const on = item.on?.(view);
      entries.push({
        label: item.label(),
        hint: item.action ? (host?.hint(item.action) ?? undefined) : undefined,
        ...(on === undefined ? {} : { checked: on }),
        action: () => item.run(view),
      });
    }
    this.openOwnMenu(view, entries, anchor.getBoundingClientRect(), anchor);
  }

  private build(): HTMLElement {
    this.list = items();
    const make = (item: Item) => {
      const b = h('button', {
        type: 'button',
        class: `zb-fb-button is-${item.id}`,
        'data-fk': `format:${item.id}`,
        'aria-label': item.label(),
        title: this.title(item),
        ...(item.on || item.id === 'heading' ? { 'aria-pressed': 'false' } : {}),
        ...(item.id === 'heading' ? { 'aria-haspopup': 'menu' } : {}),
        tabindex: -1,
        on: {
          // Keep the selection of the editor.
          mousedown: (e) => e.preventDefault(),
          click: (e) => {
            const view = this.view;
            if (!view || !host) return;
            if (item.id === 'heading') this.openHeadings(e.currentTarget as HTMLElement);
            else item.run(view);
          },
        },
      });
      b.append(icon(item.id === 'heading' ? 'heading' : item.id));
      if (item.id === 'heading') b.append(h('span', { class: 'zb-fb-level', 'aria-hidden': 'true' }), icon('chevron', 'zb-fb-chevron'));
      return b;
    };
    const inline = this.list.filter((i) => i.group === 'inline').map(make);
    const block = this.list.filter((i) => i.group === 'block').map(make);
    this.divider = h('span', { class: 'zb-fb-divider', role: 'separator', 'aria-orientation': 'vertical' });
    this.more = h(
      'button',
      {
        type: 'button',
        class: 'zb-fb-button is-more',
        'data-fk': 'format:more',
        'aria-label': tx('ui.formatbar.more', 'More'),
        title: tx('ui.formatbar.more', 'More'),
        'aria-haspopup': 'menu',
        hidden: true,
        tabindex: -1,
        on: {
          mousedown: (e) => e.preventDefault(),
          click: (e) => this.openMore(e.currentTarget as HTMLElement),
        },
      },
      icon('more'),
    );
    const el = h(
      'div',
      { class: 'zb-pop zb-formatbar', role: 'toolbar', 'aria-label': t('ui.formatbar.format'), 'aria-orientation': 'horizontal' },
      ...inline,
      this.divider,
      ...block,
      this.more,
    );
    el.addEventListener('keydown', (e) => {
      const buttons = this.buttons();
      const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const go = (n: number) => {
        e.preventDefault();
        const next = buttons[(n + buttons.length) % buttons.length];
        buttons.forEach((b) => (b.tabIndex = b === next ? 0 : -1));
        next?.focus();
      };
      if (e.key === 'ArrowRight') go(i + 1);
      else if (e.key === 'ArrowLeft') go(i - 1);
      else if (e.key === 'Home') go(0);
      else if (e.key === 'End') go(buttons.length - 1);
      else if (e.key === 'ArrowDown' && (document.activeElement as HTMLElement)?.getAttribute('aria-haspopup')) {
        e.preventDefault();
        (document.activeElement as HTMLElement).click();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        const view = this.view;
        this.hide();
        view?.focus();
      }
    });
    el.addEventListener('focusout', (e) => {
      const next = e.relatedTarget as Node | null;
      if (this.view && !this.el?.contains(next) && !this.view.dom.contains(next) && !menuOpen()) this.hide();
    });
    return el;
  }
}

export const formatBar = new FormatBar();

/** The key of the measure request: one placement for each frame. */
const PLACE = {};

/** The editor side: follow the selection, the focus, scrolling, and the mouse button. */
export const formatBarPlugin = ViewPlugin.fromClass(
  class {
    constructor(readonly view: EditorView) {}
    update(u: ViewUpdate) {
      // CodeMirror does not allow layout reads during an update, so the placement waits for the measure phase.
      if (u.selectionSet || u.focusChanged || u.docChanged || u.geometryChanged || u.viewportChanged) {
        u.view.requestMeasure({ key: PLACE, read: (view) => formatBar.measure(view), write: (box, view) => formatBar.apply(view, box) });
      }
    }
    destroy() {
      if (formatBar.view === this.view) formatBar.hide();
    }
  },
  {
    eventHandlers: {
      pointerdown(e) {
        formatBar.hide();
        // Only the left button selects text. A right-click opens the editor menu instead (19.6).
        if (e.button === 0) formatBar.pointerDown = true;
      },
      pointerup(e, view) {
        if (e.button !== 0) return;
        formatBar.pointerDown = false;
        setTimeout(() => formatBar.sync(view), 0);
      },
      scroll(_e, view) {
        if (formatBar.view === view) formatBar.sync(view);
      },
      keydown(e, view) {
        if (e.altKey && e.key === 'F10' && formatBar.view === view && formatBar.focus()) {
          e.preventDefault();
          return true;
        }
        return false;
      },
    },
  },
);
