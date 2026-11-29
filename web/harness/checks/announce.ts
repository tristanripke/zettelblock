// The announceCheck group of the test page: npm run harness -- --only announceCheck.
import { EditorView } from '@codemirror/view';
import { t } from '../../src/i18n';
import { pace } from '../kit';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';

/**
 * What a screen reader reads out. A burst of agent writes is read out once, with the file name. A save
 * and the agent bar are not.
 */
export async function announceCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView; isDirty: boolean; applyText(text: string, kind: 'agent'): void } | undefined } }).zettelblock;
  const id = `an-${Date.now() % 100000}`;
  openDoc(id, 'Start\n', `C:\\Notes\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === 'Start\n');
  const heard: string[] = [];
  let last = '';
  // Each note: the region goes empty, then gets the text.
  const watch = new MutationObserver(() => {
    const now = document.querySelector('.zb-announce')?.textContent ?? '';
    if (now && now !== last) heard.push(now);
    last = now;
  });
  // The region comes with the first note: watch the body for it.
  watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  // The user types and the file saves: nothing is read out.
  const view = zb.active()!.view;
  view.dispatch({ changes: { from: 0, insert: 'typed ' }, userEvent: 'input.type' });
  // The autosave has run and the Shell has confirmed the write.
  await settle(() => !zb.active()!.isDirty);
  check(heard.length === 0, `typing and a save are not read out (${heard.length} notes)`);
  // Five agent writes in a burst: one note.
  for (let i = 0; i < 5; i++) {
    zb.active()!.applyText(`Start\nLine ${i}\n`, 'agent');
    // Paces the burst: agent writes 150 ms apart, well inside one round of agent writes.
    await pace(150);
  }
  const want = t('editor.doc.announce_agent_change', { file: `${id}.md` });
  // The note region holds the note of the burst.
  await settle(() => document.querySelector('.zb-announce')?.textContent === want);
  check(heard.length === 1 && heard[0] === want, `a burst of 5 agent writes is read out once: "${heard.join('" / "')}" (want "${want}")`);
  const bar = document.querySelector('.zb-view:not([inert]) .zb-agentbar, .zb-agentbar:not([hidden])');
  check(!!bar && !bar.getAttribute('role') && !bar.getAttribute('aria-live'), 'the agent bar shows and is not a live region (it is drawn again at each write)');
  const region = document.querySelector('.zb-announce');
  check(region?.getAttribute('role') === 'status' && region.getAttribute('aria-live') === 'polite' && region.getBoundingClientRect().width <= 1, 'the note region is polite and does not show');
  watch.disconnect();
  closeDoc(id);
  await settle(() => !document.querySelector(`.zb-view[data-doc-id="${id}"]`));
  return out;
}
