// The recoveryBarCheck group of the test page: npm run harness -- --only recoveryBarCheck.
import type { EditorView } from '@codemirror/view';
import { CATALOGS } from '../../src/i18n';
import { samplePath } from '../env';
import { $ } from '../kit';
import { fakeRecovery, order } from '../shell/state';
import { closeDoc, offerRecovery, openDoc, settle, showDoc } from '../shell/tabs';
import { send } from '../shell/transport';
import { slideAnimations } from './slide-helpers';

type Cause = 'changedOnDisk' | 'writeFailed' | 'fileDeleted' | null;

/**
 * The recovery bar (ARCHITECTURE.md 3.2). When the Shell opens a file with edits that it kept from the last close, the
 * tab shows the file and a bar that says why. Show the difference opens a dialog with the kept edits. Open in a new
 * tab and Discard (after a question) call recoveryAction, from the bar or from that dialog, and the bar goes only when
 * the Shell sends recoveryDone.
 */
export async function recoveryBarCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { docs: Map<string, { view: EditorView }> } }).zettelblock;
  const en = CATALOGS.en ?? {};
  const textOf = (id: string) => zb.docs.get(id)?.view.state.doc.toString() ?? '';
  /** The recovery bar of a tab, or null. */
  const bar = (id: string) => zb.docs.get(id)?.view.dom.querySelector<HTMLElement>('.zb-recoverybar') ?? null;
  const barButton = (id: string, action: string) => bar(id)?.querySelector<HTMLButtonElement>(`[data-fk="recovery:${action}"]`) ?? null;
  const dialog = () => document.querySelector<HTMLElement>('.zb-dialog');
  const choice = (name: string) => dialog()?.querySelector<HTMLButtonElement>(`.zb-dialog-button[data-choice="${name}"]`) ?? null;
  const esc = () => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  const lineOf = (cause: Cause) =>
    en[cause === 'changedOnDisk' ? 'editor.recovery.changed_on_disk' : cause === 'writeFailed' ? 'editor.recovery.write_failed' : cause === 'fileDeleted' ? 'editor.recovery.file_deleted' : 'editor.recovery.not_saved'] ?? '';
  const file = (id: string) => `# ${id}\n\nThe text on disk.\n`;
  const kept = (id: string) => `# ${id}\n\nThe text on disk.\n\nAn edit that was not saved.\n`;
  const stamp = Date.now() % 100000;
  const opened: string[] = [];
  /** A tab of its own with a file, and with the kept edits offered when `cause` is not undefined. */
  const open = async (name: string, cause?: Cause) => {
    const id = `rec-${name}-${stamp}`;
    openDoc(id, file(id), samplePath(`${id}.md`));
    opened.push(id);
    showDoc(id);
    await settle(() => textOf(id) === file(id));
    if (cause !== undefined) {
      offerRecovery(id, { text: kept(id), cause });
      await settle(() => !!bar(id));
    }
    return id;
  };
  const calls = () => fakeRecovery.calls.length;

  // 1. Each cause has its own line, and no cause the general one. The editor holds the file, not the kept edits.
  for (const cause of ['changedOnDisk', 'writeFailed', 'fileDeleted', null] as const) {
    const id = await open(String(cause), cause);
    const line = bar(id)?.querySelector('.zb-agentbar-text')?.textContent ?? '';
    check(!!bar(id) && line === lineOf(cause) && bar(id)?.getAttribute('aria-label') === line, `${cause ?? 'no cause'}: the bar says "${line}"`);
    check(textOf(id) === file(id), `${cause ?? 'no cause'}: the editor holds the file text, not the kept edits`);
  }

  // 2. Show the difference: a dialog with a key line, the kept edits, Close as the main answer and the bar's two
  // actions. Esc and Close make no call, and the bar stays.
  const showDifference = async (id: string) => {
    barButton(id, 'showDifference')?.click();
    await settle(() => !!dialog()?.querySelector('.zb-history-diff'));
  };
  const a = await open('difference', 'writeFailed');
  const before = calls();
  await showDifference(a);
  const title = dialog()?.querySelector('.zb-dialog-title')?.textContent ?? '';
  const head = dialog()?.querySelector('.zb-history-diff-head')?.textContent ?? '';
  const buttons = [...(dialog()?.querySelectorAll<HTMLButtonElement>('.zb-dialog-button') ?? [])].map((b) => b.dataset.choice ?? '');
  check(title === (en['ui.recovery.unsaved_edits_to'] ?? '').replace('{name}', `${a}.md`), `Show the difference: the dialog title names the file (${title})`);
  // The key line starts with a true minus sign, and three spaces part its two keys.
  check(head === en['ui.recovery.diff_key'] && /^− \S.* {3}\+ \S/.test(head), `the key line above the diff says "${head}"`);
  check(/An edit that was not saved\./.test(dialog()?.querySelector('.zb-history-diff')?.textContent ?? ''), 'the diff shows the kept edits as added lines');
  check(
    [...buttons].sort().join() === 'close,discard,openSeparately' && !!choice('close')?.classList.contains('primary') && document.activeElement === choice('close'),
    `the buttons are Close (the main answer, with the focus), Open in a new tab and Discard (${buttons.join(', ')})`,
  );
  esc();
  await settle(() => !dialog());
  check(!dialog() && !!bar(a) && calls() === before, 'Esc: the dialog goes, the bar stays, and nothing calls the Shell');
  await showDifference(a);
  choice('close')?.click();
  await settle(() => !dialog());
  check(!dialog() && !!bar(a) && calls() === before, 'Close: the dialog goes, the bar stays, and nothing calls the Shell');

  // 3. Open in a new tab from the dialog: the dialog goes, one call, and the bar goes on recoveryDone.
  const g = await open('dialog-separately', 'changedOnDisk');
  const beforeDialogOpen = calls();
  await showDifference(g);
  choice('openSeparately')?.click();
  const recoveredFromDialog = `recovered_${g}.md`;
  await settle(() => !dialog() && !bar(g) && order.includes(recoveredFromDialog));
  opened.push(recoveredFromDialog);
  const fromDialog = fakeRecovery.calls.slice(beforeDialogOpen);
  check(
    !dialog() && fromDialog.length === 1 && fromDialog[0].tabId === g && fromDialog[0].action === 'openSeparately' && !bar(g),
    `the dialog's Open in a new tab: the dialog goes, one recoveryAction openSeparately, and the bar goes (${fromDialog.map((x) => x.action).join(', ')})`,
  );

  // 4. Discard from the dialog: its question takes the dialog's place. Cancel keeps the edits, Discard calls the Shell.
  const k = await open('dialog-discard', 'fileDeleted');
  const beforeDialogDiscard = calls();
  await showDifference(k);
  choice('discard')?.click();
  await settle(() => !!choice('cancel'));
  check(
    document.querySelectorAll('.zb-dialog').length === 1 && !dialog()?.querySelector('.zb-history-diff') && document.activeElement === choice('cancel'),
    "the dialog's Discard: the question shows in place of the difference, one dialog, with the focus on Cancel",
  );
  choice('cancel')?.click();
  await settle(() => !dialog());
  check(!dialog() && !!bar(k) && calls() === beforeDialogDiscard, 'Cancel: no call, and the bar stays');
  await showDifference(k);
  choice('discard')?.click();
  await settle(() => !!choice('cancel'));
  choice('discard')?.click();
  await settle(() => !bar(k));
  const discardedFromDialog = fakeRecovery.calls.slice(beforeDialogDiscard);
  check(
    !dialog() && discardedFromDialog.length === 1 && discardedFromDialog[0].tabId === k && discardedFromDialog[0].action === 'discard' && !bar(k),
    `Discard after the question: one recoveryAction discard, and the bar goes (${discardedFromDialog.map((x) => x.action).join(', ')})`,
  );

  // 5. Discard asks first. Esc keeps the edits. Discard calls the Shell, and the bar goes on recoveryDone.
  const b = await open('discard', 'changedOnDisk');
  const beforeDiscard = calls();
  barButton(b, 'discard')?.click();
  await settle(() => !!choice('discard'));
  check(!!choice('cancel')?.classList.contains('primary') && document.activeElement === choice('cancel'), 'Discard asks first, with the focus on Cancel, the main answer');
  esc();
  await settle(() => !dialog());
  check(!dialog() && !!bar(b) && calls() === beforeDiscard, 'Esc: no call, and the bar stays');
  barButton(b, 'discard')?.click();
  await settle(() => !!choice('discard'));
  choice('discard')?.click();
  await settle(() => !bar(b));
  const discarded = fakeRecovery.calls.slice(beforeDiscard);
  check(discarded.length === 1 && discarded[0].tabId === b && discarded[0].action === 'discard', `Discard: one recoveryAction discard for the tab (${discarded.map((c) => c.action).join(', ')})`);
  check(!bar(b) && textOf(b) === file(b), 'after recoveryDone the bar goes, and the tab keeps the file text');

  // 6. Open in a new tab: one call, a new tab with the kept edits, and the bar goes.
  const c = await open('separately', 'fileDeleted');
  const beforeOpen = calls();
  barButton(c, 'openSeparately')?.click();
  const recovered = `recovered_${c}.md`;
  await settle(() => !bar(c) && order.includes(recovered));
  opened.push(recovered);
  const separate = fakeRecovery.calls.slice(beforeOpen);
  check(separate.length === 1 && separate[0].tabId === c && separate[0].action === 'openSeparately', `Open in a new tab: one recoveryAction openSeparately for the tab (${separate.map((x) => x.action).join(', ')})`);
  check(order.includes(recovered) && textOf(recovered) === kept(c) && !bar(c), `a tab ${recovered} holds the kept edits, and the bar goes`);

  // 7. A refused call: the bar stays, so the user can try again.
  const d = await open('refused', 'writeFailed');
  fakeRecovery.fail = true;
  const beforeRefused = calls();
  barButton(d, 'openSeparately')?.click();
  await settle(() => calls() > beforeRefused);
  fakeRecovery.fail = false;
  check(calls() === beforeRefused + 1 && !!bar(d), 'a refused call: the bar stays');

  // 8. A plain open shows no bar. With a bar, an outside change shows the edit bar below it.
  const e = await open('plain');
  check(!bar(e), 'a plain open shows no recovery bar');
  const f = await open('edit-bar', null);
  send({ type: 'external', docId: f, text: `${file(f)}\nFrom an agent.\n` });
  await settle(() => textOf(f).includes('From an agent.') && !!zb.docs.get(f)?.view.dom.querySelector('.zb-agentbar:not([hidden])'));
  const fv = zb.docs.get(f)?.view;
  const edit = fv?.dom.querySelector<HTMLElement>('.zb-agentbar:not([hidden])');
  // While the edit bar slides in, the recovery bar stays whole: what shows at its middle is the recovery bar.
  const slide = fv ? slideAnimations(fv) : [];
  slide.forEach((a) => a.pause());
  const covered: string[] = [];
  for (const t of [0, 45, 90, 135]) {
    for (const a of slide) a.currentTime = t;
    const r = bar(f)?.getBoundingClientRect();
    const hit = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
    if (!hit?.closest('.zb-recoverybar')) covered.push(`${t} ms`);
  }
  slide.forEach((a) => a.finish());
  await settle(() => !!fv && slideAnimations(fv).length === 0);
  check(slide.length > 0 && covered.length === 0, `while the edit bar slides in, it never covers the recovery bar${covered.length ? ` (covered at ${covered.join(', ')})` : ''}`);
  const recoveryBox = bar(f)?.getBoundingClientRect();
  const editBox = edit?.getBoundingClientRect();
  check(!!recoveryBox && !!editBox && editBox.top >= recoveryBox.bottom - 0.5, 'an outside change shows the edit bar below the recovery bar');

  // 9 and 10. The difference dialog shows and the Discard question waits behind it. Then the tab closes, or the Shell
  // drops the kept edits: both dialogs go with no answer, and nothing calls the Shell.
  for (const end of ['close', 'recoveryDone'] as const) {
    const m = await open(`forget-${end}`, 'changedOnDisk');
    const beforeForget = calls();
    await showDifference(m);
    barButton(m, 'discard')?.click();
    const shown = !!dialog()?.querySelector('.zb-history-diff');
    if (end === 'close') closeDoc(m);
    else send({ type: 'recoveryDone', docId: m });
    await settle(() => !dialog());
    // A question that came up after the first dialog went would show now.
    await settle();
    check(
      shown && !dialog() && calls() === beforeForget && (end === 'close' ? !zb.docs.get(m) : !bar(m)),
      end === 'close'
        ? 'a tab that closes takes its difference dialog and the waiting Discard question along, with no call'
        : 'recoveryDone takes the difference dialog and the waiting Discard question along, with no call, and the bar goes',
    );
  }

  for (const id of opened) closeDoc(id);
  for (const id of opened) fakeRecovery.offers.delete(id);
  showDoc('sample');
  await settle();
  $('shell-test').textContent = out.join('\n');
  return out;
}
