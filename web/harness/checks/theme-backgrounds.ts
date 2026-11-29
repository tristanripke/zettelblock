// The themeBackgroundsCheck group of the test page: npm run harness -- --only themeBackgroundsCheck.
import backgroundsText from '../../src/theme-backgrounds.json?raw';
import { THEMES } from '../../src/palette';

/**
 * src/theme-backgrounds.json gives the page background of each mode and theme, so that a program can know it before the
 * page draws. In the real browser engine, each pair of the file sets data-theme and data-theme-name on the root, and
 * the root's --bg must be the colour of the file. The file names each mode and theme of the page exactly once. The
 * root's own attributes come back afterwards.
 */
export async function themeBackgroundsCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const backgrounds = JSON.parse(backgroundsText) as Record<string, string>;
  const want = ['light', 'dark'].flatMap((mode) => THEMES.map((theme) => `${mode}/${theme.name}`)).sort();
  const keys = Object.keys(backgrounds).sort();
  check(keys.join() === want.join(), `the file names each mode and theme once (${keys.length} pairs, ${want.length} in the page)`);

  const root = document.documentElement;
  const before = { theme: root.getAttribute('data-theme'), name: root.getAttribute('data-theme-name') };
  const wrong: string[] = [];
  try {
    for (const [key, colour] of Object.entries(backgrounds)) {
      const [mode, name] = key.split('/');
      root.setAttribute('data-theme', mode);
      root.setAttribute('data-theme-name', name);
      const bg = getComputedStyle(root).getPropertyValue('--bg').trim().toLowerCase();
      if (bg !== colour.toLowerCase()) wrong.push(`${key}: the page gives ${bg}, the file ${colour}`);
    }
  } finally {
    for (const [attr, value] of [['data-theme', before.theme], ['data-theme-name', before.name]] as const) {
      if (value === null) root.removeAttribute(attr);
      else root.setAttribute(attr, value);
    }
  }
  check(wrong.length === 0, `each pair of the file is the --bg that the page gives it${wrong.length ? ` (${wrong.join(', ')})` : ''}`);
  check(root.getAttribute('data-theme') === before.theme && root.getAttribute('data-theme-name') === before.name, 'the root has its own theme attributes again');
  return out;
}
