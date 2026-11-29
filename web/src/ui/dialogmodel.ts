import { t } from '../i18n';
// The web dialogs of 19.6: the kinds that the Shell asks for, their texts,
// and their buttons. Pure functions, so the tests can check them.

/** The answers of the dialogs that the Shell asks for. */
export type DialogChoice = 'save' | 'discard' | 'cancel' | 'ok';

export type DialogSpec =
  | { kind: 'unsavedClose'; name: string }
  /** Before the window closes: the untitled tabs with text. Save asks for a place per tab. */
  | { kind: 'unsavedQuit'; names: string[] }
  | { kind: 'deletedOnDisk'; name: string }
  | { kind: 'saveFailed'; path: string; error: string }
  | { kind: 'message'; level: 'error' | 'info'; title: string; text: string };

export interface DialogButton<C extends string = DialogChoice> {
  choice: C;
  label: string;
  primary?: boolean;
}

export interface DialogView<C extends string = DialogChoice> {
  title: string;
  text: string;
  level: 'question' | 'error' | 'info';
  /** In the order of the platform: the primary button first on Windows, last on macOS and Linux. */
  buttons: DialogButton<C>[];
  /** The choice of Esc and of the close button. */
  cancel: C;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

/** Read a `dialog` message. Returns null for a message that the page cannot show. */
export function parseDialog(msg: Record<string, unknown>): { dialogId: string | number; spec: DialogSpec } | null {
  const id = msg.dialogId;
  if (typeof id !== 'string' && typeof id !== 'number') return null;
  const name = str(msg.name);
  switch (msg.kind) {
    case 'unsavedClose':
    case 'deletedOnDisk':
      return name ? { dialogId: id, spec: { kind: msg.kind, name } } : null;
    case 'unsavedQuit': {
      const names = Array.isArray(msg.names) ? msg.names.map(str).filter((n): n is string => n !== null) : [];
      return names.length > 0 ? { dialogId: id, spec: { kind: 'unsavedQuit', names } } : null;
    }
    case 'saveFailed': {
      const path = str(msg.path);
      return path ? { dialogId: id, spec: { kind: 'saveFailed', path, error: str(msg.error) ?? t('ui.dialogmodel.the_write_failed') } } : null;
    }
    case 'message': {
      const text = str(msg.text);
      if (!text) return null;
      return { dialogId: id, spec: { kind: 'message', level: msg.level === 'info' ? 'info' : 'error', title: str(msg.title) ?? 'Zettelblock', text } };
    }
    default:
      return null;
  }
}

const SAVE_BUTTONS: DialogButton[] = [
  { choice: 'save', get label() {
    return t('ui.dialogmodel.save');
  }, primary: true },
  { choice: 'discard', get label() {
    return t('ui.dialogmodel.don_t_save');
  } },
  { choice: 'cancel', get label() {
    return t('ui.dialogmodel.cancel');
  } },
];

/** The title, the text, and the buttons of a dialog on a platform. */
export function dialogView(spec: DialogSpec, platform: 'windows' | 'macos' | 'linux'): DialogView {
  let view: DialogView;
  switch (spec.kind) {
    case 'unsavedClose':
      view = { title: t('ui.dialogmodel.save_changes'), text: t('ui.dialogmodel.do_you_want_to_save', { name: spec.name }), level: 'question', buttons: SAVE_BUTTONS, cancel: 'cancel' };
      break;
    case 'unsavedQuit': {
      const one = spec.names.length === 1;
      view = {
        title: t('ui.dialogmodel.save_changes'),
        text: one ? t('ui.dialogmodel.do_you_want_to_save_2', { name: spec.names[0] }) : `${t('ui.dialogmodel.do_you_want_to_save_3')}\n\n${spec.names.join('\n')}`,
        level: 'question',
        buttons: one ? SAVE_BUTTONS : [{ ...SAVE_BUTTONS[0], label: t('ui.dialogmodel.save_all') }, ...SAVE_BUTTONS.slice(1)],
        cancel: 'cancel',
      };
      break;
    }
    case 'deletedOnDisk':
      view = { title: t('ui.dialogmodel.file_deleted'), text: t('ui.dialogmodel.x_was_deleted_on_disk', { name: spec.name }), level: 'question', buttons: SAVE_BUTTONS, cancel: 'cancel' };
      break;
    case 'saveFailed':
      view = { title: t('ui.dialogmodel.cannot_save'), text: `${spec.path}\n${spec.error}\n\n${t('ui.dialogmodel.x_nx_n_nsave_it')}`, level: 'error', buttons: SAVE_BUTTONS, cancel: 'cancel' };
      break;
    case 'message':
      view = { title: spec.title, text: spec.text, level: spec.level, buttons: [{ choice: 'ok', label: 'OK', primary: true }], cancel: 'ok' };
      break;
  }
  return inPlatformOrder(view, platform);
}

/** Windows puts the main answer first. macOS and GNOME put it last, at the right. */
function inPlatformOrder<C extends string>(view: DialogView<C>, platform: 'windows' | 'macos' | 'linux'): DialogView<C> {
  return platform === 'windows' ? view : { ...view, buttons: [...view.buttons].reverse() };
}

/**
 * The difference of the edits that the Shell kept (3.2): its title and line, Close as the main answer and the answer
 * of Esc, and the bar's two actions.
 */
export function recoveryDifferenceView(
  name: string,
  line: string,
  platform: 'windows' | 'macos' | 'linux',
): DialogView<'close' | 'openSeparately' | 'discard'> {
  return inPlatformOrder(
    {
      title: t('ui.recovery.unsaved_edits_to', { name }),
      text: line,
      level: 'info',
      buttons: [
        { choice: 'close', label: t('ui.history.close'), primary: true },
        { choice: 'openSeparately', label: t('editor.recovery.open_in_a_new_tab') },
        { choice: 'discard', label: t('editor.recovery.discard') },
      ],
      cancel: 'close',
    },
    platform,
  );
}

/** The question before the kept edits go (3.2). Cancel is the main answer and the answer of Esc, because it loses nothing. */
export function discardRecoveryView(name: string, platform: 'windows' | 'macos' | 'linux'): DialogView<'discard' | 'cancel'> {
  return inPlatformOrder(
    {
      title: t('ui.recovery.discard_your_unsaved_edits', { name }),
      text: t('ui.recovery.they_cannot_be_recovered'),
      level: 'question',
      buttons: [
        { choice: 'cancel', label: t('ui.dialogmodel.cancel'), primary: true },
        { choice: 'discard', label: t('editor.recovery.discard') },
      ],
      cancel: 'cancel',
    },
    platform,
  );
}

/** The answers of the dialog that a close shows when the file changed on disk a moment before. */
export type CloseCheckChoice = 'close' | 'keepOpen';

/**
 * The dialog of a close that found a change on disk the tab had not seen (ARCHITECTURE.md 3.3). Keep open is the main
 * answer and the answer of Esc, because it loses nothing.
 */
export function closeCheckView(name: string, platform: 'windows' | 'macos' | 'linux'): DialogView<CloseCheckChoice> {
  return inPlatformOrder(
    {
      title: t('ui.closecheck.title', { name }),
      text: t('ui.closecheck.body'),
      level: 'question',
      buttons: [
        { choice: 'keepOpen', label: t('ui.closecheck.keep_open'), primary: true },
        { choice: 'close', label: t('ui.closecheck.close_anyway') },
      ],
      cancel: 'keepOpen',
    },
    platform,
  );
}
