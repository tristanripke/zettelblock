// Settings, Editor (ARCHITECTURE.md 11.3, 5): the zoom, the width of the text column, and the view options.
import { t } from '../../i18n';
import { h } from '../../widgets/dom';
import type { SettingsCtx } from './context';
import { chordCaps, WIDTH_DEFAULT, WIDTH_MAX, WIDTH_MIN, widthLabel, ZOOM_MAX, ZOOM_MIN, ZOOM_STEP, zoomPercent } from './model';
import { group, row, toggle } from './parts';

export function editor(ctx: SettingsCtx): Node[] {
  const { s } = ctx;
  const zoom = zoomPercent(s.zoom);
  const full = s.contentWidth === null;
  const width = s.contentWidth ?? WIDTH_DEFAULT;
  const zoomValue = h('span', { class: 'zb-settings-value' }, `${zoom} %`);
  const widthValue = h('span', { class: 'zb-settings-value' }, widthLabel(s.contentWidth));
  const narrower = s.keymap.widthNarrower;
  const wider = s.keymap.widthWider;

  return [
    group(
      t('settings.sections.text'),
      row(
        ctx,
        'zoom',
        t('settings.sections.zoom'),
        t('settings.sections.the_size_of_the_text'),
        [
          h('input', {
            type: 'range',
            class: 'zb-settings-range',
            min: ZOOM_MIN,
            max: ZOOM_MAX,
            step: ZOOM_STEP,
            value: zoom,
            'aria-labelledby': 'zb-settings-l-zoom',
            'data-fk': 'zoom',
            on: {
              input: (e) => (zoomValue.textContent = `${(e.target as HTMLInputElement).value} %`),
              change: (e) => void ctx.apply({ zoom: Number((e.target as HTMLInputElement).value) / 100 }, 'zoom'),
            },
          }),
          zoomValue,
          h('button', { type: 'button', class: 'zb-settings-button', disabled: zoom === 100, 'data-fk': 'zoom-reset', on: { click: () => void ctx.apply({ zoom: 1 }, 'zoom') } }, t('settings.sections.reset')),
        ],
      ),
      row(
        ctx,
        'width',
        t('settings.sections.text_column_width'),
        narrower || wider ? t('settings.sections.x_and_x_change_it', { keys: chordCaps(narrower).join('+'), keys2: chordCaps(wider).join('+') }) : null,
        [
          h('input', {
            type: 'range',
            class: 'zb-settings-range',
            min: WIDTH_MIN,
            max: WIDTH_MAX,
            step: 10,
            value: width,
            disabled: full,
            'aria-labelledby': 'zb-settings-l-width',
            'data-fk': 'width',
            on: {
              input: (e) => (widthValue.textContent = `${(e.target as HTMLInputElement).value} px`),
              change: (e) => void ctx.apply({ contentWidth: Number((e.target as HTMLInputElement).value) }, 'width'),
            },
          }),
          widthValue,
        ],
      ),
      row(ctx, 'full', t('settings.sections.full_width'), t('settings.sections.the_text_uses_the_whole'), toggle('full', full, (v) => void ctx.apply({ contentWidth: v ? null : WIDTH_DEFAULT }, 'full'))),
      // The format toolbar near a selection (5.2). A Shell without the setting shows no row.
      s.formatToolbar !== undefined &&
        row(
          ctx,
          'formatbar',
          t('settings.sections.format_toolbar'),
          t('settings.sections.a_small_toolbar_with_bold'),
          toggle('formatbar', s.formatToolbar, (v) => void ctx.apply({ formatToolbar: v }, 'formatbar')),
        ),
      // Line numbers and the word count bar (5), both off by default.
      s.lineNumbers !== undefined &&
        row(
          ctx,
          'linenumbers',
          t('settings.sections.line_numbers'),
          t('settings.sections.show_a_number_before_each'),
          toggle('linenumbers', s.lineNumbers, (v) => void ctx.apply({ lineNumbers: v }, 'linenumbers')),
        ),
      s.wordCount !== undefined &&
        row(
          ctx,
          'wordcount',
          t('settings.sections.word_count'),
          t('settings.sections.show_the_words_and_characters'),
          toggle('wordcount', s.wordCount, (v) => void ctx.apply({ wordCount: v }, 'wordcount')),
        ),
      // Render HTML in markdown (5.1), on by default. A tab can keep its own choice (tab menu).
      s.renderHtml !== undefined &&
        row(
          ctx,
          'renderhtml',
          t('settings.model.render_html'),
          t('settings.sections.shows_html_in_markdown_files'),
          toggle('renderhtml', s.renderHtml, (v) => void ctx.apply({ renderHtml: v }, 'renderhtml')),
        ),
    ),
  ];
}
