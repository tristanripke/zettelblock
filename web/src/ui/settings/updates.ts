// Settings, Updates (ARCHITECTURE.md 19.5, 18.8): how Zettelblock checks for updates, the state of an update with its
// release notes, and the What's new switch.
import { dateTime, language, t } from '../../i18n';
import type { ShellError } from '../../shell';
import { h } from '../../widgets/dom';
import type { UpdateState } from '../state';
import type { SettingsCtx } from './context';
import { shownUpdateMode, updateChoices, UPDATE_PRIVACY_URL, WEBSITE_URL } from './model';
import { group, linkButton, markdownView, row, toggle } from './parts';

// While updateMode is null, Zettelblock does not check for updates, and the first-start card asks again at the
// next start. The text must not say that the app "stays offline", because the preview loads web images.

/** The release notes of an update in the UI language: notes_de in German, else the English notes. */
export function updateNotes(u: Pick<UpdateState, 'notes' | 'notesDe'>): string | null {
  return (language() === 'de' && u.notesDe) || u.notes;
}

/**
 * The What's new switch (19.5): on by default. A build without the updater gets updates too (a
 * package manager), so both forms of the section show it. A Shell without the setting shows no row.
 */
function whatsNewRow(ctx: SettingsCtx): Node | null {
  if (ctx.s.whatsNew === undefined) return null;
  return row(
    ctx,
    'whatsnew',
    t('settings.sections.show_whats_new_after_an'),
    t('settings.sections.a_small_card_shows_the'),
    toggle('whatsnew', ctx.s.whatsNew, (v) => void ctx.apply({ whatsNew: v }, 'whatsnew')),
  );
}

/** The error line of Updates: the catalog text of the Shell's code, else the Shell's English text. */
export function updateErrorText(u: UpdateState): string {
  switch (u.errorCode) {
    case 'unreachable':
      return t('settings.sections.update_error_unreachable');
    case 'noUpdate':
      return t('settings.sections.update_error_no_update');
    case 'badSignature':
      return t('settings.sections.update_error_bad_signature');
    case 'failed':
      return t('settings.sections.update_error_failed');
    default:
      return u.error ?? t('settings.sections.the_check_failed');
  }
}

export function updates(ctx: SettingsCtx): Node[] {
  const { s, update } = ctx;
  if (s.updateMode === undefined && update === null) {
    return [
      group(
        t('settings.sections.updates'),
        h('div', { class: 'zb-settings-help zb-settings-group-help' }, t('settings.sections.this_build_has_no_updater'), linkButton(ctx, 'zettelblock.app', WEBSITE_URL[language()], 'updates'), '.'),
        whatsNewRow(ctx),
      ),
    ];
  }
  const u = update;
  const command = (action: 'check' | 'download' | 'restart') =>
    void ctx.call('updateCommand', { action }).then(
      () => ctx.setError('updates', null),
      (e: ShellError) => ctx.setError('updates', e.message),
    );
  const mode = shownUpdateMode(s.updateMode ?? null, u);
  const choices = updateChoices(u);
  const last = u?.lastCheck ? dateTime(u.lastCheck) : t('settings.sections.never');
  let status: Node | null = null;
  switch (u?.state) {
    case 'checking':
      status = h('div', { class: 'zb-settings-muted', role: 'status' }, t('settings.sections.checking_for_updates'));
      break;
    case 'upToDate':
      status = h('div', { class: 'zb-settings-ok', role: 'status' }, t('settings.sections.zettelblock_is_up_to_date'));
      break;
    case 'available':
    case 'downloading':
    case 'ready':
      status = h(
        'div',
        { class: 'zb-settings-update' },
        h('div', { class: 'zb-settings-update-title' }, t(u.state === 'ready' ? 'settings.sections.update_ready' : 'settings.sections.update_available', { version: u.version ?? '' })),
        // The notes of the new version come from latest.json (18.8), in the UI language with English as the fallback.
        updateNotes(u)
          ? h(
              'div',
              { class: 'zb-settings-notes', tabindex: 0, role: 'document', 'aria-label': t('settings.sections.release_notes_for_zettelblock_x', { version: u.version ?? '' }).trim(), 'data-scroll': 'notes' },
              markdownView(ctx, updateNotes(u)!, 'notes', 'updates', 5),
            )
          : null,
        u.state === 'downloading'
          ? h('div', { class: 'zb-settings-progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round((u.progress ?? 0) * 100) }, h('span', { style: `width:${Math.round((u.progress ?? 0) * 100)}%` }))
          : !u.canInstall
            ? linkButton(ctx, t('settings.sections.get_it_on_zettelblock_app'), u.downloadUrl ?? WEBSITE_URL[language()], 'updates')
            : h(
                'button',
                { type: 'button', class: 'zb-settings-button primary', 'data-fk': 'update-go', on: { click: () => command(u.state === 'ready' ? 'restart' : 'download') } },
                u.state === 'ready' ? t('settings.sections.restart_to_update') : t('settings.sections.download_and_restart'),
              ),
      );
      break;
    case 'error':
      status = h('div', { class: 'zb-settings-error', role: 'alert' }, updateErrorText(u), ' ', h('button', { type: 'button', class: 'zb-settings-link', 'data-fk': 'update-retry', on: { click: () => command('check') } }, t('settings.sections.try_again')));
      break;
  }
  return [
    group(
      t('settings.sections.updates'),
      row(
        ctx,
        'update-mode',
        t('settings.sections.check_for_updates'),
        // The popup shows updateMode as it is (shownUpdateMode), and only the first-start card preselects (19.5).
        (mode && choices.find((c) => c.value === mode)?.help) ?? t('settings.sections.not_chosen_yet_zettelblock_stays'),
        // The labels of the first-start card, each of which says that the app goes online, then the link.
        h(
          'div',
          { class: 'zb-settings-stack', role: 'radiogroup', 'aria-labelledby': 'zb-settings-l-update-mode' },
          choices.map((c) =>
            h(
              'label',
              { class: 'zb-settings-radio' },
              h('input', { type: 'radio', name: 'zb-settings-update-mode', checked: mode === c.value, 'data-fk': `update-mode:${c.value}`, on: { change: () => void ctx.apply({ updateMode: c.value }, 'update-mode') } }),
              h('span', null, c.label),
            ),
          ),
          linkButton(ctx, t('settings.sections.privacy_notice'), UPDATE_PRIVACY_URL[language()], 'update-mode'),
        ),
        'zb-settings-row-wide',
      ),
      row(
        ctx,
        'updates',
        t('settings.sections.version_x', { version: u?.current ?? ctx.host?.version ?? '' }),
        t('settings.sections.last_check_x', { last }),
        h('button', { type: 'button', class: 'zb-settings-button', disabled: u?.state === 'checking' || u?.state === 'downloading', 'data-fk': 'update-check', on: { click: () => command('check') } }, t('settings.sections.check_for_updates')),
      ),
      status,
      whatsNewRow(ctx),
    ),
  ];
}
