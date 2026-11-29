// The editBarAboveFindCheck group of the test page: npm run harness -- --only editBarAboveFindCheck.
import { EditorView } from '@codemirror/view';
import { MAC, SAMPLE_DIR, samplePath } from '../env';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';
import { send } from '../shell/transport';

/** The edit bar of this view shows and has ended its slide in. */
const barIn = (v: EditorView) => {
  const bar = v.dom.querySelector<HTMLElement>('.zb-agentbar');
  return !!bar && !bar.hidden && bar.getAnimations().length === 0;
};

/**
 * The top panels stack as: the notice of a large file, the edit bar of 3.5, and the Find bar right above the text
 * (19.6). On screen and in the page order (so Tab and a screen reader meet them in that order too), also in a narrow
 * pane. Ctrl+F still toggles Find, and Esc in Find gives the focus back to the text while the edit bar stays.
 */
export async function editBarAboveFindCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView; host: HTMLElement; text: string; applyText(text: string, kind: 'agent'): void } | undefined } }).zettelblock;
  const key = (target: EventTarget, k: string, o: KeyboardEventInit = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
  const mod = MAC ? { metaKey: true } : { ctrlKey: true };
  for (const narrow of [false, true]) {
    const id = `above-find-${narrow ? 'narrow' : 'wide'}`;
    const text = `# Notes\n\n${Array.from({ length: 40 }, (_, i) => `Line ${i} with a word.`).join('\n\n')}\n`;
    openDoc(id, text, `C:\\Find\\${id}.md`);
    showDoc(id);
    await settle(() => zb.active()?.text === text);
    const d = zb.active()!;
    const v = d.view;
    if (narrow) d.host.style.right = `${Math.max(0, d.host.getBoundingClientRect().width - 380)}px`;
    v.focus();
    send({ type: 'command', action: 'findReplace' });
    await settle(() => !!v.dom.querySelector('.zb-find-field'));
    d.applyText(d.text.replace('Line 3 ', 'Line 3X'), 'agent');
    await settle(() => barIn(v));
    const bar = v.dom.querySelector<HTMLElement>('.zb-agentbar');
    const find = v.dom.querySelector<HTMLElement>('.zb-find');
    const label = narrow ? 'a narrow pane' : 'a wide pane';
    if (!bar || !find || bar.hidden) {
      check(false, `${label}: the edit bar and the Find bar show`);
      d.host.style.removeProperty('right');
      closeDoc(id);
      continue;
    }
    const b = bar.getBoundingClientRect();
    const f = find.getBoundingClientRect();
    const s = v.scrollDOM.getBoundingClientRect();
    check(b.bottom <= f.top + 0.5 && f.bottom <= s.top + 0.5 && s.top - f.bottom < 12, `${label}: the edit bar is above the Find bar, and Find is right above the text (bar ${b.top.toFixed(0)}-${b.bottom.toFixed(0)}, Find ${f.top.toFixed(0)}-${f.bottom.toFixed(0)}, text ${s.top.toFixed(0)})`);
    // The page order: every control of the bar comes before the first field of Find.
    const focusables = [...v.dom.querySelectorAll<HTMLElement>('button, input')].filter((e) => bar.contains(e) || find.contains(e));
    const firstFind = focusables.findIndex((e) => find.contains(e));
    check(firstFind > 0 && focusables.slice(0, firstFind).every((e) => bar.contains(e)) && focusables.slice(firstFind).every((e) => find.contains(e)), `${label}: Tab and a screen reader meet the edit bar first, then Find`);
    // Esc in Find: Find closes, the focus goes back to the text, the bar stays.
    const field = find.querySelector<HTMLInputElement>('.zb-find-field');
    field?.focus();
    key(field ?? document.body, 'Escape');
    await settle(() => !v.dom.querySelector('.zb-find') && v.hasFocus);
    check(!v.dom.querySelector('.zb-find') && !bar.hidden && v.hasFocus, `${label}: Esc closes Find, the focus is back in the text, and the edit bar stays`);
    // Ctrl+F opens Find under the bar again, and the same chord closes it.
    key(v.contentDOM, 'f', mod);
    await settle(() => !!v.dom.querySelector('.zb-find'));
    const again = v.dom.querySelector<HTMLElement>('.zb-find');
    const ok = !!again && bar.getBoundingClientRect().bottom <= again.getBoundingClientRect().top + 0.5;
    key(document.activeElement ?? v.contentDOM, 'f', mod);
    await settle(() => !v.dom.querySelector('.zb-find'));
    check(ok && !v.dom.querySelector('.zb-find'), `${label}: Ctrl+F opens Find under the edit bar, and Ctrl+F closes it again`);
    d.host.style.removeProperty('right');
    closeDoc(id);
    await settle(() => !document.querySelector(`.zb-view[data-doc-id="${id}"]`));
  }
  // With the notice of a large file: the notice, then the bar, then Find.
  send({ type: 'open', docId: 'above-find-big', text: 'a,b\n1,2\n', path: samplePath('above-big.csv'), dir: SAMPLE_DIR, mode: 'plain', fileType: 'csv', tooLarge: true });
  send({ type: 'show', docId: 'above-find-big' });
  await settle(() => zb.active()?.host.dataset.docId === 'above-find-big');
  const d = zb.active()!;
  d.view.focus();
  send({ type: 'command', action: 'find' });
  await settle(() => !!d.view.dom.querySelector('.zb-find'));
  d.applyText('a,b\n1,3\n', 'agent');
  await settle(() => barIn(d.view));
  const notice = d.view.dom.querySelector<HTMLElement>('.zb-notice');
  const bar = d.view.dom.querySelector<HTMLElement>('.zb-agentbar');
  const find = d.view.dom.querySelector<HTMLElement>('.zb-find');
  check(
    !!notice && !!bar && !!find && notice.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top + 0.5 && bar.getBoundingClientRect().bottom <= find.getBoundingClientRect().top + 0.5,
    'with the notice of a large file: the notice, then the edit bar, then Find',
  );
  send({ type: 'close', docId: 'above-find-big' });
  showDoc('sample');
  await settle(() => !document.querySelector('.zb-view[data-doc-id="above-find-big"]'));
  return out;
}
