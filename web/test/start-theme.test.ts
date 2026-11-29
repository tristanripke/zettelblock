// @vitest-environment happy-dom
// The theme of the page before the Shell sends `theme` (ARCHITECTURE.md 11.2): a mode and theme that <html> already
// has at load stay, so the first paint is in that theme, and else the system mode applies.
import { describe, expect, it } from 'vitest';
import { startTheme } from '../src/settings';

const root = (attrs: Record<string, string> = {}) => {
  const el = document.createElement('html');
  Object.assign(el.dataset, attrs);
  return el;
};
const attrs = (el: HTMLElement) => [el.dataset.theme, el.dataset.themeName];

describe('the theme at load', () => {
  it('follows the system mode with blatt when nothing is set', () => {
    const light = root();
    expect(startTheme(false, light)).toBe('blatt');
    expect(attrs(light)).toEqual(['light', 'blatt']);
    const dark = root();
    startTheme(true, dark);
    expect(attrs(dark)).toEqual(['dark', 'blatt']);
  });

  it('keeps a theme and mode that are already set, whatever the system mode', () => {
    const el = root({ theme: 'dark', themeName: 'papier' });
    expect(startTheme(false, el)).toBe('papier');
    expect(attrs(el)).toEqual(['dark', 'papier']);
  });

  it('keeps a theme name set without a mode, and takes the mode from the system', () => {
    const light = root({ themeName: 'moos' });
    expect(startTheme(false, light)).toBe('moos');
    expect(attrs(light)).toEqual(['light', 'moos']);
    const dark = root({ themeName: 'tinte' });
    startTheme(true, dark);
    expect(attrs(dark)).toEqual(['dark', 'tinte']);
  });

  it('takes an unknown name as blatt, and a mode that is not light or dark as not set', () => {
    const el = root({ theme: 'dim', themeName: 'neon' });
    expect(startTheme(true, el)).toBe('blatt');
    expect(attrs(el)).toEqual(['dark', 'blatt']);
  });
});
