// View modes and file types (ARCHITECTURE.md section 17). The Shell decides
// the mode of a tab. The Editor decides from the file type how the mode
// looks: the font, the syntax colors, and the spell check.
import { LanguageDescription, type LanguageSupport } from '@codemirror/language';
import { languages } from '@codemirror/language-data';

export type ViewMode = 'markdown' | 'plain' | 'table';

export const VIEW_MODES: readonly ViewMode[] = ['markdown', 'plain', 'table'];

export function isViewMode(value: unknown): value is ViewMode {
  return typeof value === 'string' && (VIEW_MODES as readonly string[]).includes(value);
}

const MARKDOWN_TYPES = new Set(['md', 'markdown', 'mdown', 'mkd', 'mkdn', 'mdx']);
const TEXT_TYPES = new Set(['txt', 'text']);
const TABLE_TYPES = new Set(['csv', 'tsv']);
const PLAIN_TYPES = new Set(['log', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'xml', ...TEXT_TYPES]);

/** The file type of a path: the lowercase extension without the dot, or null. */
export function fileTypeOf(path: string | null): string | null {
  if (!path) return null;
  const name = path.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : null;
}

/**
 * The default mode of a file type (17.2). The Shell sends the mode, so the
 * Editor needs this only when a message has no mode (the test page).
 */
export function defaultMode(fileType: string | null): ViewMode {
  if (fileType === null || MARKDOWN_TYPES.has(fileType)) return 'markdown';
  if (TABLE_TYPES.has(fileType)) return 'table';
  if (PLAIN_TYPES.has(fileType)) return 'plain';
  return 'plain';
}

/** True when a file type can show as a table. */
export function canShowTable(fileType: string | null): boolean {
  return fileType !== null && TABLE_TYPES.has(fileType);
}

/** True for the types that use the text font in plain mode. The others use the code font. */
export function usesTextFont(fileType: string | null): boolean {
  return fileType === null || MARKDOWN_TYPES.has(fileType) || TEXT_TYPES.has(fileType);
}

export type SpellKind = 'prose' | 'words' | 'off';

/**
 * How spell check works in a view (17.2). It follows the file type, not the
 * mode: markdown prose in markdown mode, all words in a markdown or text file
 * in plain mode, and off for logs, data, config, and in table mode.
 */
export function spellKind(mode: ViewMode, fileType: string | null): SpellKind {
  if (mode === 'table') return 'off';
  const prose = fileType === null || MARKDOWN_TYPES.has(fileType) || TEXT_TYPES.has(fileType);
  if (!prose) return 'off';
  return mode === 'markdown' ? 'prose' : 'words';
}

/** The names in @codemirror/language-data for the data and config types. */
const LANGUAGE_NAMES: Record<string, string> = {
  json: 'JSON',
  jsonc: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  toml: 'TOML',
  ini: 'Properties files',
  xml: 'XML',
};

/** The language for syntax colors in plain mode, or null. It loads on demand. */
export function languageFor(fileType: string | null): LanguageDescription | null {
  const name = fileType ? LANGUAGE_NAMES[fileType] : undefined;
  if (!name) return null;
  return LanguageDescription.matchLanguageName(languages, name, false);
}

/** Load the language support of a file type. Resolves to null when it has none or the load fails. */
export async function loadLanguage(fileType: string | null): Promise<LanguageSupport | null> {
  const description = languageFor(fileType);
  if (!description) return null;
  try {
    return description.support ?? (await description.load());
  } catch (e) {
    console.warn('[zettelblock] could not load the language for', fileType, e);
    return null;
  }
}

/**
 * The largest CSV or TSV text that shows as a table (17.4). The Shell checks
 * the same limit. The Editor checks it too, so a large file never builds a
 * grid, also when a message comes from a test page.
 */
export const TABLE_LIMIT_CHARS = 350_000;
