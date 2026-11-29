// The settings in the store (ui/store.ts): parsed once from the Shell's record, and the same values as a parse at
// each use would give.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { setMacKeys } from '../src/keys';
import { readSettings } from '../src/ui/settings/model';

const golden = JSON.parse(readFileSync(fileURLToPath(new URL('../../shell-tauri/tests/golden/page_messages.json', import.meta.url)), 'utf8')) as {
  messages: Record<string, Record<string, unknown>>;
};
const { type: _type, ...appSettings } = golden.messages.settingsChanged;

describe('readSettings, parsed once', () => {
  const samples: [string, unknown][] = [
    ['the settings of the app', appSettings],
    ['nothing', null],
    ['an empty record', {}],
    ['wrong types', { mode: 'pink', zoom: 'big', colors: { links: 3 }, keymap: { find: 4 }, spellcheck: 'yes', flashSeconds: 7, language: 'fr', updateMode: 'often' }],
    ['a part', { zoom: 1.5, lineNumbers: true, keymap: { find: null } }],
  ];
  for (const [name, raw] of samples) {
    for (const mac of [false, true]) {
      it(`gives its own result again for ${name}${mac ? ' on macOS' : ''}`, () => {
        setMacKeys(mac);
        const once = readSettings(raw);
        expect(readSettings(once)).toEqual(once);
      });
    }
  }
  setMacKeys(false);
});

describe('the settings in the store', () => {
  // The store marks the platform on the root element. Node has no DOM, so a stand-in carries the marks.
  (globalThis as { document?: unknown }).document ??= { documentElement: { dataset: {}, style: { setProperty() {} }, toggleAttribute() {} } };

  it('keeps the settings parsed, and their defaults before any arrive', async () => {
    const { currentSettings, setSettings, ui } = await import('../src/ui/store');
    expect(currentSettings()).toEqual(readSettings(null));
    setSettings(appSettings);
    expect(ui.settings).toEqual(readSettings(appSettings));
    expect(currentSettings()).toBe(ui.settings);
  });

  it('parses the settings again when host names the platform, so the default chords follow it', async () => {
    const { onHost, setSettings, ui } = await import('../src/ui/store');
    setMacKeys(false);
    setSettings({ keymap: {} });
    const windowsChord = ui.settings!.keymap.settings;
    onHost({ platform: 'macos' });
    expect(ui.settings!.keymap.settings).not.toBe(windowsChord);
    expect(ui.settings).toEqual(readSettings({ keymap: {} }));
    onHost({ platform: 'windows' });
    expect(ui.settings!.keymap.settings).toBe(windowsChord);
  });
});
