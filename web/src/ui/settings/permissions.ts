// Settings, Agent permissions (ARCHITECTURE.md 8.2).
import { t, tn } from '../../i18n';
import { h } from '../../widgets/dom';
import type { SettingsCtx } from './context';
import { AGENT_ACTIONS, AGENT_DEFAULT_OFF, AGENT_GROUP_KEYS, AGENT_GROUPS, agentActionsOff } from './model';
import { group, row, toggle } from './parts';

/**
 * Agent permissions (8.2): one switch for each agent action, in five groups. All are on by
 * default. Only this page changes them (setAgentPermissions). No zblock command or MCP tool can.
 */
export function permissions(ctx: SettingsCtx): Node[] {
  const p = ctx.s.agentPermissions;
  // The disclaimer sits at the top, without repeats.
  const intro = [
    h('div', { class: 'zb-settings-help zb-settings-group-help' }, permissionsIntro()[0]),
    h('div', { class: 'zb-settings-help zb-settings-group-help' }, permissionsIntro()[1]),
  ];
  if (!p) return [group(t('settings.sections.agent_permissions'), ...intro, h('div', { class: 'zb-settings-muted' }, t('settings.sections.this_version_of_the_app')))];
  const off = agentActionsOff(p);
  const flip = (key: string, on: boolean) => void ctx.setPermissions({ [key]: on }, `perm:${key}`);
  const setAll = (on: boolean) => void ctx.setPermissions(Object.fromEntries(AGENT_ACTIONS.map((a) => [a.key, on])), 'perm:all');
  const summary = row(
    ctx,
    'perm:all',
    off.length === 0
      ? t('settings.sections.all_actions_are_on')
      : tn('settings.sections.x_of_y_actions_are_off', off.length, { count: off.length, total: AGENT_ACTIONS.length }),
    off.length === 0 ? null : t('settings.sections.off_x', { actions: off.join(', ') }),
    h(
      'span',
      { class: 'zb-settings-key-buttons' },
      h('button', { type: 'button', class: 'zb-settings-button', 'data-fk': 'perm:all-on', disabled: off.length === 0, on: { click: () => setAll(true) } }, t('settings.sections.turn_all_on')),
      h('button', { type: 'button', class: 'zb-settings-button', 'data-fk': 'perm:all-off', disabled: off.length === AGENT_ACTIONS.length, on: { click: () => setAll(false) } }, t('settings.sections.turn_all_off')),
    ),
  );
  const groups = AGENT_GROUPS.map((g) =>
    group(
      t(AGENT_GROUP_KEYS[g]),
      ...AGENT_ACTIONS.filter((a) => a.group === g).map((a) =>
        row(
          ctx,
          `perm:${a.key}`,
          a.label,
          AGENT_DEFAULT_OFF.has(a.key) ? t('settings.sections.zblock_x_off_by_default', { command: a.command }) : `zblock ${a.command}`,
          toggle(`perm:${a.key}`, p[a.key] !== false, (next) => flip(a.key, next)),
        ),
      ),
    ),
  );
  return [group(t('settings.sections.agent_permissions'), ...intro, summary), ...groups];
}

/** The intro of Agent permissions, in the UI language. */
export function permissionsIntro(): [string, string] {
  return [t('settings.sections.choose_what_coding_agents_may'), t('settings.sections.the_switches_do_not_stop')];
}
