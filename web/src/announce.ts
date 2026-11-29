// What a screen reader reads out by itself. One polite live region for the whole page. It does
// not take the focus and does not show.

let region: HTMLElement | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

function live(): HTMLElement {
  if (region?.isConnected) return region;
  region = document.createElement('div');
  region.className = 'zb-announce';
  region.setAttribute('role', 'status');
  region.setAttribute('aria-live', 'polite');
  region.setAttribute('aria-atomic', 'true');
  // Visually hidden, still in the accessibility tree.
  Object.assign(region.style, { position: 'fixed', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap', left: '0', top: '0' });
  document.body.appendChild(region);
  return region;
}

/** Read `text` out once, politely (after what the screen reader says now). */
export function announce(text: string) {
  const el = live();
  // Empty first, so the same text twice is still a change.
  el.textContent = '';
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    el.textContent = text;
  }, 50);
}

/** The text in the live region now (for the test page). */
export function announced(): string {
  return region?.textContent ?? '';
}
