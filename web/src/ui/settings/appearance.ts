// Settings, Appearance (ARCHITECTURE.md 11.1, 19.2, 18.3.8): the mode, the UI language, the theme, the logo, the
// system title bar on Linux, and the Advanced area with the element colors and the highlight of agent changes.
import { FLASH_CHOICES } from '../../flash';
import { LANGUAGE_NAMES, LANGUAGE_SETTINGS, t } from '../../i18n';
import { h } from '../../widgets/dom';
import type { SettingsCtx } from './context';
import { COLOR_ELEMENTS, FLASH_COLOR_KEY, leafDefault, leafRowVisible } from './model';
import { group, row, segmented, toggle } from './parts';

export function appearance(ctx: SettingsCtx): Node[] {
  const { s, host } = ctx;
  const pal = ctx.palette();
  const mode = ctx.dark ? 'dark' : 'light';
  const platform = host?.platform ?? 'windows';
  const style = ctx.window.buttonLayout?.style ?? null;

  const tiles = h(
    'div',
    { class: 'zb-settings-tiles', role: 'radiogroup', 'aria-labelledby': 'zb-settings-l-theme' },
    pal.themes.map((t) => {
      const c = t[mode];
      return h(
        'button',
        {
          type: 'button',
          role: 'radio',
          class: 'zb-settings-tile',
          'aria-checked': String(s.name === t.name),
          'data-fk': `theme:${t.name}`,
          on: { click: () => void ctx.apply({ name: t.name }, 'theme') },
        },
        h(
          'span',
          { class: 'zb-settings-tile-card', style: `background:${c.surface};border-color:${c.border}` },
          h('span', { class: 'zb-settings-tile-line accent', style: `background:${c.accent}` }),
          h('span', { class: 'zb-settings-tile-line', style: `background:${c.text}` }),
          h('span', { class: 'zb-settings-tile-line short', style: `background:${c.textMuted}` }),
        ),
        h('span', { class: 'zb-settings-tile-label' }, t.label),
      );
    }),
  );

  const leafOn = s.showLogo ?? leafDefault(platform, style);
  return [
    group(
      t('settings.sections.look'),
      row(
        ctx,
        'mode',
        t('settings.sections.mode'),
        t('settings.sections.system_follows_the_light_or'),
        segmented(
          'mode',
          [
            { value: 'system', label: t('settings.sections.system') },
            { value: 'light', label: t('settings.sections.light') },
            { value: 'dark', label: t('settings.sections.dark') },
          ],
          s.mode,
          (v) => void ctx.apply({ mode: v }, 'mode'),
        ),
      ),
      // The UI language. Each language keeps its own name in every UI language.
      s.language !== undefined &&
        row(
          ctx,
          'language',
          t('settings.sections.language'),
          t('settings.sections.system_follows_the_language_of'),
          segmented(
            'language',
            LANGUAGE_SETTINGS.map((value) => ({ value, label: value === 'system' ? t('settings.sections.system') : LANGUAGE_NAMES[value] })),
            s.language,
            (v) => void ctx.apply({ language: v }, 'language'),
          ),
        ),
      row(ctx, 'theme', t('settings.sections.theme'), null, tiles, 'zb-settings-row-wide'),
      leafRowVisible(platform, ctx.window.titleBar) &&
        row(ctx, 'leaf', t('settings.sections.show_the_logo'), t('settings.sections.the_zettelblock_logo_at_the'), toggle('leaf', leafOn, (v) => void ctx.apply({ showLogo: v }, 'leaf'))),
      platform === 'linux' &&
        s.systemTitleBar !== undefined &&
        row(
          ctx,
          'titlebar',
          t('settings.sections.use_system_title_bar'),
          t('settings.sections.your_desktop_draws_the_title'),
          toggle('titlebar', s.systemTitleBar, (v) => void ctx.apply({ systemTitleBar: v }, 'titlebar')),
        ),
    ),
    advancedArea(ctx),
  ];
}

/**
 * The Advanced area of Appearance is closed by default. It stays open or closed for the app session,
 * not in the settings.
 */
let advancedOpen = false;

/** Open or close the Advanced area of Appearance, for a link to it ("advanced" in show()). */
export function setAdvancedOpen(open: boolean) {
  advancedOpen = open;
}

/** "Theme" and one swatch for each named color (11.1). `key` is a key of the `colors` setting. */
function colorChoices(ctx: SettingsCtx, key: string, label: string) {
  const pal = ctx.palette();
  const mode = ctx.dark ? 'dark' : 'light';
  const current = ctx.s.colors[key] ?? null;
  return [
    h(
      'button',
      {
        type: 'button',
        role: 'radio',
        class: 'zb-settings-chip',
        'aria-checked': String(current === null),
        'aria-label': t('settings.sections.x_theme', { label }),
        'data-fk': `color:${key}:theme`,
        title: t('settings.sections.use_the_theme_color'),
        on: { click: () => void ctx.apply({ colors: { [key]: null } }, 'colors') },
      },
      t('settings.sections.theme'),
    ),
    h(
      'span',
      { class: 'zb-settings-swatches' },
      pal.colors.map((c) =>
        h('button', {
          type: 'button',
          role: 'radio',
          class: 'zb-settings-swatch',
          style: `--swatch:${c[mode]}`,
          'aria-checked': String(current === c.name),
          'aria-label': `${label}: ${c.label}`,
          title: c.label,
          'data-fk': `color:${key}:${c.name}`,
          on: { click: () => void ctx.apply({ colors: { [key]: c.name } }, 'colors') },
        }),
      ),
    ),
  ];
}

/**
 * The Advanced area of Appearance: the element colors (11.1), and the duration and the color of the
 * highlight on outside and agent changes (3.5). A native details element, so the keyboard and screen
 * readers know it. It is not a group, so the group title rule still sees one group in Appearance.
 */
function advancedArea(ctx: SettingsCtx): HTMLElement {
  return h(
    'details',
    { class: 'zb-settings-advanced', open: advancedOpen, on: { toggle: (e) => (advancedOpen = (e.currentTarget as HTMLDetailsElement).open) } },
    h('summary', { class: 'zb-settings-advanced-summary', 'data-fk': 'advanced' }, t('settings.sections.advanced')),
    ...advancedGroups(ctx),
  );
}

function advancedGroups(ctx: SettingsCtx): Node[] {
  const seconds = ctx.s.flashSeconds;
  const colorRows = COLOR_ELEMENTS.map(({ key, label }) =>
    h('div', { class: 'zb-settings-color-row', role: 'radiogroup', 'aria-label': label }, h('span', { class: 'zb-settings-color-label' }, label), ...colorChoices(ctx, key, label)),
  );
  const options = FLASH_CHOICES.map((v) => ({ value: String(v), label: v === 0 ? t('settings.sections.off') : `${v} s` }));
  const duration =
    seconds === undefined
      ? h('div', { class: 'zb-settings-muted' }, t('settings.sections.this_version_of_the_app_2'))
      : segmented('flash', options, String(seconds), (v) => void ctx.apply({ flashSeconds: Number(v) }, 'flash'));
  return [
    group(t('settings.sections.element_colors'), h('div', { class: 'zb-settings-help zb-settings-group-help' }, t('settings.sections.pick_a_color_for_each')), ...colorRows, row(ctx, 'colors', '', null, [], 'zb-settings-row-errors')),
    group(
      t('settings.sections.agent_changes'),
      row(ctx, 'flash', t('settings.sections.highlight_duration'), t('settings.sections.how_long_zettelblock_highlights_text'), duration),
      row(
        ctx,
        'flash-color',
        t('settings.sections.highlight_color'),
        t('settings.sections.theme_keeps_the_color_of'),
        h('div', { class: 'zb-settings-color-row zb-settings-color-row-bare', role: 'radiogroup', 'aria-labelledby': 'zb-settings-l-flash-color' }, ...colorChoices(ctx, FLASH_COLOR_KEY, t('settings.sections.highlight_color'))),
      ),
    ),
  ];
}
