import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ChangeSet, Text } from '@codemirror/state';
import { afterEach, describe, expect, it } from 'vitest';
import { flashClearMs, flashEffect, FLASH_CHOICES, FLASH_DEFAULT, getFlashSeconds, readFlashSeconds, setFlashSeconds } from '../src/flash';
import { applyColors } from '../src/settings';
import { readSettings, SECTIONS } from '../src/ui/settings/model';

/** The number of decorations that one flash effect adds. */
function flashCount(): number {
  const doc = Text.of(['one', 'two']);
  const changes = ChangeSet.of({ from: 3, insert: ' more' }, doc.length);
  return (flashEffect(changes, changes.apply(doc)).effect.value as { decorations: unknown[] }).decorations.length;
}

describe('flash duration (3.5, Settings key flashSeconds)', () => {
  afterEach(() => setFlashSeconds(FLASH_DEFAULT));

  it('has the choices of the Rust list and the default of 5 s', () => {
    const rs = readFileSync(fileURLToPath(new URL('../../shell-tauri/crates/zettelblock-core/src/settings.rs', import.meta.url)), 'utf8');
    expect(rs).toMatch(/FLASH_SECONDS: \[i64; 5\] = \[0, 1, 2, 3, 5\];/);
    expect(rs).toMatch(/DEFAULT_FLASH_SECONDS: i64 = 5;/);
    expect([...FLASH_CHOICES]).toEqual([0, 1, 2, 3, 5]);
    expect(FLASH_DEFAULT).toBe(5);
  });

  it('clears 100 ms after the fade ends', () => {
    expect(getFlashSeconds()).toBe(5);
    expect(flashClearMs()).toBe(5100);
    setFlashSeconds(2);
    expect(flashClearMs()).toBe(2100);
  });

  it('ignores a value that is not a choice', () => {
    setFlashSeconds(3);
    for (const bad of [4, -1, 2.5, '2', null, undefined]) setFlashSeconds(bad);
    expect(getFlashSeconds()).toBe(3);
    expect(readFlashSeconds(4)).toBeNull();
    expect(readFlashSeconds(0)).toBe(0);
  });

  it('adds no decorations when the highlight is off', () => {
    expect(flashCount()).toBe(1);
    setFlashSeconds(0);
    expect(flashCount()).toBe(0);
  });

  it('reads flashSeconds from the settings, with the default for a bad value', () => {
    expect(readSettings({}).flashSeconds).toBeUndefined();
    expect(readSettings({ flashSeconds: 5 }).flashSeconds).toBe(5);
    expect(readSettings({ flashSeconds: 0 }).flashSeconds).toBe(0);
    // A stored choice stays, also 2, the default of an older version.
    expect(readSettings({ flashSeconds: 2 }).flashSeconds).toBe(2);
    expect(readSettings({ flashSeconds: 7 }).flashSeconds).toBe(5);
  });

  it('colors the highlight with the see-through variant of a named color', () => {
    const props = new Map<string, string>();
    const root = { style: { setProperty: (k: string, v: string) => props.set(k, v), removeProperty: (k: string) => props.delete(k) } } as unknown as HTMLElement;
    applyColors({ flash: 'blue' }, root);
    expect(props.get('--flash')).toBe('var(--c-blue-hl)');
    applyColors({ flash: null }, root);
    expect(props.has('--flash')).toBe(false);
    expect(readSettings({ colors: { flash: 'teal' } }).colors.flash).toBe('teal');
  });

  it('has no Advanced section: Advanced is a closed area of Appearance', () => {
    expect(SECTIONS.map((s) => s.id as string)).not.toContain('advanced');
  });
});
