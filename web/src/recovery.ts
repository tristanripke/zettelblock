// The recovery bar (ARCHITECTURE.md 3.2): the app closed while a tab had edits that it could not save, and the Shell
// kept them. When the file opens again, the bar on its tab says why and offers the edits: show the difference, open
// them in a new tab, or discard them. It stays until the user chooses, also after a restart, because the Shell offers
// the edits with each open until then. The window UI does what the buttons ask (DocHost.recoveryAction).
import { showPanel, type Panel } from '@codemirror/view';
import type { Extension } from '@codemirror/state';
import { t } from './i18n';
import './recovery.css';

/** Why the edits were not saved: the file changed just before, the write failed, or the file was gone. */
export type RecoveryCause = 'changedOnDisk' | 'writeFailed' | 'fileDeleted';

/** Edits that the Shell kept for a file: the text of the tab when the app closed. */
export interface RecoveryOffer {
  text: string;
  /** Null for a copy that does not name its cause. */
  cause: RecoveryCause | null;
}

/** What a button of the bar asks for. */
export type RecoveryAction = 'showDifference' | 'openSeparately' | 'discard';

/** The line of the bar, one whole sentence for each cause. */
export function recoveryLine(cause: RecoveryCause | null): string {
  switch (cause) {
    case 'changedOnDisk':
      return t('editor.recovery.changed_on_disk');
    case 'writeFailed':
      return t('editor.recovery.write_failed');
    case 'fileDeleted':
      return t('editor.recovery.file_deleted');
    default:
      return t('editor.recovery.not_saved');
  }
}

/** The bar as a top panel of the view, with a button for each action. */
export function recoveryBar(offer: RecoveryOffer, act: (action: RecoveryAction) => void): Extension {
  return showPanel.of((): Panel => {
    const dom = document.createElement('div');
    dom.className = 'zb-recoverybar';
    dom.setAttribute('role', 'group');
    const line = recoveryLine(offer.cause);
    dom.setAttribute('aria-label', line);
    const text = document.createElement('span');
    // The look of the edit bar's text and buttons (3.5).
    text.className = 'zb-agentbar-text';
    text.textContent = line;
    text.title = line;
    const button = (label: string, action: RecoveryAction) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'zb-agentbar-button';
      b.dataset.fk = `recovery:${action}`;
      b.textContent = label;
      b.title = label;
      b.addEventListener('click', () => act(action));
      return b;
    };
    dom.append(
      text,
      button(t('editor.recovery.show_the_difference'), 'showDifference'),
      button(t('editor.recovery.open_in_a_new_tab'), 'openSeparately'),
      button(t('editor.recovery.discard'), 'discard'),
    );
    return { dom, top: true };
  });
}
