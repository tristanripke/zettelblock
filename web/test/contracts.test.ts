// Shared contracts of the Shells: the app versions must not drift apart. The web tables are the reference. The C#
// test library (tests/client, used by tests/shell.cs) must match them exactly.
// The Rust shell must match them too: any difference fails.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FLASH_CHOICES, FLASH_DEFAULT } from '../src/flash';
import {
  AGENT_ACTIONS,
  AGENT_DEFAULT_OFF,
  AGENT_FLASH_OFF_MESSAGE,
  AGENT_KEYMAP_MESSAGE,
  AGENT_PERMISSIONS_ONLY_IN_SETTINGS,
  AGENT_UPDATE_MODE_MESSAGE,
  COLOR_KEYS,
  KEY_ACTIONS,
  SETTINGS_KEYS,
  TAURI_ONLY_SETTINGS_KEYS,
} from '../src/ui/settings/model';

const read = (path: string) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
/** ZB_CONTRACT_RUST_ROOT: a folder with another copy of shell-tauri, for example the committed files. */
const readRust = (path: string) => (process.env.ZB_CONTRACT_RUST_ROOT ? readFileSync(`${process.env.ZB_CONTRACT_RUST_ROOT}/${path}`, 'utf8') : read(`shell-tauri/${path}`));

/** The test library of tests/shell.cs: its permission table and refusal texts must match the app. */
const cs = {
  permissions: read('tests/client/AgentPermissions.cs'),
  protocol: read('tests/client/ControlPipe.cs'),
};
const rs = {
  permissions: readRust('crates/zettelblock-core/src/permissions.rs'),
  settings: readRust('crates/zettelblock-core/src/settings.rs'),
  keymap: readRust('crates/zettelblock-core/src/keymap.rs'),
  api: readRust('app/src/api.rs'),
};

/** The quoted strings of a list such as ["a", "b"]. */
const strings = (list: string | undefined) => [...(list ?? '').matchAll(/"([^"]*)"/g)].map((m) => m[1]);

/**
 * The settings keys that the app takes, from its recorded answer to an unknown setting
 * (tests/golden/control_replies.json, which the app's wire tests keep current): "... Known settings: a, b, c."
 */
function knownSettings(): string[] {
  const cases = JSON.parse(readRust('tests/golden/control_replies.json')) as { label: string; reply: { error?: { message?: string } } }[];
  const message = cases.find((c) => c.label === 'an unknown setting')?.reply.error?.message ?? '';
  return message.match(/Known settings: (.*)\.$/)?.[1].split(', ') ?? [];
}

/** The part of `text` from `start` to the first `end` after it. */
function slice(text: string, start: string, end: string): string {
  const i = text.indexOf(start);
  if (i < 0) return '';
  const j = text.indexOf(end, i + start.length);
  return text.slice(i, j < 0 ? undefined : j);
}

const TEMPLATE_TAIL = 'is turned off in Zettelblock Settings, Agent permissions. Ask the user to turn it on.';
const webRows = AGENT_ACTIONS.map((a) => `${a.key}|${a.command}|${a.group}|${a.label}`);
const webKeys = KEY_ACTIONS.map((a) => `${a.name}|${a.label}|${a.defaultChord ?? 'null'}`);

function diff(name: string, web: readonly string[], other: readonly string[]): string[] {
  const out = [...web.filter((x) => !other.includes(x)).map((x) => `${name} ${x.split('|')[0]}`), ...other.filter((x) => !web.includes(x)).map((x) => `${name} ${x.split('|')[0]} (extra)`)];
  const common = web.filter((x) => other.includes(x));
  if (out.length === 0 && common.join() !== other.filter((x) => web.includes(x)).join()) out.push(`${name} order`);
  return out;
}

/** Every difference between the web tables and the Rust shell, as short labels. */
function rustDrift(): string[] {
  const drift = new Set<string>();
  const add = (labels: string[]) => labels.forEach((l) => drift.add(l.replace(/ \(extra\)$/, (x) => x)));

  // Permissions: the rows, then the default-off set (a missing default counts as the same item).
  const rows = [...rs.permissions.matchAll(/action\("([^"]+)", "([^"]+)", "([^"]+)", "([^"]+)"\)/g)].map((m) => `${m[1]}|${m[2]}|${m[3]}|${m[4]}`);
  add(diff('permission', webRows, rows));
  const off = strings(rs.permissions.match(/DEFAULT_OFF[^=]*=\s*\[([^\]]*)\]/)?.[1]);
  for (const key of AGENT_DEFAULT_OFF) if (!off.includes(key)) drift.add(`permission ${key}`);
  for (const key of off) if (!AGENT_DEFAULT_OFF.has(key)) drift.add(`permission ${key} (extra default off)`);

  // Refusal texts: each one appears word for word.
  const rust = rs.permissions + rs.api;
  if (!rust.includes(TEMPLATE_TAIL)) drift.add('refusal template');
  if (!rust.includes(AGENT_PERMISSIONS_ONLY_IN_SETTINGS)) drift.add('refusal agentPermissions');
  if (!rust.includes(AGENT_KEYMAP_MESSAGE)) drift.add('refusal keymap');
  if (!rust.includes(AGENT_UPDATE_MODE_MESSAGE)) drift.add('refusal updateMode');
  if (!rust.includes(AGENT_FLASH_OFF_MESSAGE)) drift.add('refusal flashOff');
  if (/USER_ONLY_KEY_ACTIONS/.test(rs.permissions)) drift.add('hard block of the undo keys');

  // Settings keys and color keys.
  const known = knownSettings();
  add(diff('setting', [...SETTINGS_KEYS, ...TAURI_ONLY_SETTINGS_KEYS], known));
  const colors = strings(rs.settings.match(/pub const COLOR_KEYS: \[&str; \d+\] = \[([^\]]*)\]/)?.[1]);
  add(diff('color', COLOR_KEYS, colors));
  if (known.includes('flashSeconds') && !/\[0, 1, 2, 3, 5\]/.test(rs.settings + rs.api)) drift.add('flashSeconds choices');

  // Keymap actions: name, label, default chord, in order.
  const block = slice(rs.keymap, 'pub const ACTIONS', '];');
  const keys = [...block.matchAll(/(?:\ba\("(\w+)", "([^"]+)", "([^"]+)"|\bunbound\("(\w+)", "([^"]+)"())/g)].map((m) =>
    m[1] ? `${m[1]}|${m[2]}|${m[3]}` : `${m[4]}|${m[5]}|null`,
  );
  add(diff('key action', webKeys, keys));
  return [...drift].sort();
}

describe('contracts: the C# test library of tests/shell.cs', () => {
  it('has the same permission rows and default-off set', () => {
    const rows = [...cs.permissions.matchAll(/new\("([^"]+)", "([^"]+)", "([^"]+)", "([^"]+)"\)/g)].map((m) => `${m[1]}|${m[2]}|${m[3]}|${m[4]}`);
    expect(rows).toEqual(webRows);
    expect(strings(cs.permissions.match(/DefaultOff = new HashSet<string> \{([^}]*)\}/)?.[1]).sort()).toEqual([...AGENT_DEFAULT_OFF].sort());
  });

  it('has the same refusal texts', () => {
    for (const text of [TEMPLATE_TAIL, AGENT_PERMISSIONS_ONLY_IN_SETTINGS, AGENT_KEYMAP_MESSAGE, AGENT_UPDATE_MODE_MESSAGE, AGENT_FLASH_OFF_MESSAGE]) expect(cs.permissions).toContain(text);
  });

  it('has the same color keys and highlight choices', () => {
    expect(strings(cs.protocol.match(/ColorKeys = \[([^\]]*)\]/)?.[1])).toEqual([...COLOR_KEYS]);
    expect(cs.protocol).toMatch(new RegExp(`FlashSeconds = \\[${FLASH_CHOICES.join(', ')}\\];`));
    expect(cs.protocol).toContain(`DefaultFlashSeconds = ${FLASH_DEFAULT};`);
  });
});

describe('contracts: the Rust shell', () => {
  const drift = rustDrift();

  it('finds the tables in the Rust sources', () => {
    // A parse that finds nothing would hide every difference.
    expect(rs.permissions).toMatch(/action\("tabs", "tabs", "Read"/);
    expect(knownSettings().length).toBeGreaterThan(0);
    expect(rs.settings).toMatch(/pub const COLOR_KEYS/);
    expect(rs.keymap).toMatch(/pub const ACTIONS/);
  });

  it('matches the web tables', () => {
    expect(drift).toEqual([]);
  });
});
