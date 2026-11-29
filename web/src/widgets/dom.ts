// A small helper to build DOM nodes for the window UI (ARCHITECTURE.md 19.1:
// plain TypeScript, no framework).

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown> & { class?: string; on?: Record<string, (e: Event) => void> };

/**
 * Make an element. Props set attributes, `class` sets the class, `on` adds
 * listeners, and a boolean prop sets or drops an attribute (`disabled: true`).
 */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props | null = null, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (key === 'on') {
      for (const [type, fn] of Object.entries(value as Record<string, (e: Event) => void>)) el.addEventListener(type, fn);
    } else if (key === 'class') {
      if (value) el.className = String(value);
    } else if (key === 'value' && 'value' in el) {
      (el as HTMLInputElement).value = String(value);
    } else if (key === 'checked' && 'checked' in el) {
      (el as HTMLInputElement).checked = Boolean(value);
    } else if (value === true) {
      el.setAttribute(key, '');
    } else if (value !== false && value !== null && value !== undefined) {
      el.setAttribute(key, String(value));
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child);
  }
  return el;
}

/** The elements inside `root` that take the keyboard focus with Tab, in DOM order. */
export function focusables(root: HTMLElement): HTMLElement[] {
  const sel = 'button, summary, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';
  return [...root.querySelectorAll<HTMLElement>(sel)].filter(
    (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true' && el.offsetParent !== null && !inClosedDetails(el),
  );
}

/**
 * True inside a closed details element, except for its own summary. A browser can keep such
 * content laid out (content-visibility: hidden), so offsetParent alone does not tell.
 */
function inClosedDetails(el: HTMLElement): boolean {
  const closed = el.closest('details:not([open])');
  return !!closed && !(el.tagName === 'SUMMARY' && el.parentElement === closed);
}
