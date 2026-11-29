import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  AGENT_ACTIONS,
  AGENT_GROUPS,
  agentActionsOff,
  agentPermissionMessage,
  readAgentPermissions,
  readSettings,
  SECTIONS,
} from '../src/ui/settings/model';

describe('agent permissions (8.2)', () => {
  it('has the same actions as the Rust table, in the same order', () => {
    const rs = readFileSync(fileURLToPath(new URL('../../shell-tauri/crates/zettelblock-core/src/permissions.rs', import.meta.url)), 'utf8');
    const rows = [...rs.matchAll(/action\("([^"]+)", "([^"]+)", "([^"]+)", "([^"]+)"\)/g)].map((m) => ({ key: m[1], command: m[2], group: m[3], label: m[4] }));
    expect(rows).toEqual(AGENT_ACTIONS.map((a) => ({ ...a })));
  });

  it('puts every action in one of the five groups', () => {
    expect(AGENT_ACTIONS).toHaveLength(24);
    expect(new Set(AGENT_ACTIONS.map((a) => a.key)).size).toBe(24);
    expect(AGENT_ACTIONS.every((a) => (AGENT_GROUPS as readonly string[]).includes(a.group))).toBe(true);
  });

  it('reads the switches: a missing or non-boolean value has its default', () => {
    const p = readAgentPermissions({ replace: false, read: 'no', fly: false });
    expect(Object.keys(p)).toHaveLength(24);
    expect(p.replace).toBe(false);
    expect(p.read).toBe(true);
    expect('fly' in p).toBe(false);
    // Keyboard shortcuts are off by default, so an agent needs the user's permission to change them.
    expect(p.keymap).toBe(false);
    expect(agentActionsOff(p)).toEqual(['replace', 'set keymap']);
    expect(agentActionsOff(readAgentPermissions({ setText: false, keymap: true }))).toEqual(['set-text']);
  });

  it('has the Rust default-off set', () => {
    const rs = readFileSync(fileURLToPath(new URL('../../shell-tauri/crates/zettelblock-core/src/permissions.rs', import.meta.url)), 'utf8');
    expect(rs).toMatch(/DEFAULT_OFF: \[&str; 1\] = \["keymap"\]/);
    expect(agentPermissionMessage('keymap')).toMatch(/^Only the user can change keyboard shortcuts while the Agent permission for them is off\./);
  });

  it('leaves agentPermissions undefined when the Shell does not send it', () => {
    expect(readSettings({}).agentPermissions).toBeUndefined();
    expect(readSettings({ agentPermissions: {} }).agentPermissions?.tabs).toBe(true);
  });

  it('names the zblock command in the error text', () => {
    expect(agentPermissionMessage('setText')).toBe("'set-text' is turned off in Zettelblock Settings, Agent permissions. Ask the user to turn it on.");
  });

  it('has the section after Agents', () => {
    const ids = SECTIONS.map((s) => s.id);
    expect(ids.indexOf('permissions')).toBe(ids.indexOf('agents') + 1);
  });
});
