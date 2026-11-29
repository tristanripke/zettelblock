// The widthDragCheck group of the test page: npm run harness -- --only widthDragCheck.
import { EMBED, NO_HOST } from '../env';
import { $, frames } from '../kit';
import { settle, showDoc } from '../shell/tabs';

/**
 * The width handles follow the pointer and do not jump far to the right. Both handles, at 100 %, 150 % and 80 % zoom: the handle stays under
 * the pointer to the px, and the stored width is the column on screen divided by the zoom.
 */
export async function widthDragCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as {
    zettelblock: { active(): { view: { contentDOM: HTMLElement } } | null; width: { width: number | null; set(w: number | null, notify: boolean): void }; shellCall(m: string, p: unknown): Promise<unknown> };
  }).zettelblock;
  const done = () => {
    if (!EMBED) $('shell-test').textContent = out.join('\n');
    return out;
  };
  if (NO_HOST) {
    check(true, 'no host: no zoom setting');
    return done();
  }
  showDoc('notes');
  await settle(() => !!zb.active()?.view);
  const view = zb.active()?.view;
  if (!view) {
    check(false, 'the notes tab shows');
    return done();
  }
  const center = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    return r.left + r.width / 2;
  };
  for (const zoom of [1, 1.5, 0.8]) {
    await zb.shellCall('updateSettings', { zoom });
    for (const side of ['left', 'right'] as const) {
      // Half of the room, so a drag of 30 px never reaches full width (where the handle stops by design).
      const room = (document.querySelector<HTMLElement>('.zb-view.is-active .cm-scroller')?.clientWidth ?? 1000) - 112;
      if (room / zoom < 520) {
        // Even the 400 px minimum column fills this window at this zoom, so the handles cannot move.
        check(true, `zoom ${zoom * 100} %, ${side} handle: skipped, the window is too narrow (${Math.round(room)} px)`);
        continue;
      }
      // Room in both directions: 30 px wider stays under full width, 12 px narrower stays over the 400 px minimum.
      zb.width.set(Math.max(440, Math.round((room * 0.6) / zoom)), false);
      await settle();
      const handle = document.querySelector<HTMLElement>(`.zb-width-handle-${side}`)!;
      const x0 = center(handle);
      const y0 = handle.getBoundingClientRect().top + 200;
      const pe = (type: string, x: number) => handle.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y0, button: 0, buttons: 1, pointerId: 1, bubbles: true, cancelable: true }));
      pe('pointerdown', x0);
      const misses: string[] = [];
      const out1 = side === 'right' ? 1 : -1;
      for (const dx of [1, 7, 30, -12]) {
        pe('pointermove', x0 + dx * out1);
        // The page has drawn the step before the handle is measured.
        await frames();
        const off = center(handle) - (x0 + dx * out1);
        if (Math.abs(off) > 1) misses.push(`${dx}: ${Math.round(off)} px`);
      }
      pe('pointerup', x0 - 12 * out1);
      await settle();
      const shown = view.contentDOM.getBoundingClientRect().width;
      const stored = zb.width.width;
      check(misses.length === 0, `zoom ${zoom * 100} %, ${side} handle: it stays under the pointer${misses.length ? ' (misses ' + misses.join(', ') + ')' : ''}`);
      check(stored !== null && Math.abs(stored - shown / zoom) <= 1.5, `zoom ${zoom * 100} %, ${side} handle: the stored width (${stored}) is the column on screen / zoom (${Math.round(shown / zoom)})`);
    }
  }
  await zb.shellCall('updateSettings', { zoom: 1 });
  zb.width.set(750, true);
  return done();
}
