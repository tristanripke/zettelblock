// The tabHoverCheck group of the test page: npm run harness -- --only tabHoverCheck.
import { t } from '../../src/i18n';
import { EMBED, PRESET } from '../env';
import { $ } from '../kit';
import { settle, showDoc } from '../shell/tabs';

/**
 * Hover over a tab changes no layout, and the close button may cover the name, as in active tabs. JavaScript cannot
 * set :hover, so the check reads the layout without hover and every CSS rule that applies on hover: the
 * slot of the dot and the close button lies over the end of the title and takes no layout space on any
 * tab, and no hover rule of the strip changes a size, a space, or the display of an element in the flow.
 */
export async function tabHoverCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const done = () => {
    if (!EMBED) $('shell-test').textContent = out.join('\n');
    return out;
  };
  const tabs = [...document.querySelectorAll<HTMLElement>('.zb-tab')];
  if (tabs.length < 2) {
    check(true, `no web tab strip with two tabs here (${PRESET.label})`);
    return done();
  }
  const slots = tabs.map((t) => t.querySelector<HTMLElement>(':scope > .zb-slot'));
  check(
    slots.every((s, i) => {
      if (!s || getComputedStyle(s).position !== 'absolute') return false;
      const r = s.getBoundingClientRect();
      const t = tabs[i].getBoundingClientRect();
      return Math.round(r.width) === 22 && r.right <= t.right && r.right >= t.right - 8;
    }),
    `on every tab the 22 px slot lies over the end of the title and takes no layout space (${tabs.length} tabs)`,
  );
  const close = (t: HTMLElement) => getComputedStyle(t.querySelector('.zb-close')!).visibility;
  check(
    tabs.every((t) => (t.classList.contains('is-active') ? close(t) === 'visible' || t.classList.contains('is-dirty') : close(t) === 'hidden')),
    'without hover, only the active tab shows its close button',
  );
  const layout = ['display', 'width', 'min-width', 'max-width', 'flex', 'flex-basis', 'flex-grow', 'flex-shrink', 'margin', 'margin-left', 'margin-right', 'padding', 'padding-left', 'padding-right', 'font-size', 'font-weight', 'letter-spacing'];
  const bad: string[] = [];
  for (const sheet of [...document.styleSheets]) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of [...rules]) {
      if (!(rule instanceof CSSStyleRule) || !/\.zb-tab[^,]*:hover/.test(rule.selectorText)) continue;
      // Pseudo-elements and the absolute children of the slot do not move the title.
      for (const sel of rule.selectorText.split(',').map((s) => s.trim())) {
        if (!sel.includes(':hover') || /::?(before|after)$/.test(sel) || /\.zb-(dirty|close)$/.test(sel)) continue;
        for (const prop of layout) if (rule.style.getPropertyValue(prop)) bad.push(`${sel} { ${prop} }`);
      }
    }
  }
  check(bad.length === 0, `no hover rule of a tab changes the layout${bad.length ? ': ' + bad.join('; ') : ''}`);
  const titles = tabs.map((t) => t.querySelector<HTMLElement>('.zb-tab-title')!.clientWidth);
  const widths = tabs.map((t) => Math.round(t.getBoundingClientRect().width));
  const sameRoom = tabs.every((_, i) => widths[i] !== widths[0] || Math.abs(titles[i] - titles[0]) <= 1);
  check(sameRoom, `tabs of the same width give their titles the same room, active or not: ${titles.join(', ')} px`);
  // A switch of the active tab changes no width and no room of a title.
  const shape = () => [...document.querySelectorAll<HTMLElement>('.zb-tab')].map((t) => `${Math.round(t.getBoundingClientRect().width)}/${t.querySelector<HTMLElement>('.zb-tab-title')!.clientWidth}`).join(' ');
  const active = document.querySelector<HTMLElement>('.zb-tab.is-active')?.dataset.tab;
  const other = tabs.map((t) => t.dataset.tab).find((id) => id && id !== active);
  const before = shape();
  if (other) {
    showDoc(other);
    await settle();
  }
  const after = shape();
  if (active) showDoc(active);
  await settle();
  check(!!other && before === after, `a tab switch changes no width and no title room: ${before} to ${after}`);
  // With room in the strip, a tab takes 275 px.
  // The tab switch above drew the strip again, so read a tab of the new strip.
  const cs = getComputedStyle(document.querySelector('.zb-tab')!);
  const stripRoom = (document.querySelector('.zb-strip')?.parentElement?.getBoundingClientRect().width ?? 0) > tabs.length * 275 + 400;
  const widest = Math.max(...[...document.querySelectorAll<HTMLElement>('.zb-tab')].map((t) => Math.round(t.getBoundingClientRect().width)));
  check(cs.maxWidth === '275px' && cs.minWidth === '96px' && (!stripRoom || widest === 275), `tabs are 96 px to 275 px wide (widest now ${widest} px${stripRoom ? ', with room' : ''})`);
  return done();
}
