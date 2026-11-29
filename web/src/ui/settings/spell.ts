// Settings, Spell check (ARCHITECTURE.md 16.1, 18.3.9): the switch, the languages of the system spell checker, and
// the personal word list.
import { t } from '../../i18n';
import type { ShellError } from '../../shell';
import { h } from '../../widgets/dom';
import type { SettingsCtx } from './context';
import { closeIcon, group, linkButton, row, toggle } from './parts';

export interface SpellInfo {
  supported: { tag: string; name: string }[];
  /** Null or missing: no hint (a host without system languages). */
  addHint?: { kind: 'settings' | 'packages' | 'none'; target: string | null } | null;
}

export function spell(ctx: SettingsCtx): Node[] {
  const { s } = ctx;
  let info = ctx.local.spellInfo;
  if (info === undefined) {
    ctx.local.spellInfo = 'loading';
    info = 'loading';
    ctx.call('spellInfo').then(
      (r) => {
        ctx.local.spellInfo = r;
        ctx.rerender();
      },
      (e: ShellError) => {
        ctx.local.spellInfo = { error: e.message };
        ctx.rerender();
      },
    );
  }

  let languages: Node;
  if (info === 'loading') languages = h('div', { class: 'zb-settings-muted' }, t('settings.sections.loading_the_languages'));
  else if ('error' in info) languages = h('div', { class: 'zb-settings-error' }, info.error);
  else {
    const chosen = new Set(s.spellcheck.languages.map((l) => l.toLowerCase()));
    const list = info.supported.length
      ? h(
          'div',
          { class: 'zb-settings-checklist', role: 'group', 'aria-labelledby': 'zb-settings-l-languages' },
          info.supported.map((l) =>
            h(
              'label',
              { class: 'zb-settings-check' },
              h('input', {
                type: 'checkbox',
                checked: chosen.has(l.tag.toLowerCase()),
                'data-fk': `lang:${l.tag}`,
                on: {
                  change: (e) => {
                    const on = (e.target as HTMLInputElement).checked;
                    const next = on ? [...s.spellcheck.languages, l.tag] : s.spellcheck.languages.filter((x) => x.toLowerCase() !== l.tag.toLowerCase());
                    void ctx.apply({ spellcheck: { languages: next } }, 'languages');
                  },
                },
              }),
              h('span', null, l.name),
              h('span', { class: 'zb-settings-muted zb-settings-tag' }, l.tag),
            ),
          ),
        )
      : h('div', { class: 'zb-settings-muted' }, t('settings.sections.no_spell_checker_is_installed'));
    const hint =
      info.addHint?.kind === 'settings' && info.addHint.target
        ? linkButton(ctx, t('settings.sections.add_languages_in_the_system'), info.addHint.target, 'languages')
        : info.addHint?.kind === 'packages' && info.addHint.target
          ? h('div', { class: 'zb-settings-help' }, t('settings.sections.for_more_languages_install_a'), h('code', null, info.addHint.target), '.')
          : null;
    languages = h('div', { class: 'zb-settings-stack' }, list, hint);
  }

  const words = s.spellcheck.words;
  const wordList = words.length
    ? h(
        'ul',
        { class: 'zb-settings-words', 'aria-labelledby': 'zb-settings-l-words' },
        words.map((w) =>
          h(
            'li',
            null,
            h('span', null, w),
            h(
              'button',
              {
                type: 'button',
                class: 'zb-settings-icon-button',
                'aria-label': t('settings.sections.remove_x', { w }),
                title: t('settings.sections.remove'),
                'data-fk': `word:${w}`,
                on: { click: () => void ctx.apply({ spellcheck: { words: words.filter((x) => x !== w) } }, 'words') },
              },
              closeIcon(),
            ),
          ),
        ),
      )
    : h('div', { class: 'zb-settings-muted' }, t('settings.sections.no_words_yet_add_a'));

  return [
    group(
      t('settings.sections.spelling'),
      row(ctx, 'spell', t('settings.sections.check_spelling'), t('settings.sections.marks_unknown_words_in_prose'), toggle('spell', s.spellcheck.enabled, (v) => void ctx.apply({ spellcheck: { enabled: v } }, 'spell'))),
    ),
    group(t('settings.sections.languages'), row(ctx, 'languages', t('settings.sections.languages'), t('settings.sections.zettelblock_checks_each_word_against'), languages, 'zb-settings-row-wide')),
    group(t('settings.sections.personal_word_list'), row(ctx, 'words', t('settings.sections.your_words'), t('settings.sections.zettelblock_accepts_these_words_in'), wordList, 'zb-settings-row-wide')),
  ];
}
