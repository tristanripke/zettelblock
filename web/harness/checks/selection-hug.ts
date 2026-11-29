// The selectionHugCheck group of the test page: npm run harness -- --only selectionHugCheck.
import { EditorView } from '@codemirror/view';
import { readZoom } from '../../src/zoom';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';
import { send } from '../shell/transport';

/**
 * The selection highlight hugs the text of each line. A list line first on the page moved the left edge of every selected line to
 * the list indent, and whole lines ran to the right edge of the column, past short hard-wrapped lines.
 */
export async function selectionHugCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const text = [
    '- A list item with a sentence that is long enough to show where the selection of this row ends.',
    '  a continuation line of the item',
    '  - A nested item with a few words',
    '',
    'Paragraph: three short lines that the file keeps as they are,',
    'so each line ends where the author pressed Enter. The selection',
    'hugs the text of each line, also of the last.',
    '',
    'A long soft-wrapped paragraph that goes on and on so that it fills more than one row in the text column, with `inline code` in it and some more words after that to wrap again.',
    '',
    'After.',
    '',
  ].join('\n');
  const id = `selhug-doc-${Date.now() % 100000}`;
  // The page rounds the zoom to a 10 % step.
  const zoomIs = (z: number) => parseFloat(document.documentElement.style.getPropertyValue('--zb-zoom') || '1') === readZoom(z);
  const highlights = (root: HTMLElement) => root.querySelectorAll<HTMLElement>('.zb-selectionLayer .cm-selectionBackground');
  for (const zoom of [1.75, 1]) {
    send({ type: 'settings', zoom });
    openDoc(id, text, `C:\\Sel\\${id}.md`);
    showDoc(id);
    await settle(() => zb.active()?.view.state.doc.toString() === text && zoomIs(zoom));
    const view = zb.active()!.view;
    view.focus();
    view.scrollDOM.scrollTop = 0;
    await settle(() => view.scrollDOM.scrollTop === 0);
    const from = text.indexOf('Paragraph:');
    const to = text.indexOf('After.') - 2;
    view.dispatch({ selection: { anchor: from, head: to } });
    await settle(() => highlights(view.dom).length > 0);
    const boxes = [...view.dom.querySelectorAll<HTMLElement>('.zb-selectionLayer .cm-selectionBackground')].map((b) => b.getBoundingClientRect());
    const lines = [...view.contentDOM.querySelectorAll<HTMLElement>(':scope > .cm-line')].filter((l) => {
      const p = view.posAtDOM(l);
      return p >= from && p < to && l.textContent !== '';
    });
    // The text bounds of each selected line, row by row.
    const textBoxes = lines.flatMap((l) => {
      const r = document.createRange();
      r.selectNodeContents(l);
      return [...r.getClientRects()].filter((x) => x.width > 0);
    });
    const em = parseFloat(getComputedStyle(view.contentDOM).fontSize);
    const fits = boxes.every((b) => {
      const mid = (b.top + b.bottom) / 2;
      const row = textBoxes.filter((t) => mid >= t.top - 2 && mid <= t.bottom + 2);
      if (!row.length) return false;
      const left = Math.min(...row.map((t) => t.left));
      const right = Math.max(...row.map((t) => t.right));
      return b.left >= left - 1 && b.right <= right + em * 0.5;
    });
    const textLeft = Math.min(...textBoxes.map((t) => t.left));
    const hidden = getComputedStyle(view.dom.querySelector<HTMLElement>('.cm-scroller > .cm-selectionLayer')!).display === 'none';
    check(
      boxes.length >= 5 && fits && Math.abs(Math.min(...boxes.map((b) => b.left)) - textLeft) < 1.5 && hidden,
      `zoom ${zoom}: ${boxes.length} highlight boxes, each inside its line's text (left ${Math.round(Math.min(...boxes.map((b) => b.left)))} vs text ${Math.round(textLeft)}, right max ${Math.round(Math.max(...boxes.map((b) => b.right)))} vs column ${Math.round(view.contentDOM.getBoundingClientRect().right)})`,
    );
    // The empty line between the paragraphs gets no box.
    const gapLine = [...view.contentDOM.querySelectorAll<HTMLElement>(':scope > .cm-line')].find((l) => view.posAtDOM(l) === text.indexOf('\n\nA long') + 1);
    const gap = gapLine?.getBoundingClientRect();
    check(!!gap && !boxes.some((b) => b.bottom > gap.top + 2 && b.top < gap.bottom - 2), `zoom ${zoom}: the empty line between paragraphs has no highlight`);
    // A list line: the highlight starts after the bullet.
    view.dispatch({ selection: { anchor: 0, head: text.indexOf('\n\nParagraph:') } });
    await settle();
    const bullet = view.contentDOM.querySelector<HTMLElement>('.cm-list-prefix')?.getBoundingClientRect();
    const listBoxes = [...view.dom.querySelectorAll<HTMLElement>('.zb-selectionLayer .cm-selectionBackground')].map((b) => b.getBoundingClientRect());
    const firstRow = bullet ? listBoxes.filter((b) => b.bottom > bullet.top && b.top < bullet.bottom) : [];
    check(!!bullet && firstRow.length > 0 && firstRow.every((b) => b.left >= bullet.right - 1), `zoom ${zoom}: on a list line the highlight starts after the bullet (${firstRow.map((b) => Math.round(b.left)).join(',')} vs bullet end ${Math.round(bullet?.right ?? 0)})`);
    closeDoc(id);
    await settle();
  }
  send({ type: 'settings', zoom: 1 });
  // Shift+arrow selection in a table cell editor still shows its own highlight.
  const tid = `${id}-cell`;
  const tableText = '| A | B |\n| --- | --- |\n| some words | x |\n';
  const cellSelector = '.cm-table-widget td[data-row="1"][data-col="0"]';
  openDoc(tid, tableText, `C:\\Sel\\${tid}.md`);
  showDoc(tid);
  await settle(() => zb.active()?.view.state.doc.toString() === tableText);
  const tv = zb.active()!.view;
  tv.dispatch({ selection: { anchor: tv.state.doc.length } });
  await settle(() => !!tv.dom.querySelector(cellSelector));
  const td = tv.dom.querySelector<HTMLElement>(cellSelector)!;
  const r = td.getBoundingClientRect();
  td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: r.right - 4, clientY: r.top + r.height / 2, button: 0 }));
  td.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: r.right - 4, clientY: r.top + r.height / 2, button: 0 }));
  await settle(() => !!td.querySelector('.cm-editor'));
  const ed = td.querySelector<HTMLElement>('.cm-editor');
  const cv = ed ? EditorView.findFromDOM(ed) : null;
  cv?.dispatch({ selection: { anchor: 0, head: 4 } });
  await settle(() => !ed || highlights(ed).length > 0);
  // The cell editor draws the highlight that hugs the text too, not CodeMirror's layer.
  const cellSel = ed?.querySelector<HTMLElement>('.zb-selectionLayer .cm-selectionBackground');
  check(
    !!cellSel && getComputedStyle(ed!.querySelector('.zb-selectionLayer')!).display !== 'none' && cellSel.getBoundingClientRect().width > 0 && getComputedStyle(ed!.querySelector('.cm-selectionLayer')!).display === 'none',
    'a selection in a table cell editor shows, in the layer that hugs the text',
  );
  closeDoc(tid);
  await settle();
  return out;
}
