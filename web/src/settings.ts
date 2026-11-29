// Editor settings from the Shell (ARCHITECTURE.md 11.3): theme and color
// overrides. Spell check is in spell/spell.ts.
import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { isColorName, isThemeName, type ThemeName } from './palette';

export type Mode = 'light' | 'dark';

/** The elements that take a color override, and the CSS variables that they set. */
const OVERRIDES: Record<string, { vars: string[]; suffix: string }> = {
  links: { vars: ['--link'], suffix: '' },
  headings: { vars: ['--heading', '--heading-minor'], suffix: '' },
  bold: { vars: ['--bold'], suffix: '' },
  italic: { vars: ['--italic'], suffix: '' },
  highlight: { vars: ['--highlight-bg'], suffix: '-hl' },
  code: { vars: ['--inline-code'], suffix: '' },
  // The highlight on outside and agent changes (3.5). The see-through -hl variant keeps the text
  // readable, as the theme's own --flash does.
  flash: { vars: ['--flash'], suffix: '-hl' },
};

export type ColorOverrides = Partial<Record<keyof typeof OVERRIDES, string | null>>;

/**
 * Set the color overrides on the root element. A named color refers to a
 * CSS variable (--c-blue), so it follows the mode. null lets the theme decide.
 */
export function applyColors(colors: ColorOverrides | null | undefined, root: HTMLElement = document.documentElement) {
  for (const [element, spec] of Object.entries(OVERRIDES)) {
    const name = colors?.[element];
    for (const cssVar of spec.vars) {
      if (isColorName(name)) root.style.setProperty(cssVar, `var(--c-${name}${spec.suffix})`);
      else root.style.removeProperty(cssVar);
    }
  }
}

/** Set the mode and the theme on the root element. Unknown theme names fall back to blatt. */
export function applyTheme(mode: Mode, name: string | undefined, root: HTMLElement = document.documentElement): ThemeName {
  const theme: ThemeName = isThemeName(name) ? name : 'blatt';
  root.dataset.theme = mode === 'dark' ? 'dark' : 'light';
  root.dataset.themeName = theme;
  return theme;
}

/**
 * The theme before the Shell sends `theme` (ARCHITECTURE.md 11.2). A mode and theme that `root` already carries at load
 * stay, so the first paint is in that theme. Else the page follows the system mode.
 */
export function startTheme(systemDark: boolean, root: HTMLElement = document.documentElement): ThemeName {
  const set = root.dataset.theme;
  const mode: Mode = set === 'light' || set === 'dark' ? set : systemDark ? 'dark' : 'light';
  return applyTheme(mode, root.dataset.themeName, root);
}

/**
 * The content attributes of each view. The spell check of the web view is
 * always off: the spell checker of the system does the work (ARCHITECTURE.md 16).
 */
export function spellcheckExtension(): Extension {
  return EditorView.contentAttributes.of({ spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' });
}
