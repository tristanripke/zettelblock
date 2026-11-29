// Settings, Files (ARCHITECTURE.md 14.1, 17.2, 18.5): where new sheets go, the file types, and on a Linux AppImage the
// entry in the applications menu.
import { t } from '../../i18n';
import type { ShellError } from '../../shell';
import { h } from '../../widgets/dom';
import type { SettingsCtx } from './context';
import { FILE_TYPE_ROWS, MODE_LABELS } from './model';
import { group, groupWithId, row } from './parts';

export function files(ctx: SettingsCtx): Node[] {
  const { s } = ctx;
  const loc = s.newSheet.location;
  const option = (value: typeof loc, label: string, extra: Node | null = null) =>
    h(
      'label',
      { class: 'zb-settings-radio' },
      h('input', { type: 'radio', name: 'zb-settings-sheet', checked: loc === value, 'data-fk': `sheet:${value}`, on: { change: () => void ctx.apply({ newSheet: { location: value } }, 'sheet') } }),
      h('span', null, label),
      extra,
    );
  const folder = h(
    'span',
    { class: 'zb-settings-folder' },
    h('span', { class: 'zb-settings-path', title: s.newSheet.folder ?? '' }, s.newSheet.folder ?? t('settings.sections.documents')),
    h(
      'button',
      {
        type: 'button',
        class: 'zb-settings-button',
        'data-fk': 'sheet-folder',
        on: {
          click: () =>
            void ctx.call('folderDialog', { defaultPath: s.newSheet.folder }).then(
              (r) => (r.path ? ctx.apply({ newSheet: { location: 'fixedFolder', folder: r.path } }, 'sheet') : undefined),
              (e: ShellError) => ctx.setError('sheet', e.message),
            ),
        },
      },
      t('settings.sections.change'),
    ),
  );

  return [
    group(
      t('settings.sections.new_sheets'),
      row(
        ctx,
        'sheet',
        t('settings.sections.where_new_sheets_go'),
        t('settings.sections.a_new_sheet_is_a'),
        h(
          'div',
          { class: 'zb-settings-stack', role: 'radiogroup', 'aria-labelledby': 'zb-settings-l-sheet' },
          // The default comes first.
          option('ask', t('settings.sections.ask_each_time')),
          option('currentFolder', t('settings.sections.next_to_the_current_file')),
          option('fixedFolder', t('settings.sections.in_one_folder'), folder),
        ),
        'zb-settings-row-wide',
      ),
    ),
    groupWithId(
      'file-types',
      t('settings.sections.file_types'),
      h(
        'table',
        { class: 'zb-settings-table' },
        h('thead', null, h('tr', null, h('th', null, t('settings.sections.files')), h('th', null, t('settings.sections.extensions')), h('th', null, t('settings.sections.opens_as')))),
        h(
          'tbody',
          null,
          FILE_TYPE_ROWS.map((r) => h('tr', null, h('td', null, r.label), h('td', { class: 'zb-settings-muted' }, r.types.map((t) => `.${t}`).join(' ')), h('td', null, MODE_LABELS[r.mode]))),
        ),
      ),
      h('div', { class: 'zb-settings-help zb-settings-group-help' }, t('settings.sections.change_the_view_of_one')),
    ),
    ...appMenu(ctx),
  ];
}

/**
 * The Linux AppImage has no installer, so it offers an entry in the applications menu (18.6). The Shell says
 * whether that applies (`available`). On Windows, macOS, .deb, and .rpm the group does not show.
 * The page sends no path: the Shell writes the .desktop file and the icon itself.
 */
function appMenu(ctx: SettingsCtx): Node[] {
  if (ctx.host?.platform !== 'linux') return [];
  const state = ctx.local.appMenu;
  if (state === undefined) {
    ctx.local.appMenu = 'loading';
    void ctx.call('appMenu', { action: 'status' }).then(
      (r) => {
        ctx.local.appMenu = r;
        ctx.rerender();
      },
      () => {
        // A Shell without appMenu: nothing to offer.
        ctx.local.appMenu = { available: false, added: false, path: null };
        ctx.rerender();
      },
    );
    return [];
  }
  if (state === 'loading' || state.available !== true) return [];
  const act = (action: 'add' | 'remove') =>
    void ctx.call('appMenu', { action }).then(
      (r) => {
        ctx.local.appMenu = { ...r, available: true };
        ctx.setError('app-menu', null);
      },
      (e: ShellError) => ctx.setError('app-menu', e.message),
    );
  return [
    group(
      t('settings.sections.applications_menu'),
      row(
        ctx,
        'app-menu',
        t('settings.sections.zettelblock_in_the_applications_menu'),
        state.added
          ? state.path
            ? t('settings.sections.app_menu_added', { path: state.path })
            : t('settings.sections.app_menu_added_apps')
          : t('settings.sections.this_appimage_is_not_in'),
        h(
          'button',
          { type: 'button', class: state.added ? 'zb-settings-button' : 'zb-settings-button primary', 'data-fk': 'app-menu', on: { click: () => act(state.added ? 'remove' : 'add') } },
          state.added ? t('settings.sections.remove') : t('settings.sections.add'),
        ),
      ),
    ),
  ];
}
