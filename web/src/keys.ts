// Key chords (ARCHITECTURE.md section 13). The Shell owns the keymap and
// sends it with the `keymap` message. The Editor catches the chords before
// CodeMirror: it forwards the Shell chords as `shortcut` and runs its own
// actions for the Editor chords.

export interface KeyLike {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

export interface EditorChords {
  find: string | null;
  findReplace: string | null;
  widthNarrower: string | null;
  widthWider: string | null;
  widthFull: string | null;
  /** 3.5: take back the last change by an agent or on disk, and do it again. */
  undoAgentChange: string | null;
  redoAgentChange: string | null;
  /** 3.5: the History list of the tab. No default chord (Cmd+Option+H hides the other apps on macOS). */
  agentHistory: string | null;
  /** Formatting (5.2): inline marks, the link popup, and the block kinds. */
  bold: string | null;
  italic: string | null;
  strikethrough: string | null;
  highlight: string | null;
  inlineCode: string | null;
  link: string | null;
  heading1: string | null;
  heading2: string | null;
  heading3: string | null;
  heading4: string | null;
  heading5: string | null;
  heading6: string | null;
  normalText: string | null;
  bulletList: string | null;
  numberedList: string | null;
  taskList: string | null;
  quote: string | null;
  /** Paste as plain text (19.6). */
  pastePlainText: string | null;
  /** Show or hide line numbers and the word count (5). No default chord. */
  toggleLineNumbers: string | null;
  toggleWordCount: string | null;
}

export interface Keymap {
  forward: string[];
  editor: EditorChords;
}

export type EditorAction = keyof EditorChords;

/** The defaults from the table in 13.1. The Editor uses them until the first `keymap` arrives. */
export const DEFAULT_KEYMAP: Keymap = {
  forward: [
    'ctrl+n',
    'ctrl+o',
    'ctrl+s',
    'ctrl+shift+s',
    'ctrl+w',
    'ctrl+shift+t',
    'ctrl+tab',
    'ctrl+shift+tab',
    'ctrl+comma',
    'ctrl+plus',
    'ctrl+minus',
    'ctrl+0',
  ],
  editor: {
    find: 'ctrl+f',
    findReplace: 'ctrl+h',
    widthNarrower: 'ctrl+alt+arrowleft',
    widthWider: 'ctrl+alt+arrowright',
    widthFull: 'ctrl+alt+f',
    undoAgentChange: 'ctrl+alt+z',
    redoAgentChange: 'ctrl+alt+shift+z',
    agentHistory: null,
    bold: 'ctrl+b',
    italic: 'ctrl+i',
    strikethrough: 'ctrl+shift+x',
    highlight: 'ctrl+shift+h',
    inlineCode: 'ctrl+e',
    link: 'ctrl+k',
    heading1: 'ctrl+shift+1',
    heading2: 'ctrl+shift+2',
    heading3: 'ctrl+shift+3',
    heading4: 'ctrl+shift+4',
    heading5: 'ctrl+shift+5',
    heading6: 'ctrl+shift+6',
    normalText: 'ctrl+shift+0',
    bulletList: 'ctrl+shift+8',
    numberedList: 'ctrl+shift+7',
    taskList: 'ctrl+shift+9',
    quote: 'ctrl+shift+period',
    pastePlainText: 'ctrl+shift+v',
    toggleLineNumbers: null,
    toggleWordCount: null,
  },
};

/*
 * macOS (18.3.8): the Command key is the modifier `cmd`. The order is ctrl,
 * cmd, alt, shift. The defaults use `cmd` where Windows and Linux use `ctrl`, but
 * Ctrl+Tab and Ctrl+Shift+Tab stay. The Shell tells the platform with `host`.
 */
let mac = false;

/** Turn the macOS keys on or off (the store calls it when `host` arrives). */
export function setMacKeys(on: boolean) {
  mac = on;
}

/** True when the macOS keys are on. */
export function macKeys(): boolean {
  return mac;
}

const KEEP_CTRL = new Set(['ctrl+tab', 'ctrl+shift+tab']);
/**
 * macOS defaults that do not follow the ctrl to cmd rule: Cmd+H hides the app, so Find and replace is
 * Cmd+Option+F (the macOS custom). Full width then moves from Cmd+Option+F to Cmd+Option+W.
 * Cmd+Shift+3, 4, 5, and 6 take screenshots on macOS, so the headings and Normal text use
 * Cmd+Option with the digit there.
 */
const MAC_DEFAULTS: Record<string, string> = {
  'ctrl+h': 'cmd+alt+f',
  'ctrl+alt+f': 'cmd+alt+w',
  ...Object.fromEntries(['1', '2', '3', '4', '5', '6', '0'].map((d) => [`ctrl+shift+${d}`, `cmd+alt+${d}`])),
};

/** The default chord of the platform: on macOS `ctrl+s` gives `cmd+s`. */
export function platformChord(chord: string): string;
export function platformChord(chord: string | null): string | null;
export function platformChord(chord: string | null): string | null {
  if (!mac || !chord || KEEP_CTRL.has(chord) || !chord.startsWith('ctrl+')) return chord;
  if (MAC_DEFAULTS[chord]) return MAC_DEFAULTS[chord];
  return `cmd+${chord.slice(5)}`;
}

/** True for a fixed tab chord of the platform (Ctrl+1 to Ctrl+9, on macOS Cmd+1 to Cmd+9). */
export function isFixedTabChord(chord: string): boolean {
  return new RegExp(`^${mac ? 'cmd' : 'ctrl'}\\+[1-9]$`).test(chord);
}

const MODIFIER_KEYS = new Set(['Control', 'Alt', 'AltGraph', 'Shift', 'Meta', 'OS', 'CapsLock', 'NumLock', 'ScrollLock', 'Fn']);
const NAMED: Record<string, string> = { '+': 'plus', '=': 'plus', '-': 'minus', ',': 'comma', '.': 'period', ' ': 'space' };

/**
 * Give the chord string for a key event (13.2), or null for a key that is
 * not a chord (a modifier alone, a dead key, a key with the Windows key).
 *
 * The key name comes from `KeyboardEvent.key`, so the keyboard layout
 * decides. Shift is part of the chord for letters, digits, Space, and named
 * keys (Tab, F5, ArrowUp). For other characters the character itself
 * already shows Shift: on a US layout, Ctrl+Shift+= gives "+" and thus
 * `ctrl+plus`, the same chord as Ctrl+Plus on a German layout.
 */
export function chordFromEvent(e: KeyLike): string | null {
  // The Windows key and the Super key make no chord. On macOS the Command key is `cmd`.
  if (e.metaKey && !mac) return null;
  const raw = e.key;
  if (!raw || MODIFIER_KEYS.has(raw) || raw === 'Dead' || raw === 'Unidentified' || raw === 'Process') return null;
  let key: string;
  let shiftMatters = true;
  // On macOS, Option with a letter or a digit gives a special character (Option+F gives a hook f):
  // the chord uses the key position instead.
  const atCode = mac && e.altKey ? /^(?:Key([A-Z])|Digit([0-9]))$/.exec(e.code) : null;
  // Ctrl+Shift (Cmd+Shift) with a digit or the period key: Shift changes the character by layout
  // (Shift+8 gives "*" on a US layout and "(" on a German one), so the chord uses the key position
  // too. Thus the list and quote chords (ctrl+shift+8, ctrl+shift+period) work on every layout.
  const modShift = e.shiftKey && !e.altKey && (e.ctrlKey || (mac && e.metaKey));
  const atShiftCode = modShift ? /^(?:Digit([0-9])|(Period))$/.exec(e.code) : null;
  if (atCode) {
    key = (atCode[1] ?? atCode[2]).toLowerCase();
  } else if (atShiftCode) {
    key = atShiftCode[1] ?? 'period';
  } else if (e.code === 'NumpadAdd' || e.code === 'NumpadSubtract') {
    key = e.code === 'NumpadAdd' ? 'plus' : 'minus';
    shiftMatters = false;
  } else if (raw.length === 1 && NAMED[raw]) {
    key = NAMED[raw];
    shiftMatters = raw === ' ';
  } else if ([...raw].length === 1) {
    key = raw.toLowerCase();
    shiftMatters = /^[\p{L}\p{N}]$/u.test(raw);
  } else {
    key = raw.toLowerCase();
  }
  const parts: string[] = [];
  if (e.ctrlKey) parts.push('ctrl');
  if (e.metaKey) parts.push('cmd');
  if (e.altKey) parts.push('alt');
  if (e.shiftKey && shiftMatters) parts.push('shift');
  parts.push(key);
  return parts.join('+');
}

/**
 * Ctrl+1 to Ctrl+9 (go to tab N) stay fixed (13.1). On macOS they are
 * Cmd+1 to Cmd+9. They use the physical digit keys, so they work on every layout.
 */
export function fixedTabChord(e: KeyLike): string | null {
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.altKey || e.shiftKey) return null;
  const m = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
  return m ? `${mac ? 'cmd' : 'ctrl'}+${m[1]}` : null;
}

/** Normalize a chord string from the Shell: lowercase, no spaces, modifiers in order. */
export function normalizeChord(chord: string | null | undefined): string | null {
  if (!chord) return null;
  const parts = chord.toLowerCase().replace(/\s+/g, '').split('+');
  // "ctrl++" splits into two empty last parts: that key is plus.
  if (parts.length > 2 && parts[parts.length - 1] === '' && parts[parts.length - 2] === '') parts.splice(-2, 2, 'plus');
  const key = parts.pop();
  if (!key) return null;
  const alias: Record<string, string> = { control: 'ctrl', meta: 'cmd', command: 'cmd', option: 'alt' };
  const mods = new Set(parts.map((p) => alias[p] ?? p));
  const out = ['ctrl', 'cmd', 'alt', 'shift'].filter((m) => mods.has(m));
  out.push(NAMED[key] ?? key);
  return out.join('+');
}

export interface CompiledKeymap {
  forward: Set<string>;
  editor: Map<string, EditorAction>;
}

/** Make a lookup table from a keymap message. Missing fields keep the defaults. */
export function compileKeymap(msg: { forward?: string[]; editor?: Partial<EditorChords> } | null | undefined): CompiledKeymap {
  const forwardList = Array.isArray(msg?.forward) ? msg.forward : DEFAULT_KEYMAP.forward.map((c) => platformChord(c));
  const defaults = Object.fromEntries(Object.entries(DEFAULT_KEYMAP.editor).map(([k, c]) => [k, platformChord(c)])) as unknown as EditorChords;
  const editorChords: EditorChords = { ...defaults, ...(msg?.editor ?? {}) };
  const forward = new Set<string>();
  for (const c of forwardList) {
    const n = normalizeChord(c);
    if (n) forward.add(n);
  }
  const editor = new Map<string, EditorAction>();
  for (const action of Object.keys(DEFAULT_KEYMAP.editor) as EditorAction[]) {
    const n = normalizeChord(editorChords[action]);
    if (n) editor.set(n, action);
  }
  return { forward, editor };
}

/** What the Editor does with a key event: forward it, run an Editor action, or nothing. */
export function resolveKey(
  e: KeyLike,
  map: CompiledKeymap,
): { kind: 'forward'; chord: string } | { kind: 'editor'; action: EditorAction } | null {
  const fixed = fixedTabChord(e);
  if (fixed) return { kind: 'forward', chord: fixed };
  const chord = chordFromEvent(e);
  if (!chord) return null;
  const action = map.editor.get(chord);
  if (action) return { kind: 'editor', action };
  if (map.forward.has(chord)) return { kind: 'forward', chord };
  return null;
}
