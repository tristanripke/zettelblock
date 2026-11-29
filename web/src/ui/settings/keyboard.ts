// Settings, Shortcuts (ARCHITECTURE.md 13.1). The section id stays `keyboard`. Each action has its chord, a recorder
// to change it, and a reset. A filter finds the actions by name or by keys.
import { t } from '../../i18n';
import { chordFromEvent, macKeys } from '../../keys';
import { h } from '../../widgets/dom';
import type { SettingsCtx } from './context';
import { changedActions, checkChord, chordCaps, KEY_ACTIONS, keyActionMatches } from './model';
import { closeIcon, group, row, searchIcon } from './parts';

/** The fixed tab chords as the platform names them (18.3.8). */
const tabDigits = () => (macKeys() ? t('settings.sections.tab_digits', { first: 'Cmd+1', last: 'Cmd+9' }) : t('settings.sections.tab_digits', { first: `${t('keys.ctrl')}+1`, last: `${t('keys.ctrl')}+9` }));

function keycaps(chord: string | null) {
  const caps = chordCaps(chord);
  if (caps.length === 0) return h('span', { class: 'zb-settings-muted' }, t('settings.sections.none'));
  return h('span', { class: 'zb-settings-keys' }, caps.map((c) => h('kbd', null, c)));
}

/**
 * Show the rows that match the filter, and update the clear button, the count, and the empty
 * line. It changes the rows in place, so the search field keeps its caret while the user types.
 */
function filterKeyRows(root: HTMLElement, text: string) {
  let shown = 0;
  for (const r of root.querySelectorAll<HTMLElement>('.zb-settings-key-row')) {
    const match = keyActionMatches(r.dataset.label ?? '', r.dataset.chord || null, text);
    r.hidden = !match;
    if (match) shown++;
  }
  const clear = root.querySelector<HTMLElement>('.zb-settings-search-clear');
  if (clear) clear.hidden = !text;
  const count = root.querySelector<HTMLElement>('.zb-settings-search-count');
  // The count is for screen readers (aria-live). The list itself shows the result.
  if (count) count.textContent = text ? (shown === 1 ? t('settings.sections.1_shortcut_matches') : t('settings.sections.x_shortcuts_match', { shown })) : '';
  const empty = root.querySelector<HTMLElement>('.zb-settings-search-empty');
  if (empty) {
    empty.hidden = shown > 0;
    empty.textContent = t('settings.sections.no_shortcut_matches_x', { text: text.trim() });
  }
}

/** The keyboard section handles keys while it records a chord. Returns true when it used the key. */
export function keyboardKey(ctx: SettingsCtx, e: KeyboardEvent): boolean {
  const action = ctx.local.recording;
  if (!action) {
    // Esc in the search field with text clears the search, and the next Esc closes Settings.
    const field = e.target as HTMLElement | null;
    if (e.key === 'Escape' && field?.dataset?.fk === 'keys-filter' && ctx.local.keyFilter) {
      e.preventDefault();
      e.stopPropagation();
      ctx.local.keyFilter = '';
      ctx.rerender();
      return true;
    }
    return false;
  }
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Escape') {
    ctx.local.recording = null;
    ctx.rerender();
    return true;
  }
  if (e.key === 'Backspace' || e.key === 'Delete') {
    ctx.local.recording = null;
    void ctx.apply({ keymap: { [action]: null } }, `key:${action}`);
    return true;
  }
  const chord = chordFromEvent(e);
  if (!chord) return true; // A modifier alone: wait for the key.
  ctx.local.recording = null;
  const check = checkChord(ctx.s.keymap, action, chord);
  if (check.kind === 'fixed') ctx.setError(`key:${action}`, t('settings.sections.x_stay_fixed_they_go', { digits: tabDigits() }));
  else if (check.kind === 'same') ctx.rerender();
  else if (check.kind === 'conflict') {
    ctx.local.conflict = { action, chord, other: check.other, otherLabel: check.otherLabel };
    ctx.rerender();
  } else void ctx.apply({ keymap: { [action]: chord } }, `key:${action}`);
  return true;
}

export function keyboard(ctx: SettingsCtx): Node[] {
  const { s } = ctx;
  const rec = ctx.local.recording;
  const conflict = ctx.local.conflict;
  const changed = new Set(changedActions(s.keymap));

  const rows = KEY_ACTIONS.map((a) => {
    const key = `key:${a.name}`;
    const recording = rec === a.name;
    const error = ctx.local.errors.get(key);
    const clash = conflict?.action === a.name ? conflict : undefined;
    return h(
      'div',
      { class: `zb-settings-key-row${recording ? ' recording' : ''}`, 'data-row': key, 'data-label': a.label, 'data-chord': s.keymap[a.name] ?? '' },
      h('span', { class: 'zb-settings-key-label' }, a.label),
      // While the row records, the current keys stay in place (dimmed) and the hint gets its own line below.
      h('span', { class: recording ? 'zb-settings-key-current is-recording' : 'zb-settings-key-current' }, keycaps(s.keymap[a.name])),
      h(
        'span',
        { class: 'zb-settings-key-buttons' },
        h(
          'button',
          {
            type: 'button',
            class: 'zb-settings-button',
            'data-fk': `${key}:change`,
            'aria-label': t('settings.sections.change_the_shortcut_for_x', { label: a.label }),
            on: {
              click: () => {
                ctx.local.conflict = null;
                ctx.local.errors.delete(key);
                ctx.local.recording = a.name;
                ctx.rerender();
              },
            },
          },
          recording ? t('settings.sections.recording') : t('settings.sections.change'),
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'zb-settings-button',
            disabled: !changed.has(a.name),
            'data-fk': `${key}:reset`,
            'aria-label': t('settings.sections.reset_the_shortcut_for_x', { label: a.label }),
            on: { click: () => void ctx.apply({ keymap: { [a.name]: 'default' } }, key) },
          },
          t('settings.sections.reset'),
        ),
      ),
      recording ? h('div', { class: 'zb-settings-recording', role: 'status' }, t('settings.sections.press_the_new_keys_esc')) : null,
      clash
        ? h(
            'div',
            { class: 'zb-settings-conflict', role: 'alert' },
            h('span', null, chordCaps(clash.chord).join('+'), t('settings.sections.is_in_use_by_x', { otherLabel: clash.otherLabel })),
            h(
              'button',
              {
                type: 'button',
                class: 'zb-settings-button primary',
                'data-fk': `${key}:replace`,
                on: {
                  click: () => {
                    ctx.local.conflict = null;
                    void ctx.apply({ keymap: { [clash.action]: clash.chord, [clash.other]: null } }, key);
                  },
                },
              },
              t('settings.sections.replace'),
            ),
            h(
              'button',
              {
                type: 'button',
                class: 'zb-settings-button',
                'data-fk': `${key}:cancel`,
                on: {
                  click: () => {
                    ctx.local.conflict = null;
                    ctx.rerender();
                  },
                },
              },
              t('settings.sections.cancel'),
            ),
          )
        : null,
      error ? h('div', { class: 'zb-settings-error', role: 'alert' }, error) : null,
    );
  });

  // A search bar in the shortcuts list finds and edits shortcuts. It sits at the top with Reset all, which is
  // right-aligned above the list.
  const filter = ctx.local.keyFilter;
  const onFilter = (field: HTMLInputElement) => {
    ctx.local.keyFilter = field.value;
    const section = field.closest<HTMLElement>('.zb-settings-group');
    if (section) filterKeyRows(section, field.value);
  };
  const search = h(
    'div',
    { class: 'zb-settings-search', role: 'search' },
    searchIcon(),
    h('input', {
      type: 'text',
      class: 'zb-settings-search-input',
      'data-fk': 'keys-filter',
      value: filter,
      placeholder: t('settings.sections.search_shortcuts'),
      'aria-label': t('settings.sections.search_shortcuts_by_name_or'),
      'aria-controls': 'zb-settings-keylist',
      autocomplete: 'off',
      spellcheck: 'false',
      on: { input: (e) => onFilter(e.target as HTMLInputElement) },
    }),
    h(
      'button',
      {
        type: 'button',
        class: 'zb-settings-search-clear',
        'data-fk': 'keys-filter-clear',
        'aria-label': t('settings.sections.clear_the_search'),
        title: t('settings.sections.clear_esc'),
        on: {
          click: (e) => {
            const field = (e.currentTarget as HTMLElement).parentElement?.querySelector<HTMLInputElement>('.zb-settings-search-input');
            if (!field) return;
            field.value = '';
            onFilter(field);
            field.focus();
          },
        },
      },
      closeIcon(),
    ),
  );
  const list = group(
    t('settings.sections.shortcuts'),
    h(
      'div',
      { class: 'zb-settings-actions zb-settings-actions-top' },
      search,
      h(
          'button',
          {
            type: 'button',
            class: 'zb-settings-button',
            disabled: changed.size === 0,
            'data-fk': 'keys-reset-all',
            on: { click: () => void ctx.apply({ keymap: Object.fromEntries(KEY_ACTIONS.map((a) => [a.name, 'default'])) }, 'keys') },
          },
          t('settings.sections.reset_all'),
        ),
      ),
      row(ctx, 'keys', '', null, [], 'zb-settings-row-errors'),
      h('div', { class: 'zb-settings-help zb-settings-group-help' }, t('settings.sections.x_go_to_the_tabs', { digits: tabDigits() })),
      h('div', { class: 'zb-settings-search-count zb-settings-sr-only', role: 'status', 'aria-live': 'polite' }),
      h('div', { class: 'zb-settings-keylist', id: 'zb-settings-keylist' }, rows),
      h('div', { class: 'zb-settings-search-empty zb-settings-muted', hidden: true }),
  );
  filterKeyRows(list, filter);
  return [list];
}
