import { describe, expect, it } from 'vitest';
import { chordFromEvent, compileKeymap, DEFAULT_KEYMAP, normalizeChord, resolveKey, type KeyLike } from '../src/keys';

function ev(key: string, code: string, mods: Partial<Pick<KeyLike, 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>> = {}): KeyLike {
  return { key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods };
}

describe('chordFromEvent', () => {
  it('names letters in lowercase with the modifiers in order', () => {
    expect(chordFromEvent(ev('w', 'KeyW', { ctrlKey: true }))).toBe('ctrl+w');
    expect(chordFromEvent(ev('S', 'KeyS', { ctrlKey: true, shiftKey: true }))).toBe('ctrl+shift+s');
    expect(chordFromEvent(ev('g', 'KeyG', { ctrlKey: true, altKey: true, shiftKey: true }))).toBe('ctrl+alt+shift+g');
  });

  it('names Tab and function keys', () => {
    expect(chordFromEvent(ev('Tab', 'Tab', { ctrlKey: true, shiftKey: true }))).toBe('ctrl+shift+tab');
    expect(chordFromEvent(ev('F5', 'F5'))).toBe('f5');
  });

  it('maps plus, equals, and numpad add to plus', () => {
    expect(chordFromEvent(ev('=', 'Equal', { ctrlKey: true }))).toBe('ctrl+plus');
    // US layout: Ctrl+Shift+= gives "+". The character already shows Shift.
    expect(chordFromEvent(ev('+', 'Equal', { ctrlKey: true, shiftKey: true }))).toBe('ctrl+plus');
    expect(chordFromEvent(ev('+', 'NumpadAdd', { ctrlKey: true }))).toBe('ctrl+plus');
  });

  it('uses the layout: German Ctrl+Plus arrives as key "+" on the BracketRight key', () => {
    expect(chordFromEvent(ev('+', 'BracketRight', { ctrlKey: true }))).toBe('ctrl+plus');
    // German Ctrl+Minus is the Slash key, and the Minus key gives "ß".
    expect(chordFromEvent(ev('-', 'Slash', { ctrlKey: true }))).toBe('ctrl+minus');
    expect(chordFromEvent(ev('ß', 'Minus', { ctrlKey: true }))).toBe('ctrl+ß');
    // German AltGr+0 types "}". It is not the width chord ctrl+alt+0.
    expect(chordFromEvent(ev('}', 'Digit0', { ctrlKey: true, altKey: true }))).toBe('ctrl+alt+}');
  });

  it('maps minus, numpad subtract, comma, and zero', () => {
    expect(chordFromEvent(ev('-', 'Minus', { ctrlKey: true, altKey: true }))).toBe('ctrl+alt+minus');
    expect(chordFromEvent(ev('-', 'NumpadSubtract', { ctrlKey: true }))).toBe('ctrl+minus');
    expect(chordFromEvent(ev(',', 'Comma', { ctrlKey: true }))).toBe('ctrl+comma');
    expect(chordFromEvent(ev('0', 'Digit0', { ctrlKey: true }))).toBe('ctrl+0');
  });

  it('gives null for modifiers alone, dead keys, and the Windows key', () => {
    expect(chordFromEvent(ev('Control', 'ControlLeft', { ctrlKey: true }))).toBeNull();
    expect(chordFromEvent(ev('Dead', 'Equal'))).toBeNull();
    expect(chordFromEvent(ev('w', 'KeyW', { metaKey: true }))).toBeNull();
  });
});

describe('normalizeChord', () => {
  it('orders modifiers and maps key names', () => {
    expect(normalizeChord('Shift+Ctrl+Tab')).toBe('ctrl+shift+tab');
    expect(normalizeChord('ctrl++')).toBe('ctrl+plus');
    expect(normalizeChord('Ctrl+-')).toBe('ctrl+minus');
    expect(normalizeChord('alt+ctrl+0')).toBe('ctrl+alt+0');
    expect(normalizeChord(null)).toBeNull();
    expect(normalizeChord('')).toBeNull();
  });
});

describe('resolveKey', () => {
  const defaults = compileKeymap(null);

  it('uses the defaults before the first keymap', () => {
    expect(resolveKey(ev('s', 'KeyS', { ctrlKey: true }), defaults)).toEqual({ kind: 'forward', chord: 'ctrl+s' });
    expect(resolveKey(ev('f', 'KeyF', { ctrlKey: true }), defaults)).toEqual({ kind: 'editor', action: 'find' });
    expect(resolveKey(ev('ArrowRight', 'ArrowRight', { ctrlKey: true, altKey: true }), defaults)).toEqual({ kind: 'editor', action: 'widthWider' });
    expect(resolveKey(ev('f', 'KeyF', { ctrlKey: true, altKey: true }), defaults)).toEqual({ kind: 'editor', action: 'widthFull' });
    expect(resolveKey(ev('a', 'KeyA', { ctrlKey: true }), defaults)).toBeNull();
  });

  it('keeps Ctrl+1 to Ctrl+9 fixed on the physical digit keys', () => {
    // French AZERTY: the Digit1 key gives "&" without Shift.
    expect(resolveKey(ev('&', 'Digit1', { ctrlKey: true }), compileKeymap({ forward: [] }))).toEqual({ kind: 'forward', chord: 'ctrl+1' });
    expect(resolveKey(ev('9', 'Numpad9', { ctrlKey: true }), defaults)).toEqual({ kind: 'forward', chord: 'ctrl+9' });
  });

  it('follows a remapped keymap', () => {
    const map = compileKeymap({
      forward: ['ctrl+shift+w', 'f5'],
      editor: { find: 'ctrl+shift+f', widthNarrower: null, widthWider: 'ctrl+alt+plus', widthFull: 'ctrl+alt+0' },
    });
    expect(resolveKey(ev('w', 'KeyW', { ctrlKey: true }), map)).toBeNull();
    expect(resolveKey(ev('W', 'KeyW', { ctrlKey: true, shiftKey: true }), map)).toEqual({ kind: 'forward', chord: 'ctrl+shift+w' });
    expect(resolveKey(ev('F5', 'F5'), map)).toEqual({ kind: 'forward', chord: 'f5' });
    expect(resolveKey(ev('f', 'KeyF', { ctrlKey: true }), map)).toBeNull();
    expect(resolveKey(ev('F', 'KeyF', { ctrlKey: true, shiftKey: true }), map)).toEqual({ kind: 'editor', action: 'find' });
    expect(resolveKey(ev('-', 'Minus', { ctrlKey: true, altKey: true }), map)).toBeNull();
  });

  it('has every default chord in normalized form', () => {
    for (const c of DEFAULT_KEYMAP.forward) expect(normalizeChord(c)).toBe(c);
  });
});
