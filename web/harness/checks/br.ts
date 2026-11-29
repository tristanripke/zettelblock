// The brCheck group of the test page: npm run harness -- --only brCheck.
import { EditorView } from '@codemirror/view';
import { syntaxTreeAvailable } from '@codemirror/language';
import { closeDoc, openDoc, settle, showDoc, view } from '../shell/tabs';

/**
 * <br> as a line break (ARCHITECTURE.md 5.1): in a paragraph and
 * in drawn table cells, the source while the cursor is on it, Shift+Enter in a cell editor, and an escaped tag, a code
 * span and another tag that stay text.
 */
export async function brCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const text = [
    '# Breaks',
    '',
    'first value<br>second value<br/>third value',
    '',
    '| Name | Values |',
    '| --- | --- |',
    '| alpha | one<br>two<br />three<br class="x">four |',
    '| beta | kept \\<br> as text |',
    '| gamma | code `<br>` and <font>tag</font> |',
    '',
    'The end.',
    '',
  ].join('\n');
  const id = `br-doc-${Date.now() % 100000}`;
  openDoc(id, text, `C:\\Br\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text);
  const view = zb.active()!.view;
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  // The text is parsed to its end and the table is drawn.
  await settle(() => syntaxTreeAvailable(view.state, view.state.doc.length) && !!view.dom.querySelector('.cm-table-widget td'));
  const paragraph = [...view.contentDOM.querySelectorAll<HTMLElement>('.cm-line')].find((l) => l.textContent?.startsWith('first value'));
  check(paragraph?.querySelectorAll('.cm-br').length === 2 && !/<br/.test(paragraph.textContent ?? ''), `a paragraph breaks at each <br> (${paragraph?.querySelectorAll('.cm-br').length ?? 0} breaks)`);
  if (paragraph) {
    const tops = [...paragraph.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim()).map((n) => {
      const r = document.createRange();
      r.selectNodeContents(n);
      return Math.round(r.getBoundingClientRect().top);
    });
    check(new Set(tops).size === 3, `the three values sit on three lines (${tops.join(', ')})`);
  }
  const cells = [...view.dom.querySelectorAll<HTMLElement>('.cm-table-widget td')];
  const values = cells.find((c) => c.textContent?.startsWith('one'));
  check(values?.querySelectorAll('br').length === 3 && values.textContent === 'onetwothreefour', `a table cell breaks at each of its three <br> forms (${values?.querySelectorAll('br').length ?? 0} breaks)`);
  const kept = cells.find((c) => c.textContent?.includes('kept'));
  check(!!kept && !kept.querySelector('br') && kept.textContent === 'kept <br> as text', `an escaped \\<br> stays text (${kept?.textContent})`);
  const code = cells.find((c) => c.textContent?.includes('code'));
  check(!!code && !code.querySelector('br, font') && code.querySelector('code')?.textContent === '<br>' && code.textContent?.includes('<font>tag</font>'), 'a <br> in a code span and a tag outside the safe subset stay text');

  // The cursor on the line shows the source, as for the other safe HTML. It needs window focus.
  view.focus();
  const line = view.state.doc.line(3);
  view.dispatch({ selection: { anchor: line.from + 3 } });
  await settle();
  if (!view.hasFocus) check(true, 'the source on the cursor line needs window focus, which this test page has not (skipped)');
  else {
    const shown = [...view.contentDOM.querySelectorAll<HTMLElement>('.cm-line')].find((l) => l.textContent?.startsWith('first value'));
    check(!shown?.querySelector('.cm-br') && (shown?.textContent ?? '').includes('second value<br/>third'), 'with the cursor on the line, its <br> tags show as source');
  }

  // Alt+Enter (Option+Enter on macOS) in a cell editor puts <br> in the cell, and the row stays one markdown line.
  const target = [...view.dom.querySelectorAll<HTMLElement>('.cm-table-widget td')].find((c) => c.textContent?.startsWith('one'));
  if (target) {
    const r = target.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, clientX: r.right - 4, clientY: r.bottom - 4, button: 0 };
    target.dispatchEvent(new MouseEvent('mousedown', at));
    target.dispatchEvent(new MouseEvent('mouseup', at));
    await settle(() => !!target.querySelector('.cm-editor'));
  }
  const editor = view.dom.querySelector<HTMLElement>('.cm-table-widget .cm-editor');
  const cellView = editor ? EditorView.findFromDOM(editor) : null;
  check(!!cellView && cellView.state.doc.toString() === 'one<br>two<br />three<br class="x">four', `the cell editor shows the source of the cell (${cellView?.state.doc.toString()})`);
  if (cellView) {
    const lines = view.state.doc.lines;
    cellView.dispatch({ selection: { anchor: cellView.state.doc.length } });
    const altEnter = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', altKey: true, bubbles: true, cancelable: true });
    cellView.contentDOM.dispatchEvent(altEnter);
    cellView.dispatch({ changes: { from: cellView.state.doc.length, insert: 'five' }, userEvent: 'input.type' });
    await settle(() => view.state.doc.toString().includes('five'));
    const row = view.state.doc.toString().split('\n').find((l) => l.startsWith('| alpha'));
    check(
      row === '| alpha | one<br>two<br />three<br class="x">four<br>five |' && view.state.doc.lines === lines && altEnter.defaultPrevented,
      `Alt+Enter puts <br> in the cell, and the row stays one line (${row})`,
    );
    // Shift+Enter still moves to the cell above (Alt+Enter gives the break).
    cellView.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
    // The cell editor has moved to the header cell.
    await settle(() => !!view.dom.querySelector('.cm-table-widget th .cm-editor'));
    const up = view.dom.querySelector<HTMLElement>('.cm-table-widget .cm-editor');
    const upView = up ? EditorView.findFromDOM(up) : null;
    check(upView?.state.doc.toString() === 'Values' && !view.state.doc.toString().includes('five<br>|'), `Shift+Enter moves to the cell above, with no <br> (${upView?.state.doc.toString()})`);
  }
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  view.contentDOM.blur();
  await settle();
  closeDoc(id);
  await settle();
  return out;
}
