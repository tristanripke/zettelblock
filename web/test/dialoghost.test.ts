// @vitest-environment happy-dom
// The page's dialog host (ui/dialog.ts): one dialog at a time, Esc gives the cancel choice, and an answer may ask again.
import { describe, expect, it } from 'vitest';
import { DialogHost, type DialogRequest } from '../src/ui/dialog';
import type { DialogChoice, DialogView } from '../src/ui/dialogmodel';

const view = (title: string): DialogView => ({
  title,
  text: `${title} text`,
  level: 'question',
  buttons: [
    { choice: 'save', label: 'Yes', primary: true },
    { choice: 'cancel', label: 'No' },
  ],
  cancel: 'cancel',
});

const shownTitle = () => document.querySelector('.zb-dialog-title')?.textContent ?? null;
const click = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('.zb-dialog-button')].find((b) => b.textContent === label)?.click();

describe('DialogHost', () => {
  it('shows one dialog at a time, in order, and passes each answer on', () => {
    const host = new DialogHost();
    const answers: string[] = [];
    const request = (title: string): DialogRequest => ({ view: () => view(title), answer: (c: DialogChoice) => answers.push(`${title}:${c}`) });
    host.ask(request('First'));
    host.ask(request('Second'));
    expect(shownTitle()).toBe('First');
    click('Yes');
    expect(shownTitle()).toBe('Second');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(answers).toEqual(['First:save', 'Second:cancel']);
    expect(host.isOpen).toBe(false);
  });

  it('shows the body between the text and the buttons, and focuses the primary button', () => {
    const host = new DialogHost();
    const body = document.createElement('div');
    body.className = 'test-body';
    host.ask({ view: () => view('With body'), body, answer: () => {} });
    const dialog = document.querySelector('.zb-dialog:last-of-type')!;
    const parts = [...dialog.children].map((e) => e.className);
    expect(parts).toEqual(['zb-dialog-title', 'zb-dialog-text', 'test-body', 'zb-dialog-buttons']);
    expect(document.activeElement?.textContent).toBe('Yes');
    click('No');
  });

  it('shows the question that an answer asks next, before the dialogs that wait', () => {
    const host = new DialogHost();
    host.ask({ view: () => view('Ask'), answer: () => host.ask({ view: () => view('Asked again'), answer: () => {} }) });
    host.ask({ view: () => view('Waiting'), answer: () => {} });
    click('Yes');
    expect(shownTitle()).toBe('Asked again');
    click('Yes');
    expect(shownTitle()).toBe('Waiting');
    click('Yes');
    expect(host.isOpen).toBe(false);
  });

  it('takes back a dialog with no answer, whether it waits or shows', () => {
    const host = new DialogHost();
    const answers: string[] = [];
    const request = (title: string) => ({ view: () => view(title), answer: (c: DialogChoice) => answers.push(`${title}:${c}`) });
    const first = host.ask(request('First'));
    const second = host.ask(request('Second'));
    host.ask(request('Third'));
    second();
    first();
    expect(shownTitle()).toBe('Third');
    first();
    click('Yes');
    expect(answers).toEqual(['Third:save']);
    expect(host.isOpen).toBe(false);
  });

  it('goes on to the next dialog when an answer fails', () => {
    const host = new DialogHost();
    host.ask({
      view: () => view('Fails'),
      answer: () => {
        throw new Error('the answer failed');
      },
    });
    host.ask({ view: () => view('After'), answer: () => {} });
    expect(() => click('Yes')).toThrow('the answer failed');
    expect(shownTitle()).toBe('After');
    click('Yes');
  });
});
