// The dialog of a close that found a change on disk the tab had not seen (ARCHITECTURE.md 3.3). The Shell did not close
// the tab: it sent the change, which the page merged, and the dialog shows what changed, with Close anyway and Keep
// open. Each such tab gets its own dialog, one at a time, in the order the Shell sent the changes.
import { clockTime, kindLabel } from '../editbar';
import { t, tn } from '../i18n';
import { h } from '../widgets/dom';
import type { DialogHost } from './dialog';
import { closeCheckView, type CloseCheckChoice } from './dialogmodel';
import { diffView } from './diffview';
import { ui } from './store';

/** What the dialog reads of a document. */
export interface CheckedDoc {
  readonly id: string;
  readonly text: string;
  fileName(): string;
}

/** What the answers do. */
export interface CloseCheckActions {
  /** Close anyway: ask the Shell again to close the tab. */
  close(docId: string): void;
  /** Keep open: show the tab. */
  show(docId: string): void;
}

interface Asked {
  doc: CheckedDoc;
  /** The editor text before the change merged. */
  before: string;
  /** The places of the change that kept the editor text, because the user had edited them. */
  conflicts: number;
  /** When the change came. */
  at: number;
  body: HTMLElement;
  /** Takes the dialog back unanswered. */
  withdraw: () => void;
}

export class CloseCheck {
  /** The dialogs that show or wait, by document. */
  private readonly asked = new Map<string, Asked>();

  constructor(
    private readonly dialogs: DialogHost,
    private readonly actions: CloseCheckActions,
  ) {}

  /**
   * A close of `doc` found a change on disk, which merged into `before`, the editor text of that moment. `conflicts`
   * counts the places that kept the editor text. A second close of the same tab while its dialog is asked adds to it.
   */
  ask(doc: CheckedDoc, before: string, conflicts: number) {
    const known = this.asked.get(doc.id);
    if (known) {
      known.conflicts += conflicts;
      this.fill(known);
      return;
    }
    const asked: Asked = { doc, before, conflicts, at: Date.now(), body: h('div', { class: 'zb-dialog-diff zb-closecheck' }), withdraw: () => {} };
    this.asked.set(doc.id, asked);
    asked.withdraw = this.dialogs.ask<CloseCheckChoice>({
      view: () => {
        // A dialog that waited shows the change up to the moment it opens.
        this.fill(asked);
        return closeCheckView(doc.fileName(), ui.host?.platform ?? 'windows');
      },
      body: asked.body,
      answer: (choice) => {
        this.asked.delete(doc.id);
        if (choice === 'close') this.actions.close(doc.id);
        else this.actions.show(doc.id);
      },
    });
  }

  /** The tab of `docId` closed: its dialog, waiting or shown, goes with no answer. */
  forget(docId: string) {
    const asked = this.asked.get(docId);
    if (!asked) return;
    this.asked.delete(docId);
    asked.withdraw();
  }

  /** The text of `doc` changed. A dialog asked for it shows the change up to now, so it never shows an older state. */
  refresh(doc: CheckedDoc) {
    const asked = this.asked.get(doc.id);
    if (asked) this.fill(asked);
  }

  private fill(asked: Asked) {
    const time = clockTime(asked.at);
    const conflict = h('p', { class: 'zb-closecheck-conflict' }, tn('editor.doc.x_changes_from_disk_could_not', asked.conflicts, { count: asked.conflicts }));
    const heading = t('ui.history.changed_at', { kind: kindLabel('external'), time });
    const diff = diffView(asked.before, asked.doc.text, heading, t('ui.history.the_changes_at_x', { time }));
    asked.body.replaceChildren(...(asked.conflicts > 0 ? [conflict, diff] : [diff]));
  }
}
