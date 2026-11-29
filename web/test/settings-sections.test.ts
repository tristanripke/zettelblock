// @vitest-environment happy-dom
// The Settings sections (ui/settings): what each section draws in its states, and what each control sends. The files
// in golden/settings/ hold, for each section, the drawn elements, the calls while it loads, and for some states the
// calls of every control on a fresh drawing.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLanguage, setSystemLocale, type Language } from '../src/i18n';
import { setMacKeys } from '../src/keys';
import type { PaletteMessage } from '../src/palette';
import type { AgentsInfo } from '../src/shell';
import { AGENT_ACTIONS, readSettings, SECTIONS, type SectionId } from '../src/ui/settings/model';
import { SettingsLocal, type SettingsCtx } from '../src/ui/settings/context';
import { applyGroupTitleRule } from '../src/ui/settings/parts';
import { setAdvancedOpen } from '../src/ui/settings/appearance';
import { keyboardKey } from '../src/ui/settings/keyboard';
import { SECTION_RENDER } from '../src/ui/settings/sections';
import { DEFAULT_WINDOW_STATE, type HostInfo, type UpdateState, type WindowState } from '../src/ui/state';

/** The log of the run in progress. The stand-ins below write to it. */
const hooks = vi.hoisted(() => ({ log: [] as string[] }));

// What's new needs the whole page. About only asks whether the build has notes and opens the card.
vi.mock('../src/ui/whatsnew', () => ({
  hasWhatsNew: () => true,
  openWhatsNew: () => void hooks.log.push('openWhatsNew'),
}));

// The texts show as their catalog keys and values, so the files pin which text each place uses, and a change of wording
// in a catalog does not change them. The real language() stays, for the parts that pick by language (links, notes).
vi.mock('../src/i18n', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/i18n')>();
  const show = (key: string, values?: Readonly<Record<string, string | number>>) => (values ? `${key} ${JSON.stringify(values)}` : key);
  return {
    ...real,
    t: show,
    tn: (key: string, count: number, values?: Readonly<Record<string, string | number>>) => show(`${key}#${count}`, values),
    tOr: (key: string, _english: string, values?: Readonly<Record<string, string | number>>) => show(key, values),
  };
});

// The license file sits outside web/, where the test loader reads no raw file. A short text stands in for it.
vi.mock('../src/ui/settings/license', () => ({ LICENSE_TEXT: '# MIT License\n\nPermission is hereby granted, free of charge.' }));

Object.defineProperty(navigator, 'clipboard', {
  configurable: true,
  value: {
    writeText: (text: string) => {
      hooks.log.push(`clipboard ${JSON.stringify(text)}`);
      return Promise.resolve();
    },
  },
});

const chrome = (surface: string, text: string) => ({ surface, strip: surface, stripHover: surface, text, textMuted: '#888888', border: '#cccccc', accent: '#3366cc' });
const PALETTE: PaletteMessage = {
  type: 'palette',
  themes: [
    { name: 'blatt', label: 'Blatt', light: chrome('#ffffff', '#222222'), dark: chrome('#1e1e1e', '#eeeeee') },
    { name: 'tinte', label: 'Tinte', light: chrome('#f4f6fb', '#1a2233'), dark: chrome('#141a26', '#dde3ee') },
  ],
  colors: [
    { name: 'red', label: 'Red', light: '#c62828', dark: '#ef9a9a' },
    { name: 'blue', label: 'Blue', light: '#1565c0', dark: '#90caf9' },
  ],
};

/** The settings record of a Shell with every setting, before readSettings. */
const BASE: Record<string, unknown> = {
  mode: 'system',
  name: 'blatt',
  colors: { links: 'blue' },
  zoom: 1,
  contentWidth: 750,
  showLogo: true,
  flashSeconds: 2,
  formatToolbar: true,
  lineNumbers: false,
  wordCount: false,
  renderHtml: true,
  whatsNew: true,
  language: 'system',
  systemTitleBar: false,
  updateMode: 'notify',
  spellcheck: { enabled: true, languages: ['en-US'], words: ['Zettelblock', 'Markdown'] },
  newSheet: { location: 'ask', folder: null },
  keymap: { find: 'ctrl+shift+f' },
  agentPermissions: Object.fromEntries(AGENT_ACTIONS.map((a) => [a.key, a.key !== 'keymap'])),
};

const HOST: HostInfo = {
  platform: 'windows',
  version: '1.2.3',
  fileUrlBase: null,
  instance: null,
  locale: 'en-US',
  settingsSections: null,
  editorMenu: false,
  updatedFrom: null,
} as HostInfo;

const UPDATE: UpdateState = {
  mode: 'notify',
  state: 'idle',
  current: '1.2.3',
  version: null,
  notes: null,
  notesDe: null,
  progress: null,
  error: null,
  errorCode: null,
  lastCheck: null,
  canInstall: true,
  downloadUrl: null,
};

const AGENTS: AgentsInfo = {
  agents: [
    { id: 'claude', name: 'Claude Code', detected: true, installed: true, current: true, path: '~/.claude/skills/zettelblock' },
    { id: 'codex', name: 'Codex', detected: true, installed: true, current: false, path: '~/.codex/skills/zettelblock' },
    { id: 'opencode', name: 'OpenCode', detected: false, installed: false, current: false, path: '~/.config/opencode/skills/zettelblock' },
  ],
  cli: 'zblock',
  skill: '---\nname: zettelblock\n---\n',
  agentsMd: '## Zettelblock\n\nUse zblock.',
  mcpJson: '{ "mcpServers": {} }',
};

/** A reply that never comes (the section keeps loading), and a reply that fails with a Shell error. */
const PENDING = Symbol('pending');
const fail = (message: string) => ({ fail: message });

const REPLIES: Record<string, unknown> = {
  spellInfo: {
    supported: [
      { tag: 'en-US', name: 'English (United States)' },
      { tag: 'de-DE', name: 'German (Germany)' },
    ],
    addHint: { kind: 'settings', target: 'ms-settings:regionlanguage' },
  },
  agentsInfo: AGENTS,
  appMenu: { available: true, added: false, path: null },
  folderDialog: { path: '/home/u/Notes' },
  openExternal: { ok: true },
  readNotices: { text: '# Third-party licenses\n\n## A library\n\nMIT License, see [the page](https://example.com/).' },
  updateCommand: { ok: true },
  agentConnect: { ok: true },
};

type KeyInit = { key: string; code?: string; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean };
type Step = { click: string } | { type: string; text: string } | { key: KeyInit; on?: string } | { keyFilter: string };

interface Scenario {
  name: string;
  section: SectionId;
  lang?: Language;
  mac?: boolean;
  settings?: Record<string, unknown>;
  host?: Partial<HostInfo>;
  window?: Partial<WindowState>;
  update?: Partial<UpdateState> | null;
  dark?: boolean;
  advanced?: boolean;
  replies?: Record<string, unknown>;
  steps?: Step[];
  /** Also record what each control sends, each on a fresh drawing of this state. */
  controls?: boolean;
}

const LONG_NOTICES = Array.from({ length: 700 }, (_, i) => `## Part ${i}\n\n${'The text of a license. '.repeat(4)}`).join('\n\n');

const SCENARIOS: Scenario[] = [
  { name: 'Windows, light', section: 'appearance', controls: true },
  { name: 'Windows, dark, Advanced open', section: 'appearance', dark: true, advanced: true },
  {
    name: 'Linux, Yaru buttons, the system default logo, no flash setting',
    section: 'appearance',
    host: { platform: 'linux' },
    window: { buttonLayout: { side: 'right', buttons: ['minimize', 'maximize', 'close'], style: 'yaru' } },
    settings: { showLogo: null, flashSeconds: undefined, systemTitleBar: true },
    advanced: true,
    controls: true,
  },
  { name: 'macOS, a Shell without language', section: 'appearance', mac: true, host: { platform: 'macos' }, settings: { language: undefined } },

  { name: 'default', section: 'editor', controls: true },
  { name: 'full width, zoom 150 %', section: 'editor', settings: { contentWidth: null, zoom: 1.5 }, controls: true },
  {
    name: 'a Shell without the optional rows, no width chords',
    section: 'editor',
    settings: { formatToolbar: undefined, lineNumbers: undefined, wordCount: undefined, renderHtml: undefined, keymap: { widthNarrower: null, widthWider: null } },
  },

  { name: 'the languages, a link to the system settings', section: 'spell', controls: true },
  { name: 'packages hint, no words, spelling off', section: 'spell', settings: { spellcheck: { enabled: false, languages: ['de-DE'], words: [] } }, replies: { spellInfo: { supported: [{ tag: 'de-DE', name: 'German' }], addHint: { kind: 'packages', target: 'hunspell-de-de' } } } },
  { name: 'no spell checker, no hint', section: 'spell', replies: { spellInfo: { supported: [] } } },
  { name: 'loading', section: 'spell', replies: { spellInfo: PENDING } },
  { name: 'the Shell fails', section: 'spell', replies: { spellInfo: fail('No spell checker service.') } },

  { name: 'Windows, ask each time', section: 'files', controls: true },
  { name: 'one folder', section: 'files', settings: { newSheet: { location: 'fixedFolder', folder: '/home/u/Notes' } } },
  { name: 'the folder dialog fails', section: 'files', replies: { folderDialog: fail('No dialog.') }, steps: [{ click: 'sheet-folder' }] },
  { name: 'the folder dialog is cancelled', section: 'files', replies: { folderDialog: { path: null } }, steps: [{ click: 'sheet-folder' }] },
  { name: 'Linux AppImage, not in the menu', section: 'files', host: { platform: 'linux' }, controls: true },
  { name: 'Linux AppImage, in the menu with a path', section: 'files', host: { platform: 'linux' }, replies: { appMenu: { available: true, added: true, path: '~/.local/share/applications/zettelblock.desktop' } }, controls: true },
  { name: 'Linux AppImage, in the menu, no path', section: 'files', host: { platform: 'linux' }, replies: { appMenu: { available: true, added: true, path: null } } },
  { name: 'Linux package, no menu entry to offer', section: 'files', host: { platform: 'linux' }, replies: { appMenu: { available: false, added: false, path: null } } },
  { name: 'Linux, a Shell without appMenu', section: 'files', host: { platform: 'linux' }, replies: { appMenu: fail('Unknown method.') } },
  { name: 'Linux, adding fails', section: 'files', host: { platform: 'linux' }, replies: { appMenu: { available: true, added: false, path: null } }, steps: [{ click: 'app-menu' }] },

  { name: 'three agents', section: 'agents', controls: true },
  { name: 'loading', section: 'agents', replies: { agentsInfo: PENDING } },
  { name: 'the Shell fails', section: 'agents', replies: { agentsInfo: fail('No agents.') } },
  { name: 'connect fails', section: 'agents', replies: { agentConnect: fail('The folder is read-only.') }, steps: [{ click: 'agent:opencode:connect' }] },

  { name: 'the default, keymap off', section: 'permissions', controls: true },
  { name: 'all on', section: 'permissions', settings: { agentPermissions: Object.fromEntries(AGENT_ACTIONS.map((a) => [a.key, true])) } },
  { name: 'all off', section: 'permissions', settings: { agentPermissions: Object.fromEntries(AGENT_ACTIONS.map((a) => [a.key, false])) }, controls: true },
  { name: 'a Shell without permissions', section: 'permissions', settings: { agentPermissions: undefined } },

  { name: 'Windows', section: 'keyboard', controls: true },
  { name: 'macOS', section: 'keyboard', mac: true, host: { platform: 'macos' } },
  { name: 'recording Find', section: 'keyboard', steps: [{ click: 'key:find:change' }] },
  { name: 'recording Find, Esc', section: 'keyboard', steps: [{ click: 'key:find:change' }, { key: { key: 'Escape' } }] },
  { name: 'recording Find, Delete', section: 'keyboard', steps: [{ click: 'key:find:change' }, { key: { key: 'Delete' } }] },
  { name: 'recording Find, Backspace', section: 'keyboard', steps: [{ click: 'key:find:change' }, { key: { key: 'Backspace' } }] },
  { name: 'recording Find, a modifier alone', section: 'keyboard', steps: [{ click: 'key:find:change' }, { key: { key: 'Control', ctrlKey: true } }] },
  { name: 'recording Find, a free chord', section: 'keyboard', steps: [{ click: 'key:find:change' }, { key: { key: 'g', code: 'KeyG', ctrlKey: true, altKey: true } }] },
  { name: 'recording Find, its own chord', section: 'keyboard', steps: [{ click: 'key:find:change' }, { key: { key: 'F', code: 'KeyF', ctrlKey: true, shiftKey: true } }] },
  { name: 'recording Find, a tab digit', section: 'keyboard', steps: [{ click: 'key:find:change' }, { key: { key: '3', code: 'Digit3', ctrlKey: true } }] },
  { name: 'recording Find, the chord of Bold, a conflict', section: 'keyboard', steps: [{ click: 'key:find:change' }, { key: { key: 'b', code: 'KeyB', ctrlKey: true } }], controls: true },
  { name: 'a conflict, Cancel', section: 'keyboard', steps: [{ click: 'key:find:change' }, { key: { key: 'b', code: 'KeyB', ctrlKey: true } }, { click: 'key:find:cancel' }] },
  { name: 'a conflict, a new recording on another row', section: 'keyboard', steps: [{ click: 'key:find:change' }, { key: { key: 'b', code: 'KeyB', ctrlKey: true } }, { click: 'key:save:change' }] },
  { name: 'not recording, keys pass', section: 'keyboard', steps: [{ key: { key: 'Escape' } }, { key: { key: 'a', code: 'KeyA' } }] },
  { name: 'the filter typed', section: 'keyboard', steps: [{ type: 'keys-filter', text: 'tab' }] },
  { name: 'the filter typed, one match', section: 'keyboard', steps: [{ type: 'keys-filter', text: 'ctrl+shift+f' }] },
  { name: 'the filter typed, no match', section: 'keyboard', steps: [{ type: 'keys-filter', text: 'nothing like this' }] },
  { name: 'the filter typed, then cleared', section: 'keyboard', steps: [{ type: 'keys-filter', text: 'tab' }, { click: 'keys-filter-clear' }] },
  { name: 'the filter from the Settings search', section: 'keyboard', steps: [{ keyFilter: 'zoom' }] },
  { name: 'the filter, Esc in the field', section: 'keyboard', steps: [{ keyFilter: 'zoom' }, { key: { key: 'Escape' }, on: 'keys-filter' }] },
  { name: 'Esc in the empty field', section: 'keyboard', steps: [{ key: { key: 'Escape' }, on: 'keys-filter' }] },
  { name: 'a Shell error under a row', section: 'keyboard', settings: { keymap: {} }, steps: [{ click: 'key:find:change' }, { key: { key: '1', code: 'Digit1', ctrlKey: true } }] },

  { name: 'a build without the updater', section: 'updates', settings: { updateMode: undefined }, update: null, controls: true },
  { name: 'German, a build without the updater', section: 'updates', lang: 'de', settings: { updateMode: undefined, whatsNew: undefined }, update: null },
  { name: 'not chosen yet', section: 'updates', settings: { updateMode: null }, update: { mode: null }, controls: true },
  { name: 'idle, notify', section: 'updates' },
  { name: 'automatic, no update state yet', section: 'updates', settings: { updateMode: 'automatic' }, update: null },
  { name: 'manual, checking', section: 'updates', settings: { updateMode: 'manual' }, update: { state: 'checking' } },
  { name: 'up to date', section: 'updates', update: { state: 'upToDate' } },
  { name: 'available, with notes', section: 'updates', update: { state: 'available', version: '1.3.0', notes: '## New\n\n- Tables sort.\n- [More](https://zettelblock.app/)' }, controls: true },
  { name: 'German, available, with German notes', section: 'updates', lang: 'de', update: { state: 'available', version: '1.3.0', notes: '- English.', notesDe: '- Deutsch.' } },
  { name: 'German, available, English notes only', section: 'updates', lang: 'de', update: { state: 'available', version: '1.3.0', notes: '- English.' } },
  { name: 'available, no notes, a package install', section: 'updates', update: { state: 'available', version: '1.3.0', canInstall: false, downloadUrl: 'https://zettelblock.app/download/' }, controls: true },
  { name: 'available, a package install without a URL', section: 'updates', update: { state: 'available', version: '1.3.0', canInstall: false } },
  // A copy that cannot install updates itself shows Notify and Manual, and a stored Automatic as Notify.
  { name: 'a package install, automatic stored', section: 'updates', settings: { updateMode: 'automatic' }, update: { mode: 'automatic', canInstall: false, downloadUrl: 'https://zettelblock.app/download/' }, controls: true },
  { name: 'German, a package install, automatic stored', section: 'updates', lang: 'de', settings: { updateMode: 'automatic' }, update: { mode: 'automatic', canInstall: false } },
  { name: 'a package install, manual', section: 'updates', settings: { updateMode: 'manual' }, update: { mode: 'manual', canInstall: false } },
  { name: 'downloading', section: 'updates', update: { state: 'downloading', version: '1.3.0', progress: 0.427 } },
  { name: 'downloading, no progress yet', section: 'updates', update: { state: 'downloading', version: '1.3.0' } },
  { name: 'ready', section: 'updates', update: { state: 'ready', version: '1.3.0', notes: '- Fixes.' }, controls: true },
  { name: 'error unreachable', section: 'updates', update: { state: 'error', errorCode: 'unreachable', error: 'offline' }, controls: true },
  { name: 'error noUpdate', section: 'updates', update: { state: 'error', errorCode: 'noUpdate' } },
  { name: 'error badSignature', section: 'updates', update: { state: 'error', errorCode: 'badSignature' } },
  { name: 'error failed', section: 'updates', update: { state: 'error', errorCode: 'failed' } },
  { name: 'error with an unknown code', section: 'updates', update: { state: 'error', error: 'The disk is full.' } },
  { name: 'error with no text', section: 'updates', update: { state: 'error' } },
  { name: 'the command fails', section: 'updates', replies: { updateCommand: fail('Busy.') }, steps: [{ click: 'update-check' }] },

  { name: 'default', section: 'about', controls: true },
  { name: 'German', section: 'about', lang: 'de' },
  { name: 'a dev instance, no version', section: 'about', host: { instance: 'dev', version: null } },
  { name: 'the license', section: 'about', steps: [{ click: 'license-view' }], controls: true },
  { name: 'the license, Back', section: 'about', steps: [{ click: 'license-view' }, { click: 'notices-back' }] },
  { name: 'the third-party licenses', section: 'about', steps: [{ click: 'notices' }], controls: true },
  { name: 'the third-party licenses fail', section: 'about', replies: { readNotices: fail('No notices file.') }, steps: [{ click: 'notices' }] },
  { name: 'a link fails', section: 'about', replies: { openExternal: fail('No browser.') }, steps: [{ click: 'link:zettelblock.app' }] },
  { name: 'long third-party licenses', section: 'about', replies: { readNotices: { text: LONG_NOTICES } }, steps: [{ click: 'notices' }] },
];

const flush = () => new Promise((r) => setTimeout(r, 0));

/** The control with this data-fk. */
function control(root: HTMLElement, fk: string): HTMLElement {
  const el = [...root.querySelectorAll<HTMLElement>('[data-fk]')].find((e) => e.dataset.fk === fk);
  if (!el) throw new Error(`no control ${fk}`);
  return el;
}

/** Use a control as a person would: click a button, flip a check box, pick a radio, move a slider, type. */
function activate(el: HTMLElement, text = 'tab') {
  if (el instanceof HTMLInputElement) {
    if (el.type === 'checkbox') {
      el.checked = !el.checked;
      el.dispatchEvent(new Event('change'));
    } else if (el.type === 'radio') {
      el.checked = true;
      el.dispatchEvent(new Event('change'));
    } else if (el.type === 'range') {
      el.value = el.min;
      el.dispatchEvent(new Event('input'));
      el.dispatchEvent(new Event('change'));
    } else {
      el.value = text;
      el.dispatchEvent(new Event('input'));
    }
  } else el.click();
}

function describeKey(k: KeyInit) {
  return [k.ctrlKey && 'ctrl', k.altKey && 'alt', k.shiftKey && 'shift', k.key].filter(Boolean).join('+');
}

/** Draw a scenario, wait for its replies, and take its steps. `act` then uses one more control. */
async function run(sc: Scenario, act?: string) {
  setMacKeys(sc.mac ?? false);
  setLanguage(sc.lang ?? 'en');
  setAdvancedOpen(sc.advanced ?? false);
  const log: string[] = [];
  hooks.log = log;
  const root = document.createElement('div');
  document.body.replaceChildren(root);
  const replies = { ...REPLIES, ...sc.replies };
  const local = new SettingsLocal();
  let redraw = false;
  const ctx: SettingsCtx = {
    s: readSettings({ ...BASE, ...sc.settings }),
    host: { ...HOST, ...sc.host },
    window: { ...DEFAULT_WINDOW_STATE, ...sc.window },
    update: sc.update === null ? null : { ...UPDATE, ...sc.update },
    dark: sc.dark ?? false,
    palette: () => PALETTE,
    call: ((method: string, params?: unknown) => {
      log.push(`call ${method} ${JSON.stringify(params ?? {})}`);
      const reply = replies[method];
      if (reply === PENDING) return new Promise(() => undefined);
      if (reply && typeof reply === 'object' && 'fail' in reply) return Promise.reject({ code: 'failed', message: reply.fail });
      return Promise.resolve(reply);
    }) as SettingsCtx['call'],
    apply: async (patch, key) => {
      log.push(`apply ${key} ${JSON.stringify(patch)}`);
      return true;
    },
    setPermissions: async (patch, key) => {
      log.push(`setPermissions ${key} ${JSON.stringify(patch)}`);
      return true;
    },
    local,
    rerender: () => {
      log.push('rerender');
      redraw = true;
    },
    // As the popup does: the error shows under its row at the next drawing.
    setError: (key, message) => {
      log.push(`setError ${key} ${JSON.stringify(message)}`);
      if (message === null) local.errors.delete(key);
      else local.errors.set(key, message);
      redraw = true;
    },
    close: () => void log.push('close'),
  };
  const draw = () => {
    redraw = false;
    const body = SECTION_RENDER[sc.section](ctx);
    applyGroupTitleRule(body);
    root.replaceChildren(...body);
  };
  // A state that still asks for a drawing after five rounds would be written half drawn: the test fails instead.
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await flush();
      if (!redraw) return;
      draw();
    }
    await flush();
    if (redraw) throw new Error(`"${sc.name}" asks for a drawing after five rounds`);
  };
  draw();
  await settle();
  for (const step of sc.steps ?? []) {
    if ('click' in step) activate(control(root, step.click));
    else if ('type' in step) activate(control(root, step.type), step.text);
    else if ('keyFilter' in step) {
      local.keyFilter = step.keyFilter;
      draw();
    } else {
      const target = step.on ? control(root, step.on) : root;
      const e = new KeyboardEvent('keydown', { ...step.key, bubbles: true, cancelable: true });
      let used: boolean | null = null;
      target.addEventListener('keydown', (ev) => (used = keyboardKey(ctx, ev as KeyboardEvent)), { once: true });
      target.dispatchEvent(e);
      log.push(`key ${describeKey(step.key)}: ${used ? 'used' : 'passed'}${e.defaultPrevented ? ', default prevented' : ''}`);
    }
    await settle();
  }
  if (act !== undefined) {
    log.length = 0;
    const el = control(root, act);
    if (el.hasAttribute('disabled')) log.push('disabled');
    else {
      activate(el);
      await settle();
    }
  }
  return { root, log };
}

/**
 * The elements as text, one line each, with the attributes in their order, the value and checked state of inputs, and
 * the text nodes. A long text in a scroll area shows as its size and its start.
 */
function dump(node: Node, depth = 0, out: string[] = []): string[] {
  const pad = '  '.repeat(depth);
  if (node.nodeType === Node.TEXT_NODE) {
    if (node.textContent) out.push(pad + JSON.stringify(node.textContent));
    return out;
  }
  if (!(node instanceof Element)) return out;
  const attrs = [...node.attributes].map((a) => (a.value === '' ? a.name : `${a.name}=${JSON.stringify(a.value)}`));
  if (node instanceof HTMLInputElement) attrs.push(`.value=${JSON.stringify(node.value)}`, `.checked=${node.checked}`);
  const open = `${pad}<${node.tagName.toLowerCase()}${attrs.length ? ` ${attrs.join(' ')}` : ''}>`;
  const text = node.textContent ?? '';
  if (node.hasAttribute('data-scroll') && text.length > 2000) {
    const view = node.firstElementChild;
    const lazy = view ? [...view.children].filter((c) => c.classList.contains('zb-settings-lazy-block') && (c as HTMLElement).style.containIntrinsicSize).length : 0;
    out.push(`${open} [${view?.childElementCount ?? 0} blocks, ${lazy} laid out lazily, ${text.length} characters, starts ${JSON.stringify(text.slice(0, 30))}]`);
    return out;
  }
  out.push(open);
  for (const child of node.childNodes) dump(child, depth + 1, out);
  return out;
}

/** The lines that `b` adds (+) and drops (-) against `a`, with their line numbers, from a longest common subsequence. */
function lineDiff(a: string[], b: string[]): string[] {
  const n = a.length;
  const m = b.length;
  const common = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      i++;
      j++;
    } else if (j < m && (i === n || common[i][j + 1] >= common[i + 1][j])) out.push(`+${++j} ${b[j - 1]}`);
    else out.push(`-${++i} ${a[i - 1]}`);
  }
  return out;
}

afterEach(() => {
  setMacKeys(false);
  setLanguage('en');
  setAdvancedOpen(false);
});

describe('the Settings sections', () => {
  it('have scenarios for every section', () => {
    expect(SECTIONS.filter((s) => !SCENARIOS.some((sc) => sc.section === s.id)).map((s) => s.id)).toEqual([]);
  });

  // The first state of a section is drawn in full. A later state shows only its lines that differ from the first, when
  // that is shorter.
  for (const { id } of SECTIONS) {
    it(`${id}: draws its states and sends what each control sends`, async () => {
      const out: string[] = [];
      let first: string[] | null = null;
      for (const sc of SCENARIOS.filter((s) => s.section === id)) {
        const { root, log } = await run(sc);
        const lines = [...root.childNodes].flatMap((n) => dump(n));
        out.push(`## ${sc.name}`, ...log.map((l) => `> ${l}`));
        const changes = first ? lineDiff(first, lines) : null;
        if (changes && changes.join('\n').length < lines.join('\n').length) out.push(`(against "${SCENARIOS.find((s) => s.section === id)!.name}")`, ...changes);
        else out.push(...lines);
        first ??= lines;
        if (!sc.controls) continue;
        const keys = [...new Set([...root.querySelectorAll<HTMLElement>('[data-fk]')].map((e) => e.dataset.fk!))];
        out.push('', `### the controls of "${sc.name}"`);
        for (const fk of keys) out.push(`${fk}: ${(await run(sc, fk)).log.join(' | ') || 'no call'}`);
        out.push('');
      }
      await expect(`${out.join('\n')}\n`).toMatchFileSnapshot(`golden/settings/${id}.txt`);
    }, 120_000);
  }

  it('updates: names the last check in the locale and clock of times (ARCHITECTURE.md 20.2)', async () => {
    // 21:05 local time. On an English region, an English UI shows the 12-hour clock in that region's own form.
    const lastCheck = new Date(2026, 10, 12, 21, 5).toISOString();
    setSystemLocale('en-GB');
    try {
      const { root } = await run({ name: 'last check on en-GB', section: 'updates', update: { lastCheck } });
      expect(root.textContent?.replace(/\s/g, ' ')).toContain('12/11/2026, 9:05:00 pm');
    } finally {
      setSystemLocale(null);
    }
  });

  it('updates: shows a stored Automatic as Notify on a copy that cannot install, and writes nothing on its own', async () => {
    const { root, log } = await run({ name: 'automatic stored, no install', section: 'updates', settings: { updateMode: 'automatic' }, update: { mode: 'automatic', canInstall: false } });
    expect(root.querySelector<HTMLInputElement>('[data-fk="update-mode:notify"]')?.checked).toBe(true);
    expect(root.querySelector('[data-fk="update-mode:automatic"]')).toBeNull();
    expect(log.filter((l) => /apply|updateSettings/.test(l)), 'opening Settings keeps the stored mode').toEqual([]);
  });
});
