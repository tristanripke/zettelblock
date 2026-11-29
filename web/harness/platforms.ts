// The platforms that the fake Shell of the test page can play (ARCHITECTURE.md
// 19.3, 19.7). Each preset gives the `host` message, the first `windowState`,
// the sample folder in the path form of the platform, and the file URL base
// of the Tauri shell (18.3.6).

export type PresetId = 'windows' | 'macos' | 'linux-yaru' | 'linux-breeze' | 'linux-neutral' | 'linux-system';

export interface Preset {
  id: PresetId;
  label: string;
  platform: 'windows' | 'macos' | 'linux';
  sampleDir: string;
  sep: '\\' | '/';
  fileUrlBase: string;
  windowState: Record<string, unknown>;
  spellHint: { kind: 'settings' | 'packages' | 'none'; target: string | null };
}

const LINUX_DIR = '/home/ana/zettelblock/web/samples';
const linux = (id: PresetId, label: string, windowState: Record<string, unknown>): Preset => ({
  id,
  label,
  platform: 'linux',
  sampleDir: LINUX_DIR,
  sep: '/',
  fileUrlBase: 'zettelblockfile://localhost/',
  windowState: { titleBar: 'custom', insetLeft: 0, doubleClick: 'maximize', edgeResize: false, ...windowState },
  spellHint: { kind: 'packages', target: 'hunspell-de-de' },
});

export const PRESETS: Preset[] = [
  {
    id: 'windows',
    label: 'Windows',
    platform: 'windows',
    sampleDir: 'C:\\Zettelblock\\web\\samples',
    sep: '\\',
    fileUrlBase: 'https://zettelblockfile.localhost/',
    windowState: {
      titleBar: 'custom',
      insetLeft: 0,
      buttonLayout: { side: 'right', buttons: ['minimize', 'maximize', 'close'], style: 'windows' },
      doubleClick: 'maximize',
      accentColor: null,
      edgeResize: false,
    },
    spellHint: { kind: 'settings', target: 'ms-settings:regionlanguage' },
  },
  {
    id: 'macos',
    label: 'macOS',
    platform: 'macos',
    sampleDir: '/Users/ana/Zettelblock/web/samples',
    sep: '/',
    fileUrlBase: 'zettelblockfile://localhost/',
    windowState: { titleBar: 'custom', insetLeft: 78, buttonLayout: null, doubleClick: 'maximize', accentColor: '#007AFF', edgeResize: false },
    spellHint: { kind: 'none', target: null },
  },
  linux('linux-yaru', 'Linux GNOME (yaru)', {
    buttonLayout: { side: 'right', buttons: ['minimize', 'maximize', 'close'], style: 'yaru' },
    accentColor: '#E95420',
  }),
  linux('linux-breeze', 'Linux KDE (breeze)', {
    buttonLayout: { side: 'right', buttons: ['minimize', 'maximize', 'close'], style: 'breeze' },
    accentColor: '#3DAEE9',
    doubleClick: 'menu',
  }),
  linux('linux-neutral', 'Linux other (neutral, left)', {
    buttonLayout: { side: 'left', buttons: ['close', 'minimize', 'maximize'], style: 'neutral' },
    accentColor: null,
    edgeResize: true,
  }),
  linux('linux-system', 'Linux system title bar', { titleBar: 'system', buttonLayout: null, accentColor: null }),
];

export function presetOf(id: string | null): Preset {
  return PRESETS.find((p) => p.id === id) ?? PRESETS[0];
}
