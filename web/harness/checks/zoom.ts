// The zoomCheck group of the test page: npm run harness -- --only zoomCheck.
import { EMBED, NO_HOST } from '../env';
import { $, type EditorViewLike } from '../kit';
import { fakeSettings } from '../shell/state';
import { settle, showDoc } from '../shell/tabs';

/**
 * Zoom (11.3): it scales only the document content. The text, the column, and
 * table text grow, and the tabs, the edit bar, Find, and Settings keep their size. The width handles
 * stay 48 px outside the column edges at every zoom.
 */
export async function zoomCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorViewLike & { scrollDOM: HTMLElement } } | null; shellCall(m: string, p: unknown): Promise<unknown> } }).zettelblock;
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
  const px = (el: Element | null) => (el ? parseFloat(getComputedStyle(el).fontSize) : NaN);
  const ui = () => ({
    tab: px(document.querySelector('.zb-tab')),
    menu: px(document.querySelector('.zb-cog') ?? document.body),
    dpr: window.devicePixelRatio,
  });
  const zoomIs = (z: string) => document.documentElement.style.getPropertyValue('--zb-zoom') === z;
  const handlesLineUp = () => {
    const c = view.contentDOM.getBoundingClientRect();
    const box = (document.querySelector('.zb-app') ?? document.body).getBoundingClientRect();
    const l = document.querySelector<HTMLElement>('.zb-width-handle-left');
    const r = document.querySelector<HTMLElement>('.zb-width-handle-right');
    if (!l || !r) return false;
    return Math.abs(parseFloat(l.style.left) - (c.left - box.left - 52)) < 1.5 && Math.abs(parseFloat(r.style.left) - (c.right - box.left + 44)) < 1.5;
  };
  const before = ui();
  const text0 = px(view.contentDOM);
  const width0 = view.contentDOM.getBoundingClientRect().width;
  await zb.shellCall('updateSettings', { zoom: 1.5 });
  await settle(() => zoomIs('1.5'));
  const after = ui();
  check(document.documentElement.style.getPropertyValue('--zb-zoom') === '1.5', 'the page sets --zb-zoom 1.5');
  check(Math.abs(px(view.contentDOM) - text0 * 1.5) < 0.5, `the text grows: ${text0} px to ${px(view.contentDOM)} px`);
  check(after.tab === before.tab && after.menu === before.menu && after.dpr === before.dpr, `the UI keeps its size: tab ${before.tab} to ${after.tab} px, device pixel ratio ${after.dpr}`);
  const width1 = view.contentDOM.getBoundingClientRect().width;
  const avail = view.scrollDOM.clientWidth - 112;
  check(Math.abs(width1 - Math.min(width0 * 1.5, avail)) < 2, `the column follows the zoom up to the window: ${Math.round(width0)} to ${Math.round(width1)} px`);
  check(handlesLineUp(), 'the width handles sit 48 px outside the column at 150 %');
  const cell = view.contentDOM.querySelector('.cm-table-widget td, td');
  check(!cell || Math.abs(px(cell) - px(view.contentDOM) * 0.94) < 1 || px(cell) > text0, `table text grows too: ${cell ? px(cell) : 'no table in view'}`);

  await zb.shellCall('updateSettings', { zoom: 0.5 });
  await settle(() => zoomIs('0.5'));
  check(Math.abs(px(view.contentDOM) - text0 * 0.5) < 0.5 && handlesLineUp(), 'at 50 % the text is half and the handles line up');

  // Ctrl+wheel goes to the Shell as a step, and the Shell sends the new zoom back.
  await zb.shellCall('updateSettings', { zoom: 1 });
  await settle(() => zoomIs('1'));
  view.contentDOM.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true }));
  // The step went to the Shell, and the new zoom came back.
  await settle(() => fakeSettings.zoom === 1.1 && zoomIs('1.1'));
  check(fakeSettings.zoom === 1.1 && document.documentElement.style.getPropertyValue('--zb-zoom') === '1.1', `Ctrl+wheel up steps to 110 %: ${String(fakeSettings.zoom)}`);
  await zb.shellCall('updateSettings', { zoom: 1 });
  await settle(() => zoomIs('1'));
  check(Math.abs(px(view.contentDOM) - text0) < 0.5 && handlesLineUp(), 'back to 100 %');
  return done();
}
