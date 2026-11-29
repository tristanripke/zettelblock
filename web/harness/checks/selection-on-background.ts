// The selectionOnBackgroundCheck group of the test page: npm run harness -- --only selectionOnBackgroundCheck.
import { EditorView } from '@codemirror/view';
import { syntaxTreeAvailable } from '@codemirror/language';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';

/**
 * The selection shows over text with a background of its own (5): a code block line, inline code and a highlight
 * paint over the selection layer, so their selected text carries a mark with the selection color. For each kind
 * the check selects the text and asks the page what lies at a selected glyph: it must be inside such a mark, with
 * the selection color. Also in the editor of a table cell, for part of a block, and nothing with no selection.
 */
export async function selectionOnBackgroundCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const text = [
    '# Selection',
    '',
    'Words with `inline code here` and ==highlighted words== in a line.',
    '',
    '```powershell',
    'Get-ChildItem -Recurse "Notes"',
    '```',
    '',
    '```',
    'a fence with no language',
    '```',
    '',
    '    an indented code line',
    '',
    '| Key | Value |',
    '| --- | --- |',
    '| one | cell with `cell code` in it |',
    '',
    'The end.',
    '',
  ].join('\n');
  openDoc('sel-bg', text, 'C:\\Sel\\background.md');
  showDoc('sel-bg');
  // The tab shows the text, parsed to its end, and the table is drawn.
  await settle(() => {
    const v = zb.active()?.view;
    return v?.state.doc.toString() === text && syntaxTreeAvailable(v.state, v.state.doc.length) && !!v.dom.querySelector('.cm-table-widget td');
  });
  const view = zb.active()!.view;
  const selectionColor = getComputedStyle(view.dom).getPropertyValue('--selection').trim();
  /** The mark at the middle of the first glyph of `needle` in `root`, when it has the selection color. */
  const markAt = (root: HTMLElement, needle: string) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent?.indexOf(needle) ?? -1;
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + 1);
      const box = r.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      const mark = hit?.closest<HTMLElement>('.zb-selected-on-bg');
      return { found: true, ok: !!mark && getComputedStyle(mark).backgroundColor.replace(/\s/g, '') === selectionColor.replace(/\s/g, '') };
    }
    return { found: false, ok: false };
  };
  view.focus();
  view.dispatch({ selection: { anchor: text.indexOf('The end.') } });
  await settle();
  check(!view.contentDOM.querySelector('.zb-selected-on-bg'), 'with no selection, no text has a selection mark');

  view.dispatch({ selection: { anchor: 0, head: text.length } });
  await settle();
  const kinds: [string, string][] = [
    ['a code block line', 'Get-ChildItem'],
    ['a code block with no language', 'a fence with'],
    ['an indented code line', 'an indented'],
    ['inline code', 'inline code here'],
    ['a highlight', 'highlighted words'],
  ];
  const bad = kinds.filter(([, needle]) => !markAt(view.contentDOM, needle).ok).map(([name]) => name);
  check(bad.length === 0, `Ctrl+A: the selection color shows over ${kinds.map(([n]) => n).join(', ')}${bad.length ? ` (missing: ${bad.join(', ')})` : ''}`);

  // Part of a code line: only the selected part has the mark.
  const from = text.indexOf('-Recurse');
  view.dispatch({ selection: { anchor: from, head: from + '-Recurse'.length } });
  await settle();
  check(markAt(view.contentDOM, 'Recurse').ok && !markAt(view.contentDOM, 'Get-ChildItem').ok, 'a selection inside a code line marks only the selected text');

  // The editor of a table cell: inline code there.
  const td = [...view.dom.querySelectorAll<HTMLElement>('.cm-table-widget td')].find((c) => c.textContent?.includes('cell'));
  if (td) {
    const b = td.getBoundingClientRect();
    td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.top + b.height / 2, button: 0 }));
    td.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.top + b.height / 2, button: 0 }));
    await settle(() => !!td.querySelector('.cm-editor'));
    const ed = td.querySelector<HTMLElement>('.cm-editor');
    const cv = ed ? EditorView.findFromDOM(ed) : null;
    cv?.dispatch({ selection: { anchor: 0, head: cv.state.doc.length } });
    await settle();
    check(!!ed && markAt(ed, 'cell code').ok, 'in the editor of a table cell, the selection color shows over inline code');
    cv?.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  } else check(false, 'the table cell is there');
  closeDoc('sel-bg');
  await settle();
  return out;
}
