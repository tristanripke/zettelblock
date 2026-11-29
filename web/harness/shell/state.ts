// What the fake Shell holds: the open documents and tabs, the look, the settings, the window and the update. The
// modules of the fake Shell and the checks read these values. A value that other modules replace has a setter.
import type { PaneNode } from '../../src/panes';
import type { PaletteMessage } from '../../src/palette';
import type { SavedViewState } from '../../src/protocol';
import { AGENT_ACTIONS, AGENT_DEFAULT_OFF, KEY_ACTIONS } from '../../src/ui/settings/model';
import type { ViewMode } from '../../src/modes';
import { MAC, params, PRESET, samplePath, TAURI } from '../env';
import { FakeSpell, LANGUAGES } from '../fakespell';

/* The documents and the tabs. */

export const disk = new Map<string, string>();
export const paths = new Map<string, string | null>();
export const order: string[] = [];
export let active = '';
export const setActive = (docId: string) => {
  active = docId;
};
export const fakeUntitled = new Map<string, string>();
export const dirty = new Set<string>();
export const closedTabs: { docId: string; text: string; path: string | null; mode?: ViewMode }[] = [];

export interface TabMode {
  mode: ViewMode;
  fileType: string | null;
  tooLarge: boolean;
}
export const tabModes = new Map<string, TabMode>();
/** The last `viewState` of each tab (15), with the table sizes (12.1). */
export const lastViewStates = new Map<string, SavedViewState>();

/* The pane tree of the fake Shell. The real Shell owns it in zettelblock-core. */
export let fakeTree: PaneNode = { type: 'pane', id: 'pane-1', tabIds: [], showing: null };
export const setFakeTree = (tree: PaneNode) => {
  fakeTree = tree;
};
export let fakePaneId = 'pane-1';
export const setFakePaneId = (id: string) => {
  fakePaneId = id;
};
let fakeNextId = 1;
/** The next number for a new pane, split or tab of the fake Shell. */
export const nextFakeId = () => ++fakeNextId;
export let fakePanesCollapsed = false;
export const setFakePanesCollapsed = (collapsed: boolean) => {
  fakePanesCollapsed = collapsed;
};

/* The look. */

export let theme: 'light' | 'dark' =
  (params.get('mode') as 'light' | 'dark' | null) ?? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
export const setTheme = (mode: 'light' | 'dark') => {
  theme = mode;
};
export let themeName = params.get('theme') ?? 'blatt';
export const setThemeName = (name: string) => {
  themeName = name;
};
export let contentWidth: number | null = 750;
export const setContentWidth = (width: number | null) => {
  contentWidth = width;
};
export const THEMES = ['blatt', 'papier', 'moos', 'tinte'];
// flash: the highlight on outside and agent changes (3.5), in the same colors object.
export const ELEMENTS = ['links', 'headings', 'bold', 'italic', 'highlight', 'code', 'flash'] as const;
export const COLORS = ['violet', 'blue', 'teal', 'green', 'amber', 'orange', 'red', 'pink', 'gray'];
export const colors: Record<string, string | null> = Object.fromEntries(ELEMENTS.map((e) => [e, null]));
export const DEFAULT_KEYMAP = {
  forward: ['ctrl+n', 'ctrl+o', 'ctrl+s', 'ctrl+shift+s', 'ctrl+w', 'ctrl+shift+t', 'ctrl+tab', 'ctrl+shift+tab', 'ctrl+comma', 'ctrl+plus', 'ctrl+minus', 'ctrl+0'],
  editor: { find: 'ctrl+f', widthNarrower: 'ctrl+alt+arrowleft', widthWider: 'ctrl+alt+arrowright', widthFull: 'ctrl+alt+f' },
};
export let lastPalette: PaletteMessage | null = null;
export const setLastPalette = (palette: PaletteMessage) => {
  lastPalette = palette;
};
export const spell = new FakeSpell();

/* The settings. */

/** The default chord of the fake Shell on this platform: on macOS `ctrl+s` gives `cmd+s`, and Ctrl+Tab stays. */
export function macChord(chord: string | null): string | null {
  if (!MAC || !chord || chord === 'ctrl+tab' || chord === 'ctrl+shift+tab' || !chord.startsWith('ctrl+')) return chord;
  // The two exceptions of keys.ts: Cmd+H hides the app, so Find and replace is Cmd+Option+F, and full width Cmd+Option+W.
  if (chord === 'ctrl+h') return 'cmd+alt+f';
  if (chord === 'ctrl+alt+f') return 'cmd+alt+w';
  return `cmd+${chord.slice(5)}`;
}
/** The settings of 11.6 in the shape of getSettings. The Tauri shell adds systemTitleBar (Linux) and updateMode. */
export const fakeSettings: Record<string, unknown> = {
  mode: 'system',
  name: themeName,
  colors: { ...colors },
  zoom: 1,
  spellcheck: { enabled: true, languages: [...LANGUAGES], words: ['Zettelblock', 'Markdown'] },
  contentWidth,
  keymap: Object.fromEntries(KEY_ACTIONS.map((a) => [a.name, macChord(a.defaultChord)])),
  newSheet: { location: 'currentFolder', folder: samplePath('New sheets') },
  showLogo: TAURI ? null : true,
  // The highlight on outside and agent changes (3.5): 0 (off), 1, 2, 3, or 5 seconds.
  flashSeconds: 2,
  // The format toolbar near a selection (5.2), default on.
  formatToolbar: true,
  // Line numbers and the word count bar (5), both off by default.
  lineNumbers: false,
  wordCount: false,
  // Render HTML in markdown (5.1), default on.
  renderHtml: true,
  // The What's new card after an update (19.5), default on.
  whatsNew: true,
  language: 'system',
  ...(TAURI ? { updateMode: null } : {}),
  ...(TAURI && PRESET.platform === 'linux' ? { systemTitleBar: PRESET.id === 'linux-system' } : {}),
  // Agent permissions (8.2): the defaults (all on except keyboard shortcuts). Only setAgentPermissions changes them.
  agentPermissions: Object.fromEntries(AGENT_ACTIONS.map((a) => [a.key, !AGENT_DEFAULT_OFF.has(a.key)])),
};
/** What the fake clipboardRead gives (19.4). pasteCheck sets the HTML. */
export const fakeClipboard: { text: string; html: string | null } = { text: 'Text from the fake clipboard', html: null };
/** The version of the last privacy note the user acted on (19.5), or null when the fake Shell does not keep it. */
export let fakePrivacySeen: string | null = null;
export const setFakePrivacySeen = (version: string | null) => {
  fakePrivacySeen = version;
};

/* The window and the update. */

export const fakeWindow: Record<string, unknown> = { maximized: false, fullscreen: false, focused: true, tiled: false, ...PRESET.windowState };
export let windowNote = '';
export const setWindowNote = (note: string) => {
  windowNote = note;
};
export const fakeUpdate: Record<string, unknown> = {
  mode: null,
  state: 'idle',
  current: '0.1.0',
  version: null,
  notes: null,
  progress: null,
  error: null,
  lastCheck: null,
  canInstall: true,
  downloadUrl: null,
};
export type CaptionRect = { x: number; y: number; width: number; height: number };
/** The captionRect messages of the page, in order (snap layouts, 18.3.8). */
export const captionRects: (CaptionRect | null)[] = [];

/* What the page asked for. */

/** The tabId of each closeTab call of the page, in order. */
export const closeTabCalls: string[] = [];

/** The kept edits that the fake Shell offers by tab (3.2), the recoveryAction calls of the page, and whether to refuse them. */
export const fakeRecovery = {
  offers: new Map<string, { text: string; cause: 'changedOnDisk' | 'writeFailed' | 'fileDeleted' | null }>(),
  calls: [] as { tabId: string; action: string }[],
  fail: false,
};

/** The last `openLink` from the page (the fake Shell opens nothing). */
export let lastOpenLink: { kind: string; target: string } | null = null;
export const setLastOpenLink = (link: { kind: string; target: string } | null) => {
  lastOpenLink = link;
};
