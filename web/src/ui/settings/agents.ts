// Settings, Agents (ARCHITECTURE.md 8.1, 19.5). Coding agents use the zblock command line, and Connect installs the
// skill only. Other agents and apps get a block to copy.
import { t } from '../../i18n';
import type { AgentId, ShellError } from '../../shell';
import { h } from '../../widgets/dom';
import type { SettingsCtx } from './context';
import { group, groupWithId, row } from './parts';

/**
 * A block of text to copy, with its Copy button. Long lines wrap. `also` adds more copy buttons in the same
 * row. Each button keeps its "Copied." next to it, and the row wraps only on a narrow window.
 */
function copyBlock(text: string, key: string, label = t('settings.sections.copy'), also: readonly { text: string; key: string; label: string }[] = []) {
  const pair = (c: { text: string; key: string; label: string }) => h('span', { class: 'zb-settings-copy-pair' }, copyButton(c.text, c.key, c.label));
  return h(
    'div',
    { class: 'zb-settings-copy-block' },
    h('pre', { class: 'zb-settings-snippet', tabindex: 0 }, text),
    h('div', { class: 'zb-settings-copy-row' }, pair({ text, key, label }), also.map(pair)),
  );
}

export function agents(ctx: SettingsCtx): Node[] {
  let info = ctx.local.agentsInfo;
  const load = () =>
    ctx.call('agentsInfo').then(
      (r) => {
        ctx.local.agentsInfo = r;
        ctx.rerender();
      },
      (e: ShellError) => {
        ctx.local.agentsInfo = { error: e.message };
        ctx.rerender();
      },
    );
  if (info === undefined) {
    ctx.local.agentsInfo = 'loading';
    info = 'loading';
    void load();
  }
  const intro = h(
    'div',
    { class: 'zb-settings-help zb-settings-group-help' },
    t('settings.sections.coding_agents_use_zettelblock_through'),
  );
  if (info === 'loading') return [group(t('settings.sections.coding_agents'), intro, h('div', { class: 'zb-settings-muted' }, t('settings.sections.looking_for_agents')))];
  if ('error' in info) return [group(t('settings.sections.coding_agents'), intro, h('div', { class: 'zb-settings-error' }, info.error))];

  const connect = (agent: AgentId, remove: boolean) =>
    void ctx.call('agentConnect', { agent, remove }).then(
      () => {
        ctx.setError(`agent:${agent}`, null);
        void load();
      },
      (e: ShellError) => ctx.setError(`agent:${agent}`, e.message),
    );

  const rows = info.agents.map((a) => {
    const status = a.installed
        ? a.current
          ? t('settings.sections.connected_the_skill_is_at', { path: a.path })
          : t('settings.sections.connected_but_the_skill_is', { path: a.path })
        : a.detected
          ? t('settings.sections.not_connected_connect_writes_the', { path: a.path })
          : t('settings.sections.not_found_on_this_computer', { path: a.path });
    const buttons: Node[] = [];
    if (!a.installed || !a.current)
      buttons.push(
        h('button', { type: 'button', class: 'zb-settings-button primary', 'data-fk': `agent:${a.id}:connect`, on: { click: () => connect(a.id, false) } }, a.installed ? t('settings.sections.update') : t('settings.sections.connect')),
      );
    if (a.installed)
      buttons.push(h('button', { type: 'button', class: 'zb-settings-button', 'data-fk': `agent:${a.id}:remove`, on: { click: () => connect(a.id, true) } }, t('settings.sections.remove')));
    return row(ctx, `agent:${a.id}`, a.name, status, h('span', { class: 'zb-settings-key-buttons' }, buttons), 'zb-settings-row-agent');
  });

  return [
    group(t('settings.sections.coding_agents'), intro, ...rows),
    groupWithId(
      'other-agents',
      t('settings.sections.other_agents'),
      h('div', { class: 'zb-settings-help zb-settings-group-help' }, t('settings.sections.an_agent_that_reads_agents')),
      copyBlock(info.agentsMd, 'agents-md', t('settings.sections.copy_the_block'), [{ text: info.skill, key: 'skill', label: t('settings.sections.copy_the_skill_skill_md') }]),
    ),
    h(
      'details',
      { class: 'zb-settings-fold' },
      h('summary', null, t('settings.sections.other_apps_mcp')),
      h(
        'div',
        { class: 'zb-settings-help zb-settings-group-help' },
        t('settings.sections.for_a_chat_app_without'),
      ),
      copyBlock(info.mcpJson, 'mcp-json'),
    ),
  ];
}

function copyButton(text: string, key: string, label: string) {
  const done = h('span', { class: 'zb-settings-ok zb-settings-copied', 'aria-live': 'polite' });
  return [
    h(
      'button',
      {
        type: 'button',
        class: 'zb-settings-button',
        'data-fk': `copy:${key}`,
        on: {
          click: () =>
            void navigator.clipboard?.writeText(text).then(
              () => (done.textContent = t('settings.sections.copied')),
              () => (done.textContent = t('settings.sections.copy_is_not_available_here')),
            ),
        },
      },
      label,
    ),
    done,
  ];
}
