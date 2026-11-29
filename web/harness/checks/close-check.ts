// The closeCheckCheck group of the test page: npm run harness -- --only closeCheckCheck.
import type { EditorView } from '@codemirror/view';
import { CATALOGS } from '../../src/i18n';
import { ui } from '../../src/ui/store';
import { samplePath } from '../env';
import { $ } from '../kit';
import { active, closeTabCalls, order } from '../shell/state';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';
import { send } from '../shell/transport';

/**
 * The dialog of a close that found a change on disk (ARCHITECTURE.md 3.3). The Shell sends the change with the reason
 * close, and the page merges it and asks, with the change in view. Keep open is the main answer and the answer of
 * Esc, and it shows the tab. Close anyway asks the Shell again to close it. Each tab gets its own dialog, one at a
 * time, and a later change of the tab refreshes its dialog.
 */
export async function closeCheckCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { docs: Map<string, { view: EditorView }> } }).zettelblock;
  const en = CATALOGS.en ?? {};
  const dialog = () => document.querySelector('.zb-dialog .zb-closecheck')?.closest<HTMLElement>('.zb-dialog') ?? null;
  const dialogs = () => document.querySelectorAll('.zb-dialog .zb-closecheck').length;
  const title = () => dialog()?.querySelector('.zb-dialog-title')?.textContent ?? '';
  const diff = () => dialog()?.querySelector<HTMLElement>('.zb-history-diff') ?? null;
  const button = (choice: string) => dialog()?.querySelector<HTMLButtonElement>(`.zb-dialog-button[data-choice="${choice}"]`) ?? null;
  const titleFor = (id: string) => (en['ui.closecheck.title'] ?? '{name} was edited').replace('{name}', `${id}.md`);
  const textOf = (id: string) => zb.docs.get(id)?.view.state.doc.toString() ?? '';
  const esc = () => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  const base = (id: string) => `# ${id}\n\nFirst line.\n\nSecond line.\n\nThird line.\n`;
  const stamp = Date.now() % 100000;
  const opened: string[] = [];
  /** A tab of its own with a file, so the changes of one case never meet those of another. */
  const open = async (name: string, show = true) => {
    const id = `close-${name}-${stamp}`;
    openDoc(id, base(id), samplePath(`${id}.md`));
    opened.push(id);
    if (show) showDoc(id);
    await settle(() => textOf(id) === base(id));
    return id;
  };
  /** Replace the first `old` in the editor text of `id`, as the user types it. */
  const type = (id: string, old: string, text: string) => {
    const at = textOf(id).indexOf(old);
    zb.docs.get(id)!.view.dispatch({ changes: { from: at, to: at + old.length, insert: text } });
  };
  /** The Shell found a change on disk when the user closed the tab: it sends the change with the reason close. */
  const closeFound = (id: string, text: string) => send({ type: 'external', docId: id, text, reason: 'close' });

  // 1. One tab with an unsaved edit elsewhere.
  const a = await open('one');
  type(a, 'First line.', 'First line, edited.');
  closeFound(a, `${base(a)}\nAdded on disk.\n`);
  await settle(() => !!dialog());
  check(!!dialog() && title() === titleFor(a), `one tab: the dialog asks, with the file name in the title (${title()})`);
  check(/Added on disk\./.test(diff()?.textContent ?? ''), 'the diff shows the added line');
  check(diff()?.getAttribute('role') === 'region' && !!diff()?.getAttribute('aria-label'), 'the diff is a named region');
  check(textOf(a).includes('First line, edited.') && textOf(a).includes('Added on disk.'), 'the editor holds the merged text: the user edit and the change on disk');
  check(!!button('keepOpen')?.classList.contains('primary') && document.activeElement === button('keepOpen'), 'the focus is on Keep open, the main answer');

  // 2. Esc keeps the tab.
  const calls = closeTabCalls.length;
  esc();
  await settle(() => !dialog());
  check(!dialog() && order.includes(a) && active === a && ui.tabs.activeTabId === a && closeTabCalls.length === calls, 'Esc: the dialog goes, the tab stays open and active, and nothing asks the Shell to close it');

  // 3. Close anyway asks the Shell again.
  closeFound(a, `${base(a)}\nAdded on disk.\nOne more.\n`);
  await settle(() => !!dialog());
  button('close')?.click();
  await settle(() => !dialog() && !order.includes(a));
  const asked = closeTabCalls.slice(calls);
  check(asked.length === 1 && asked[0] === a && !order.includes(a), `Close anyway: one closeTab for that tab, and the tab closes (${asked.join(', ') || 'none'})`);

  // 4. Two tabs, one of them not shown: one dialog at a time, in the order of the changes.
  const b = await open('first');
  const c = await open('second', false);
  showDoc(b);
  await settle(() => active === b);
  closeFound(b, `${base(b)}\nFirst tab on disk.\n`);
  closeFound(c, `${base(c)}\nSecond tab on disk.\n`);
  await settle(() => !!dialog());
  check(title() === titleFor(b) && dialogs() === 1, `two tabs: the first dialog names the first file (${title()})`);
  button('close')?.click();
  await settle(() => title() === titleFor(c));
  check(title() === titleFor(c) && dialogs() === 1, `after its answer, the second dialog names the second file (${title()})`);
  button('keepOpen')?.click();
  await settle(() => !dialog() && active === c);
  check(!dialog() && active === c && ui.tabs.activeTabId === c, 'Keep open on the second makes that tab active');

  // 5. A conflict: the user and the disk changed the same line.
  const d = await open('conflict');
  type(d, 'Second line.', 'Second line, by the user.');
  closeFound(d, base(d).replace('Second line.', 'Second line, from disk.'));
  await settle(() => !!dialog());
  const conflict = dialog()?.querySelector('.zb-closecheck-conflict');
  const diffBox = diff();
  check(!!conflict && !!diffBox && !!(conflict.compareDocumentPosition(diffBox) & Node.DOCUMENT_POSITION_FOLLOWING), 'conflict: a line says so, above the diff');
  check(textOf(d).includes('Second line, by the user.') && !textOf(d).includes('Second line, from disk.'), 'the editor keeps the line of the user');
  esc();
  await settle(() => !dialog());

  // 6. A second change while the dialog shows: the diff follows it, and a second close of the tab adds no dialog.
  const e = await open('again');
  closeFound(e, `${base(e)}\nFirst addition.\n`);
  await settle(() => !!dialog());
  send({ type: 'external', docId: e, text: `${base(e)}\nFirst addition.\nSecond addition.\n` });
  await settle(() => /Second addition\./.test(diff()?.textContent ?? ''));
  check(/First addition\./.test(diff()?.textContent ?? '') && /Second addition\./.test(diff()?.textContent ?? ''), 'a plain change while the dialog shows: the diff shows both added lines');
  closeFound(e, `${base(e)}\nFirst addition.\nSecond addition.\nThird addition.\n`);
  await settle(() => /Third addition\./.test(diff()?.textContent ?? ''));
  check(dialogs() === 1, `a second close of the same tab: still one dialog (${dialogs()})`);
  esc();
  await settle(() => !dialog());

  // 7. A plain change on disk (an agent saved or closed it): the bar, no dialog.
  const f = await open('plain');
  send({ type: 'external', docId: f, text: `${base(f)}\nFrom an agent.\n` });
  await settle(() => textOf(f).includes('From an agent.'));
  const bar = document.querySelector('.zb-view.is-active .zb-agentbar');
  check(!dialog() && /A program on disk changed this file/.test(bar?.textContent ?? ''), 'a plain change on disk: only the bar, no dialog');

  for (const id of opened) closeDoc(id);
  showDoc('sample');
  await settle();
  $('shell-test').textContent = out.join('\n');
  return out;
}
