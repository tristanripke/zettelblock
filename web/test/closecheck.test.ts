// @vitest-environment happy-dom
// The dialog of a close that found a change on disk first (ui/closecheck.ts, ARCHITECTURE.md 3.3).
import { beforeAll, describe, expect, it } from 'vitest';
import { setLanguage } from '../src/i18n';
import { CloseCheck, type CheckedDoc } from '../src/ui/closecheck';
import { DialogHost } from '../src/ui/dialog';
import { closeCheckView } from '../src/ui/dialogmodel';

beforeAll(() => setLanguage('en'));

class FakeDoc implements CheckedDoc {
  constructor(
    readonly id: string,
    public text: string,
  ) {}
  fileName() {
    return `${this.id}.md`;
  }
}

/** Each test answers every dialog it opens: a host listens on the window, and an open one would take the next Esc. */
function setup() {
  document.body.replaceChildren();
  const calls: string[] = [];
  const check = new CloseCheck(new DialogHost(), { close: (id) => calls.push(`close ${id}`), show: (id) => calls.push(`show ${id}`) });
  return { check, calls };
}

const dialog = () => document.querySelector<HTMLElement>('.zb-dialog');
const title = () => dialog()?.querySelector('.zb-dialog-title')?.textContent ?? null;
const lines = (kind: 'is-add' | 'is-del') => [...(dialog()?.querySelectorAll(`.zb-history-lines .${kind}`) ?? [])].map((e) => e.textContent?.trim());
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.zb-dialog-button')].find((b) => b.textContent === label)!;
const esc = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

describe('closeCheckView', () => {
  it('has its texts, Keep open as the main answer and the answer of Esc, in the order of the platform', () => {
    const win = closeCheckView('notes.md', 'windows');
    expect(win.title).toBe('notes.md was edited');
    expect(win.text).toBe('The file was edited a moment before you chose to close it. You may want to review what changed to make sure this is intended.');
    expect(win.buttons.map((b) => [b.label, !!b.primary])).toEqual([['Keep open', true], ['Close anyway', false]]);
    expect(win.cancel).toBe('keepOpen');
    expect(closeCheckView('notes.md', 'macos').buttons.map((b) => b.label)).toEqual(['Close anyway', 'Keep open']);
  });
});

describe('CloseCheck', () => {
  it('names the file, shows the change, and keeps the tab open on Esc', () => {
    const { check, calls } = setup();
    const doc = new FakeDoc('notes', 'one\ntwo\nthree\nfrom disk\n');
    check.ask(doc, 'one\ntwo\nthree\n', 0);
    expect(title()).toBe('notes.md was edited');
    expect(lines('is-add')).toEqual(['+ from disk']);
    expect(dialog()?.querySelector('.zb-closecheck-conflict')).toBeNull();
    expect(document.activeElement?.textContent).toBe('Keep open');
    esc();
    expect(calls).toEqual(['show notes']);
    expect(dialog()).toBeNull();
  });

  it('asks the Shell again to close on Close anyway', () => {
    const { check, calls } = setup();
    check.ask(new FakeDoc('notes', 'b\n'), 'a\n', 0);
    button('Close anyway').click();
    expect(calls).toEqual(['close notes']);
  });

  it('says first when part of the change could not be applied', () => {
    const { check } = setup();
    check.ask(new FakeDoc('notes', 'b\n'), 'a\n', 2);
    const body = dialog()!.querySelector('.zb-closecheck')!;
    expect(body.firstElementChild?.className).toBe('zb-closecheck-conflict');
    expect(body.firstElementChild?.textContent).toContain('2');
    esc();
  });

  it('shows a change that comes while the dialog is open, so the diff is never stale', () => {
    const { check } = setup();
    const doc = new FakeDoc('notes', 'one\nfrom disk\n');
    check.ask(doc, 'one\n', 0);
    doc.text = 'one\nfrom disk\nfrom an agent\n';
    check.refresh(doc);
    expect(lines('is-add')).toEqual(['+ from disk', '+ from an agent']);
    esc();
  });

  it('adds a second close of the same tab to its dialog', () => {
    const { check, calls } = setup();
    const doc = new FakeDoc('notes', 'one\nx\n');
    check.ask(doc, 'one\n', 0);
    doc.text = 'one\nx\ny\n';
    check.ask(doc, 'one\nx\n', 1);
    expect(document.querySelectorAll('.zb-dialog')).toHaveLength(1);
    expect(lines('is-add')).toEqual(['+ x', '+ y']);
    expect(dialog()!.querySelector('.zb-closecheck-conflict')).not.toBeNull();
    esc();
    expect(dialog()).toBeNull();
    expect(calls).toEqual(['show notes']);
  });

  it('drops the dialog of a tab that closes, whether it shows or waits', () => {
    const { check, calls } = setup();
    check.ask(new FakeDoc('first', 'a1\n'), 'a0\n', 0);
    check.ask(new FakeDoc('second', 'b1\n'), 'b0\n', 0);
    check.ask(new FakeDoc('third', 'c1\n'), 'c0\n', 0);
    check.forget('second');
    check.forget('first');
    expect(title()).toBe('third.md was edited');
    esc();
    expect(dialog()).toBeNull();
    expect(calls).toEqual(['show third']);
  });

  it('asks for each tab on its own, one at a time, in order', () => {
    const { check, calls } = setup();
    const a = new FakeDoc('first', 'a1\n');
    const b = new FakeDoc('second', 'b1\n');
    check.ask(a, 'a0\n', 0);
    check.ask(b, 'b0\n', 0);
    expect(title()).toBe('first.md was edited');
    // The second dialog shows the change up to the moment it opens.
    b.text = 'b2\n';
    button('Close anyway').click();
    expect(title()).toBe('second.md was edited');
    expect(lines('is-add')).toEqual(['+ b2']);
    esc();
    expect(calls).toEqual(['close first', 'show second']);
  });
});
