// What the buttons of the recovery bar do (ARCHITECTURE.md 3.2): the difference in a dialog, and the questions and
// calls that open the kept edits in a new tab or discard them. The Shell then sends recoveryDone, and the bar goes.
import { t } from '../i18n';
import { recoveryLine, type RecoveryAction, type RecoveryOffer } from '../recovery';
import type { DialogHost, DialogRequest } from './dialog';
import { discardRecoveryView, recoveryDifferenceView } from './dialogmodel';
import { diffView } from './diffview';
import { h } from '../widgets/dom';
import { shellCall, ui } from './store';

/** What the dialogs read of a document. */
export interface RecoveredDoc {
  readonly id: string;
  /** The text of the tab: the file as it is now, with any edit since it opened. */
  readonly text: string;
  readonly recovery: RecoveryOffer | null;
  fileName(): string;
}

export class RecoveryActions {
  /** The dialogs that show or wait, by document, each as the function that takes it back. */
  private readonly asked = new Map<string, Set<() => void>>();

  constructor(private readonly dialogs: DialogHost) {}

  /** The tab of `docId` closed, or the Shell has dropped its edits: its dialogs go with no answer. */
  forget(docId: string) {
    const withdraws = this.asked.get(docId);
    this.asked.delete(docId);
    for (const withdraw of withdraws ?? []) withdraw();
  }

  run(doc: RecoveredDoc, action: RecoveryAction) {
    const offer = doc.recovery;
    if (!offer) return;
    const platform = () => ui.host?.platform ?? 'windows';
    if (action === 'showDifference') {
      const body = h('div', { class: 'zb-dialog-diff' });
      const view = () => {
        // From the file as it is when the dialog shows to the kept edits: the added lines are the edits that were not
        // saved. The key line above the diff says so.
        const name = doc.fileName();
        body.replaceChildren(diffView(doc.text, offer.text, t('ui.recovery.diff_key'), t('ui.recovery.unsaved_edits_to', { name })));
        return recoveryDifferenceView(name, recoveryLine(offer.cause), platform());
      };
      // Close leaves the bar. The other answers do what the bar's buttons do, after the dialog has gone, so Discard
      // asks its question as the next dialog.
      this.ask(doc.id, {
        view,
        body,
        answer: (choice) => {
          if (choice !== 'close') this.run(doc, choice);
        },
      });
    } else if (action === 'openSeparately') this.call(doc.id, 'openSeparately');
    else
      this.ask(doc.id, {
        view: () => discardRecoveryView(doc.fileName(), platform()),
        answer: (choice) => {
          if (choice === 'discard') this.call(doc.id, 'discard');
        },
      });
  }

  /** Ask through the dialog host, and keep the way to take the dialog back until it is answered. */
  private ask<C extends string>(docId: string, request: DialogRequest<C>) {
    const withdraws = this.asked.get(docId) ?? new Set<() => void>();
    this.asked.set(docId, withdraws);
    const withdraw = this.dialogs.ask<C>({
      ...request,
      answer: (choice) => {
        withdraws.delete(withdraw);
        request.answer(choice);
      },
    });
    withdraws.add(withdraw);
  }

  /** The bar stays when the Shell refuses, so the user can try again. */
  private call(tabId: string, action: 'openSeparately' | 'discard') {
    void shellCall('recoveryAction', { tabId, action }).catch((err: unknown) => console.warn(`[zettelblock] recoveryAction ${action} failed`, err));
  }
}
