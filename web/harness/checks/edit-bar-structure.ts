// The editBarStructureCheck group of the test page: npm run harness -- --only editBarStructureCheck.
import { EditorView } from '@codemirror/view';
import { SAMPLE_DIR, samplePath } from '../env';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';
import { send } from '../shell/transport';
import { barShown, seekSlide, slideAnimations, textTop } from './slide-helpers';

type DocLike = { view: EditorView; host: HTMLElement; text: string; applyText(text: string, kind: 'agent'): void };

/**
 * The slide of the edit bar (3.5), read from its animations and not from frame times, so that the result does not
 * depend on the load of the machine. The part of the bar that shows goes from 0 to its full height in 180 ms. At each
 * point of the slide, the text sits exactly that much lower, and the scroll position stays. A new change during the
 * slide keeps the running slide. A close during the slide starts from the part that shows then, and at its end the
 * text is back where it was and the caret is on its text. Also the order of all top panels at once: the notice of a
 * large file, the recovery bar, the edit bar and Find, right above the text, and while the edit bar slides in among
 * them, the others stay in sight.
 */
export async function editBarStructureCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { docs: Map<string, DocLike> } }).zettelblock;
  const stamp = Date.now() % 100000;

  const id = `bar-structure-${stamp}`;
  const text = `${Array.from({ length: 300 }, (_, i) => `Line ${i} with some words of text in it.`).join('\n\n')}\n`;
  openDoc(id, text, `C:\\Slide\\${id}.md`);
  showDoc(id);
  await settle(() => zb.docs.get(id)?.text === text);
  const d = zb.docs.get(id)!;
  const v = d.view;
  const y = () => textTop(v);
  // Scroll into the text and put the caret on a line in view. Then wait until the text stands still.
  v.scrollDOM.scrollTop = 3000;
  await settle();
  const box = v.scrollDOM.getBoundingClientRect();
  const line = [...v.contentDOM.querySelectorAll<HTMLElement>('.cm-line')].find((l) => l.textContent && l.getBoundingClientRect().top > box.top + 80);
  v.focus();
  if (line) v.dispatch({ selection: { anchor: v.posAtDOM(line) + 3 } });
  let lastY = Number.NaN;
  await settle(() => {
    const now = y();
    const still = Math.abs(now - lastY) < 0.5;
    lastY = now;
    return still;
  });
  const y0 = y();
  const top0 = v.scrollDOM.scrollTop;

  // The slide in.
  d.applyText(d.text.replace('Line 80 ', 'Line 80X'), 'agent');
  const bar = v.dom.querySelector<HTMLElement>('.zb-agentbar');
  const slideIn = slideAnimations(v);
  const a = slideIn[0];
  const timings = slideIn.map((x) => (x.effect as KeyframeEffect | null)?.getTiming());
  // Where the slide starts and ends: its first point, and a moment before its end, since a finished animation shows
  // the element without it, not its last frame.
  slideIn.forEach((x) => x.pause());
  const full = bar ? seekSlide(v, bar, slideIn, 179.99) : 0;
  const start = bar ? seekSlide(v, bar, slideIn, 0) : -1;
  check(
    slideIn.length > 0 && !!bar && start === 0 && full > 10 && timings.every((t) => t?.duration === 180 && t?.easing === 'cubic-bezier(0.4, 0, 0.2, 1)'),
    `an outside change starts one slide of the bar from 0 to its full height (${start.toFixed(1)} to ${full.toFixed(1)} px of bar shown, ${slideIn.length} animation(s), ${timings.map((t) => `${t?.duration} ms, ${t?.easing}`).join('; ')})`,
  );
  if (!a || !bar) {
    closeDoc(id);
    return out;
  }
  // Hold the slide and step through it: at each point the text sits one bar height lower.
  const steps: string[] = [];
  let rising = true;
  let follows = true;
  let last = -1;
  for (const t of [0, 45, 90, 135]) {
    const h = seekSlide(v, bar, slideIn, t);
    const dy = y() - y0;
    steps.push(`${t} ms: bar ${h.toFixed(1)}, text +${dy.toFixed(1)}`);
    if (!(h > last && h < full)) rising = false;
    if (Math.abs(dy - h) > 0.5) follows = false;
    last = h;
  }
  check(rising && follows && v.scrollDOM.scrollTop === top0, `during the slide the bar grows, the text moves down by its height, and the scroll position stays (${steps.join(', ')})`);

  // A second change during the slide keeps the running slide.
  const mid = seekSlide(v, bar, slideIn, 90);
  d.applyText(d.text.replace('Line 81 ', 'Line 81X'), 'agent');
  const during = slideAnimations(v);
  check(
    during.length === slideIn.length && during.every((x, i) => x === slideIn[i]) && Math.abs(barShown(v, bar) - mid) < 0.5,
    'a second change during the slide keeps the running slide and the part of the bar that shows',
  );

  // A close during the slide: the slide out starts at the part of the bar that shows then, and ends at none.
  bar.querySelector<HTMLElement>('.zb-agentbar-close')?.click();
  const slideOut = slideAnimations(v);
  slideOut.forEach((x) => x.pause());
  const outEnd = seekSlide(v, bar, slideOut, 179.99);
  const from = seekSlide(v, bar, slideOut, 0);
  // Just before the end a border that is still a little wide draws as a whole pixel, so the end may be 1 px off.
  check(
    slideOut.length > 0 && slideOut.every((x) => !slideIn.includes(x)) && slideIn.every((x) => x.playState === 'idle') && Math.abs(from - mid) < 0.5 && outEnd <= 1.5,
    `a close during the slide starts the slide out at the part of the bar that shows then (${mid.toFixed(1)} px, out from ${from.toFixed(1)} to ${outEnd.toFixed(1)} px)`,
  );
  slideOut.forEach((x) => x.finish());
  await settle(() => bar.hidden && slideAnimations(v).length === 0);
  await settle(() => {
    const caret = v.dom.querySelector('.cm-cursor-primary')?.getBoundingClientRect();
    const want = v.coordsAtPos(v.state.selection.main.head);
    return !!caret && !!want && Math.abs(caret.top - want.top) <= 1.5;
  });
  const caret = v.dom.querySelector('.cm-cursor-primary')?.getBoundingClientRect();
  const want = v.coordsAtPos(v.state.selection.main.head);
  check(
    bar.hidden && Math.abs(y() - y0) < 0.5 && v.scrollDOM.scrollTop === top0 && !!caret && !!want && Math.abs(caret.top - want.top) <= 1.5,
    `after the slide out the bar is gone, the text is back where it was, and the caret is on its text (text ${(y() - y0).toFixed(1)} px off, caret ${caret?.top.toFixed(1)} for ${want?.top.toFixed(1)})`,
  );
  closeDoc(id);
  await settle(() => !zb.docs.get(id));

  // All top panels at once, in this order: the notice of a large file, the recovery bar, the edit bar, Find.
  const big = `bar-stack-${stamp}`;
  const open = { type: 'open', docId: big, text: 'a,b\n1,2\n', path: samplePath(`${big}.csv`), dir: SAMPLE_DIR, mode: 'plain', fileType: 'csv', tooLarge: true } as const;
  send(open);
  send({ type: 'show', docId: big });
  await settle(() => !!zb.docs.get(big));
  // An open of a known tab with kept edits shows the recovery bar.
  send({ ...open, recovery: { text: 'a,b\n1,2\n3,4\n', cause: 'writeFailed' } });
  const s = zb.docs.get(big)!;
  await settle(() => !!s.view.dom.querySelector('.zb-recoverybar'));
  s.view.focus();
  send({ type: 'command', action: 'find' });
  await settle(() => !!s.view.dom.querySelector('.zb-find'));
  s.applyText('a,b\n1,3\n', 'agent');
  // While the edit bar slides in, it covers no other top panel: what shows at the middle of the notice, the recovery bar
  // and Find is that panel, at each point of the slide.
  const stackSlide = slideAnimations(s.view);
  stackSlide.forEach((a) => a.pause());
  const hidden: string[] = [];
  for (const t of [0, 45, 90, 135]) {
    for (const a of stackSlide) a.currentTime = t;
    for (const sel of ['.zb-notice', '.zb-recoverybar', '.zb-find']) {
      const r = s.view.dom.querySelector<HTMLElement>(sel)?.getBoundingClientRect();
      const hit = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
      if (!hit?.closest(sel)) hidden.push(`${sel.slice(4)} at ${t} ms`);
    }
  }
  stackSlide.forEach((a) => a.finish());
  check(stackSlide.length > 0 && hidden.length === 0, `while the edit bar slides in, the notice, the recovery bar and Find stay in sight${hidden.length ? ` (covered: ${hidden.join(', ')})` : ''}`);
  await settle(() => {
    const b = s.view.dom.querySelector<HTMLElement>('.zb-agentbar');
    return !!b && !b.hidden && slideAnimations(s.view).length === 0;
  });
  const boxes = ['.zb-notice', '.zb-recoverybar', '.zb-agentbar', '.zb-find'].map((sel) => s.view.dom.querySelector<HTMLElement>(sel)?.getBoundingClientRect());
  const textEdge = s.view.scrollDOM.getBoundingClientRect().top;
  const ordered = boxes.every((b) => !!b && b.height > 0) && boxes.every((b, i) => (i === 0 ? true : boxes[i - 1]!.bottom <= b!.top + 0.5)) && boxes[3]!.bottom <= textEdge + 0.5;
  check(ordered, `all top panels at once: the notice, the recovery bar, the edit bar, then Find, right above the text (${boxes.map((b) => (b ? `${b.top.toFixed(0)}-${b.bottom.toFixed(0)}` : 'none')).join(', ')}, text ${textEdge.toFixed(0)})`);
  send({ type: 'close', docId: big });
  showDoc('sample');
  await settle(() => !zb.docs.get(big));
  return out;
}
