// Settings, About (ARCHITECTURE.md 19.5): the version, the license, the legal notice, What's new, the links to the
// website, and the third-party licenses. The license and the third-party licenses show inside Settings.
import { language, t } from '../../i18n';
import type { ShellError } from '../../shell';
import { PRIVACY_PAGE_URL } from '../../whatsnew';
import { h } from '../../widgets/dom';
import { hasWhatsNew, openWhatsNew } from '../whatsnew';
import type { SettingsCtx } from './context';
import { LICENSE_TEXT } from './license';
import { SUPPORT_URL, WEBSITE_URL } from './model';
import { group, linkButton, markdownView, row } from './parts';

export function about(ctx: SettingsCtx): Node[] {
  // A long text inside About: the third-party licenses from the Shell, or the license of Zettelblock.
  const reading = ctx.local.reading;
  const isLicense = reading?.kind === 'license';
  if (reading) {
    return [
      h(
        'div',
        { class: 'zb-settings-notices' },
        h('button', { type: 'button', class: 'zb-settings-button', 'data-fk': 'notices-back', on: { click: () => ((ctx.local.reading = null), ctx.rerender()) } }, t('settings.sections.back')),
        h(
          'div',
          { class: 'zb-settings-notices-text', tabindex: 0, role: 'document', 'aria-label': isLicense ? t('settings.sections.license') : t('settings.sections.third_party_licenses'), 'data-scroll': 'notices' },
          markdownView(ctx, reading.text, reading.kind, 'notices', 4),
        ),
        ctx.local.errors.has('notices') ? h('div', { class: 'zb-settings-error', role: 'alert' }, ctx.local.errors.get('notices')) : null,
      ),
    ];
  }
  const version = ctx.host?.version ?? '';
  const instance = ctx.host?.instance ? ` (${ctx.host.instance})` : '';
  return [
    group(
      'Zettelblock',
      row(ctx, 'version', t('settings.sections.version'), null, h('span', { class: 'zb-settings-value' }, `Zettelblock ${version}${instance}`.trim())),
      row(
        ctx,
        'license',
        t('settings.sections.license'),
        t('settings.sections.free_for_personal_and_other'),
        h(
          'span',
          { class: 'zb-settings-stack-inline' },
          h('span', null, 'MIT'),
          h(
            'button',
            {
              type: 'button',
              class: 'zb-settings-link',
              'data-fk': 'license-view',
              on: { click: () => ((ctx.local.reading = { kind: 'license', text: LICENSE_TEXT }), ctx.rerender()) },
            },
            t('settings.sections.view_the_license'),
          ),
        ),
      ),
      // A short notice: the copyright and the license.
      h('div', { class: 'zb-settings-help zb-settings-group-help', 'data-row': 'legal-notice' }, t('settings.sections.legal_notice')),
      // What's new (19.5): the card of this version again, also with the setting off. Only when the build has notes.
      hasWhatsNew() &&
        row(
          ctx,
          'whatsnew-open',
          t('settings.sections.whats_new'),
          t('settings.sections.the_highlights_of_this_version'),
          h(
            'button',
            {
              type: 'button',
              class: 'zb-settings-button',
              'data-fk': 'whatsnew-open',
              on: {
                click: () => {
                  ctx.close();
                  openWhatsNew();
                },
              },
            },
            t('settings.sections.show'),
          ),
        ),
      row(ctx, 'website', t('settings.sections.website'), null, linkButton(ctx, 'zettelblock.app', WEBSITE_URL[language()], 'website')),
      row(ctx, 'thank-you-note', t('settings.sections.thank_you_note'), t('settings.sections.zettelblock_is_free_and_open_source'), linkButton(ctx, t('settings.sections.support_zettelblock'), SUPPORT_URL[language()], 'thank-you-note')),
      row(ctx, 'privacy', t('settings.sections.privacy'), t('settings.sections.zettelblock_has_no_telemetry'), linkButton(ctx, t('settings.sections.privacy_policy'), PRIVACY_PAGE_URL[language()], 'privacy')),
      row(
        ctx,
        'notices',
        t('settings.sections.third_party_licenses'),
        t('settings.sections.the_licenses_of_the_parts'),
        h(
          'button',
          {
            type: 'button',
            class: 'zb-settings-button',
            'data-fk': 'notices',
            on: {
              click: () =>
                void ctx.call('readNotices').then(
                  (r) => {
                    ctx.local.reading = { kind: 'notices', text: r.text };
                    ctx.local.errors.delete('notices');
                    ctx.rerender();
                  },
                  (e: ShellError) => ctx.setError('notices', e.message),
                ),
            },
          },
          t('settings.sections.show'),
        ),
      ),
    ),
  ];
}
