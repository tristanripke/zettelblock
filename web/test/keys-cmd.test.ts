import { afterEach, describe, expect, it } from 'vitest';
import { chordFromEvent, compileKeymap, fixedTabChord, isFixedTabChord, normalizeChord, platformChord, resolveKey, setMacKeys, type KeyLike } from '../src/keys';
import { changedActions, checkChord, chordCaps, KEY_ACTIONS } from '../src/ui/settings/model';

const key = (k: string, code: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key: k,
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

afterEach(() => setMacKeys(false));

describe('the cmd modifier (18.3.8)', () => {
  it('makes no chord from the Windows or Super key', () => {
    expect(chordFromEvent(key('s', 'KeyS', { metaKey: true }))).toBeNull();
    expect(fixedTabChord(key('1', 'Digit1', { metaKey: true }))).toBeNull();
  });

  it('gives cmd on macOS, in the order ctrl, cmd, alt, shift', () => {
    setMacKeys(true);
    expect(chordFromEvent(key('s', 'KeyS', { metaKey: true }))).toBe('cmd+s');
    expect(chordFromEvent(key('S', 'KeyS', { metaKey: true, shiftKey: true }))).toBe('cmd+shift+s');
    expect(chordFromEvent(key('ArrowLeft', 'ArrowLeft', { metaKey: true, altKey: true, ctrlKey: true }))).toBe('ctrl+cmd+alt+arrowleft');
    expect(normalizeChord('Shift+Command+Option+X')).toBe('cmd+alt+shift+x');
    expect(normalizeChord('meta+s')).toBe('cmd+s');
  });

  it('reads the key position when Option gives a special character', () => {
    setMacKeys(true);
    // Option+F gives a hook f in KeyboardEvent.key.
    expect(chordFromEvent(key(String.fromCodePoint(0x192), 'KeyF', { metaKey: true, altKey: true }))).toBe('cmd+alt+f');
    expect(chordFromEvent(key(String.fromCodePoint(0xa1), 'Digit1', { altKey: true }))).toBe('alt+1');
  });

  it('uses Cmd+1 to Cmd+9 for the tabs on macOS', () => {
    setMacKeys(true);
    expect(fixedTabChord(key('3', 'Digit3', { metaKey: true }))).toBe('cmd+3');
    expect(fixedTabChord(key('3', 'Digit3', { ctrlKey: true }))).toBeNull();
    expect(isFixedTabChord('cmd+9') && !isFixedTabChord('ctrl+9')).toBe(true);
    expect(checkChord({}, 'save', 'cmd+4')).toEqual({ kind: 'fixed' });
  });

  it('turns the defaults into cmd on macOS, except Ctrl+Tab', () => {
    expect(platformChord('ctrl+s')).toBe('ctrl+s');
    setMacKeys(true);
    expect(platformChord('ctrl+s')).toBe('cmd+s');
    expect(platformChord('ctrl+alt+arrowleft')).toBe('cmd+alt+arrowleft');
    expect(platformChord('ctrl+tab')).toBe('ctrl+tab');
    expect(platformChord('ctrl+shift+tab')).toBe('ctrl+shift+tab');
    const map = compileKeymap(null);
    expect(resolveKey(key('s', 'KeyS', { metaKey: true }), map)).toEqual({ kind: 'forward', chord: 'cmd+s' });
    expect(resolveKey(key('f', 'KeyF', { metaKey: true }), map)).toEqual({ kind: 'editor', action: 'find' });
    expect(resolveKey(key('s', 'KeyS', { ctrlKey: true }), map)).toBeNull();
    const macDefaults = Object.fromEntries(KEY_ACTIONS.map((a) => [a.name, platformChord(a.defaultChord)]));
    expect(changedActions(macDefaults)).toEqual([]);
  });

  it('gives Find and replace Cmd+Option+F on macOS and keeps the defaults apart', () => {
    expect(platformChord('ctrl+h')).toBe('ctrl+h');
    setMacKeys(true);
    expect(platformChord('ctrl+h')).toBe('cmd+alt+f');
    expect(platformChord('ctrl+alt+f')).toBe('cmd+alt+w');
    const map = compileKeymap(null);
    expect(resolveKey(key(String.fromCodePoint(0x192), 'KeyF', { metaKey: true, altKey: true }), map)).toEqual({ kind: 'editor', action: 'findReplace' });
    expect(resolveKey(key('f', 'KeyF', { metaKey: true }), map)).toEqual({ kind: 'editor', action: 'find' });
    // Actions with no default chord (null) do not count.
    const chords = KEY_ACTIONS.map((a) => platformChord(a.defaultChord)).filter((c) => c !== null);
    expect(new Set(chords).size).toBe(chords.length);
  });

  it('keeps the Windows and Linux defaults apart, with Ctrl+H for Find and replace', () => {
    const map = compileKeymap(null);
    expect(resolveKey(key('h', 'KeyH', { ctrlKey: true }), map)).toEqual({ kind: 'editor', action: 'findReplace' });
    const chords = KEY_ACTIONS.map((a) => a.defaultChord).filter((c) => c !== null);
    expect(new Set(chords).size).toBe(chords.length);
  });

  it('shows Cmd and Option on macOS', () => {
    expect(chordCaps('ctrl+alt+f')).toEqual(['Ctrl', 'Alt', 'F']);
    setMacKeys(true);
    expect(chordCaps('cmd+alt+f')).toEqual(['Cmd', 'Option', 'F']);
  });
});
