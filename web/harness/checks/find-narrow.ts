// The findNarrowCheck group of the test page: npm run harness -- --only findNarrowCheck.
import { EditorView } from '@codemirror/view';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';
import { send } from '../shell/transport';

/**
 * The Find bar in a narrow pane (19.6): the query never runs under the match count, and nothing sticks out of the
 * card. From a wide pane down to the smallest pane (170 px), with Find and replace open and a long query: the field
 * keeps room for a few letters and ends before the count, the count shows whole inside its box, and the fields keep
 * their names for screen readers when the labels give way. A wide pane keeps the labels.
 */
export async function findNarrowCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView; host: HTMLElement } | undefined } }).zettelblock;
  const text = `# Notes\n\n${Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1} with some ordinary words in it.`).join('\n\n')}\n`;
  const bad: string[] = [];
  let wideLabels = false;
  for (const width of [0, 420, 300, 170]) {
    const id = `find-narrow-${width || 'wide'}`;
    openDoc(id, text, `C:\\Find\\${id}.md`);
    showDoc(id);
    await settle(() => zb.active()?.view.state.doc.toString() === text);
    const d = zb.active()!;
    const v = d.view;
    if (width) d.host.style.right = `${Math.max(0, d.host.getBoundingClientRect().width - width)}px`;
    // The pane has its new width.
    await settle();
    v.focus();
    send({ type: 'command', action: 'findReplace' });
    await settle(() => v.dom.querySelectorAll('.zb-find-field').length === 2 && !!v.dom.querySelector('.zb-find-count'));
    const card = v.dom.querySelector<HTMLElement>('.zb-find');
    const [field, replace] = [...v.dom.querySelectorAll<HTMLInputElement>('.zb-find-field')];
    const count = v.dom.querySelector<HTMLElement>('.zb-find-count');
    const name = width ? `${width} px` : 'wide';
    if (!card || !field || !replace || !count) {
      bad.push(`${name}: the Find bar is not there`);
    } else {
      field.value = 'some ordinary words in it';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await settle(() => !!count.textContent);
      const f = field.getBoundingClientRect();
      const c = count.getBoundingClientRect();
      const box = field.closest('.zb-find-box')!.getBoundingClientRect();
      const cb = card.getBoundingClientRect();
      const outside = [...card.querySelectorAll<HTMLElement>('*')].some((e) => e.getClientRects().length > 0 && (e.getBoundingClientRect().right > cb.right + 0.5 || e.getBoundingClientRect().left < cb.left - 0.5));
      if (!count.textContent) bad.push(`${name}: no count`);
      if (f.right > c.left + 0.5) bad.push(`${name}: the field ends at ${f.right.toFixed(0)}, under the count at ${c.left.toFixed(0)}`);
      if (f.width < 40) bad.push(`${name}: the field is ${f.width.toFixed(0)} px wide`);
      if (c.right > box.right + 0.5 || count.scrollWidth > count.clientWidth + 1) bad.push(`${name}: the count "${count.textContent}" does not fit`);
      if (outside) bad.push(`${name}: a part sticks out of the card`);
      if (!field.getAttribute('aria-label') || !replace.getAttribute('aria-label')) bad.push(`${name}: a field has no name`);
      if (!width) wideLabels = [...card.querySelectorAll('.zb-find-label')].filter((l) => l.getClientRects().length > 0).length === 2;
    }
    v.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    d.host.style.removeProperty('right');
    closeDoc(id);
    await settle(() => !document.querySelector(`.zb-view[data-doc-id="${id}"]`));
  }
  check(bad.length === 0, `wide, 420, 300 and 170 px, Find and replace with a long query: the query ends before the count, the count shows whole, and nothing sticks out${bad.length ? ` (${bad.slice(0, 4).join(', ')})` : ''}`);
  check(wideLabels, 'a wide pane keeps the labels Find and Replace');
  return out;
}
