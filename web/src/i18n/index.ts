// The UI language (ARCHITECTURE.md 20). The catalogs are written in
// publishing/copy/i18n/ (en.json, de.json: flat JSON, key to text, `{name}` placeholders, plurals as
// `.one` and `.other` keys). The build reads them from there, so there is one source for the web layer
// and the Rust shell. English is the source language: a key that a catalog does not have shows English.

/** The UI languages. A new language needs its catalog file and its name in LANGUAGE_NAMES. */
export const LANGUAGES = ['en', 'de'] as const;
export type Language = (typeof LANGUAGES)[number];

/** The value of the setting `language` (11.6): the system language, or a fixed one. */
export type LanguageSetting = 'system' | Language;
export const LANGUAGE_SETTINGS: readonly LanguageSetting[] = ['system', ...LANGUAGES];

/** Each language in its own name, so a user finds the own language in any UI language. */
export const LANGUAGE_NAMES: Readonly<Record<Language, string>> = { en: 'English', de: 'Deutsch' };

export type Catalog = Readonly<Record<string, string>>;

/** Keep the text values of a parsed catalog file. `@meta` and other non-text values drop out. */
export function readCatalog(data: unknown): Catalog {
  const out: Record<string, string> = {};
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const [k, v] of Object.entries(data)) if (typeof v === 'string' && !k.startsWith('@')) out[k] = v;
  }
  return out;
}

// Only the language files (en.json, de.json): notes.json and skipped.json are for the people who write them.
const files = import.meta.glob<unknown>('../../../publishing/copy/i18n/[a-z][a-z].json', { eager: true, import: 'default' });

/** The catalog of each language that has a file. */
export const CATALOGS: Readonly<Partial<Record<Language, Catalog>>> = Object.fromEntries(
  Object.entries(files)
    .map(([path, data]) => [/\/([a-z]{2})\.json$/.exec(path)?.[1], readCatalog(data)] as const)
    .filter((e): e is [Language, Catalog] => (LANGUAGES as readonly string[]).includes(e[0] ?? '')),
);

let current: Language = 'en';
const listeners = new Set<(lang: Language) => void>();

export function isLanguageSetting(v: unknown): v is LanguageSetting {
  return typeof v === 'string' && (LANGUAGE_SETTINGS as readonly string[]).includes(v);
}

/**
 * The UI language for a setting and the system locale ("de-DE", "de_AT.UTF-8", "en-US"). A system
 * language without a catalog gives English.
 */
export function resolveLanguage(setting: unknown, systemLocale: string | null | undefined): Language {
  if (isLanguageSetting(setting) && setting !== 'system') return setting;
  const base = (systemLocale ?? '').toLowerCase().split(/[-_.@]/)[0];
  return (LANGUAGES as readonly string[]).includes(base) ? (base as Language) : 'en';
}

export function language(): Language {
  return current;
}

let systemLocale: string | null = null;

/** The system's locale as the Shell reports it ("en-GB", "de_AT.UTF-8"), or null when the page knows none. */
export function setSystemLocale(locale: string | null) {
  systemLocale = locale;
}

/** The system's locale as a canonical tag ("de-AT"), or null when the page knows none or cannot read it. */
function systemTag(): string | null {
  const tag = systemLocale?.split(/[.@]/)[0].replace(/_/g, '-');
  if (!tag) return null;
  try {
    return Intl.getCanonicalLocales(tag)[0] ?? null;
  } catch {
    return null;
  }
}

const languageOf = (tag: string) => tag.toLowerCase().split('-')[0];

/**
 * The locale of times and dates: the system's when its language is the UI language, so a time keeps the system's
 * regional format, else the UI language, so a time reads as the sentence around it does.
 */
export function formatLocale(): string {
  const tag = systemTag();
  return tag && languageOf(tag) === current ? tag : current;
}

/**
 * The clock of times: 12 hours with AM and PM when the UI language is English and the system's region is an English
 * one (any en tag) or not known, and 24 hours in every other case.
 */
export function hourCycle(): 'h12' | 'h23' {
  const tag = systemTag();
  return current === 'en' && (!tag || languageOf(tag) === 'en') ? 'h12' : 'h23';
}

/** A date and time of day, as Settings shows the last update check: 12/11/2026, 9:05:00 pm. */
export function dateTime(at: number | string): string {
  return new Date(at).toLocaleString(formatLocale(), { hourCycle: hourCycle() });
}

/** Set the UI language. The listeners redraw their texts, and a call with the same language does nothing. */
export function setLanguage(lang: Language) {
  if (lang === current) return;
  current = lang;
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
  for (const fn of listeners) fn(lang);
}

/** Call `fn` after each change of the UI language. Returns the function that stops it. */
export function onLanguage(fn: (lang: Language) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** True when the catalog of the language (or English) has the key. */
export function hasText(key: string, lang: Language = current): boolean {
  return key in (CATALOGS[lang] ?? {}) || key in (CATALOGS.en ?? {});
}

const warned = new Set<string>();

function lookup(key: string, lang: Language): string {
  const text = CATALOGS[lang]?.[key] ?? CATALOGS.en?.[key];
  if (text !== undefined) return text;
  // A missing key shows the key itself, so the gap is easy to see and to report.
  if (!warned.has(key)) {
    warned.add(key);
    console.warn(`[zettelblock] no text for "${key}"`);
  }
  return key;
}

/** The text of a key in one language, without placeholders filled (the search reads English too). */
export function textIn(lang: Language, key: string): string {
  return CATALOGS[lang]?.[key] ?? CATALOGS.en?.[key] ?? '';
}

/** Put the values into the `{name}` placeholders. A placeholder without a value stays as it is. */
export function fill(text: string, values?: Readonly<Record<string, string | number>>): string {
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (all, name: string) => (name in values ? String(values[name]) : all));
}

/**
 * The text of a key that the catalog may not have yet: the catalog text, or the English text until the
 * the catalog gets the key. The key check of Vitest treats such a key as optional (it uses hasText).
 */
export function tOr(key: string, english: string, values?: Readonly<Record<string, string | number>>): string {
  return hasText(key) ? t(key, values) : fill(english, values);
}

/** The text of a key in the UI language, with its placeholders filled. */
export function t(key: string, values?: Readonly<Record<string, string | number>>): string {
  return fill(lookup(key, current), values);
}

/**
 * A text that depends on a number: the key `<key>.one` or `<key>.other`, chosen by the plural rules
 * of the UI language. `{count}` gets the number.
 */
export function tn(key: string, count: number, values?: Readonly<Record<string, string | number>>): string {
  const form = new Intl.PluralRules(current).select(count) === 'one' ? 'one' : 'other';
  const full = hasText(`${key}.${form}`) ? `${key}.${form}` : `${key}.other`;
  return fill(lookup(full, current), { count, ...values });
}
