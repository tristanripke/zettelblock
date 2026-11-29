// The one context menu of the page (ARCHITECTURE.md 19.6): the tab menu, the
// table menu (12.1), the spelling menu (16.4), and the editor menu. Items,
// separators, group headers, check marks, bold items, shortcut hints, and
// disabled items. Arrow keys, Home, End, Enter, Esc, and Tab work. A click
// outside, a real scroll of `scroller`, or a window blur closes it. One menu
// at a time is open.
import { t } from '../i18n';
import { h } from './dom';
import './menu.css';

export type MenuItem =
  | {
      label: string;
      action: () => void;
      disabled?: boolean;
      /** A check mark. With `radio`, the item is one of a group (View as, Align). */
      checked?: boolean;
      radio?: boolean;
      /** Bold label: a spelling suggestion. */
      strong?: boolean;
      /** The shortcut, shown muted on the right. */
      hint?: string;
    }
  | { header: string }
  /** A submenu (one level): Right arrow, Enter, a click or the pointer opens it, and Left arrow or Esc closes it. */
  | { label: string; submenu: MenuItem[]; disabled?: boolean }
  | 'separator';

export interface MenuOptions {
  /** The element that gets the focus back when the menu closes by key or by a choice. */
  returnFocus?: HTMLElement | null;
  /** A scroll of this element by 40 px or more closes the menu. */
  scroller?: HTMLElement;
  /** Called after the menu closed. `refocus` is true when the focus must go back to the opener. */
  onClose?: (refocus: boolean) => void;
  /** The name of the menu for a screen reader. Default: "Menu". */
  label?: string;
}

interface Open {
  root: HTMLElement;
  close: (refocus: boolean) => void;
}

let open: Open | null = null;

/**
 * The right-clicks for which a handler opened its own menu (the spelling menu, the table menu). The
 * editor menu skips them. `defaultPrevented` is no signal for this: in a release build the Tauri shell
 * calls preventDefault on every contextmenu event in the capture phase, before any handler of the page
 * (shell-tauri/app/src/lib.rs), so the native menu never shows.
 */
const claimed = new WeakSet<Event>();

/** Mark a right-click as handled by this menu, and keep the native menu away. */
export function claimContextMenu(e: Event) {
  claimed.add(e);
  e.preventDefault();
}

/** True when a handler already opened its menu for this right-click. */
export function contextMenuClaimed(e: Event): boolean {
  return claimed.has(e);
}

/** Close the open menu. */
export function closeMenu(refocus = false) {
  open?.close(refocus);
}

/** True when the node is in the open menu. */
export function inMenu(node: Node | null | undefined): boolean {
  return !!open && !!node && open.root.contains(node);
}

/** True while a menu is open. */
export function menuOpen(): boolean {
  return open !== null;
}

function checkIcon(): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'm3 8.5 3 3 7-7');
  svg.appendChild(path);
  return svg;
}

/**
 * Show a menu at the page point (x, y). Near the bottom edge it opens upward.
 * The third argument is the options, or only the element that gets the focus back.
 */
export function showMenu(items: MenuItem[], x: number, y: number, options: MenuOptions | HTMLElement | null = {}): HTMLElement {
  const opts: MenuOptions = options instanceof HTMLElement || options === null ? { returnFocus: options } : options;
  closeMenu();
  const buttons: HTMLButtonElement[] = [];
  /** The open submenu (one level): its menu, its buttons, and the item that opened it. */
  let sub: { root: HTMLElement; buttons: HTMLButtonElement[]; opener: HTMLButtonElement } | null = null;
  const closeSub = (focusOpener: boolean) => {
    if (!sub) return;
    sub.root.remove();
    sub.opener.setAttribute('aria-expanded', 'false');
    if (focusOpener) sub.opener.focus({ preventScroll: true });
    sub = null;
  };
  const openSub = (item: Extract<MenuItem, { submenu: MenuItem[] }>, opener: HTMLButtonElement, focusFirst: boolean) => {
    if (sub?.opener !== opener) {
      closeSub(false);
      const subButtons: HTMLButtonElement[] = [];
      const subRoot = h('div', { class: 'zb-menu zb-submenu', role: 'menu', 'aria-label': item.label }, render(item.submenu, subButtons, true));
      document.body.appendChild(subRoot);
      // Right of the item, or left of the menu when there is no room on the right.
      const o = opener.getBoundingClientRect();
      const s = subRoot.getBoundingClientRect();
      const left = o.right + 2 + s.width <= window.innerWidth - 4 ? o.right + 2 : root.getBoundingClientRect().left - s.width - 2;
      subRoot.style.left = `${Math.max(4, left)}px`;
      subRoot.style.top = `${Math.max(4, Math.min(o.top - 4, window.innerHeight - s.height - 4))}px`;
      opener.setAttribute('aria-expanded', 'true');
      sub = { root: subRoot, buttons: subButtons, opener };
    }
    if (focusFirst) sub?.buttons[0]?.focus({ preventScroll: true });
  };
  function render(list: MenuItem[], into: HTMLButtonElement[], inSub: boolean): HTMLElement[] {
    return list.map((item) => {
      if (item === 'separator') return h('div', { class: 'zb-menu-sep', role: 'separator' });
      if ('header' in item) return h('div', { class: 'zb-menu-header', role: 'presentation' }, item.header);
      if ('submenu' in item) {
        const b: HTMLButtonElement = h(
          'button',
          {
            type: 'button',
            class: 'zb-menu-item has-submenu',
            role: 'menuitem',
            'aria-haspopup': 'menu',
            'aria-expanded': 'false',
            'data-submenu': item.label,
            disabled: item.disabled === true,
            on: {
              mousedown: (e) => e.preventDefault(),
              click: () => openSub(item, b, true),
              mouseenter: () => openSub(item, b, false),
            },
          },
          h('span', { class: 'zb-menu-check', 'aria-hidden': 'true' }),
          h('span', { class: 'zb-menu-label' }, item.label),
          h('span', { class: 'zb-menu-hint zb-menu-arrow', 'aria-hidden': 'true' }, '›'),
        );
        if (!item.disabled) into.push(b);
        return b;
      }
      const role = item.checked === undefined ? 'menuitem' : item.radio ? 'menuitemradio' : 'menuitemcheckbox';
      const b = h(
        'button',
        {
          type: 'button',
          class: `zb-menu-item${item.strong ? ' is-strong' : ''}`,
          role,
          'aria-checked': item.checked === undefined ? false : String(item.checked),
          disabled: item.disabled === true,
          on: {
            // Keep the focus and the selection of the editor until the choice runs.
            mousedown: (e) => e.preventDefault(),
            // An item of the main menu closes an open submenu when the pointer reaches it.
            mouseenter: () => {
              if (!inSub) closeSub(false);
            },
            click: () => {
              close(true);
              item.action();
            },
          },
        },
        h('span', { class: 'zb-menu-check', 'aria-hidden': 'true' }, item.checked ? checkIcon() : null),
        h('span', { class: 'zb-menu-label' }, item.label),
        item.hint ? h('span', { class: 'zb-menu-hint', 'aria-hidden': 'true' }, item.hint) : null,
      );
      if (!item.disabled) into.push(b);
      return b;
    });
  }
  const root = h('div', { class: 'zb-menu', role: 'menu', 'aria-label': opts.label ?? t('ui.menu.label') }, render(items, buttons, false));
  document.body.appendChild(root);
  // Keep the menu inside the window. Near the bottom it opens above the point.
  const r = root.getBoundingClientRect();
  root.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 4))}px`;
  const top = y + r.height > window.innerHeight - 4 ? y - r.height : y;
  root.style.top = `${Math.max(4, Math.min(top, window.innerHeight - r.height - 4))}px`;

  const onKey = (e: KeyboardEvent) => {
    const inSub = !!sub && sub.root.contains(document.activeElement);
    const list = inSub ? sub!.buttons : buttons;
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    const n = list.length;
    const go = (next: number) => {
      e.preventDefault();
      e.stopPropagation();
      list[next]?.focus();
    };
    const active = document.activeElement as HTMLElement | null;
    if (e.key === 'Escape' || (e.key === 'ArrowLeft' && inSub)) {
      e.preventDefault();
      e.stopPropagation();
      if (inSub) closeSub(true);
      else close(true);
    } else if (e.key === 'ArrowRight' && !inSub && active?.classList.contains('has-submenu')) {
      e.preventDefault();
      e.stopPropagation();
      active.click();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const down = e.key === 'ArrowDown';
      if (!inSub) closeSub(false);
      go(i < 0 ? (down ? 0 : n - 1) : (i + (down ? 1 : n - 1)) % n);
    } else if (e.key === 'Home') {
      go(0);
    } else if (e.key === 'End') {
      go(n - 1);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      close(true);
    }
  };
  const onDown = (e: Event) => {
    if (!root.contains(e.target as Node) && !sub?.root.contains(e.target as Node)) close(false);
  };
  // A right-click can move the caret, and the editor can then scroll a few pixels. Only a real scroll closes the menu.
  const startTop = opts.scroller?.scrollTop ?? 0;
  const onScroll = () => {
    if (Math.abs((opts.scroller?.scrollTop ?? 0) - startTop) >= 40) close(false);
  };
  const onBlur = () => close(false);
  function close(refocus: boolean) {
    if (!open || open.root !== root) return;
    open = null;
    const hadFocus = root.contains(document.activeElement) || !!sub?.root.contains(document.activeElement);
    closeSub(false);
    root.remove();
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('pointerdown', onDown, true);
    opts.scroller?.removeEventListener('scroll', onScroll);
    window.removeEventListener('blur', onBlur);
    const back = refocus || hadFocus;
    if (back) opts.returnFocus?.focus({ preventScroll: true });
    opts.onClose?.(back);
  }
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('pointerdown', onDown, true);
  opts.scroller?.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('blur', onBlur);
  open = { root, close };
  buttons[0]?.focus({ preventScroll: true });
  return root;
}
