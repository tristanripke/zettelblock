import { t } from './i18n';
// The `palette` message (ARCHITECTURE.md 11.3). The Editor reads the theme
// colors from the real CSS (themes.css) with hidden probe elements, so CSS
// stays the only source of color values.

export const THEMES = [
  { name: 'blatt', get label() {
    return t('editor.palette.blatt');
  } },
  { name: 'papier', get label() {
    return t('editor.palette.papier');
  } },
  { name: 'moos', get label() {
    return t('editor.palette.moos');
  } },
  { name: 'tinte', get label() {
    return t('editor.palette.tinte');
  } },
] as const;

export type ThemeName = (typeof THEMES)[number]['name'];

export const COLOR_NAMES = [
  { name: 'violet', get label() {
    return t('editor.palette.violet');
  } },
  { name: 'blue', get label() {
    return t('editor.palette.blue');
  } },
  { name: 'teal', get label() {
    return t('editor.palette.teal');
  } },
  { name: 'green', get label() {
    return t('editor.palette.green');
  } },
  { name: 'amber', get label() {
    return t('editor.palette.amber');
  } },
  { name: 'orange', get label() {
    return t('editor.palette.orange');
  } },
  { name: 'red', get label() {
    return t('editor.palette.red');
  } },
  { name: 'pink', get label() {
    return t('editor.palette.pink');
  } },
  { name: 'gray', get label() {
    return t('editor.palette.gray');
  } },
] as const;

export type ColorName = (typeof COLOR_NAMES)[number]['name'];

export function isThemeName(name: unknown): name is ThemeName {
  return THEMES.some((t) => t.name === name);
}

export function isColorName(name: unknown): name is ColorName {
  return COLOR_NAMES.some((c) => c.name === name);
}

export interface Chrome {
  surface: string;
  strip: string;
  stripHover: string;
  text: string;
  textMuted: string;
  border: string;
  accent: string;
}

/** The CSS variable for each Chrome color. */
const CHROME_VARS: Record<keyof Chrome, string> = {
  surface: '--bg',
  strip: '--strip',
  stripHover: '--strip-hover',
  text: '--text',
  textMuted: '--text-muted',
  border: '--border',
  accent: '--accent',
};

export interface PaletteMessage {
  type: 'palette';
  themes: { name: string; label: string; light: Chrome; dark: Chrome }[];
  colors: { name: string; label: string; light: string; dark: string }[];
}

/** An sRGB color with channels 0 to 255 and alpha 0 to 1. */
export type Rgba = [number, number, number, number];

/**
 * Parse a computed CSS color. Chromium gives `rgb(r, g, b)`, `rgba(r, g, b, a)`,
 * or for color-mix() `color(srgb r g b / a)` with channels 0 to 1.
 * Give null for other formats.
 */
export function parseCssColor(value: string): Rgba | null {
  const s = value.trim().toLowerCase();
  let m = /^#([0-9a-f]{3,8})$/.exec(s);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
  }
  m = /^rgba?\(([^)]*)\)$/.exec(s);
  if (m) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const ch = parts.slice(0, 3).map((p) => (p.endsWith('%') ? (parseFloat(p) * 255) / 100 : parseFloat(p)));
    const a = parts[3] === undefined ? 1 : parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
    if ([...ch, a].some((x) => Number.isNaN(x))) return null;
    return [ch[0], ch[1], ch[2], a];
  }
  m = /^color\(srgb\s+([^)]*)\)$/.exec(s);
  if (m) {
    const parts = m[1].split(/[\s/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const ch = parts.slice(0, 3).map((p) => (p.endsWith('%') ? parseFloat(p) / 100 : parseFloat(p)) * 255);
    const a = parts[3] === undefined ? 1 : parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]);
    if ([...ch, a].some((x) => Number.isNaN(x))) return null;
    return [ch[0], ch[1], ch[2], a];
  }
  return null;
}

/** Put a color with alpha over an opaque backdrop. */
export function composite(color: Rgba, backdrop: Rgba): Rgba {
  const a = Math.min(1, Math.max(0, color[3]));
  return [0, 1, 2].map((i) => color[i] * a + backdrop[i] * (1 - a)).concat(1) as Rgba;
}

/** Format a color as `#rrggbb`. Alpha must already be 1 (see composite). */
export function toHex(color: Rgba): string {
  return (
    '#' +
    color
      .slice(0, 3)
      .map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0'))
      .join('')
  );
}

/** Convert a computed CSS color to `#rrggbb`. A transparent color goes over the backdrop. */
export function cssColorToHex(value: string, backdrop: Rgba = [255, 255, 255, 1]): string | null {
  const c = parseCssColor(value);
  if (!c) return null;
  return toHex(c[3] < 1 ? composite(c, backdrop) : c);
}

/** Read the color of a CSS variable in one theme and mode with a probe element. */
function makeProbe(theme: string, mode: 'light' | 'dark') {
  const probe = document.createElement('div');
  probe.className = 'zb-probe';
  probe.dataset.theme = mode;
  probe.dataset.themeName = theme;
  const swatch = document.createElement('span');
  probe.appendChild(swatch);
  document.body.appendChild(probe);
  const read = (cssVar: string, backdrop?: Rgba): string => {
    swatch.style.color = `var(${cssVar})`;
    return cssColorToHex(getComputedStyle(swatch).color, backdrop) ?? '#000000';
  };
  return { read, remove: () => probe.remove() };
}

function readChrome(theme: string, mode: 'light' | 'dark'): Chrome {
  const probe = makeProbe(theme, mode);
  try {
    const surface = probe.read(CHROME_VARS.surface);
    const backdrop = parseCssColor(surface) ?? undefined;
    const out = { surface } as Chrome;
    for (const key of Object.keys(CHROME_VARS) as (keyof Chrome)[]) {
      if (key !== 'surface') out[key] = probe.read(CHROME_VARS[key], backdrop);
    }
    return out;
  } finally {
    probe.remove();
  }
}

/** Build the `palette` message from the CSS. */
export function readPalette(): PaletteMessage {
  const themes = THEMES.map((t) => ({ name: t.name, label: t.label, light: readChrome(t.name, 'light'), dark: readChrome(t.name, 'dark') }));
  const light = makeProbe('blatt', 'light');
  const dark = makeProbe('blatt', 'dark');
  try {
    const colors = COLOR_NAMES.map((c) => ({
      name: c.name,
      label: c.label,
      light: light.read(`--c-${c.name}`),
      dark: dark.read(`--c-${c.name}`),
    }));
    return { type: 'palette', themes, colors };
  } finally {
    light.remove();
    dark.remove();
  }
}
