// The permissionsCheck group of the test page: npm run harness -- --only permissionsCheck.
import { AGENT_ACTIONS, AGENT_PERMISSIONS_ONLY_IN_SETTINGS } from '../../src/ui/settings/model';
import { EMBED, NO_HOST } from '../env';
import { $ } from '../kit';
import { fakeSettings } from '../shell/state';
import { settle } from '../shell/tabs';
import { send } from '../shell/transport';
import { openSettings } from '../shell/window';

/**
 * Settings, Agent permissions (8.2): the switches in five groups, a change through the page-only
 * setAgentPermissions, the summary line, and the refusal of updateSettings. The fake Shell plays both shells.
 */
export async function permissionsCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { settings: { isOpen: boolean; toggle(): void }; shellCall(m: string, p: unknown): Promise<unknown> } }).zettelblock;
  const done = () => {
    if (zb.settings.isOpen) zb.settings.toggle();
    if (!EMBED) $('shell-test').textContent = out.join('\n');
    return out;
  };
  if (NO_HOST) {
    check(true, 'no host: no settings popup');
    return done();
  }
  fakeSettings.agentPermissions = Object.fromEntries(AGENT_ACTIONS.map((a) => [a.key, true]));
  send({ type: 'settingsChanged', ...fakeSettings });
  openSettings('permissions');
  await settle(() => document.querySelector('[data-section="permissions"]')?.getAttribute('aria-current') === 'page' && !!document.querySelector('[data-fk="perm:replace"]'));
  const switches = () => [...document.querySelectorAll<HTMLButtonElement>('.zb-settings-switch[data-fk^="perm:"]')];
  const groups = [...document.querySelectorAll('.zb-settings-content .zb-settings-group-title')].map((g) => g.textContent);
  check(zb.settings.isOpen && document.querySelector('[data-section="permissions"]')?.getAttribute('aria-current') === 'page', 'Settings opens the Agent permissions section');
  check(groups.join() === 'Agent permissions,Read,Edit,Navigate,Files,App', `five groups after the intro: ${groups.join(', ')}`);
  check(switches().length === AGENT_ACTIONS.length && switches().every((s) => s.getAttribute('aria-checked') === 'true'), `${AGENT_ACTIONS.length} switches, all on`);
  check(document.querySelector('[data-row="perm:replace"] .zb-settings-help')?.textContent === 'zblock replace', 'each row names its zblock command');
  check(document.querySelector('[data-row="perm:all"] .zb-settings-label')?.textContent === 'All actions are on', 'the summary says all actions are on');

  document.querySelector<HTMLButtonElement>('[data-fk="perm:replace"]')!.click();
  await settle(() => (fakeSettings.agentPermissions as Record<string, boolean>).replace === false);
  const ap = fakeSettings.agentPermissions as Record<string, boolean>;
  check(ap.replace === false && Object.values(ap).filter((v) => !v).length === 1, 'the replace switch sends setAgentPermissions { replace: false }');
  check(document.querySelector('[data-fk="perm:replace"]')?.getAttribute('aria-checked') === 'false', 'the switch shows off');
  check(
    document.querySelector('[data-row="perm:all"] .zb-settings-label')?.textContent === `1 of ${AGENT_ACTIONS.length} actions is off` &&
      document.querySelector('[data-row="perm:all"] .zb-settings-help')?.textContent === 'Off: replace',
    'the summary names the action that is off',
  );
  let refused = '';
  try {
    await zb.shellCall('updateSettings', { agentPermissions: { replace: true } });
  } catch (e) {
    refused = e instanceof Error ? e.message : String(e);
  }
  check(refused === AGENT_PERMISSIONS_ONLY_IN_SETTINGS && (fakeSettings.agentPermissions as Record<string, boolean>).replace === false, 'updateSettings from the page refuses agentPermissions');
  document.querySelector<HTMLButtonElement>('[data-fk="perm:all-on"]')!.click();
  await settle(() => Object.values(fakeSettings.agentPermissions as Record<string, boolean>).every(Boolean));
  check(Object.values(fakeSettings.agentPermissions as Record<string, boolean>).every(Boolean) && switches().every((s) => s.getAttribute('aria-checked') === 'true'), 'Turn all on turns every switch on');
  return done();
}
