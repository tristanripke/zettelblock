// The firstThemeCheck group of the test page: npm run harness -- --only firstThemeCheck.
import backgroundsText from '../../src/theme-backgrounds.json?raw';
import { settle } from '../shell/tabs';

/**
 * The first paint of the editor page, before a Shell sends its theme (ARCHITECTURE.md 11.2). The bare editor page
 * (index.html, with no Shell around it) loads in a hidden frame. When its root already carries a mode and a theme at
 * load, they stay, and the page has that theme's background. When it carries none, the page follows the browser's
 * colour scheme with the default theme.
 */
export async function firstThemeCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const backgrounds = JSON.parse(backgroundsText) as Record<string, string>;
  const page = await (await fetch('./index.html')).text();
  /** Load the editor page in a hidden frame, with `attrs` on its root, and read its root once the editor has started. */
  const load = async (attrs: string) => {
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position: fixed; left: -2000px; top: 0; width: 800px; height: 600px; border: 0;';
    frame.srcdoc = page.replace('<html lang="en">', `<html lang="en"${attrs}>`);
    document.body.append(frame);
    const win = () => frame.contentWindow as (Window & { zettelblock?: unknown }) | null;
    const started = await settle(() => !!win()?.zettelblock, 15000);
    const root = frame.contentDocument?.documentElement;
    const seen = {
      started,
      theme: root?.getAttribute('data-theme') ?? null,
      name: root?.getAttribute('data-theme-name') ?? null,
      bg: root && win() ? win()!.getComputedStyle(root).getPropertyValue('--bg').trim().toLowerCase() : '',
      dark: !!win()?.matchMedia('(prefers-color-scheme: dark)').matches,
    };
    frame.remove();
    return seen;
  };

  const set = await load(' data-theme="dark" data-theme-name="papier"');
  check(
    set.started && set.theme === 'dark' && set.name === 'papier' && set.bg === backgrounds['dark/papier'],
    `a root that carries dark and papier at load keeps them, with their background (${set.theme}/${set.name}, ${set.bg})`,
  );
  const plain = await load('');
  const mode = plain.dark ? 'dark' : 'light';
  check(
    plain.started && plain.theme === mode && plain.name === 'blatt' && plain.bg === backgrounds[`${mode}/blatt`],
    `a root with no theme at load follows the browser's colour scheme (${mode}) with blatt (${plain.theme}/${plain.name}, ${plain.bg})`,
  );
  return out;
}
