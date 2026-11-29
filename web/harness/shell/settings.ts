// The settings of the fake Shell: updateSettings checked like the app, the look messages (theme, settings, keymap,
// layout), and the fake spell checker of the system (ARCHITECTURE.md 16.3).
import type { Chrome } from '../../src/palette';
import type { PageMessage } from '../../src/protocol';
import { AGENT_PERMISSIONS_ONLY_IN_SETTINGS, KEY_ACTIONS } from '../../src/ui/settings/model';
import { EMBED, MAC, NO_HOST, PRESET } from '../env';
import { LANGUAGES, type Lang } from '../fakespell';
import { $ } from '../kit';
import { PRESETS } from '../platforms';
import { redraw } from './redraw';
import {
  COLORS,
  colors,
  DEFAULT_KEYMAP,
  ELEMENTS,
  fakeSettings,
  lastPalette,
  setContentWidth,
  setTheme,
  setThemeName,
  spell,
  theme,
  themeName,
  THEMES,
} from './state';
import { send } from './transport';
import { sendUpdate, sendWindowState } from './window';

export function spellChanged() {
  send({ type: 'spellChanged' });
  redraw.spell();
}

/** Answer the spell messages of the page. Returns false for any other message. */
export function handleSpell(msg: PageMessage) {
  switch (msg.type) {
    case 'spell': {
      const chunks = msg.chunks;
      const results = chunks.map((c) => ({ id: c.id, errors: spell.check(c.text) }));
      // The Shell answers from a background thread: a short delay.
      setTimeout(() => send({ type: 'spellResult', reqId: msg.reqId, results }), 20);
      return true;
    }
    case 'spellSuggest':
      send({ type: 'spellSuggestResult', reqId: msg.reqId, suggestions: spell.suggest(msg.word) });
      return true;
    case 'spellAdd':
      spell.words.add(msg.word);
      spellChanged();
      return true;
    case 'spellIgnore':
      spell.ignored.add(msg.word);
      spellChanged();
      return true;
  }
  return false;
}

export function toggleLanguage(lang: Lang) {
  if (spell.languages.has(lang)) spell.languages.delete(lang);
  else spell.languages.add(lang);
  for (const box of document.querySelectorAll<HTMLInputElement>('#langs input')) box.checked = spell.languages.has(box.value as Lang);
  spellChanged();
}

/** The editor part of the keymap (13.3), from the fake settings. */
export function sendKeymapFromSettings() {
  const map = fakeSettings.keymap as Record<string, string | null>;
  const editorOwned = ['find', 'findReplace', 'widthNarrower', 'widthWider', 'widthFull'];
  const forward = KEY_ACTIONS.filter((a) => !editorOwned.includes(a.name))
    .map((a) => map[a.name])
    .filter((c): c is string => !!c)
    .concat(Array.from({ length: 9 }, (_, i) => `${MAC ? 'cmd' : 'ctrl'}+${i + 1}`));
  send({ type: 'keymap', forward, editor: Object.fromEntries(editorOwned.map((k) => [k, map[k] ?? null])) });
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The keymap after `changes`, like KeymapService.Update: "default", null, or a chord, and no chord twice. */
function nextKeymap(changes: Record<string, unknown>): Record<string, string | null> {
  const next = { ...(fakeSettings.keymap as Record<string, string | null>) };
  for (const [action, value] of Object.entries(changes)) {
    const def = KEY_ACTIONS.find((a) => a.name === action);
    if (!def) throw new Error(`Unknown action "${action}".`);
    if (value === null) next[action] = null;
    else if (value === 'default') next[action] = def.defaultChord;
    else if (typeof value === 'string' && /^(ctrl\+|alt\+|f\d+$)/.test(value)) next[action] = value;
    else throw new Error(`Chord "${String(value)}" for ${action}: a shortcut needs Ctrl or Alt, or a function key.`);
  }
  const seen = new Map<string, string>();
  for (const [action, chord] of Object.entries(next)) {
    if (!chord) continue;
    if (seen.has(chord)) throw new Error(`Chord "${chord}" is in use by ${seen.get(chord)} and ${action}. Give the other action a different chord or null in the same call.`);
    seen.set(chord, action);
  }
  return next;
}

/** Check and apply `updateSettings` like ControlApi (11.6): it checks all fields first, so one wrong field changes nothing. */
export function applySettings(p: Record<string, unknown>) {
  // Like ControlApi: the switches of 8.2 never change through updateSettings, from an agent or from the page.
  if ('agentPermissions' in p) throw new Error(AGENT_PERMISSIONS_ONLY_IN_SETTINGS);
  const known = Object.keys(fakeSettings).filter((k) => k !== 'agentPermissions');
  const unknown = Object.keys(p).find((k) => !known.includes(k));
  if (unknown) throw new Error(`Unknown setting "${unknown}". Known settings: ${known.join(', ')}.`);
  const next: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(p)) {
    switch (key) {
      case 'mode':
        if (v !== 'system' && v !== 'light' && v !== 'dark') throw new Error('Parameter mode must be system, light, or dark.');
        break;
      case 'name':
        if (typeof v !== 'string' || !THEMES.includes(v)) throw new Error(`Parameter name must be one of ${THEMES.join(', ')}.`);
        break;
      case 'zoom':
        if (typeof v !== 'number' || v < 0.5 || v > 2) throw new Error('Parameter zoom must be from 0.5 to 2.0 (50 % to 200 %).');
        break;
      case 'contentWidth':
        if (v !== null && (typeof v !== 'number' || v < 400)) throw new Error('Parameter contentWidth must be a number of pixels (400 or more), or null for full width.');
        break;
      case 'showLogo':
      case 'systemTitleBar':
      case 'formatToolbar':
      case 'lineNumbers':
      case 'wordCount':
      case 'whatsNew':
        if (typeof v !== 'boolean') throw new Error(`Parameter ${key} must be true or false.`);
        break;
      case 'language':
        if (v !== 'system' && v !== 'en' && v !== 'de') throw new Error('Parameter language must be system, en, or de.');
        break;
      case 'flashSeconds':
        if (typeof v !== 'number' || ![0, 1, 2, 3, 5].includes(v)) throw new Error('Parameter flashSeconds must be one of 0, 1, 2, 3, 5 (seconds of the highlight on agent changes, and 0 is off).');
        break;
      case 'updateMode':
        if (v !== 'manual' && v !== 'notify' && v !== 'automatic') throw new Error('Parameter updateMode must be manual, notify, or automatic.');
        break;
      case 'colors': {
        if (!isObject(v)) throw new Error('Parameter colors must be an object.');
        for (const [el, c] of Object.entries(v)) {
          if (!(ELEMENTS as readonly string[]).includes(el)) throw new Error(`Unknown color element "${el}".`);
          if (c !== null && !COLORS.includes(c as string)) throw new Error(`Color of ${el} must be one of ${COLORS.join(', ')}, or null.`);
        }
        next.colors = { ...(fakeSettings.colors as object), ...v };
        continue;
      }
      case 'spellcheck': {
        const old = fakeSettings.spellcheck as { enabled: boolean; languages: string[]; words: string[] };
        if (typeof v === 'boolean') {
          next.spellcheck = { ...old, enabled: v };
          continue;
        }
        if (!isObject(v)) throw new Error('Parameter spellcheck must be an object with enabled, languages, and words, or true or false.');
        const bad = (v.languages as unknown[] | undefined)?.find((l) => !(LANGUAGES as readonly string[]).includes(l as string));
        if (bad !== undefined) throw new Error(`The spell checker has no ${String(bad)}. Supported here: ${LANGUAGES.join(', ')}.`);
        next.spellcheck = { ...old, ...v };
        continue;
      }
      case 'keymap':
        if (!isObject(v)) throw new Error('Parameter keymap must be an object.');
        next.keymap = nextKeymap(v);
        continue;
      case 'newSheet': {
        if (!isObject(v)) throw new Error('Parameter newSheet must be an object with location and folder.');
        if (v.location !== undefined && !['currentFolder', 'fixedFolder', 'ask'].includes(v.location as string))
          throw new Error('newSheet.location must be one of currentFolder, fixedFolder, ask.');
        next.newSheet = { ...(fakeSettings.newSheet as object), ...v };
        continue;
      }
    }
    next[key] = v;
  }
  p = next;
  Object.assign(fakeSettings, p);
  if (p.mode !== undefined || p.name !== undefined) {
    if (p.mode === 'light' || p.mode === 'dark') setTheme(p.mode);
    else if (p.mode === 'system') setTheme(window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    if (typeof p.name === 'string') setThemeName(p.name);
    sendTheme();
  }
  if ('contentWidth' in p) setWidth(p.contentWidth as number | null);
  if (p.spellcheck !== undefined) {
    const sc = fakeSettings.spellcheck as { enabled: boolean; languages: string[]; words: string[] };
    $<HTMLInputElement>('spellcheck').checked = sc.enabled;
    for (const lang of LANGUAGES) if (sc.languages.includes(lang) !== spell.languages.has(lang)) toggleLanguage(lang);
    spell.words.clear();
    for (const w of sc.words) spell.words.add(w);
  }
  if (p.colors !== undefined) Object.assign(colors, p.colors);
  if (p.spellcheck !== undefined || p.colors !== undefined || p.flashSeconds !== undefined || p.zoom !== undefined) sendSettings();
  if (p.keymap !== undefined) sendKeymapFromSettings();
  if (p.updateMode !== undefined) sendUpdate({ mode: p.updateMode });
  if (typeof p.systemTitleBar === 'boolean' && PRESET.platform === 'linux') {
    const linuxDefault = PRESETS.find((x) => x.id === 'linux-yaru')!.windowState;
    sendWindowState(p.systemTitleBar ? { titleBar: 'system', buttonLayout: null } : { titleBar: 'custom', buttonLayout: linuxDefault.buttonLayout });
  }
  if (!NO_HOST) send({ type: 'settingsChanged', ...fakeSettings });
  return { ...fakeSettings };
}

/* Look */

/** The window colors of a theme in a mode, from the last palette of the page. */
export function chromeOf(name: string, mode: 'light' | 'dark'): Chrome | undefined {
  return lastPalette?.themes.find((t) => t.name === name)?.[mode];
}
/** The accent color of the theme that shows. */
export const accent = () => chromeOf(themeName, theme)?.accent ?? '?';

export function sendTheme() {
  document.documentElement.dataset.harnessTheme = theme;
  send({ type: 'theme', mode: theme, name: themeName });
  redraw.palette();
  redraw.decisions();
}
export function sendSettings() {
  const on = EMBED ? true : $<HTMLInputElement>('spellcheck').checked;
  send({ type: 'settings', spellcheck: on, colors: { ...colors }, flashSeconds: fakeSettings.flashSeconds as number, zoom: fakeSettings.zoom as number });
}
export function sendKeymap() {
  if (EMBED) return send({ type: 'keymap', ...DEFAULT_KEYMAP });
  try {
    send({ type: 'keymap', ...JSON.parse($<HTMLTextAreaElement>('keymap').value) });
  } catch (e) {
    alert(`Keymap JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
}
export function setWidth(w: number | null) {
  setContentWidth(w);
  send({ type: 'layout', contentWidth: w });
  redraw.width();
  redraw.decisions();
}
