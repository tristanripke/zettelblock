// @vitest-environment happy-dom
// The recovery bar (src/recovery.ts) and what its buttons do (src/ui/recovery.ts), ARCHITECTURE.md 3.2.
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../src/i18n';
import { parseShellMessage } from '../src/protocol';
import { recoveryBar, recoveryLine, type RecoveryAction, type RecoveryOffer } from '../src/recovery';
import { DialogHost } from '../src/ui/dialog';
import { RecoveryActions, type RecoveredDoc } from '../src/ui/recovery';

const calls = vi.hoisted(() => [] as unknown[]);
vi.mock('../src/ui/store', async (original) => ({
  ...(await original<typeof import('../src/ui/store')>()),
  shellCall: (method: string, params: unknown) => {
    calls.push([method, params]);
    return Promise.resolve({ ok: true });
  },
}));

beforeAll(() => setLanguage('en'));
beforeEach(() => {
  calls.length = 0;
  document.body.replaceChildren();
});

const title = () => document.querySelector('.zb-dialog-title')?.textContent ?? null;
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.zb-dialog-button')].find((b) => b.textContent === label)!;
const esc = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

describe('the recovery offer of an open message', () => {
  it('keeps the text and the cause, and reads an unknown cause as none', () => {
    const open = { type: 'open', docId: 'd', text: 'file', path: 'C:\\n.md', dir: 'C:\\' };
    expect(parseShellMessage({ ...open, recovery: { text: 'edits', cause: 'writeFailed' } })).toMatchObject({ recovery: { text: 'edits', cause: 'writeFailed' } });
    expect(parseShellMessage({ ...open, recovery: { text: 'edits', cause: 'other' } })).toMatchObject({ recovery: { text: 'edits', cause: null } });
    expect(parseShellMessage({ ...open, recovery: { cause: 'writeFailed' } })).not.toHaveProperty('recovery');
    expect(parseShellMessage({ type: 'recoveryDone', docId: 'd' })).toEqual({ type: 'recoveryDone', docId: 'd' });
  });
});

describe('the recovery bar', () => {
  it('has a line for each cause', () => {
    expect(recoveryLine('changedOnDisk')).toBe('The file changed just before you closed the app, so your last edits were not saved.');
    expect(recoveryLine('writeFailed')).toBe('The file could not be saved when you closed the app, so your last edits are not in it.');
    expect(recoveryLine('fileDeleted')).toBe('The file was missing when you closed the app, so your last edits were not saved.');
    expect(recoveryLine(null)).toBe('Your last edits to the file were not saved when you closed the app.');
  });

  it('shows the line and three buttons, and passes on the button that was pressed', () => {
    const pressed: RecoveryAction[] = [];
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({ doc: 'file', extensions: recoveryBar({ text: 'edits', cause: 'changedOnDisk' }, (a) => pressed.push(a)) }),
    });
    const bar = view.dom.querySelector('.zb-recoverybar')!;
    expect(bar.getAttribute('aria-label')).toBe(recoveryLine('changedOnDisk'));
    const buttons = [...bar.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Show the difference', 'Open in a new tab', 'Discard']);
    for (const b of buttons) b.click();
    expect(pressed).toEqual(['showDifference', 'openSeparately', 'discard']);
    view.destroy();
  });
});

describe('the actions of the recovery bar', () => {
  const doc = (recovery: RecoveryOffer | null): RecoveredDoc => ({ id: 'tab1', text: 'one\ntwo\n', recovery, fileName: () => 'notes.md' });
  const offer: RecoveryOffer = { text: 'one\ntwo\nmy edit\n', cause: 'changedOnDisk' };

  it('shows the difference from the file to the kept edits, and closes without a call', () => {
    new RecoveryActions(new DialogHost()).run(doc(offer), 'showDifference');
    expect(title()).toBe('Unsaved edits to notes.md');
    expect(document.querySelector('.zb-dialog-text')?.textContent).toBe(recoveryLine('changedOnDisk'));
    expect(document.querySelector('.zb-history-diff-head')?.textContent).toBe('− Currently in the file   + Your unsaved edits');
    expect([...document.querySelectorAll('.zb-dialog-button')].map((b) => b.textContent)).toEqual(['Close', 'Open in a new tab', 'Discard']);
    expect(document.activeElement?.textContent).toBe('Close');
    expect([...document.querySelectorAll('.zb-history-lines .is-add')].map((e) => e.textContent?.trim())).toEqual(['+ my edit']);
    expect(document.querySelector('.zb-history-diff')?.getAttribute('aria-label')).toBe('Unsaved edits to notes.md');
    button('Close').click();
    expect(document.querySelector('.zb-dialog')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('opens the edits in a new tab from the difference dialog, which closes', () => {
    new RecoveryActions(new DialogHost()).run(doc(offer), 'showDifference');
    button('Open in a new tab').click();
    expect(document.querySelector('.zb-dialog')).toBeNull();
    expect(calls).toEqual([['recoveryAction', { tabId: 'tab1', action: 'openSeparately' }]]);
  });

  it('asks before it discards from the difference dialog, in place of that dialog', () => {
    new RecoveryActions(new DialogHost()).run(doc(offer), 'showDifference');
    button('Discard').click();
    expect(document.querySelectorAll('.zb-dialog')).toHaveLength(1);
    expect(title()).toBe('Discard your unsaved edits to notes.md?');
    esc();
    expect(document.querySelector('.zb-dialog')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('opens the edits in a new tab through the Shell', () => {
    new RecoveryActions(new DialogHost()).run(doc(offer), 'openSeparately');
    expect(calls).toEqual([['recoveryAction', { tabId: 'tab1', action: 'openSeparately' }]]);
  });

  it('asks before it discards, with Cancel as the main answer and the answer of Esc', () => {
    const actions = new RecoveryActions(new DialogHost());
    actions.run(doc(offer), 'discard');
    expect(title()).toBe('Discard your unsaved edits to notes.md?');
    expect(document.querySelector('.zb-dialog-text')?.textContent).toBe('They cannot be recovered afterwards.');
    expect(document.activeElement?.textContent).toBe('Cancel');
    esc();
    expect(calls).toEqual([]);
    actions.run(doc(offer), 'discard');
    button('Discard').click();
    expect(calls).toEqual([['recoveryAction', { tabId: 'tab1', action: 'discard' }]]);
  });

  it('shows the file as it is when a waiting difference dialog opens', () => {
    const host = new DialogHost();
    host.ask({ view: () => ({ title: 'Before', text: '', level: 'info', buttons: [{ choice: 'ok', label: 'OK', primary: true }], cancel: 'ok' }), answer: () => {} });
    const tab = { id: 'tab1', text: 'one\ntwo\n', recovery: offer, fileName: () => 'notes.md' };
    new RecoveryActions(host).run(tab, 'showDifference');
    tab.text = 'one\ntwo\nmy edit\n';
    button('OK').click();
    expect(title()).toBe('Unsaved edits to notes.md');
    expect(document.querySelectorAll('.zb-history-lines .is-add')).toHaveLength(0);
    esc();
  });

  it('takes back the dialogs of a tab that closed, whether they show or wait, with no call', () => {
    const host = new DialogHost();
    const actions = new RecoveryActions(host);
    actions.run(doc(offer), 'showDifference');
    actions.run(doc(offer), 'discard');
    actions.forget('tab1');
    expect(document.querySelector('.zb-dialog')).toBeNull();
    expect(host.isOpen).toBe(false);
    expect(calls).toEqual([]);
  });

  it('does nothing for a tab without an offer', () => {
    new RecoveryActions(new DialogHost()).run(doc(null), 'discard');
    expect(document.querySelector('.zb-dialog')).toBeNull();
    expect(calls).toEqual([]);
  });
});
