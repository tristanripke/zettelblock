// @vitest-environment happy-dom
// src/theme-backgrounds.json holds the page background of each mode and theme, so a program can know it before the
// page draws. It must match themes.css and name exactly the page's themes. scripts/theme-backgrounds.mjs writes it.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { THEMES } from '../src/palette';
// @ts-expect-error: a plain script of the build, with no types.
import { themeNames } from '../scripts/theme-backgrounds.mjs';

const read = (file: string) => readFileSync(resolve(file), 'utf8');
const json: Record<string, string> = JSON.parse(read('src/theme-backgrounds.json'));
const names = THEMES.map((theme) => theme.name);

describe('the theme backgrounds for the window', () => {
  beforeAll(() => {
    const style = document.createElement('style');
    style.textContent = read('src/themes.css');
    document.head.append(style);
  });

  it('are read from the same theme names as the page has', () => {
    expect(themeNames(read('src/palette.ts'))).toEqual(names);
  });

  it('name each mode and theme once, as the page sets its attributes', () => {
    expect(Object.keys(json).sort()).toEqual(['light', 'dark'].flatMap((mode) => names.map((name) => `${mode}/${name}`)).sort());
  });

  it('are the --bg that themes.css gives each pair (run npm run build after a change of themes.css)', () => {
    const root = document.documentElement;
    for (const [key, colour] of Object.entries(json)) {
      const [mode, name] = key.split('/');
      root.dataset.theme = mode;
      root.dataset.themeName = name;
      expect([key, getComputedStyle(root).getPropertyValue('--bg').trim().toLowerCase()]).toEqual([key, colour]);
    }
  });
});
