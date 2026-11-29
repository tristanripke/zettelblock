// Keyboard navigation mode (ARCHITECTURE.md 19.11). Keyboard users see a focus outline in the highlight colour.
//
// The mode starts when the user moves the focus with the keyboard: Tab or Shift+Tab, or an arrow key, Home or End
// on a control (a menu item, a tab, a radio button). It ends at a pointer press. Only in this mode do focus rings
// show: every :focus-visible rule of the app starts with `.zb-keynav`. A focus that the app sets itself (a dialog
// opens with Save focused, a menu opens, Settings opens) keeps the focus where it is, with no ring.
//
// Tab in an editor text box indents, and in a table cell it goes to the next cell: that is typing, not navigation.

export const KEYNAV_CLASS = 'zb-keynav';

const NAV_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

/** A place where keys type text: Tab and the arrows belong to the text there. */
function inText(el: Element | null): boolean {
  if (!el) return false;
  if (el.closest('.cm-editor')) return true;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return !['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'color', 'file'].includes(el.type);
  return el instanceof HTMLElement && el.isContentEditable;
}

export function setKeyboardNavigation(on: boolean) {
  document.documentElement.classList.toggle(KEYNAV_CLASS, on);
}

export function keyboardNavigation(): boolean {
  return document.documentElement.classList.contains(KEYNAV_CLASS);
}

let installed = false;

/** Start watching the keyboard and the pointer. Once per page. */
export function installKeyboardNavigation() {
  if (installed) return;
  installed = true;
  // Capture on the window: before any handler of the page can stop the key.
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = document.activeElement;
      // The menu key opens a menu from the keyboard.
      if (e.key === 'ContextMenu') setKeyboardNavigation(true);
      else if (e.key === 'Tab') {
        if (!target?.closest('.cm-editor')) setKeyboardNavigation(true);
      } else if (NAV_KEYS.has(e.key) && !inText(target)) setKeyboardNavigation(true);
    },
    true,
  );
  window.addEventListener('pointerdown', () => setKeyboardNavigation(false), true);
}
