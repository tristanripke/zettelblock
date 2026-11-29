// The web dialogs (ARCHITECTURE.md 19.6): one component for the questions
// that the Shell asks (a tab with unsaved text closes, a file was deleted on
// disk, a save failed), for plain messages, and for the questions that the
// page asks itself. 8 px corners, a focus trap, Esc cancels. The Shell sends
// `dialog`, and the page answers with `dialogResult`. One dialog shows at a
// time, and the next one waits.
import { post } from '../bridge';
import { focusables, h } from '../widgets/dom';
import { dialogView, parseDialog, type DialogChoice, type DialogView } from './dialogmodel';
import { closeMenu } from '../widgets/menu';
import { ui } from './store';
import './dialog.css';

/** A dialog to show, with the answers `C` of its buttons. */
export interface DialogRequest<C extends string = DialogChoice> {
  /** The title, text and buttons, built when the dialog shows, in the platform and language of that moment. */
  view(): DialogView<C>;
  /** A part between the text and the buttons, such as a diff. */
  body?: HTMLElement;
  /** What the chosen answer does. Esc gives the cancel choice of the view. */
  answer(choice: C): void;
}

export class DialogHost {
  private readonly backdrop: HTMLElement;
  private readonly queue: DialogRequest<string>[] = [];
  private current: { request: DialogRequest<string>; cancel: string; returnFocus: HTMLElement | null } | null = null;
  /** Numbers the dialogs, for the ids of their title and text. */
  private shown = 0;
  /** True while an answer runs. A question that it asks continues the same action, so it comes before those that wait. */
  private answering = false;
  private readonly followUps: DialogRequest<string>[] = [];
  private inertByUs: HTMLElement[] = [];

  constructor() {
    this.backdrop = h('div', { class: 'zb-dialog-backdrop', hidden: true });
    document.body.appendChild(this.backdrop);
    // The window capture phase runs before the editor keys, the tab chords, and the settings popup.
    window.addEventListener('keydown', (e) => this.onKey(e), true);
  }

  get isOpen(): boolean {
    return this.current !== null;
  }

  /** A `dialog` message from the Shell. A message that the page cannot show gets "cancel" at once. */
  onMessage(msg: Record<string, unknown>) {
    const parsed = parseDialog(msg);
    if (!parsed) {
      const id = msg.dialogId;
      if (typeof id === 'string' || typeof id === 'number') post({ type: 'dialogResult', dialogId: id, choice: 'cancel' });
      console.warn('[zettelblock] a dialog that the page cannot show', msg);
      return;
    }
    this.ask({
      view: () => dialogView(parsed.spec, ui.host?.platform ?? 'windows'),
      answer: (choice) => post({ type: 'dialogResult', dialogId: parsed.dialogId, choice }),
    });
  }

  /**
   * Show a dialog, or queue it behind the one that shows. The function it returns takes the dialog back with no
   * answer, whether it waits or shows, for a question that no longer applies.
   */
  ask<C extends string>(request: DialogRequest<C>): () => void {
    // Each answer comes from a button or the cancel choice of the request's own view, so it is one of its C.
    const queued: DialogRequest<string> = { view: () => request.view(), body: request.body, answer: (choice) => request.answer(choice as C) };
    if (this.answering) this.followUps.push(queued);
    else {
      this.queue.push(queued);
      if (!this.current) this.next();
    }
    return () => this.withdraw(queued);
  }

  private withdraw(request: DialogRequest<string>) {
    for (const list of [this.queue, this.followUps]) {
      const at = list.indexOf(request);
      if (at >= 0) list.splice(at, 1);
    }
    const cur = this.current;
    if (cur?.request !== request) return;
    this.hide();
    if (this.queue.length > 0) this.next();
    else cur.returnFocus?.focus({ preventScroll: true });
  }

  private hide() {
    this.current = null;
    this.backdrop.hidden = true;
    this.backdrop.replaceChildren();
    this.setPageInert(false);
  }

  private next() {
    const request = this.queue.shift();
    if (!request) return;
    closeMenu();
    const view = request.view();
    const n = ++this.shown;
    const titleId = `zb-dialog-title-${n}`;
    const textId = `zb-dialog-text-${n}`;
    const buttons = view.buttons.map((b) =>
      h(
        'button',
        { type: 'button', class: `zb-dialog-button${b.primary ? ' primary' : ''}`, 'data-choice': b.choice, on: { click: () => this.answer(b.choice) } },
        b.label,
      ),
    );
    const dialog = h(
      'div',
      {
        class: `zb-dialog zb-dialog-${view.level}`,
        role: view.level === 'info' ? 'dialog' : 'alertdialog',
        'aria-modal': 'true',
        'aria-labelledby': titleId,
        'aria-describedby': textId,
      },
      h('h2', { class: 'zb-dialog-title', id: titleId }, view.title),
      h('p', { class: 'zb-dialog-text', id: textId }, view.text),
      request.body ?? null,
      h('div', { class: 'zb-dialog-buttons' }, buttons),
    );
    this.current = { request, cancel: view.cancel, returnFocus: document.activeElement instanceof HTMLElement ? document.activeElement : null };
    this.backdrop.replaceChildren(dialog);
    this.backdrop.hidden = false;
    this.backdrop.inert = false;
    this.setPageInert(true);
    (buttons.find((b) => b.classList.contains('primary')) ?? buttons[0])?.focus();
  }

  private answer(choice: string) {
    const cur = this.current;
    if (!cur) return;
    this.hide();
    // The dialog is gone before its answer runs. A question that the answer asks shows next, and the queue goes on
    // even when the answer fails.
    this.answering = true;
    try {
      cur.request.answer(choice);
    } finally {
      this.answering = false;
      this.queue.unshift(...this.followUps.splice(0));
      if (this.queue.length > 0) this.next();
      else cur.returnFocus?.focus({ preventScroll: true });
    }
  }

  private onKey(e: KeyboardEvent) {
    if (!this.current) return;
    // Nothing behind the dialog gets a key: no tab switch, no shortcut, no typing.
    e.stopImmediatePropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      this.answer(this.current.cancel);
      return;
    }
    if (e.key === 'Tab') {
      const items = focusables(this.backdrop);
      if (items.length === 0) return;
      const i = items.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      const n = items.length;
      items[i < 0 ? 0 : (i + (e.shiftKey ? n - 1 : 1)) % n].focus();
      return;
    }
    // Arrow keys move between the buttons, as in a system dialog.
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const items = focusables(this.backdrop);
      const i = items.indexOf(document.activeElement as HTMLElement);
      if (i < 0) return;
      e.preventDefault();
      const n = items.length;
      items[(i + (e.key === 'ArrowRight' ? 1 : n - 1)) % n].focus();
      return;
    }
    // Enter and Space work on the focused button. Other keys stay inside.
    if (!(document.activeElement instanceof HTMLButtonElement && this.backdrop.contains(document.activeElement))) e.preventDefault();
  }

  private setPageInert(on: boolean) {
    if (on) {
      this.inertByUs = [...document.body.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el !== this.backdrop && !el.inert);
      for (const el of this.inertByUs) el.inert = true;
    } else {
      for (const el of this.inertByUs) el.inert = false;
      this.inertByUs = [];
    }
  }
}
