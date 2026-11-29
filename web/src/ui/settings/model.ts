// The data rules of the settings popup (ARCHITECTURE.md 19.5): the settings
// as the Shell sends them (11.6), the key actions of 13.1, chord checks, the
// leaf rules of 19.2, and the file types of 17.2. No DOM code, so Vitest can
// test it.
import { isFixedTabChord, macKeys, platformChord } from '../../keys';
import { FLASH_DEFAULT, readFlashSeconds } from '../../flash';
import { defaultMode, type ViewMode } from '../../modes';
import { hasText, isLanguageSetting, t, tOr, type Language } from '../../i18n';
import type { ButtonStyle, Platform, UpdateState } from '../state';

export type { SettingsPatch, SheetLocation, ThemeMode, UpdateMode, ZettelblockSettings } from '../../settings-types';
import type { UpdateMode, ZettelblockSettings } from '../../settings-types';

/**
 * The agent actions of 8.2, in the order of Settings, Agent permissions. The same table is in
 * shell-tauri/crates/zettelblock-core/src/permissions.rs and in tests/client, and test/contracts.test.ts keeps the three in step.
 */
export const AGENT_GROUPS = ['Read', 'Edit', 'Navigate', 'Files', 'App'] as const;
/** The catalog key of each group name. The group values stay English ids, and Settings shows the text. */
export const AGENT_GROUP_KEYS: Readonly<Record<(typeof AGENT_GROUPS)[number], string>> = {
  Read: 'settings.model.read',
  Edit: 'settings.model.edit',
  Navigate: 'settings.model.navigate',
  Files: 'settings.model.files',
  App: 'settings.model.app',
};
export const AGENT_ACTIONS: readonly { key: string; command: string; group: (typeof AGENT_GROUPS)[number]; label: string }[] = [
  { key: 'tabs', command: 'tabs', group: 'Read', get label() {
    return t('settings.model.list_the_open_tabs');
  } },
  { key: 'read', command: 'read', group: 'Read', get label() {
    return t('settings.model.read_the_text_of_a');
  } },
  { key: 'outline', command: 'outline', group: 'Read', get label() {
    return t('settings.model.read_the_headings');
  } },
  { key: 'selection', command: 'selection', group: 'Read', get label() {
    return t('settings.model.read_the_selection');
  } },
  { key: 'settings', command: 'settings', group: 'Read', get label() {
    return t('settings.model.read_the_settings');
  } },
  { key: 'replace', command: 'replace', group: 'Edit', get label() {
    return t('settings.model.replace_text');
  } },
  { key: 'insert', command: 'insert', group: 'Edit', get label() {
    return t('settings.model.insert_text');
  } },
  { key: 'setText', command: 'set-text', group: 'Edit', get label() {
    return t('settings.model.replace_the_whole_text');
  } },
  { key: 'open', command: 'open', group: 'Navigate', get label() {
    return t('settings.model.open_files');
  } },
  { key: 'focus', command: 'focus', group: 'Navigate', get label() {
    return t('settings.model.show_a_tab');
  } },
  { key: 'scroll', command: 'scroll', group: 'Navigate', get label() {
    return t('settings.model.scroll');
  } },
  { key: 'select', command: 'select', group: 'Navigate', get label() {
    return t('settings.model.move_the_cursor_or_select');
  } },
  { key: 'arrange', command: 'open --right', group: 'Navigate', get label() {
    return t('settings.model.arrange_panes');
  } },
  { key: 'save', command: 'save', group: 'Files', get label() {
    return t('settings.model.save_a_tab');
  } },
  { key: 'close', command: 'close', group: 'Files', get label() {
    return t('settings.model.close_a_tab');
  } },
  { key: 'rename', command: 'rename', group: 'Files', get label() {
    return t('settings.model.rename_a_file');
  } },
  { key: 'new', command: 'new', group: 'Files', get label() {
    return t('settings.model.make_a_new_sheet');
  } },
  { key: 'set', command: 'set', group: 'App', get label() {
    return t('settings.model.change_settings');
  } },
  { key: 'keymap', command: 'set keymap', group: 'App', get label() {
    return t('settings.model.change_keyboard_shortcuts');
  } },
  { key: 'theme', command: 'theme', group: 'App', get label() {
    return t('settings.model.change_the_theme');
  } },
  { key: 'width', command: 'width', group: 'App', get label() {
    return t('settings.model.change_the_text_column_width');
  } },
  { key: 'zoom', command: 'zoom', group: 'App', get label() {
    return t('settings.model.change_the_zoom');
  } },
  { key: 'mode', command: 'mode', group: 'App', get label() {
    return t('settings.model.change_the_view_mode_of');
  } },
  { key: 'window', command: 'window', group: 'App', get label() {
    return t('settings.model.show_minimize_or_maximize_the');
  } },
];

/** The error of updateSettings with agentPermissions (the same text as ONLY_IN_SETTINGS in permissions.rs). */
export const AGENT_PERMISSIONS_ONLY_IN_SETTINGS =
  'Only the user can change what agents may do. Ask the user to open Zettelblock Settings, Agent permissions.';

/** The error text of a call that a switch turns off (the same as message() in permissions.rs). */
export function agentPermissionMessage(key: string): string {
  if (key === 'keymap') return AGENT_KEYMAP_MESSAGE;
  const a = AGENT_ACTIONS.find((x) => x.key === key);
  return `'${a?.command ?? key}' is turned off in Zettelblock Settings, Agent permissions. Ask the user to turn it on.`;
}

/** The refusal for keyboard shortcuts while their switch is off (the same as KEYMAP_MESSAGE in permissions.rs). */
export const AGENT_KEYMAP_MESSAGE =
  'Only the user can change keyboard shortcuts while the Agent permission for them is off. Ask the user to change them in Zettelblock Settings, Shortcuts, or to turn on the permission in Settings, Agent permissions.';

/**
 * The switches that are off by default. The same set as DEFAULT_OFF in permissions.rs.
 */
export const AGENT_DEFAULT_OFF: ReadonlySet<string> = new Set(['keymap']);

/** The switches with every key: a missing or non-boolean value has its default (on, except AGENT_DEFAULT_OFF). */
export function readAgentPermissions(raw: unknown): Record<string, boolean> {
  const o = isObj(raw) ? raw : {};
  return Object.fromEntries(AGENT_ACTIONS.map((a) => [a.key, typeof o[a.key] === 'boolean' ? (o[a.key] as boolean) : !AGENT_DEFAULT_OFF.has(a.key)]));
}

/** The zblock commands that are off, for the summary line of the section. */
export function agentActionsOff(p: Record<string, boolean>): string[] {
  return AGENT_ACTIONS.filter((a) => p[a.key] === false).map((a) => a.command);
}

export const COLOR_ELEMENTS = [
  { key: 'links', get label() {
    return t('settings.model.links');
  } },
  { key: 'headings', get label() {
    return t('settings.model.headings');
  } },
  { key: 'bold', get label() {
    return t('settings.model.bold');
  } },
  { key: 'italic', get label() {
    return t('settings.model.italic');
  } },
  { key: 'highlight', get label() {
    return t('settings.model.highlight');
  } },
  { key: 'code', get label() {
    return t('settings.model.inline_code');
  } },
] as const;

/** The key of the highlight color on outside and agent changes in `colors` (3.5). Settings, Appearance, Advanced shows it in its own row. */
export const FLASH_COLOR_KEY = 'flash';

/*
 * Shared contracts. These
 * tables are the reference, and test/contracts.test.ts compares them with the Rust shell and the C# test library.
 */

/** The keys of the colors setting (11.6): the element colors, then the highlight color. */
export const COLOR_KEYS = [...COLOR_ELEMENTS.map((e) => e.key), FLASH_COLOR_KEY] as const;

/** The keys of getSettings and updateSettings that every Shell has (11.6). */
export const SETTINGS_KEYS = ['mode', 'name', 'colors', 'zoom', 'spellcheck', 'contentWidth', 'keymap', 'newSheet', 'showLogo', 'flashSeconds', 'formatToolbar', 'lineNumbers', 'wordCount', 'renderHtml', 'whatsNew', 'language'] as const;

/** Keys that only the Tauri shell has (19.4): the Linux title bar and the updater. */
export const TAURI_ONLY_SETTINGS_KEYS = ['systemTitleBar', 'updateMode'] as const;

/**
 * The refusal of flashSeconds 0 from an agent (3.5). An agent can set 1 to 5 seconds. The Settings page can still choose Off.
 */
export const AGENT_FLASH_OFF_MESSAGE = 'Only the user can turn off the highlight of agent changes. Ask the user to open Zettelblock Settings, Appearance, Advanced.';

/** The refusal of updateMode from an agent (19.4, 18.8): only the user decides about network contact. */
export const AGENT_UPDATE_MODE_MESSAGE = 'Only the user can change how Zettelblock updates. Ask the user to open Zettelblock Settings, Updates.';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Read the settings from `getSettings`, `updateSettings`, or `settingsChanged`. */
export function readSettings(raw: unknown): ZettelblockSettings {
  const s = isObj(raw) ? raw : {};
  const spell = isObj(s.spellcheck) ? s.spellcheck : {};
  const sheet = isObj(s.newSheet) ? s.newSheet : {};
  const colors: Record<string, string | null> = {};
  for (const key of [...COLOR_ELEMENTS.map((e) => e.key), FLASH_COLOR_KEY]) {
    const c = isObj(s.colors) ? s.colors[key] : null;
    colors[key] = typeof c === 'string' ? c : null;
  }
  const keymap: Record<string, string | null> = {};
  for (const a of KEY_ACTIONS) {
    const k = isObj(s.keymap) && a.name in s.keymap ? s.keymap[a.name] : platformChord(a.defaultChord);
    keymap[a.name] = typeof k === 'string' ? k : null;
  }
  // The default for a new file is "ask each time". A stored choice stays.
  const location = sheet.location === 'fixedFolder' || sheet.location === 'currentFolder' ? sheet.location : 'ask';
  const out: ZettelblockSettings = {
    mode: s.mode === 'light' || s.mode === 'dark' ? s.mode : 'system',
    name: typeof s.name === 'string' ? s.name : 'blatt',
    colors,
    zoom: typeof s.zoom === 'number' && Number.isFinite(s.zoom) ? s.zoom : 1,
    spellcheck: { enabled: spell.enabled !== false, languages: strings(spell.languages), words: strings(spell.words) },
    contentWidth: typeof s.contentWidth === 'number' && Number.isFinite(s.contentWidth) ? s.contentWidth : null,
    keymap,
    newSheet: { location, folder: typeof sheet.folder === 'string' ? sheet.folder : null },
    showLogo: typeof s.showLogo === 'boolean' ? s.showLogo : null,
  };
  if (typeof s.systemTitleBar === 'boolean') out.systemTitleBar = s.systemTitleBar;
  if ('updateMode' in s) out.updateMode = s.updateMode === 'manual' || s.updateMode === 'notify' || s.updateMode === 'automatic' ? s.updateMode : null;
  if (isObj(s.agentPermissions)) out.agentPermissions = readAgentPermissions(s.agentPermissions);
  if ('flashSeconds' in s) out.flashSeconds = readFlashSeconds(s.flashSeconds) ?? FLASH_DEFAULT;
  if ('formatToolbar' in s) out.formatToolbar = s.formatToolbar !== false;
  if ('lineNumbers' in s) out.lineNumbers = s.lineNumbers === true;
  if ('wordCount' in s) out.wordCount = s.wordCount === true;
  if ('renderHtml' in s) out.renderHtml = s.renderHtml !== false;
  if ('whatsNew' in s) out.whatsNew = s.whatsNew !== false;
  if ('language' in s) out.language = isLanguageSetting(s.language) ? s.language : 'system';
  return out;
}

/* Sections (19.5). */

export const SECTIONS = [
  { id: 'appearance', get title() {
    return t('settings.model.appearance');
  } },
  { id: 'editor', get title() {
    return t('settings.model.editor');
  } },
  { id: 'spell', get title() {
    return t('settings.model.spell_check');
  } },
  { id: 'files', get title() {
    return t('settings.model.files');
  } },
  { id: 'agents', get title() {
    return t('settings.model.agents');
  } },
  { id: 'permissions', get title() {
    return t('settings.model.agent_permissions');
  } },
  // The label is Shortcuts. The id stays, so old links and the Shell keep working.
  { id: 'keyboard', get title() {
    return t('settings.model.shortcuts');
  } },
  { id: 'updates', get title() {
    return t('settings.model.updates');
  } },
  { id: 'about', get title() {
    return t('settings.model.about');
  } },
] as const;
export type SectionId = (typeof SECTIONS)[number]['id'];

export function isSectionId(v: unknown): v is SectionId {
  return SECTIONS.some((s) => s.id === v);
}

/** One update choice: the stored value, its label, and the description that Settings shows under the choices. */
export interface UpdateChoice {
  value: UpdateMode;
  label: string;
  help: string;
}

/** True unless the Shell says that this copy cannot install updates itself (18.8). Without a state: true. */
function installsUpdates(update: Pick<UpdateState, 'canInstall'> | null): boolean {
  return update?.canInstall !== false;
}

/**
 * The update choices of the first-start card and Settings, the one place that picks their texts. Each label says
 * that the app goes online, so no separate line is needed, and the "Privacy notice" link leads to the details
 * (server, country, data). A copy that cannot install updates itself (a package, the portable zip) behaves the
 * same in Automatic and Notify, so it shows only Notify and Manual, and Notify says where the new version is.
 */
export function updateChoices(update: Pick<UpdateState, 'canInstall'> | null): UpdateChoice[] {
  const installs = installsUpdates(update);
  const choices: UpdateChoice[] = [
    {
      value: 'automatic',
      label: t('settings.model.automatically_check_for_updates_online'),
      help: t('settings.sections.zettelblock_checks_at_start_and'),
    },
    {
      value: 'notify',
      label: t('settings.model.notify_me_when_there_is'),
      help: installs ? t('settings.sections.zettelblock_checks_at_start_and_2') : t('settings.sections.zettelblock_checks_at_start_and_2_noinstall'),
    },
    {
      value: 'manual',
      label: t('settings.model.manually_check_for_updates_online'),
      help: t('settings.sections.zettelblock_goes_online_only_when'),
    },
  ];
  return installs ? choices : choices.filter((c) => c.value !== 'automatic');
}

/**
 * The choice that shows for a stored update mode. A copy that cannot install updates itself shows a stored
 * Automatic as Notify, since it behaves as Notify there. The stored value stays, so the same settings keep
 * Automatic on a copy that can install.
 */
export function shownUpdateMode<M extends UpdateMode | null>(stored: M, update: Pick<UpdateState, 'canInstall'> | null): M | 'notify' {
  return stored === 'automatic' && !installsUpdates(update) ? 'notify' : stored;
}
export const UPDATE_PRIVACY_URL: Readonly<Record<Language, string>> = {
  en: 'https://zettelblock.app/privacy/#updates',
  de: 'https://zettelblock.app/de/datenschutz/#updates',
};

export const WEBSITE_URL: Readonly<Record<Language, string>> = {
  en: 'https://zettelblock.app',
  de: 'https://zettelblock.app/de/',
};

/**
 * The support page on the website. About opens it in the browser and makes no network call itself.
 */
export const SUPPORT_URL: Readonly<Record<Language, string>> = {
  en: 'https://zettelblock.app/support/',
  de: 'https://zettelblock.app/de/unterstuetzen/',
};

/** The dot on the cog and on Updates (19.5): an update is there or ready. */
export function updateDot(update: UpdateState | null): boolean {
  // Also while it downloads, so the dot does not go off between available and ready.
  return update !== null && (update.state === 'available' || update.state === 'downloading' || update.state === 'ready');
}

/* The leaf (19.2). */

/** The "Show the logo" row: hidden on macOS and with the Linux system title bar. */
export function leafRowVisible(platform: Platform, titleBar: 'custom' | 'system'): boolean {
  return platform !== 'macos' && !(platform === 'linux' && titleBar === 'system');
}

/** The default when `showLogo` is null: Windows on, macOS off, Linux off for yaru and on for breeze and neutral. */
export function leafDefault(platform: Platform, style: ButtonStyle | null): boolean {
  if (platform === 'windows') return true;
  if (platform === 'macos') return false;
  return style !== 'yaru';
}

export function leafShown(showLogo: boolean | null, platform: Platform, style: ButtonStyle | null, titleBar: 'custom' | 'system'): boolean {
  if (!leafRowVisible(platform, titleBar)) return false;
  return showLogo ?? leafDefault(platform, style);
}

/* Editor (11.3, 5). */

export const ZOOM_MIN = 50;
export const ZOOM_MAX = 200;
export const ZOOM_STEP = 10;
export const WIDTH_MIN = 400;
export const WIDTH_MAX = 1400;
export const WIDTH_DEFAULT = 750;

/** Zoom factor to a percent in steps of 10, inside 50 to 200. */
export function zoomPercent(factor: number): number {
  const p = Math.round((factor * 100) / ZOOM_STEP) * ZOOM_STEP;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, p));
}

export function widthLabel(width: number | null): string {
  return width === null ? t('settings.model.full_width') : `${Math.round(width)} px`;
}

/* Keyboard (13.1, 13.2). */

export interface KeyActionInfo {
  name: string;
  label: string;
  defaultChord: string | null;
}

/** The actions of 13.1, in the order of the list. The Shell keeps the same list. */
export const KEY_ACTIONS: readonly KeyActionInfo[] = [
  { name: 'newTab', get label() {
    return t('settings.model.new_tab');
  }, defaultChord: 'ctrl+n' },
  { name: 'openFiles', get label() {
    return t('settings.model.open_files');
  }, defaultChord: 'ctrl+o' },
  { name: 'save', get label() {
    return t('settings.model.save');
  }, defaultChord: 'ctrl+s' },
  { name: 'saveAs', get label() {
    return t('settings.model.save_as');
  }, defaultChord: 'ctrl+shift+s' },
  { name: 'closeTab', get label() {
    return t('settings.model.close_tab');
  }, defaultChord: 'ctrl+w' },
  { name: 'reopenClosedTab', get label() {
    return t('settings.model.reopen_closed_tab');
  }, defaultChord: 'ctrl+shift+t' },
  { name: 'nextTab', get label() {
    return t('settings.model.next_tab');
  }, defaultChord: 'ctrl+tab' },
  { name: 'previousTab', get label() {
    return t('settings.model.previous_tab');
  }, defaultChord: 'ctrl+shift+tab' },
  { name: 'settings', get label() {
    return t('settings.model.settings');
  }, defaultChord: 'ctrl+comma' },
  { name: 'zoomIn', get label() {
    return t('settings.model.zoom_in');
  }, defaultChord: 'ctrl+plus' },
  { name: 'zoomOut', get label() {
    return t('settings.model.zoom_out');
  }, defaultChord: 'ctrl+minus' },
  { name: 'zoomReset', get label() {
    return t('settings.model.reset_zoom');
  }, defaultChord: 'ctrl+0' },
  { name: 'find', get label() {
    return t('settings.model.find');
  }, defaultChord: 'ctrl+f' },
  { name: 'findReplace', get label() {
    return t('settings.model.find_and_replace');
  }, defaultChord: 'ctrl+h' },
  { name: 'widthNarrower', get label() {
    return t('settings.model.narrower_text_column');
  }, defaultChord: 'ctrl+alt+arrowleft' },
  { name: 'widthWider', get label() {
    return t('settings.model.wider_text_column');
  }, defaultChord: 'ctrl+alt+arrowright' },
  { name: 'widthFull', get label() {
    return t('settings.model.full_width_text_column');
  }, defaultChord: 'ctrl+alt+f' },
  { name: 'undoAgentChange', get label() {
    return t('settings.model.undo_agent_change');
  }, defaultChord: 'ctrl+alt+z' },
  { name: 'redoAgentChange', get label() {
    return t('settings.model.redo_agent_change');
  }, defaultChord: 'ctrl+alt+shift+z' },
  { name: 'agentHistory', get label() {
    return t('settings.model.agent_history');
  }, defaultChord: null },
  // Formatting. The page runs them, and in plain text and table views they do nothing.
  { name: 'bold', get label() {
    return t('settings.model.bold');
  }, defaultChord: 'ctrl+b' },
  { name: 'italic', get label() {
    return t('settings.model.italic');
  }, defaultChord: 'ctrl+i' },
  { name: 'strikethrough', get label() {
    return t('settings.model.strikethrough');
  }, defaultChord: 'ctrl+shift+x' },
  { name: 'highlight', get label() {
    return t('settings.model.highlight_2');
  }, defaultChord: 'ctrl+shift+h' },
  { name: 'inlineCode', get label() {
    return t('settings.model.inline_code');
  }, defaultChord: 'ctrl+e' },
  { name: 'link', get label() {
    return t('settings.model.link');
  }, defaultChord: 'ctrl+k' },
  { name: 'heading1', get label() {
    return t('settings.model.heading_1');
  }, defaultChord: 'ctrl+shift+1' },
  { name: 'heading2', get label() {
    return t('settings.model.heading_2');
  }, defaultChord: 'ctrl+shift+2' },
  { name: 'heading3', get label() {
    return t('settings.model.heading_3');
  }, defaultChord: 'ctrl+shift+3' },
  { name: 'heading4', get label() {
    return t('settings.model.heading_4');
  }, defaultChord: 'ctrl+shift+4' },
  { name: 'heading5', get label() {
    return t('settings.model.heading_5');
  }, defaultChord: 'ctrl+shift+5' },
  { name: 'heading6', get label() {
    return t('settings.model.heading_6');
  }, defaultChord: 'ctrl+shift+6' },
  { name: 'normalText', get label() {
    return t('settings.model.normal_text');
  }, defaultChord: 'ctrl+shift+0' },
  { name: 'bulletList', get label() {
    return t('settings.model.bullet_list');
  }, defaultChord: 'ctrl+shift+8' },
  { name: 'numberedList', get label() {
    return t('settings.model.numbered_list');
  }, defaultChord: 'ctrl+shift+7' },
  { name: 'taskList', get label() {
    return t('settings.model.task_list');
  }, defaultChord: 'ctrl+shift+9' },
  { name: 'quote', get label() {
    return t('settings.model.quote');
  }, defaultChord: 'ctrl+shift+period' },
  { name: 'pastePlainText', get label() {
    return tOr('settings.model.paste_as_plain_text', 'Paste as plain text');
  }, defaultChord: 'ctrl+shift+v' },
  // Line numbers and the word count bar are optional.
  { name: 'toggleLineNumbers', get label() {
    return t('settings.model.show_or_hide_line_numbers');
  }, defaultChord: null },
  { name: 'toggleWordCount', get label() {
    return t('settings.model.show_or_hide_the_word');
  }, defaultChord: null },
];

export type ChordCheck =
  | { kind: 'ok' }
  | { kind: 'same' }
  | { kind: 'fixed' }
  | { kind: 'conflict'; other: string; otherLabel: string };

/** Check a recorded chord for `action` against the keymap. */
export function checkChord(keymap: Record<string, string | null>, action: string, chord: string): ChordCheck {
  if (isFixedTabChord(chord)) return { kind: 'fixed' };
  if (keymap[action] === chord) return { kind: 'same' };
  const other = KEY_ACTIONS.find((a) => a.name !== action && keymap[a.name] === chord);
  return other ? { kind: 'conflict', other: other.name, otherLabel: other.label } : { kind: 'ok' };
}

/** The actions whose chord differs from the default. */
export function changedActions(keymap: Record<string, string | null>): string[] {
  return KEY_ACTIONS.filter((a) => keymap[a.name] !== platformChord(a.defaultChord)).map((a) => a.name);
}

const KEY_NAMES: Record<string, string> = {
  ctrl: 'Ctrl',
  cmd: 'Cmd',
  alt: 'Alt',
  shift: 'Shift',
  plus: '+',
  minus: '-',
  comma: ',',
  period: '.',
  get space() {
    return t('settings.model.space');
  },
  get tab() {
    return t('settings.model.tab');
  },
  get enter() {
    return t('settings.model.enter');
  },
  get escape() {
    return t('settings.model.esc');
  },
  get backspace() {
    return t('settings.model.backspace');
  },
  get delete() {
    return t('settings.model.delete');
  },
  get arrowleft() {
    return t('settings.model.left');
  },
  get arrowright() {
    return t('settings.model.right');
  },
  get arrowup() {
    return t('keys.up');
  },
  get arrowdown() {
    return t('settings.model.down');
  },
  get pageup() {
    return t('settings.model.page_up');
  },
  get pagedown() {
    return t('settings.model.page_down');
  },
  get home() {
    return t('settings.model.home');
  },
  get end() {
    return t('settings.model.end');
  },
  get insert() {
    return t('settings.model.insert');
  },
};

/** The key caps of a chord for display: `ctrl+shift+arrowleft` gives Ctrl, Shift, Left. */
/**
 * The filter of Settings, Shortcuts (13.1): true when the query finds the action by its name or by
 * its chord. Case and spaces do not matter, so "bold", "ctrl+b", and "Ctrl + B" all find Bold.
 */
export function keyActionMatches(label: string, chord: string | null, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (label.toLowerCase().includes(q)) return true;
  if (!chord) return false;
  const compact = q.replace(/\s+/g, '');
  return chord.toLowerCase().includes(compact) || chordCaps(chord).join('+').toLowerCase().includes(compact);
}

/** The modifier names that macOS shows on its keys. They stay the same in every UI language. */
const MAC_KEY_NAMES = new Set(['cmd', 'alt', 'ctrl']);

export function chordCaps(chord: string | null): string[] {
  if (!chord) return [];
  return chord.split('+').map((part, i, all) => {
    // "ctrl++" can come from an old file: the last empty parts stand for plus.
    if (part === '' && i === all.length - 1) return '+';
    // macOS calls Alt the Option key.
    if (part === 'alt' && macKeys()) return 'Option';
    // The keys get names in the UI language: "Strg+Umschalt+T" in German. macOS keeps the
    // names that its keys show (Cmd, Option, Ctrl), and Shift and the others follow the language there too.
    // A key without a catalog text keeps the name below.
    if (!(macKeys() && MAC_KEY_NAMES.has(part)) && hasText(`keys.${part}`)) return t(`keys.${part}`);
    return KEY_NAMES[part] ?? (part.length === 1 ? part.toUpperCase() : part.replace(/^f(\d+)$/, 'F$1'));
  }).filter((p) => p !== '');
}

/* Files (17.2). */

export const FILE_TYPE_ROWS: readonly { label: string; types: readonly string[]; mode: ViewMode }[] = [
  { get label() {
    return t('settings.model.markdown');
  }, types: ['md', 'markdown', 'mdown', 'mkd', 'mkdn', 'mdx'], mode: 'markdown' },
  { get label() {
    return t('settings.model.text_and_logs');
  }, types: ['txt', 'text', 'log'], mode: 'plain' },
  { get label() {
    return t('settings.model.data_and_config');
  }, types: ['json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'xml'], mode: 'plain' },
  { get label() {
    return t('settings.model.tables');
  }, types: ['csv', 'tsv'], mode: 'table' },
];

export const MODE_LABELS: Record<ViewMode, string> = { get markdown() {
    return t('settings.model.markdown');
  }, get plain() {
    return t('settings.model.plain_text');
  }, get table() {
    return t('settings.model.table');
  } };

/** True when every row agrees with defaultMode of modes.ts (a test keeps them in step). */
export function fileTypesMatchModes(): boolean {
  return FILE_TYPE_ROWS.every((row) => row.types.every((t) => defaultMode(t) === row.mode));
}
