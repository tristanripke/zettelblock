// The viewPlaceCheck group of the test page: npm run harness -- --only viewPlaceCheck.
import { EditorView } from '@codemirror/view';
import { captureViewState, type ViewState } from '../../src/viewstate';
import { closeDoc, openDoc, setViewMode, settle, showDoc } from '../shell/tabs';

/**
 * The place in a document, with real layout (ARCHITECTURE.md 15 and 17.3). A tab that opens with a stored view state
 * shows the same first line at the same offset, with the same cursor, in the markdown and the plain text view. A
 * switch of the view mode keeps the first visible line and its offset, both ways.
 */
export async function viewPlaceCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { docs: Map<string, { view: EditorView; host: HTMLElement }> } }).zettelblock;
  const viewOf = (id: string) => zb.docs.get(id)?.view;
  const place = (s: ViewState | null) => (s ? `line ${s.topLine} at ${s.topOffset} px, cursor ${s.anchor.line}:${s.anchor.column} to ${s.head.line}:${s.head.column}` : 'no view');
  const sameTop = (a: ViewState, b: ViewState) => a.topLine === b.topLine && Math.abs(a.topOffset - b.topOffset) <= 1;
  const same = (a: ViewState, b: ViewState) =>
    sameTop(a, b) && a.anchor.line === b.anchor.line && a.anchor.column === b.anchor.column && a.head.line === b.head.line && a.head.column === b.head.column;
  /** The view state once it stays the same over two polls: the editor measures new lines over a few frames. */
  const steady = async (id: string) => {
    let last = '';
    await settle(() => {
      const v = viewOf(id);
      const now = v ? JSON.stringify(captureViewState(v)) : '';
      const ok = now !== '' && now === last;
      last = now;
      return ok;
    });
    const v = viewOf(id);
    return v ? captureViewState(v) : null;
  };
  // Headings every ten blocks, so that the markdown and the plain text view give the lines different heights.
  const text = `# Place\n\n${Array.from({ length: 200 }, (_, i) => (i % 10 === 0 ? `## Part ${i / 10}` : `Line ${i} with some words of text in it.`)).join('\n\n')}\n`;
  const stamp = Date.now() % 100000;

  for (const mode of ['markdown', 'plain'] as const) {
    const id = `place-${mode}-${stamp}`;
    const path = `C:\\Place\\${id}.md`;
    openDoc(id, text, path, mode);
    showDoc(id);
    await settle(() => viewOf(id)?.state.doc.toString() === text);
    const v = viewOf(id)!;
    // A place deep in the text: the block of "Line 123" at the top with 7 px of it above the edge, and a selection in it.
    const pos = text.indexOf('Line 123 ');
    v.focus();
    v.dispatch({ selection: { anchor: pos + 3, head: pos + 9 }, effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: -7 }) });
    const before = await steady(id);
    if (!before || before.topLine < 100 || before.topOffset < 1) {
      check(false, `${mode}: the view scrolls deep into the text first (${place(before)})`);
      closeDoc(id);
      continue;
    }
    // A restart of the tab: close it, and open it again with the view state that the Shell stored.
    closeDoc(id);
    await settle(() => !viewOf(id));
    openDoc(id, text, path, mode, before);
    showDoc(id);
    let after: ViewState | null = null;
    const restored = await settle(() => {
      const w = viewOf(id);
      if (!w || w.state.doc.length !== text.length) return false;
      after = captureViewState(w);
      return same(before, after);
    });
    check(restored, `${mode}: a reopened tab shows the stored place again (${place(before)}, now ${place(after)})`);

    // A switch of the view mode, there and back.
    const other = mode === 'markdown' ? 'plain' : 'markdown';
    for (const next of [other, mode] as const) {
      const start = await steady(id);
      setViewMode(next, id);
      let now: ViewState | null = null;
      const kept = await settle(() => {
        const w = viewOf(id);
        if (!w || zb.docs.get(id)?.host.dataset.mode !== next) return false;
        now = captureViewState(w);
        return !!start && sameTop(start, now);
      });
      check(kept, `${mode}, switched to ${next}: the first visible line stays (${place(start)}, now ${place(now)})`);
    }
    closeDoc(id);
    await settle(() => !viewOf(id));
  }

  // A switch of the view mode while the tab does not show (the "View as" menu of another tab). The editor cannot
  // measure a hidden view, so only the restore after the switch keeps the place. Tall tables above the first line
  // make the markdown and the plain text view far apart in height.
  const tables = `# Tables\n\n${Array.from({ length: 30 }, (_, i) => `## Part ${i}\n\n| a | b |\n| --- | --- |\n${Array.from({ length: 8 }, (_, r) => `| row ${r} | value ${r} of part ${i} |`).join('\n')}\n\nLine ${i} after the table.`).join('\n\n')}\n`;
  const hid = `place-hidden-${stamp}`;
  openDoc(hid, tables, `C:\\Place\\${hid}.md`, 'markdown');
  showDoc(hid);
  await settle(() => viewOf(hid)?.state.doc.toString() === tables);
  const pos = tables.indexOf('Line 20 after');
  viewOf(hid)!.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: -3 }) });
  const deep = await steady(hid);
  const ready = !!deep && deep.topLine > 100 && deep.topOffset >= 1;
  if (!ready) check(false, `a hidden tab: the view scrolls deep into the text first (${place(deep)})`);
  for (const next of ready ? (['plain', 'markdown'] as const) : []) {
    const start = await steady(hid);
    showDoc('sample');
    await settle(() => !zb.docs.get(hid)?.host.classList.contains('is-active'));
    setViewMode(next, hid);
    await settle(() => zb.docs.get(hid)?.host.dataset.mode === next);
    showDoc(hid);
    let now: ViewState | null = null;
    const kept = await settle(() => {
      const w = viewOf(hid);
      if (!w) return false;
      now = captureViewState(w);
      return !!start && sameTop(start, now);
    });
    check(kept, `a hidden tab switched to ${next} shows the same first line (${place(start)}, now ${place(now)})`);
  }
  closeDoc(hid);
  await settle(() => !viewOf(hid));
  showDoc('sample');
  await settle();
  return out;
}
