// The tableDragBarCheck group of the test page: npm run harness -- --only tableDragBarCheck.
import { EditorView } from '@codemirror/view';
import { frames, setMotion } from '../kit';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';
import { barShown, slideAnimations } from './slide-helpers';

type DocLike = { view: EditorView; text: string; applyText(text: string, kind: 'agent'): void };

/**
 * An agent's change while a column of a table is being resized. The drag places its guide in the window's
 * coordinates, so the edit bar does not slide in under it: the bar waits, hidden and without an animation, until the
 * drag ends, and then slides in and stays. With reduced motion nothing moves, so the bar shows at once, also during
 * the drag.
 */
export async function tableDragBarCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): DocLike | undefined } }).zettelblock;
  const lines = Array.from({ length: 40 }, (_, i) => `Line ${i} with some words.`);
  const text = ['# Drag', '', ...lines.slice(0, 5), '', '| A | B | C |', '| --- | --- | --- |', '| a1 | b1 | c1 |', '| a2 | b2 | c2 |', '', ...lines.slice(5), ''].join('\n');
  const id = `dragbar-${Date.now() % 100000}`;
  openDoc(id, text, `C:\\Drag\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.text === text);
  const d = zb.active()!;
  const v = d.view;
  v.dispatch({ selection: { anchor: v.state.doc.length } });
  await settle(() => v.dom.querySelector('.cm-table-widget table')?.classList.contains('is-held') === true);
  const bar = () => v.dom.querySelector<HTMLElement>('.zb-agentbar');
  const hidden = () => !bar() || bar()!.hidden;
  let n = 0;
  const agentEdit = () => d.applyText(d.text.replace(/Line 20 [^\n]*/, `Line 20 changed ${++n}.`), 'agent');

  /** Start a resize of the first column's right border, and move the pointer a few steps. Returns the end. */
  const startResize = async () => {
    const widget = v.dom.querySelector<HTMLElement>('.cm-table-widget')!;
    const gutter = widget.querySelector<HTMLElement>('.cm-table-gutter')!;
    const th = widget.querySelector<HTMLElement>('th')!.getBoundingClientRect();
    const x = th.right - 1;
    const y = th.top + 8;
    gutter.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y }));
    const zone = widget.querySelector<HTMLElement>('.cm-table-resize-col')!;
    await settle(() => zone.classList.contains('is-visible'));
    zone.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
    for (const dx of [6, 12, 18]) document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: x + dx, clientY: y, buttons: 1 }));
    return () => document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: x + 18, clientY: y, button: 0 }));
  };

  // With motion: the bar waits for the drag, then slides in and stays.
  const end = await startResize();
  const resizing = document.body.classList.contains('zb-table-resizing');
  agentEdit();
  await frames(3);
  const during = { hidden: hidden(), anims: slideAnimations(v).length };
  check(resizing && during.hidden && during.anims === 0, `an agent's change during a column resize: the edit bar waits, hidden and with no slide, while the drag runs (resizing ${resizing}, hidden ${during.hidden}, ${during.anims} animations)`);
  end();
  const atEnd = slideAnimations(v).length;
  await settle(() => !hidden() && slideAnimations(v).length === 0);
  const full = bar() ? barShown(v, bar()!) : 0;
  check(atEnd > 0 && !hidden() && full > 10, `when the drag ends, the edit bar slides in and stays (${atEnd} animations at the end of the drag, ${full.toFixed(1)} px of bar shown after)`);
  bar()?.querySelector<HTMLElement>('.zb-agentbar-close')?.click();
  await settle(() => hidden() && slideAnimations(v).length === 0);

  // With reduced motion: the bar shows at once, also during the drag.
  const reduced = await setMotion('reduce');
  try {
    const end2 = await startResize();
    agentEdit();
    const shownNow = !hidden() && slideAnimations(v).length === 0 && (bar() ? barShown(v, bar()!) : 0) > 10;
    end2();
    await settle(() => !document.body.classList.contains('zb-table-resizing'));
    check(reduced && shownNow, `with reduced motion, an agent's change during a column resize shows the edit bar at once (switch ${reduced}, shown ${shownNow})`);
  } finally {
    await setMotion('no-preference');
  }
  closeDoc(id);
  await settle(() => !document.querySelector(`.zb-view[data-doc-id="${id}"]`));
  return out;
}
