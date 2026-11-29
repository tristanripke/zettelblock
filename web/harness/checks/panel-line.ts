// The panelLineCheck group of the test page: npm run harness -- --only panelLineCheck.
import { EMBED, SAMPLE_DIR, samplePath } from '../env';
import { $ } from '../kit';
import { settle, showDoc } from '../shell/tabs';
import { request, send } from '../shell/transport';

/**
 * The strip of the top panels: no line and the page background while every top panel is hidden. One line (the bar's own)
 * while the edit bar shows, and the gray strip with a line for the large-file notice.
 */
export async function panelLineCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const done = () => {
    if (!EMBED) $('shell-test').textContent = out.join('\n');
    return out;
  };
  const style = (el: Element | null | undefined) => (el ? getComputedStyle(el) : null);
  const pageBg = style(document.querySelector('.zb-view.is-active .cm-editor'))?.backgroundColor;
  const strip = (docId: string) => document.querySelector(`.zb-view[data-doc-id="${docId}"] .cm-panels-top`);
  const agentBar = () => document.querySelector<HTMLElement>('.zb-view[data-doc-id="sample"] .zb-agentbar');
  showDoc('sample');
  await settle(() => !!document.querySelector('.zb-view.is-active[data-doc-id="sample"]') && !!strip('sample'));
  let s = style(strip('sample'));
  check(!!s && s.borderBottomWidth === '0px' && s.backgroundColor === pageBg, `no line and no strip under the tabs while the top panels are hidden (${s?.borderBottomWidth}, ${s?.backgroundColor})`);

  await request('insert', { text: 'A line from an agent.\n', at: 'start' }, 'sample');
  // The edit bar shows and has finished its slide in.
  await settle(() => {
    const el = agentBar();
    return !!el && !el.hidden && el.getAnimations().length === 0;
  });
  s = style(strip('sample'));
  const bar = style(document.querySelector('.zb-view[data-doc-id="sample"] .zb-agentbar'));
  // A 1 px line is one device pixel on a scaled display (for example 0.57 px at 175 %), so test for a line, not for 1px.
  check(!!s && !!bar && s.borderBottomWidth === '0px' && parseFloat(bar.borderBottomWidth) > 0, 'with the edit bar, one line shows: the bar draws it, the strip adds none');
  check(bar?.backgroundColor === pageBg, 'the edit bar has the page background, so the active tab flows into it');
  const view = (window as unknown as { zettelblock: { active(): { view: { state: { doc: { length: number; toString(): string } } }; runOutsideStep(w: 'undo' | 'redo'): unknown; dismissBar(): void } | null } }).zettelblock.active();
  view?.runOutsideStep('undo');
  view?.dismissBar();
  // The edit bar has finished its slide out and is hidden.
  await settle(() => !!agentBar()?.hidden);
  s = style(strip('sample'));
  check(!!s && s.borderBottomWidth === '0px', 'after the bar closes, no line shows again');

  // The large-file notice keeps its gray strip with a line.
  send({ type: 'open', docId: 'big-notice', text: 'a,b\n1,2\n', path: samplePath('big.csv'), dir: SAMPLE_DIR, mode: 'plain', fileType: 'csv', tooLarge: true });
  send({ type: 'show', docId: 'big-notice' });
  await settle(() => !!document.querySelector('.zb-view.is-active[data-doc-id="big-notice"] .zb-notice'));
  s = style(strip('big-notice'));
  check(!!document.querySelector('.zb-view[data-doc-id="big-notice"] .zb-notice') && parseFloat(s?.borderBottomWidth ?? '0') > 0 && s?.backgroundColor !== pageBg, 'the large-file notice keeps its strip and line');
  send({ type: 'close', docId: 'big-notice' });
  showDoc('sample');
  await settle(() => !document.querySelector('.zb-view[data-doc-id="big-notice"]') && !!document.querySelector('.zb-view.is-active[data-doc-id="sample"]'));
  return done();
}
