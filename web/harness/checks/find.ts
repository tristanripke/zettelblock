// The findCheck group of the test page: npm run harness -- --only findCheck.
import { EMBED, MAC, NO_HOST } from '../env';
import { $, type EditorViewLike } from '../kit';
import { settle, showDoc, view } from '../shell/tabs';

/** The Find card (13.1): find only, find and replace, the toggle rule of the chords, icons, Esc. */
export async function findCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorViewLike } | null } }).zettelblock;
  const mod = MAC ? { metaKey: true } : { ctrlKey: true };
  const modName = MAC ? 'Cmd' : 'Ctrl';
  const findKey = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', bubbles: true, cancelable: true, ...mod }));
  const replaceKey = () =>
    window.dispatchEvent(
      new KeyboardEvent('keydown', MAC ? { key: 'f', code: 'KeyF', metaKey: true, altKey: true, bubbles: true, cancelable: true } : { key: 'h', code: 'KeyH', ctrlKey: true, bubbles: true, cancelable: true }),
    );
  // Real visibility, not the hidden attribute: a CSS rule could show a row that has [hidden], so the check reads the layout.
  const shown = (sel: string) => {
    const e = q(sel);
    return !!e && e.getClientRects().length > 0;
  };
  const done = () => {
    if (!EMBED) $('shell-test').textContent = out.join('\n');
    return out;
  };
  if (NO_HOST) {
    check(true, 'no host: skipped');
    return done();
  }
  showDoc('sample');
  await settle(() => !!zb.active()?.view.dom.closest('.zb-view[data-doc-id="sample"]'));
  const view = zb.active()?.view;
  if (!view) {
    check(false, 'the sample tab shows');
    return done();
  }
  view.dispatch({ selection: { anchor: 0 } });
  (view.contentDOM as HTMLElement).focus();

  findKey();
  await settle(() => !!q('.zb-find'));
  const bar = q('.is-active .zb-find') ?? q('.zb-find');
  const find = bar?.querySelector<HTMLInputElement>('input[aria-label="Find"]');
  const replace = bar?.querySelector<HTMLInputElement>('input[aria-label="Replace"]');
  const countText = () => bar!.querySelector('.zb-find-count')?.textContent ?? '';
  check(!!bar && shown('.zb-find input[aria-label="Find"]') && !shown('.zb-find input[aria-label="Replace"]'), `${modName}+F opens Find: the find row only`);
  check(document.activeElement === find, 'the Find field has the focus');
  const vb = view.dom.getBoundingClientRect();
  const bb = bar!.getBoundingClientRect();
  const cb = view.contentDOM.getBoundingClientRect();
  check(bb.top - vb.top < 20 && Math.abs(bb.left - cb.left) <= 8 && Math.abs(bb.width - cb.width) <= 12, 'the card sits at the top, in the text column');
  const labels = [...bar!.querySelectorAll('.zb-find-label')].map((l) => l.textContent).join(', ');
  check(labels === 'Find, Replace' && !find?.placeholder, 'the rows have the labels "Find" and "Replace"');
  find!.value = 'the';
  find!.dispatchEvent(new Event('input'));
  await settle(() => !!countText());
  const count = countText();
  check(/^1 of \d+$/.test(count) && view.dom.querySelectorAll('.cm-searchMatch').length > 1, `typing finds and counts: ${count}`);
  find!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await settle(() => /^2 of /.test(countText()));
  check(/^2 of /.test(bar!.querySelector('.zb-find-count')?.textContent ?? ''), 'Enter goes to the next match');
  find!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
  await settle(() => /^1 of /.test(countText()));
  check(/^1 of /.test(bar!.querySelector('.zb-find-count')?.textContent ?? ''), 'Shift+Enter goes back');
  const caseBtn = bar!.querySelector<HTMLButtonElement>('button[title="Match case"]')!;
  caseBtn.click();
  await settle(() => caseBtn.getAttribute('aria-pressed') === 'true');
  check(caseBtn.getAttribute('aria-pressed') === 'true', 'the Match case toggle turns on');
  caseBtn.click();

  replaceKey();
  await settle(() => shown('.zb-find input[aria-label="Replace"]'));
  check(shown('.zb-find input[aria-label="Replace"]') && document.activeElement === replace, `${MAC ? 'Cmd+Option+F' : 'Ctrl+H'} on the find bar adds the Replace row and focuses it`);
  const fw = bar!.querySelectorAll<HTMLElement>('.zb-find-box');
  check(fw.length === 2 && Math.abs(fw[0].getBoundingClientRect().width - fw[1].getBoundingClientRect().width) < 1 && fw[1].getClientRects().length > 0, 'the Replace row shows, and both fields have the same width');
  const rows = [...bar!.querySelectorAll<HTMLElement>('.zb-find-row')].map((r) => r.getBoundingClientRect().top);
  check(rows[0] < rows[1], 'the Find row is above the Replace row');
  const repBtn = bar!.querySelector<HTMLButtonElement>('.zb-find-replace');
  const allBtn = bar!.querySelector<HTMLButtonElement>('.zb-find-replace-all');
  check(!!repBtn?.querySelector('svg') && repBtn.title === 'Replace (Enter)' && allBtn?.title === `Replace all (${modName}+Enter)`, 'Replace is a swap icon, and the tooltips name the keys');
  replace!.value = 'THE';
  replace!.dispatchEvent(new Event('input'));
  const before = (view.state.doc.toString().match(/THE/g) || []).length;
  repBtn!.click();
  await settle(() => (view.state.doc.toString().match(/THE/g) || []).length !== before);
  check((view.state.doc.toString().match(/THE/g) || []).length === before + 1, 'Replace changes one match');
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: view.state.doc.toString().replace(/THE/g, 'the') } });

  replaceKey();
  await settle(() => !q('.zb-find'));
  check(!q('.zb-find') && document.activeElement === view.contentDOM, 'the same chord again closes the bar and returns to the text');
  replaceKey();
  await settle(() => shown('.zb-find input[aria-label="Replace"]'));
  findKey();
  await settle(() => !!q('.zb-find') && !shown('.zb-find input[aria-label="Replace"]'));
  check(!!q('.zb-find') && !shown('.zb-find input[aria-label="Replace"]'), `${modName}+F on find and replace goes back to find only`);
  findKey();
  await settle(() => !q('.zb-find'));
  check(!q('.zb-find'), `${modName}+F again closes the bar`);
  findKey();
  await settle(() => !!q('.zb-find input[aria-label="Find"]'));
  q<HTMLInputElement>('.zb-find input[aria-label="Find"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settle(() => !q('.zb-find'));
  check(!q('.zb-find') && document.activeElement === view.contentDOM, 'Esc closes the bar and returns to the text');
  return done();
}
