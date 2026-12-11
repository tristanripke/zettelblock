// The agentUndoCheck group of the test page: npm run harness -- --only agentUndoCheck.
import type { EditorView } from '@codemirror/view';
import { EMBED, MAC } from '../env';
import { $, type EditorViewLike } from '../kit';
import { settle, showDoc, view } from '../shell/tabs';
import { request, send } from '../shell/transport';
import { firstStartBar } from '../shell/window';

export async function agentUndoCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorViewLike & { state: { doc: { toString(): string } } } } | null } }).zettelblock;
  const done = () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    if (!EMBED) $('shell-test').textContent = out.join('\n');
    return out;
  };
  if (firstStartBar()?.isShown) document.querySelector<HTMLElement>('.zb-fs-close')?.click();
  showDoc('notes');
  await settle(() => !!zb.active()?.view.dom.closest('.zb-view[data-doc-id="notes"]'));
  const view = zb.active()?.view;
  if (!view) {
    check(false, 'the notes tab shows');
    return done();
  }
  const text = () => view.state.doc.toString();
  // CodeMirror's own Ctrl+Z (Cmd+Z) follows the real browser platform, not the platform preset of this page.
  const realMac = /Mac/.test(navigator.platform);
  const userUndo = () =>
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: !realMac, metaKey: realMac, bubbles: true, cancelable: true }));
  const chord = (shift: boolean) =>
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: shift ? 'Z' : 'z', code: 'KeyZ', ctrlKey: !MAC, metaKey: MAC, altKey: true, shiftKey: shift, bubbles: true, cancelable: true }));
  const bar = () => view.dom.querySelector<HTMLElement>('.zb-agentbar');
  const t0 = text();

  // An agent edit, then a user edit elsewhere: Undo agent change keeps the user edit.
  await request('insert', { text: 'AGENT LINE\n', at: 'end' }, 'notes');
  await settle(() => text() === t0 + 'AGENT LINE\n' && !!bar() && !bar()!.hidden);
  check(text() === t0 + 'AGENT LINE\n', 'the agent edit arrives');
  check(!!bar() && !bar()!.hidden && /An agent changed this file at/.test(bar()!.textContent ?? ''), 'the edit bar names the agent change: ' + (bar()?.textContent ?? ''));
  view.dispatch({ changes: { from: 0, insert: 'USER ' } });
  chord(false);
  await settle(() => text() === 'USER ' + t0);
  check(text() === 'USER ' + t0, 'Ctrl+Alt+Z takes back the agent edit and keeps the user edit');
  check(/Took back the agent change/.test(bar()?.textContent ?? ''), 'the bar says what it took back');
  chord(true);
  await settle(() => text() === 'USER ' + t0 + 'AGENT LINE\n');
  check(text() === 'USER ' + t0 + 'AGENT LINE\n', 'Ctrl+Alt+Shift+Z does it again');

  // The user's own Ctrl+Z undoes only the user's edits.
  userUndo();
  await settle(() => text() === t0 + 'AGENT LINE\n');
  check(text() === t0 + 'AGENT LINE\n', "Ctrl+Z undoes the user's edit and leaves the agent edit");

  // A conflict: the user changes the agent's text, and the command opens the History list instead.
  await request('replace', { oldText: 'AGENT LINE', newText: 'AGENT WROTE THIS' }, 'notes');
  await settle(() => text().includes('AGENT WROTE THIS'));
  const at = text().indexOf('WROTE');
  view.dispatch({ changes: { from: at, to: at + 5, insert: 'TYPED' } });
  chord(false);
  await settle(() => !!document.querySelector('.zb-history-item'));
  const popup = document.querySelector('.zb-history');
  check(!!popup && /cannot be undone on its own/.test(popup.querySelector('.zb-history-note')?.textContent ?? ''), 'a conflict opens the History list with a note');
  const items = [...document.querySelectorAll<HTMLElement>('.zb-history-item')];
  check(items.length >= 2 && document.activeElement === items[0], `the History list shows the rounds, newest first, with the focus on it (${items.length})`);
  check(/^\+ .*AGENT WROTE THIS/m.test(document.querySelector('.zb-history-lines')?.textContent ?? ''), 'the diff shows the added line');

  // Restore puts back the text from before the newest round, and Ctrl+Z takes the restore back.
  const beforeRestore = text();
  document.querySelector<HTMLButtonElement>('[data-fk="history:restore"]')!.click();
  await settle(() => !document.querySelector('.zb-history') && text() === t0 + 'AGENT LINE\n');
  check(!document.querySelector('.zb-history') && text() === t0 + 'AGENT LINE\n', 'Restore puts back the text from before that round');
  check(/Restored the text from before/.test(bar()?.textContent ?? ''), 'the bar says how to take the restore back');
  userUndo();
  await settle(() => text() === beforeRestore);
  check(text() === beforeRestore, 'Ctrl+Z takes the restore back');

  // A change on disk counts as an outside change.
  const t1 = text();
  send({ type: 'external', docId: 'notes', text: t1 + 'FROM DISK\n' });
  await settle(() => /A program on disk changed this file/.test(bar()?.textContent ?? ''));
  check(/A program on disk changed this file/.test(bar()?.textContent ?? ''), 'a change on disk shows in the bar');
  check(text() === t1 + 'FROM DISK\n', 'the disk text merges in once: a line that the page and the disk both hold shows once');
  chord(false);
  await settle(() => text() === t1);
  check(text() === t1, 'Undo agent change takes back a change on disk too');

  // The close button hides the bar until the next outside change.
  bar()?.querySelector<HTMLButtonElement>('[data-fk="agentbar:close"]')?.click();
  // The bar slides up first (3.5), and hides at the end of the slide.
  await settle(() => !!bar()?.hidden);
  check(!!bar()?.hidden, 'the close button hides the bar');

  // The view after Undo agent change (3.5, the scroll rule of section 5): it stays where it is when the changed text is
  // in view, and it centres the changed text when it is not.
  const cm = view as unknown as EditorView;
  const scroller = cm.scrollDOM;
  const long = Array.from({ length: 120 }, (_v, i) => `Paragraph ${i + 1} with a few words of text.`).join('\n\n') + '\n';
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: long }, selection: { anchor: 0 } });
  await settle();
  scroller.scrollTop = 1500;
  await settle();
  const inView = (needle: string) => {
    const at = cm.coordsAtPos(text().indexOf(needle));
    const box = scroller.getBoundingClientRect();
    return !!at && at.top >= box.top && at.bottom <= box.bottom;
  };
  const middle = cm.lineBlockAtHeight(scroller.scrollTop + scroller.clientHeight / 2);
  const seen = cm.state.sliceDoc(middle.from, middle.to);
  await request('replace', { oldText: seen, newText: seen.replace('with a few words', 'rewritten by an agent') }, 'notes');
  await settle(() => text().includes('rewritten by an agent'));
  const top = scroller.scrollTop;
  chord(false);
  await settle(() => !text().includes('rewritten by an agent'));
  await settle();
  check(
    Math.abs(scroller.scrollTop - top) < 1 && inView(seen),
    `Undo agent change of a text in view leaves the view where it is (scroll ${Math.round(top)} to ${Math.round(scroller.scrollTop)} px)`,
  );
  const far = 'Paragraph 110 with a few words of text.';
  await request('replace', { oldText: far, newText: 'Paragraph 110 rewritten by an agent.' }, 'notes');
  await settle(() => text().includes('Paragraph 110 rewritten'));
  check(!inView('Paragraph 110 rewritten'), 'the second agent change lands out of view');
  chord(false);
  await settle(() => text().includes(far));
  await settle();
  const b = scroller.getBoundingClientRect();
  const c = cm.coordsAtPos(text().indexOf(far));
  check(
    inView(far) && !!c && Math.abs((c.top + c.bottom) / 2 - (b.top + b.bottom) / 2) < b.height / 4,
    `Undo agent change of a text out of view brings it to the middle of the view (scroll ${Math.round(top)} to ${Math.round(scroller.scrollTop)} px)`,
  );

  // Put the tab back as it was, for the other checks.
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: t0 } });
  return done();
}
