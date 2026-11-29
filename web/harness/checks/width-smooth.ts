// The widthSmoothCheck group of the test page: npm run harness -- --only widthSmoothCheck.
import { EditorView } from '@codemirror/view';
import { panesOf } from '../../src/panes';
import { shellCall, ui } from '../../src/ui/store';
import { dragTableBorder } from './table-helpers';
import { FRAME_LIMITS, NO_HOST, TAURI } from '../env';
import { frames } from '../kit';
import { closeDoc, openDoc, resetFakePanes, settle, showDoc } from '../shell/tabs';

/**
 * The column-width drag (5, width.ts): only the shown views re-wrap during a drag, the hidden tabs once at its end,
 * and each shown view keeps the words at its top in place, also deep in a long paragraph. With a drag, the keyboard
 * steps, full width and the double-click reset, at 100 % and 125 % zoom, in two panes, and at the end of a document.
 * The work of a drag step with hidden tabs open is reported, and a limit (10 ms) with --frame-limits. A table without set widths
 * re-fits live at every step, and one with a column width set by hand keeps its columns.
 */
export async function widthSmoothCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  type WidthApi = { width: number | null; set(w: number | null, notify: boolean): void; runAction(a: 'widthNarrower' | 'widthWider' | 'widthFull'): void; position(): void };
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView; host: HTMLElement } | undefined; width: WidthApi; docs: Map<string, { view: EditorView; host: HTMLElement }> } }).zettelblock;
  const afterPaint = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  const text = (n: string) => {
    const lines = [`# Width ${n}`, ''];
    for (let i = 0; i < 60; i++) lines.push(`## Section ${i}`, '', `Paragraph ${i} ${'with several ordinary words that wrap at narrower widths and make the line taller. '.repeat(i % 3 === 0 ? 25 : 3)}`, '');
    return lines.join('\n');
  };
  const open = async (id: string, show = true) => {
    const t = text(id);
    openDoc(id, t, `C:\\Width\\${id}.md`);
    if (show) {
      showDoc(id);
      await settle(() => zb.active()?.view.state.doc.toString() === t);
    }
    return t;
  };
  /** Scroll the view into the middle of a long paragraph (twice: the first jump lands on estimated heights). */
  const deep = async (view: EditorView) => {
    const at = view.state.doc.toString().indexOf('Paragraph 42 ');
    for (let i = 0; i < 2; i++) {
      const block = view.lineBlockAt(at);
      view.scrollDOM.scrollTop = block.top + block.height * 0.6;
      // The view has drawn the lines around the paragraph.
      await settle(() => view.viewport.from <= at && at < view.viewport.to);
    }
  };
  const zoomIs = (z: string) => document.documentElement.style.getPropertyValue('--zb-zoom') === z;
  /** The height of the character at `pos` on screen, from the layout (the character itself, not the gap before it). */
  const rowY = (view: EditorView, pos: number) => {
    const d = view.domAtPos(pos + 1);
    const range = document.createRange();
    range.setStart(d.node, Math.max(0, d.offset - 1));
    range.setEnd(d.node, d.offset);
    return (range.getClientRects()[0] ?? range.getBoundingClientRect()).top - view.scrollDOM.getBoundingClientRect().top;
  };
  /** The character at the top left of the text, and its height on screen. */
  const topOf = (view: EditorView) => {
    const top = view.scrollDOM.getBoundingClientRect().top;
    const range = document.caretRangeFromPoint(view.contentDOM.getBoundingClientRect().left + 3, top + 3);
    if (!range) return null;
    const pos = view.posAtDOM(range.startContainer, range.startOffset);
    return { pos, y: rowY(view, pos) };
  };
  /** Drag the right handle by the given steps, one per frame like real input, and follow `views`. */
  const drag = async (views: EditorView[], steps: number[], during?: () => void, each?: () => void) => {
    const handle = document.querySelector<HTMLElement>('.zb-width-handle-right')!;
    const capture = handle.setPointerCapture;
    handle.setPointerCapture = () => undefined;
    const box = handle.getBoundingClientRect();
    let x = box.left + box.width / 2;
    const y = box.top + 200;
    const ev = (type: string) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 1, clientX: x, clientY: y, isPrimary: true, pointerType: 'mouse' });
    const starts = views.map((v) => topOf(v));
    let moved = 0;
    const work: number[] = [];
    handle.dispatchEvent(ev('pointerdown'));
    for (const [i, dx] of steps.entries()) {
      // The pace of the drag: one step after each paint, like real input.
      await afterPaint();
      x += dx;
      const t0 = performance.now();
      handle.dispatchEvent(ev('pointermove'));
      work.push(performance.now() - t0);
      if (i === Math.floor(steps.length / 4)) during?.();
      // Each step is measured after its own paint, in the pace of the drag.
      await afterPaint();
      each?.();
      views.forEach((v, j) => {
        const s = starts[j];
        if (s) moved = Math.max(moved, Math.abs(rowY(v, s.pos) - s.y));
      });
    }
    handle.dispatchEvent(ev('pointerup'));
    handle.setPointerCapture = capture;
    await frames();
    work.sort((a, b) => a - b);
    return { moved, median: work[Math.floor(work.length / 2)] ?? 0 };
  };
  const there = (n: number) => Array.from({ length: n }, () => -8).concat(Array.from({ length: n }, () => 8));
  const row = (view: EditorView) => view.defaultLineHeight;
  const start = zb.width.width;

  // A drag deep in a long paragraph, with three hidden tabs open.
  for (let i = 0; i < 3; i++) await open(`width-hidden-${i}`, false);
  await open('width-main');
  const main = zb.active()!.view;
  await deep(main);
  const hidden = zb.docs.get('width-hidden-0')!.view;
  const hiddenBefore = hidden.contentDOM.getBoundingClientRect().width;
  let hiddenDuring = -1;
  let shownDuring = -1;
  // Out and most of the way back, so the drag ends at another width.
  const a = await drag([main], there(30).slice(0, 50), () => {
    hiddenDuring = hidden.contentDOM.getBoundingClientRect().width;
    shownDuring = main.contentDOM.getBoundingClientRect().width;
  });
  check(a.moved <= 3, `a drag deep in a long paragraph keeps the words at the top in place (at most ${a.moved.toFixed(1)} px, one row is ${row(main).toFixed(1)} px)`);
  const hiddenAfter = hidden.contentDOM.getBoundingClientRect().width;
  check(Math.abs(hiddenDuring - hiddenBefore) < 0.5 && Math.abs(shownDuring - hiddenBefore) > 20 && Math.abs(hiddenAfter - hiddenBefore) > 20 && Math.abs(hiddenAfter - main.contentDOM.getBoundingClientRect().width) < 0.5, `during the drag only the shown tab re-wraps, a hidden tab follows at the end (hidden ${hiddenBefore.toFixed(0)} -> ${hiddenDuring.toFixed(0)} -> ${hiddenAfter.toFixed(0)} px)`);
  // The line above guards that a hidden tab does no work during the drag. The time is a limit only with --frame-limits.
  check(
    !FRAME_LIMITS || a.median < 10,
    `a drag step with three hidden tabs takes ${a.median.toFixed(1)} ms of work (${FRAME_LIMITS ? 'a limit here' : 'information only, a limit with --frame-limits'}: under 10 ms)`,
  );

  // The keyboard steps, full width and the double-click reset keep the place too.
  const steady = async (label: string, act: () => void) => {
    await deep(main);
    const s = topOf(main)!;
    act();
    await frames();
    const d = Math.abs(rowY(main, s.pos) - s.y);
    check(d <= 3, `${label} keeps the words at the top in place (${d.toFixed(1)} px)`);
  };
  await steady('Ctrl+Alt+Left (narrower)', () => zb.width.runAction('widthNarrower'));
  await steady('Ctrl+Alt+Right (wider)', () => zb.width.runAction('widthWider'));
  await steady('full width', () => zb.width.runAction('widthFull'));
  await steady('the double-click reset', () => document.querySelector<HTMLElement>('.zb-width-handle-right')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })));

  // 125 % zoom.
  if (!NO_HOST) {
    await shellCall('updateSettings', { zoom: 1.25 });
    await settle(() => zoomIs('1.25'));
    await deep(main);
    const z = await drag([main], there(15));
    check(z.moved <= 3, `at 125 % zoom a drag keeps the words at the top in place (at most ${z.moved.toFixed(1)} px, one row ${row(main).toFixed(1)} px)`);
    await shellCall('updateSettings', { zoom: 1 });
    await settle(() => zoomIs('1'));
  }

  // The end of the document: no step moves the text by more than a row.
  main.scrollDOM.scrollTop = main.scrollDOM.scrollHeight;
  // The view has drawn the last lines of the document.
  await settle(() => main.viewport.to === main.state.doc.length);
  const endStart = topOf(main)!;
  let worstStep = 0;
  let prev = endStart.y;
  const handle = document.querySelector<HTMLElement>('.zb-width-handle-right')!;
  const capture = handle.setPointerCapture;
  handle.setPointerCapture = () => undefined;
  const hb = handle.getBoundingClientRect();
  let x = hb.left + hb.width / 2;
  const pe = (type: string) => new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 1, clientX: x, clientY: hb.top + 200, isPrimary: true, pointerType: 'mouse' });
  handle.dispatchEvent(pe('pointerdown'));
  for (const dx of there(20)) {
    x += dx;
    handle.dispatchEvent(pe('pointermove'));
    // The pace of the drag: one step after each paint, like real input.
    await afterPaint();
    const y = rowY(main, endStart.pos);
    worstStep = Math.max(worstStep, Math.abs(y - prev));
    prev = y;
  }
  handle.dispatchEvent(pe('pointerup'));
  handle.setPointerCapture = capture;
  check(worstStep <= row(main) * 1.2, `at the end of the document no step moves the text by more than a row (${worstStep.toFixed(1)} px)`);

  // Tables: one without set widths re-fits live at every step, one with a column width set by hand keeps its columns.
  for (const hand of [false, true]) {
    const id = `width-table-${hand ? 'set' : 'auto'}`;
    const t = `# Table\n\n| Name | Description | Notes |\n| --- | --- | --- |\n| Tomatoes | Tall plants on stakes along the south fence, one row of red and one of yellow | Tie the stems every week |\n| Beans | Climbing beans on a frame of six poles | Water twice a week |\n\n${'More text after the table. '.repeat(40)}\n`;
    openDoc(id, t, `C:\\Width\\${id}.md`);
    showDoc(id);
    // The tab shows its text, and the table widget is drawn.
    await settle(() => zb.active()?.view.state.doc.toString() === t && !!zb.active()?.view.dom.querySelector('.cm-table-widget th'));
    const view = zb.active()!.view;
    if (hand) await dragTableBorder(view, 'col', 0, 40);
    // The handles follow the shown tab.
    zb.width.position();
    const columns = () => [...view.dom.querySelectorAll<HTMLElement>('.cm-table-widget th')].map((th) => Math.round(th.getBoundingClientRect().width)).join(',');
    const seen = new Set<string>();
    const steps = Array.from({ length: 10 }, () => -12);
    const texts: number[] = [];
    await drag([], steps, undefined, () => (seen.add(columns()), texts.push(Math.round(view.contentDOM.getBoundingClientRect().width))));
    if (hand) check(seen.size === 1, `a table with a column width set by hand keeps its columns during a drag (${[...seen].join(' | ')})`);
    else check(seen.size >= steps.length - 1, `a table without set widths re-fits live at every step of a drag (${seen.size} sizes in ${steps.length} steps, the text column ${texts[0]} to ${texts[texts.length - 1]} px)`);
    zb.width.set(start, false);
    closeDoc(id);
  }


  // Two panes: both shown views keep their place, each in its own pane.
  if (TAURI) {
    resetFakePanes();
    await open('width-left');
    await open('width-right');
    await shellCall('paneMoveTab', { tabId: 'width-right', paneId: panesOf(ui.tabs.tree())[0].id, side: 'right' });
    // Two panes, each showing its tab.
    await settle(() => panesOf(ui.tabs.tree()).length === 2 && ['width-left', 'width-right'].every((id) => !!zb.docs.get(id)?.view.dom.closest('.is-active')));
    const left = zb.docs.get('width-left')!.view;
    const right = zb.docs.get('width-right')!.view;
    await deep(left);
    await deep(right);
    const both = left.dom.closest('.is-active') && right.dom.closest('.is-active');
    const p = await drag([left, right], there(12));
    check(!!both && p.moved <= 3, `in two panes both shown views keep the words at their top in place (at most ${p.moved.toFixed(1)} px)`);
    resetFakePanes();
    await settle(() => panesOf(ui.tabs.tree()).length === 1);
  }

  for (const id of ['width-main', 'width-left', 'width-right', 'width-hidden-0', 'width-hidden-1', 'width-hidden-2']) if (zb.docs.has(id)) closeDoc(id);
  zb.width.set(start, false);
  showDoc('sample');
  await settle(() => !!document.querySelector('.zb-view.is-active[data-doc-id="sample"]'));
  return out;
}
