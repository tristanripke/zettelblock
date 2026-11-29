// The parts that the Settings sections share (ARCHITECTURE.md 19.5): a row with its label, help and error, a group,
// a segmented control, a switch, a link that opens in the browser, a read-only markdown view, and two icons.
import type { ShellError } from '../../shell';
import { h } from '../../widgets/dom';
import { renderMarkdown } from '../md';
import type { SettingsCtx } from './context';

/** One setting: label and help on the left, the control on the right. An error shows under it. */
export function row(ctx: SettingsCtx, key: string, label: string, help: string | null, control: Node | (Node | null | false)[], extraClass = '') {
  const error = ctx.local.errors.get(key);
  return h(
    'div',
    { class: `zb-settings-row ${extraClass}`.trim(), 'data-row': key },
    h('div', { class: 'zb-settings-row-text' }, h('div', { class: 'zb-settings-label', id: `zb-settings-l-${key}` }, label), help ? h('div', { class: 'zb-settings-help' }, help) : null),
    h('div', { class: 'zb-settings-row-control' }, control),
    error ? h('div', { class: 'zb-settings-error', role: 'alert' }, error) : null,
  );
}

/** A group of rows. Its title is also its accessible name. */
export function group(title: string, ...rows: (Node | null | false)[]) {
  return h('div', { class: 'zb-settings-group', role: 'group', 'aria-label': title }, h('h4', { class: 'zb-settings-group-title' }, title), ...rows);
}

/** A group with an id for the Settings search (`group:<id>` keywords), the same in every UI language. */
export function groupWithId(id: string, title: string, ...rows: (Node | null | false)[]) {
  const g = group(title, ...rows);
  g.dataset.group = id;
  return g;
}

/**
 * A group title shows only when its section has more than one
 * group. A single group keeps its title for screen readers (the class hides it only on screen).
 */
export function applyGroupTitleRule(body: readonly Node[]): void {
  const groups = body.filter((n): n is HTMLElement => n instanceof HTMLElement && n.classList.contains('zb-settings-group'));
  for (const g of groups) g.classList.toggle('is-only', groups.length === 1);
}

/** A segmented control: one button for each option, the current one pressed. */
export function segmented<T extends string>(key: string, options: readonly { value: T; label: string }[], current: T | null, pick: (v: T) => void) {
  return h(
    'div',
    { class: 'zb-settings-seg', role: 'radiogroup', 'aria-labelledby': `zb-settings-l-${key}` },
    options.map((o) =>
      h(
        'button',
        { type: 'button', role: 'radio', 'aria-checked': String(o.value === current), 'data-fk': `${key}:${o.value}`, on: { click: () => pick(o.value) } },
        o.label,
      ),
    ),
  );
}

/** An on/off switch. */
export function toggle(key: string, on: boolean, flip: (next: boolean) => void, disabled = false) {
  return h(
    'button',
    {
      type: 'button',
      role: 'switch',
      class: 'zb-settings-switch',
      'aria-checked': String(on),
      'aria-labelledby': `zb-settings-l-${key}`,
      'data-fk': key,
      disabled,
      on: { click: () => flip(!on) },
    },
    h('span', { class: 'zb-settings-switch-knob' }),
  );
}

/** Open a link in the browser through the Shell. An error shows under the row `key`. */
export function openLink(ctx: SettingsCtx, target: string, key: string) {
  void ctx.call('openExternal', { target }).then(
    () => ctx.setError(key, null),
    (e: ShellError) => ctx.setError(key, e.message),
  );
}

export function linkButton(ctx: SettingsCtx, label: string, target: string, key: string) {
  return h('button', { type: 'button', class: 'zb-settings-link', 'data-fk': `link:${label}`, on: { click: () => openLink(ctx, target, key) } }, label);
}

/**
 * Markdown from the Shell (release notes, licenses), read-only. The view is
 * kept in `local.markdown` by `cacheKey`, so a redraw does not parse the text again.
 */
export function markdownView(ctx: SettingsCtx, text: string, cacheKey: string, errorKey: string, topLevel: number): HTMLElement {
  const cached = ctx.local.markdown.get(cacheKey);
  if (cached?.text === text) return cached.view;
  const view = renderMarkdown(text, { topLevel, openLink: (url) => openLink(ctx, url, errorKey) });
  if (text.length > LONG_TEXT) skipOffscreenLayout(view);
  ctx.local.markdown.set(cacheKey, { text, view });
  return view;
}

/** A text this long (THIRD_PARTY_NOTICES.md is about 400 KB) lays out only the blocks on screen. */
const LONG_TEXT = 50_000;

/**
 * Let the browser skip the layout of the blocks that are off screen (`content-visibility: auto`). Laying out all
 * of the 400 KB notices took about 220 ms on open and 150 ms again on each redraw of Settings. Each block gets an
 * estimate of its height, so the scrollbar is about right before a block was on screen.
 */
function skipOffscreenLayout(view: HTMLElement) {
  for (const block of view.children) {
    const el = block as HTMLElement;
    const lines = el.tagName === 'PRE' ? (el.textContent ?? '').split('\n').length : Math.max(1, Math.ceil((el.textContent ?? '').length / 90));
    el.classList.add('zb-settings-lazy-block');
    el.style.containIntrinsicSize = `auto ${(lines * 1.45 + 1).toFixed(1)}em`;
  }
}

/**
 * The magnifier at the start of a search field. Lucide "search" (ISC license), the set of the format toolbar. It is decoration only:
 * the placeholder and the name of the field stay plain text.
 */
export function searchIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'zb-settings-search-icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>';
  return svg;
}

export function closeIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M4 4l8 8M12 4l-8 8');
  svg.appendChild(path);
  return svg;
}
