import { describe, expect, it } from 'vitest';
import { isRegionKey, nextRegion, type Region } from '../src/ui/regions';

const set = (...r: Region[]) => new Set<Region>(r);

describe('F6 regions (19.2 Keyboard)', () => {
  it('goes from the editor to the first-start card and on to the tabs', () => {
    const all = set('tabs', 'editor', 'firststart');
    expect(nextRegion(all, 'editor', false)).toBe('firststart');
    expect(nextRegion(all, 'firststart', false)).toBe('tabs');
    expect(nextRegion(all, 'tabs', false)).toBe('editor');
  });

  it('goes back with Shift+F6', () => {
    const all = set('tabs', 'editor', 'firststart');
    expect(nextRegion(all, 'editor', true)).toBe('tabs');
    expect(nextRegion(all, 'tabs', true)).toBe('firststart');
  });

  it('toggles between the tabs and the editor without the card', () => {
    const two = set('tabs', 'editor');
    expect(nextRegion(two, 'editor', false)).toBe('tabs');
    expect(nextRegion(two, 'tabs', false)).toBe('editor');
    expect(nextRegion(two, 'tabs', true)).toBe('editor');
  });

  it('goes to the editor from outside any region', () => {
    expect(nextRegion(set('tabs', 'editor'), null, false)).toBe('editor');
    expect(nextRegion(set('tabs', 'editor'), 'firststart', true)).toBe('editor');
  });

  it('does nothing with one region (no chrome row)', () => {
    expect(nextRegion(set('editor'), 'editor', false)).toBeNull();
    expect(nextRegion(set(), null, false)).toBeNull();
  });

  it('takes F6 and Shift+F6 only, no other modifier', () => {
    const k = (key: string, mods: Partial<Record<'ctrlKey' | 'altKey' | 'metaKey', boolean>> = {}) => ({ key, ctrlKey: false, altKey: false, metaKey: false, ...mods });
    expect(isRegionKey(k('F6'))).toBe(true);
    expect(isRegionKey(k('F6', { ctrlKey: true }))).toBe(false);
    expect(isRegionKey(k('F7'))).toBe(false);
  });
});
