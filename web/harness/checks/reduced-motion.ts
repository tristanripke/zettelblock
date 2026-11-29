// The reducedMotionCheck group of the test page: npm run harness -- --only reducedMotionCheck.
import { EditorView } from '@codemirror/view';
import { frames, setMotion } from '../kit';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';

/** A part of the page that moves: its class, the pseudo-element that carries the motion, and the kind of motion. */
interface Moving {
  cls: string;
  pseudo?: '::before' | '::after';
  kind: 'animation' | 'transition';
}

/** Every part with a rule for reduced motion in the style sheets of the page. */
const MOVING: Moving[] = [
  { cls: 'zb-width-handle', pseudo: '::after', kind: 'transition' },
  { cls: 'zb-drop-zone', kind: 'transition' },
  { cls: 'zb-drop-mark', kind: 'transition' },
  { cls: 'zb-dialog-backdrop', kind: 'animation' },
  { cls: 'zb-dialog', kind: 'animation' },
  { cls: 'zb-firststart', kind: 'animation' },
  { cls: 'zb-wn-backdrop', kind: 'animation' },
  { cls: 'zb-whatsnew', kind: 'animation' },
  { cls: 'zb-settings-backdrop', kind: 'animation' },
  { cls: 'zb-settings-dialog', kind: 'animation' },
  { cls: 'zb-settings-flash-row', kind: 'transition' },
  { cls: 'zb-settings-advanced-summary', pseudo: '::before', kind: 'transition' },
];

/**
 * Reduced motion, set as the browser's media feature through the runner, as a person's system setting sets it. With
 * motion allowed, each part of the page that has a rule for reduced motion moves: a fade, a slide or a transition.
 * With reduced motion, none of them moves. Each part is read from its computed style, on an element with its class
 * that does not show. The parts checked are exactly the selectors of the reduced-motion rules in the style sheets. The edit bar shows at once at its full height, and the text moves by that height in one step.
 * The group needs the runner's motion switch, and it fails on a page opened by hand.
 */
export async function reducedMotionCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView; text: string; applyText(t: string, by: string): void } | undefined } }).zettelblock;
  const allowed = await setMotion('no-preference');
  check(allowed, 'the runner switches the media feature prefers-reduced-motion (motion allowed)');
  if (!allowed) return out;

  // The list above names every selector of the reduced-motion rules in the page's style sheets, and nothing else.
  const inSheets = new Set<string>();
  const walk = (rules: CSSRuleList, reduced: boolean) => {
    for (const r of rules) {
      if (r instanceof CSSMediaRule) walk(r.cssRules, reduced || /prefers-reduced-motion:\s*reduce/.test(r.conditionText));
      else if (reduced && r instanceof CSSStyleRule) for (const s of r.selectorText.split(',')) inSheets.add(s.trim());
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      walk(sheet.cssRules, false);
    } catch {
      // A sheet of another origin cannot be read. The page has none of its own.
    }
  }
  const listed = new Set(MOVING.map((m) => `.${m.cls}${m.pseudo ?? ''}`));
  const unlisted = [...inSheets].filter((s) => !listed.has(s));
  const gone = [...listed].filter((s) => !inSheets.has(s));
  check(unlisted.length === 0 && gone.length === 0, `the parts checked are the selectors of the reduced-motion rules in the style sheets (${inSheets.size} selectors${unlisted.length ? `, not checked: ${unlisted.join(', ')}` : ''}${gone.length ? `, without a rule: ${gone.join(', ')}` : ''})`);

  // One element for each part, in a box that does not show, so that no animation plays on the screen.
  const box = document.createElement('div');
  box.hidden = true;
  document.body.appendChild(box);
  const probes = MOVING.map((m) => {
    const el = document.createElement('div');
    el.className = m.cls;
    box.appendChild(el);
    return { ...m, el };
  });
  const seconds = (list: string) => Math.max(...list.split(',').map((s) => parseFloat(s) || 0));
  /** How the part moves now, or '' when it does not move. */
  const motion = (p: (typeof probes)[number]) => {
    const s = getComputedStyle(p.el, p.pseudo ?? null);
    if (p.kind === 'animation') return s.animationName !== 'none' && seconds(s.animationDuration) > 0 ? `${s.animationName} ${s.animationDuration}` : '';
    return seconds(s.transitionDuration) > 0 ? `${s.transitionProperty} ${s.transitionDuration}` : '';
  };
  const name = (p: Moving) => `.${p.cls}${p.pseudo ?? ''}`;
  try {
    const still = probes.filter((p) => !motion(p));
    check(still.length === 0, `with motion allowed, each part with a rule for reduced motion moves (${probes.length} parts${still.length ? `, these do not: ${still.map(name).join(', ')}` : ''})`);
    const reduced = await setMotion('reduce');
    check(reduced, 'the runner switches the media feature prefers-reduced-motion (reduced motion)');
    const moving = probes.filter((p) => !!motion(p));
    check(reduced && moving.length === 0, `with reduced motion, none of them moves${moving.length ? ` (these do: ${moving.map((p) => `${name(p)} ${motion(p)}`).join(', ')})` : ''}`);

    // The edit bar: at once at its full height, and the text one bar height lower in one step.
    openDoc('motion-reduced', `${Array.from({ length: 200 }, (_, i) => `Line ${i} with some words.`).join('\n\n')}\n`, 'C:\\Motion\\reduced.md');
    showDoc('motion-reduced');
    await settle(() => !!zb.active()?.view.dom.closest('.zb-view[data-doc-id="motion-reduced"]'));
    const d = zb.active()!;
    const v = d.view;
    v.scrollDOM.scrollTop = 1500;
    await settle();
    await frames(3);
    const y0 = v.scrollDOM.getBoundingClientRect().top - v.scrollDOM.scrollTop;
    d.applyText(d.text.replace('Line 3 ', 'Line 3X'), 'agent');
    const bar = v.dom.querySelector<HTMLElement>('.zb-agentbar');
    const y1 = v.scrollDOM.getBoundingClientRect().top - v.scrollDOM.scrollTop;
    const height = bar?.getBoundingClientRect().height ?? 0;
    const animations = bar?.getAnimations().length ?? -1;
    await frames(2);
    const later = bar?.getBoundingClientRect().height ?? 0;
    check(
      !!bar && !bar.hidden && animations === 0 && height > 10 && Math.abs(later - height) < 0.5 && Math.abs(y1 - y0 - height) < 0.5,
      `with reduced motion, the edit bar shows at once at its full height and the text moves by that height in one step (${animations} animations, ${height.toFixed(1)} px then ${later.toFixed(1)} px, the text ${(y1 - y0).toFixed(1)} px)`,
    );
    closeDoc('motion-reduced');
    await settle(() => !document.querySelector('.zb-view[data-doc-id="motion-reduced"]'));
  } finally {
    box.remove();
    await setMotion('no-preference');
  }
  return out;
}
