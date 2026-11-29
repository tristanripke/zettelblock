// The saveSyncCheck group of the test page: npm run harness -- --only saveSyncCheck.
import { EditorView } from '@codemirror/view';
import { CATALOGS } from '../../src/i18n';
import { MAC } from '../env';
import { dirty, disk } from '../shell/state';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';
import { fakeWrites, send } from '../shell/transport';

/**
 * Saves and disk changes that cross, with the write acks of
 * the fake Shell. Each case ends with the disk and the editor holding the same text, and nothing typed lost.
 */
export async function saveSyncCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  if (!fakeWrites.acks) return ['PASS the fake Shell has no write acks in this preset (skipped)'];
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView; isDirty: boolean; flush(): void } | undefined } }).zettelblock;
  const O = 'title\n\nfirst line\n\nlast line\n';
  const id = `save-doc-${Date.now() % 100000}`;
  openDoc(id, O, `C:\\Save\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === O);
  const doc = zb.active()!;
  const view = doc.view;
  const text = () => view.state.doc.toString();
  const typeAt = (find: string, insert: string) => {
    const at = text().indexOf(find) + find.length;
    view.dispatch({ changes: { from: at, insert }, userEvent: 'input.type' });
  };
  // The Shell has written the text of the editor, and the tab is clean.
  const written = () => !doc.isDirty && disk.get(id) === text();

  // A plain save: dirty until the Shell confirms it.
  typeAt('first line', ', typed');
  doc.flush();
  check(doc.isDirty || disk.get(id) === text(), 'a sent save is not counted as written before the Shell says so');
  await settle(written);
  check(!doc.isDirty && disk.get(id) === text(), 'after written, the tab is clean and the disk has the text');

  // The Shell sends a disk change, and the page's save crosses it.
  const before = text();
  const agent = before.replace('last line', 'last line, from an agent');
  typeAt('typed', ' more');
  send({ type: 'external', docId: id, text: agent });
  doc.flush(); // the changed of the old version reaches the Shell before the external reaches the page
  // The page merges the disk change and saves the merged text.
  await settle(() => text().includes('from an agent') && written());
  const both = text();
  check(both.includes('typed more') && both.includes('from an agent'), `a crossed save and disk change: both changes stay (${JSON.stringify(both)})`);
  check(disk.get(id) === both && !doc.isDirty, 'the Shell wrote the merged text, and the tab is clean');

  // A failed write keeps the tab dirty and tries again.
  fakeWrites.fail = true;
  typeAt('typed more', ' again');
  doc.flush();
  // The page has the writeFailed of the Shell.
  await settle();
  check(doc.isDirty && dirty.has(id) && disk.get(id) === both, 'a failed write keeps the tab dirty, for the dot and for agents');
  fakeWrites.fail = false;
  // The page tries again after its retry delay.
  await settle(written, 6000);
  check(!doc.isDirty && disk.get(id) === text(), 'the page writes again after a failure, and the tab is clean then');

  // A change of the same place keeps the local text, says so, and offers the disk version.
  const local = text();
  typeAt('title', ' (user)');
  const conflict = local.replace('title', 'title (agent)');
  send({ type: 'external', docId: id, text: conflict });
  const findBar = () => view.dom.closest('.zb-view')?.querySelector<HTMLElement>('.zb-agentbar') ?? document.querySelector<HTMLElement>(`.zb-view[data-doc-id="${id}"] .zb-agentbar`);
  await settle(() => !!findBar()?.querySelector('.zb-agentbar-text')?.textContent);
  const bar = findBar();
  const note = bar?.querySelector('.zb-agentbar-text')?.textContent ?? '';
  const want = (CATALOGS.en?.['editor.doc.x_changes_from_disk_could_not.one'] ?? '').replace('{count}', '1');
  check(text().includes('title (user)') && !!want && note === want, `a conflict keeps the user's text and says so (${note})`);
  bar?.querySelector<HTMLButtonElement>('[data-fk="agentbar:disk"]')?.click();
  await settle(() => text() === conflict);
  check(text() === conflict, 'Use the disk version takes the disk text');
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: !MAC, metaKey: MAC, bubbles: true, cancelable: true }));
  await settle(() => text().includes('title (user)'));
  check(text().includes('title (user)'), 'Ctrl+Z takes the disk version back');
  // The autosave writes the text of the undo before the tab closes.
  await settle(written);
  closeDoc(id);
  await settle(() => !document.querySelector(`.zb-view[data-doc-id="${id}"]`));
  return out;
}
