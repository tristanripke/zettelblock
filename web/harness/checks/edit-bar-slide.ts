// The editBarSlideCheck group of the test page: npm run harness -- --only editBarSlideCheck.
import { EditorView } from '@codemirror/view';
import { FRAME_LIMITS } from '../env';
import { frames } from '../kit';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';
import { barShown, seekSlide, slideAnimations, textTop } from './slide-helpers';

/** The slide of the bar (doc.ts): its length and its easing. */
const SLIDE_MS = 180;
const SLIDE_EASING = 'cubic-bezier(0.4, 0, 0.2, 1)';
/** The frames after the first one in which the slide may still hold its first keyframe (the editor holds it for two). */
const HOLD_FRAMES = 4;
/** The points of the slide at which the check reads the bar and the text. */
const POINTS = [0, 45, 90, 135];

/**
 * The edit bar slides (3.5): it takes its row under the tabs and pushes the text down as a top panel, but over
 * 180 ms, so the text eases instead of jumping. In the markdown, plain text and table views, with an agent edit
 * above, inside and below the view, and in narrow panes where the bar keeps one row. The slide is read from the
 * bar's animation, so the result does not depend on the load of the machine: the bar grows from 0 to its height and
 * shrinks back to 0, the text sits exactly one bar height lower at each point of the slide, it ends one bar height
 * lower and goes back exactly when the bar closes, the scroll position stays, and the caret stays on its text. The
 * frame times of a played slide are reported, and they are a limit only with --frame-limits, where a case fails only
 * when a second read at once fails too. In a table nothing in the view changes while the slide plays. Reduced motion
 * is reducedMotionCheck's.
 */
export async function editBarSlideCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView; host: HTMLElement; text: string; applyText(text: string, kind: 'agent'): void } | undefined } }).zettelblock;
  // One real animation frame, with no time limit: the measurement samples the text once in each frame the page draws.
  const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
  /**
   * A played slide: `start` makes the change or the close, then the text is sampled at each frame (where the text is:
   * the top of the scroller minus its scroll position) for at least 450 ms, and until the slide has ended, for at most
   * 3 s. The slide begins when the editor plays it, or at once when it does not hold, and it ends when its animation
   * has finished. `length` is the time between the two, or -1 when the slide did not end. Load only makes it longer.
   */
  const played = async (view: EditorView, start: () => void) => {
    const y = () => textTop(view);
    // The clock of the animations: the time of the frame. A slide that starts to play in a frame starts at or after it.
    const clock = () => Number(document.timeline.currentTime ?? -1);
    // The sizes of the text area while the slide plays. A slide that moves its parts by a transform leaves the size as
    // it is until the slide ends, and a slide that changes the layout gives a new size in each frame.
    const sizeOf = (w: number, h: number) => `${Math.round(w)}x${Math.round(h)}`;
    let size = '';
    let sizeChanges = 0;
    const ro = new ResizeObserver((entries) => {
      if (!during) return;
      for (const e of entries) {
        const box = e.borderBoxSize[0];
        const now = sizeOf(box.inlineSize, box.blockSize);
        if (now !== size) sizeChanges++;
        size = now;
      }
    });
    ro.observe(view.scrollDOM);
    // The changes of the view while the slide plays: nodes added or removed, text changed, or a class or style changed,
    // outside the bar itself.
    // The changes made before the editor plays the slide are taken at that moment and do not count.
    const changes: string[] = [];
    let during = false;
    const note = (list: MutationRecord[]) => {
      if (!during) return;
      for (const m of list) {
        const el = m.target instanceof Element ? m.target : m.target.parentElement;
        if (!el || el.closest('.zb-agentbar')) continue;
        // The caret places itself as the view moves. A caret that is added still counts, as a node.
        if (m.type === 'attributes' && el.closest('.cm-cursorLayer')) continue;
        const cell = el.closest('.cm-table-widget') ? (el.closest('.cm-editor') !== view.dom ? 'a cell' : 'the grid') : el.className.toString().split(' ')[0] || el.tagName;
        if (!changes.includes(cell)) changes.push(cell);
      }
    };
    const mo = new MutationObserver(note);
    mo.observe(view.dom, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    const began = performance.now();
    start();
    const list = slideAnimations(view);
    const a = list[0];
    let playedAt = -1;
    let endedAt = -1;
    const playing = () => {
      mo.takeRecords();
      size = sizeOf(view.scrollDOM.offsetWidth, view.scrollDOM.offsetHeight);
      during = true;
      playedAt = clock();
    };
    if (a && list.some((x) => x.playState !== 'paused')) playing();
    // The check notes the moment the editor plays the held slide. The editor's own play runs unchanged.
    for (const x of list) {
      const play = x.play;
      x.play = function (this: Animation) {
        if (playedAt < 0) playing();
        play.call(this);
      };
    }
    if (a) {
      Promise.all(list.map((x) => x.finished)).then(
        () => {
          if (endedAt >= 0) return;
          endedAt = clock();
          note(mo.takeRecords());
          during = false;
          mo.disconnect();
        },
        () => undefined,
      );
    }
    const ys: number[] = [];
    const gaps: number[] = [];
    let last = performance.now();
    while (performance.now() < began + 3000 && (performance.now() < began + 450 || (!!a && endedAt < 0))) {
      ys.push(y());
      await frame();
      const now = performance.now();
      gaps.push(now - last);
      last = now;
    }
    ys.push(y());
    mo.disconnect();
    ro.disconnect();
    return { ys, gaps, length: playedAt < 0 || endedAt < 0 ? -1 : endedAt - playedAt, changes, sizeChanges };
  };
  /**
   * Wait until the text stands still: after a scroll, the editor measures the new lines over a few frames and can
   * move the text while it does. The text must not move for three frames in a row, for at most 3 s.
   */
  const steady = async (view: EditorView) => {
    await settle();
    const y = () => textTop(view);
    const end = performance.now() + 3000;
    let last = y();
    for (let still = 0; still < 3 && performance.now() < end; ) {
      await frames(1);
      const now = y();
      still = Math.abs(now - last) < 0.5 ? still + 1 : 0;
      last = now;
    }
  };
  /** Smooth from `a` to `b`: no frame jumps more than half the way, and at least three frames lie in between. */
  const smooth = (ys: number[], a: number, b: number) => {
    const span = Math.abs(b - a);
    let step = 0;
    for (let i = 1; i < ys.length; i++) step = Math.max(step, Math.abs(ys[i] - ys[i - 1]));
    const between = ys.filter((y) => Math.min(a, b) + 0.5 < y && y < Math.max(a, b) - 0.5).length;
    return { ok: span > 10 && step <= span / 2 && between >= 3 && Math.abs(ys[ys.length - 1] - b) < 0.5, steps: between + 1, largest: step };
  };
  /**
   * The slide of the bar, read from its animations, whichever parts of the view they move: each lasts the slide's
   * length with its easing, and they run together. The part of the bar that shows goes from `from` to `to` px over
   * the slide. The slide may hold its first frame until the frame of the change has drawn, for a few frames. One frame
   * after it plays, it must still run, or have run its full length, so a slide that ends early or starts late fails.
   * Then the bar and the text at each point of the slide. The animations run on to their end afterwards.
   * Returns what is wrong, or an empty list.
   */
  const readSlide = async (v: EditorView, bar: HTMLElement, y0: number, top0: number, from: number | null, to: number | null) => {
    const wrong: string[] = [];
    // The time of the change. An animation's own startTime moves when it is finished early, so it cannot tell.
    const began = performance.now();
    const y = () => textTop(v);
    const list = slideAnimations(v);
    const timings = list.map((x) => (x.effect as KeyframeEffect | null)?.getTiming());
    if (list.length === 0 || timings.some((t) => t?.duration !== SLIDE_MS || t?.easing !== SLIDE_EASING)) {
      wrong.push(`${list.length} animation(s), ${timings.map((t) => `${t?.duration} ms, ${t?.easing}`).join('; ') || 'no timing'}`);
      return wrong;
    }
    const a = list[0];
    await frame();
    // The slide holds its first frame until the frame of the change has drawn, then plays.
    const held = () => list.every((x) => x.playState === 'paused' && x.currentTime === 0);
    let holdFrames = 0;
    for (; holdFrames < HOLD_FRAMES && held(); holdFrames++) await frame();
    if (held()) wrong.push(`the slide still holds its first keyframe after ${holdFrames + 1} frames`);
    else {
      // A running slide began playing its current time ago, also when its hold ended before the first frame here.
      // It gets one more frame and must then still run, or have played its full length. A slide that has already
      // stopped is measured from the change.
      let since = began;
      if (a.playState === 'running') {
        since = performance.now() - (Number(a.currentTime) || 0);
        await frame();
      }
      const elapsed = performance.now() - since;
      if (a.playState !== 'running' && elapsed < SLIDE_MS) wrong.push(`the slide ended after ${elapsed.toFixed(0)} ms of play (${a.playState})`);
      else if (a.playState === 'running' && slideAnimations(v)[0] !== a) wrong.push('another animation took over the slide');
      if (list.some((x) => x.playState !== a.playState || Math.abs(Number(x.currentTime) - Number(a.currentTime)) > 1)) wrong.push('the animations of the slide do not run together');
    }
    list.forEach((x) => x.pause());
    const at = (t: number) => seekSlide(v, bar, list, t);
    // Where the slide starts and where it ends: its first point, and a moment before its end, since a finished
    // animation shows the element without it, not its last frame. Just before the end a border that is still a little wide draws as a
    // whole pixel, so the end may be 1 px off.
    const end = at(SLIDE_MS - 0.01);
    const start = at(0);
    if ((from !== null && Math.abs(start - from) > 0.5) || (to !== null && Math.abs(end - to) > 1.5) || Math.abs(end - start) < 10)
      wrong.push(`the slide runs ${start.toFixed(1)} to ${end.toFixed(1)} px of bar`);
    let last = start;
    for (const t of POINTS) {
      const h = at(t);
      const dy = y() - y0;
      const between = t === 0 ? Math.abs(h - start) < 0.5 : end > start ? h > last && h < end : h < last && h > end;
      if (!between) wrong.push(`at ${t} ms the bar shows ${h.toFixed(1)} px`);
      if (Math.abs(dy - h) > 0.5) wrong.push(`at ${t} ms the text moved ${dy.toFixed(1)} px for ${h.toFixed(1)} px of bar`);
      last = h;
    }
    if (v.scrollDOM.scrollTop !== top0) wrong.push(`scrollTop ${top0} -> ${v.scrollDOM.scrollTop}`);
    list.forEach((x) => x.finish());
    return wrong;
  };

  const bad: string[] = [];
  const failedCases = new Set<string>();
  const slow: string[] = [];
  /** The cases that failed the frame limit once and were read again, with both readings. */
  const secondReads: string[] = [];
  /** The size changes of the text area in each played slide, and the slides with more than one. */
  const resizes: number[] = [];
  const resized: string[] = [];
  let worstSteps = Infinity;
  let worstJump = 0;
  const cases: { mode: 'markdown' | 'plain' | 'table'; where: string; narrow?: number }[] = [];
  let wideBar = 0;
  for (const mode of ['markdown', 'plain', 'table'] as const) for (const where of ['above', 'inside', 'below']) cases.push({ mode, where });
  cases.push({ mode: 'markdown', where: 'inside', narrow: 380 }, { mode: 'markdown', where: 'inside', narrow: 170 });
  for (const c of cases) {
    const id = `slide-${c.mode}-${c.where}${c.narrow ? `-${c.narrow}` : ''}`;
    const fail = (text: string) => {
      bad.push(`${id}: ${text}`);
      failedCases.add(id);
    };
    const table = c.mode === 'table';
    const text = table
      ? `a,b\n${Array.from({ length: 300 }, (_, i) => `row ${i},value ${i}`).join('\n')}\n`
      : `${Array.from({ length: 300 }, (_, i) => `Line ${i} with some words of text in it.`).join('\n\n')}\n`;
    openDoc(id, text, `C:\\Slide\\${id}.${table ? 'csv' : c.mode === 'plain' ? 'txt' : 'md'}`, c.mode);
    showDoc(id);
    await settle(() => zb.active()?.text === text);
    const d = zb.active()!;
    const v = d.view;
    // A narrow pane (170 px is the smallest pane).
    if (c.narrow) d.host.style.right = `${Math.max(0, d.host.getBoundingClientRect().width - c.narrow)}px`;
    v.scrollDOM.scrollTop = 3000;
    await steady(v);
    if (!table) {
      const box = v.scrollDOM.getBoundingClientRect();
      const line = [...v.contentDOM.querySelectorAll<HTMLElement>('.cm-line')].find((l) => l.textContent && l.getBoundingClientRect().top > box.top + 80);
      v.focus();
      if (line) v.dispatch({ selection: { anchor: v.posAtDOM(line) + 3 } });
      await steady(v);
    }
    const top0 = v.scrollDOM.scrollTop;
    const y = () => textTop(v);
    const y0 = y();
    const mark = table ? (c.where === 'above' ? 'row 5,' : c.where === 'inside' ? 'row 100,' : 'row 290,') : c.where === 'above' ? 'Line 5 ' : c.where === 'inside' ? 'Line 80 ' : 'Line 290 ';
    // Each edit changes the first character of the same place, so the second edit still finds it.
    const at = d.text.indexOf(mark);
    const edit = (ch: string) => {
      const cur = d.text;
      d.applyText(cur.slice(0, at) + ch + cur.slice(at + 1), 'agent');
    };

    // The slide in, read from its animation.
    edit(table ? 'x' : 'X');
    const bar = v.dom.querySelector<HTMLElement>('.zb-agentbar');
    if (!bar) {
      fail('no edit bar');
      d.host.style.removeProperty('right');
      closeDoc(id);
      await settle(() => !document.querySelector(`.zb-view[data-doc-id="${id}"]`));
      continue;
    }
    for (const w of await readSlide(v, bar, y0, top0, 0, null)) fail(`in: ${w}`);
    await settle(() => slideAnimations(v).length === 0);
    const barH = barShown(v, bar);
    if (Math.abs(y() - y0 - barH) > 0.5) fail(`after the slide in the text moved ${(y() - y0).toFixed(1)} px for a bar of ${barH.toFixed(1)} px`);
    if (v.scrollDOM.scrollTop !== top0) fail(`scrollTop ${top0} -> ${v.scrollDOM.scrollTop}`);
    // One row at every width: as low as in a wide pane, and nothing sticks out of the bar.
    if (!c.narrow) wideBar = Math.max(wideBar, barH);
    const box = bar.getBoundingClientRect();
    const outside = [...bar.children].some((e) => e.getBoundingClientRect().right > box.right + 0.5);
    if (c.narrow && (Math.abs(barH - wideBar) > 0.5 || outside)) fail(`the bar is ${barH} px high (${wideBar} px when wide)${outside ? ', and a button sticks out' : ''}`);
    if (!table) {
      await settle(() => {
        const caret = v.dom.querySelector('.cm-cursor-primary')?.getBoundingClientRect();
        const want = v.coordsAtPos(v.state.selection.main.head);
        return !!caret && !!want && Math.abs(caret.top - want.top) <= 1.5;
      });
      const caret = v.dom.querySelector('.cm-cursor-primary')?.getBoundingClientRect();
      const want = v.coordsAtPos(v.state.selection.main.head);
      if (!caret || !want || Math.abs(caret.top - want.top) > 1.5) fail(`the caret is at ${caret?.top.toFixed(1)}, its text at ${want?.top.toFixed(1)}`);
    }

    // The slide out, read from its animation.
    bar.querySelector<HTMLElement>('.zb-agentbar-close')?.click();
    for (const w of await readSlide(v, bar, y0, top0, barH, 0)) fail(`out: ${w}`);
    await settle(() => bar.hidden && slideAnimations(v).length === 0);
    if (!bar.hidden) fail('the bar is still there');
    if (Math.abs(y() - y0) > 0.5) fail(`after the slide out the text is ${(y() - y0).toFixed(1)} px off`);

    // A played slide in and out, frame by frame. Each plays its full length, from the moment the editor plays it to its
    // end. Its frame times are reported, and they are a limit only with --frame-limits.
    const readPlayed = async (ch: string) => {
      const playIn = await played(v, () => edit(ch));
      const playOut = await played(v, () => bar.querySelector<HTMLElement>('.zb-agentbar-close')?.click());
      for (const [way, p] of [['in', playIn], ['out', playOut]] as const) {
        if (p.length < SLIDE_MS - 1) fail(`played ${way}: ${p.length < 0 ? 'the slide did not end within 3 s' : `the slide played ${p.length.toFixed(0)} ms, not ${SLIDE_MS}`}`);
        resizes.push(p.sizeChanges);
        if (p.sizeChanges > 1) resized.push(`${id} ${way} ${p.sizeChanges}`);
        // In a table the work of the change (the grid, a cell editor that opens) lands before the slide plays.
        if (table && p.changes.length) fail(`played ${way}: the view changed while the slide played (${p.changes.join(', ')})`);
      }
      const inn = smooth(playIn.ys, y0, y0 + barH);
      const outward = smooth(playOut.ys, y0 + barH, y0);
      await settle(() => bar.hidden && slideAnimations(v).length === 0);
      const pct = (s: { largest: number }) => `${Math.round((100 * s.largest) / Math.max(barH, 1))} %`;
      const ms = (gaps: number[]) => gaps.slice(0, 12).map((g) => g.toFixed(0)).join('/');
      return { inn, outward, ok: inn.ok && outward.ok, text: `in ${pct(inn)} in ${inn.steps} steps, out ${pct(outward)} in ${outward.steps} steps, frames in ${ms(playIn.gaps)} ms, out ${ms(playOut.gaps)} ms` };
    };
    const first = await readPlayed(table ? 'y' : 'Y');
    for (const s of [first.inn, first.outward]) {
      worstSteps = Math.min(worstSteps, s.steps);
      worstJump = Math.max(worstJump, s.largest / Math.max(barH, 1));
    }
    if (!first.ok && !FRAME_LIMITS) slow.push(id);
    // With the frame limit, a case that fails it is read once more at once, and only a second failure counts. Both
    // reads are printed, so a frame lost to the load stays visible and a growing problem shows in the count.
    if (!first.ok && FRAME_LIMITS) {
      const second = await readPlayed(table ? 'z' : 'Z');
      secondReads.push(`${id}: first ${first.text}; second ${second.ok ? 'smooth' : second.text}`);
      if (!second.ok) slow.push(id);
    }
    d.host.style.removeProperty('right');
    closeDoc(id);
    await settle(() => !document.querySelector(`.zb-view[data-doc-id="${id}"]`));
  }
  const perView = (['markdown', 'plain', 'table'] as const).map((m) => `${m} ${[...failedCases].filter((id) => id.startsWith(`slide-${m}-`)).length}`).join(', ');
  check(
    bad.length === 0,
    `markdown, plain text and table, an edit above, inside and below the view, and a narrow pane: the bar slides in and out over ${SLIDE_MS} ms, the text sits one bar height lower at each point of the slide and goes back after, the scroll position and the caret stay right, and a narrow bar keeps one row${bad.length ? ` (cases that fail: ${perView}. ${bad.slice(0, 4).join(', ')})` : ''}`,
  );
  check(
    !FRAME_LIMITS || slow.length === 0,
    `played slides: at least ${worstSteps} frames each, the largest step ${(worstJump * 100).toFixed(0)} % of the bar (${FRAME_LIMITS ? 'a limit here, a case fails when a second read fails too' : 'information only, a limit with --frame-limits'}: no step over half the bar, three frames in between)${slow.length ? `, not smooth in ${slow.join(', ')}` : ''}${FRAME_LIMITS ? `, second reads: ${secondReads.length}${secondReads.length ? ` (${secondReads.join(' | ')})` : ''}` : ''}`,
  );
  // The slide moves the bar and the text without a new layout in each frame: the text area changes its size at most
  // once while a slide plays, at its start or at its end.
  check(
    resizes.length >= 2 * cases.length && resized.length === 0,
    `while a slide plays, the text area changes its size at most once (${resizes.length} played slides, the most ${Math.max(0, ...resizes)}${resized.length ? `, more in ${resized.slice(0, 6).join(', ')}${resized.length > 6 ? ` and ${resized.length - 6} more` : ''}` : ''})`,
  );
  // A stutter that shows in only some reads passes each case on its second read. When more than half of the cases
  // need one, the run fails.
  if (FRAME_LIMITS)
    check(secondReads.length <= cases.length / 2, `at most half of the ${cases.length} cases need a second read (${secondReads.length} did)`);
  // Reduced motion has its own group, reducedMotionCheck, which sets the browser's media feature.
  return out;
}
