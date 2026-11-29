// Writes src/theme-backgrounds.json: the page background (--bg in src/themes.css) for each mode and theme, keyed as
// the page's attributes are ("light/blatt"), so a program can know the theme's colour before the page draws. A
// browser engine (happy-dom) computes the cascade, so the values are the ones the page gets. The theme names come
// from THEMES in src/palette.ts.
//
//   node scripts/theme-backgrounds.mjs           writes the file (npm run themes)
//   node scripts/theme-backgrounds.mjs --check   fails when the file differs from what it would write (npm run build)
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';

const MODES = ['light', 'dark'];

/** The theme names of the THEMES list in the source of palette.ts. */
export function themeNames(paletteSource) {
  const list = /export const THEMES = \[([\s\S]*?)\] as const;/.exec(paletteSource);
  if (!list) throw new Error('palette.ts has no THEMES list');
  const names = [...list[1].matchAll(/\bname: '([a-z]+)'/g)].map((m) => m[1]);
  if (!names.length) throw new Error('THEMES in palette.ts names no theme');
  return names;
}

/** The --bg of each mode and theme in `css`, as "#rrggbb" in lower case. */
export async function themeBackgrounds(css, names) {
  const window = new Window();
  try {
    const document = window.document;
    const style = document.createElement('style');
    style.textContent = css;
    document.head.append(style);
    const root = document.documentElement;
    const out = {};
    for (const mode of MODES)
      for (const name of names) {
        root.dataset.theme = mode;
        root.dataset.themeName = name;
        const bg = window.getComputedStyle(root).getPropertyValue('--bg').trim().toLowerCase();
        if (!/^#[0-9a-f]{6}$/.test(bg)) throw new Error(`--bg of ${mode}/${name} is "${bg}", not a #rrggbb colour`);
        out[`${mode}/${name}`] = bg;
      }
    return out;
  } finally {
    await window.happyDOM.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const src = (file) => fileURLToPath(new URL(`../src/${file}`, import.meta.url));
  const backgrounds = await themeBackgrounds(readFileSync(src('themes.css'), 'utf8'), themeNames(readFileSync(src('palette.ts'), 'utf8')));
  const text = `${JSON.stringify(backgrounds, null, 2)}\n`;
  const file = src('theme-backgrounds.json');
  if (process.argv.includes('--check')) {
    let old = '';
    try {
      old = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    } catch {
      // A missing file differs too.
    }
    if (old !== text) {
      console.error('src/theme-backgrounds.json does not match src/themes.css and the themes of src/palette.ts. Run npm run themes and commit the file.');
      process.exit(1);
    }
  } else writeFileSync(file, text);
}
