// The release notes of the What's new card (ARCHITECTURE.md 19.5). No DOM code,
// so Vitest can test it.
//
// One file for each version and language: publishing/release-notes/<version>.<lang>.md
//
//   ---
//   version: 0.2.0
//   date: YYYY-MM-DD
//   privacy_changed: false
//   ---
//   - Line numbers beside the text, if you want them.
//   - A word count at the bottom of the tab.
//
// The format: 3 to 5 bullets, each with a bold
// title, and only bold, inline code and https links as markdown. The build puts every file into the
// app, and the app needs no network for them. notesProblems checks a file against every rule of the format, and
// a test runs it on each shipped file. parseNotes reads tolerantly at run time, so a damaged file shows no What's
// new instead of an error.
import type { Language } from './i18n';

export interface ReleaseNotes {
  version: string;
  date: string | null;
  privacyChanged: boolean;
  /** What changed in the privacy policy, in one sentence with inline markdown (often a link). Empty when nothing changed. */
  privacyLine: string;
  /** Each highlight with its inline markdown (see inlineMarkdown). */
  highlights: string[];
}

/** A byte order mark at the start of a file. */
const BOM = new RegExp('^' + String.fromCharCode(0xfeff));

/** A value of the front matter without its quotes. */
function value(raw: string): string {
  const v = raw.trim();
  if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v[v.length - 1] === v[0]) return v.slice(1, -1);
  return v;
}

/**
 * One piece of the inline markdown that the notes allow: plain
 * text, bold, inline code, and https links. Anything else stays text. The card builds DOM nodes from
 * these pieces, never HTML, so nothing in a notes file can run.
 */
export type InlinePart = { kind: 'text' | 'bold' | 'code'; text: string } | { kind: 'link'; text: string; href: string };

const INLINE = /\*\*(?=\S)(.+?\S)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)/g;

export function inlineMarkdown(text: string): InlinePart[] {
  const parts: InlinePart[] = [];
  let pos = 0;
  INLINE.lastIndex = 0;
  for (let m = INLINE.exec(text); m; m = INLINE.exec(text)) {
    if (m.index > pos) parts.push({ kind: 'text', text: text.slice(pos, m.index) });
    if (m[1] !== undefined) parts.push({ kind: 'bold', text: m[1] });
    else if (m[2] !== undefined) parts.push({ kind: 'code', text: m[2] });
    else parts.push({ kind: 'link', text: m[3], href: m[4] });
    pos = m.index + m[0].length;
  }
  if (pos < text.length) parts.push({ kind: 'text', text: text.slice(pos) });
  return parts;
}

/**
 * The privacy line and its link apart. The last https link of the line moves to the row below the text, and the text keeps the rest.
 */
export function splitPrivacyLine(line: string): { text: string; link: { text: string; href: string } | null } {
  const parts = inlineMarkdown(line);
  let at = -1;
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i].kind === 'link') {
      at = i;
      break;
    }
  }
  if (at < 0) return { text: line.trim(), link: null };
  const link = parts[at] as { kind: 'link'; text: string; href: string };
  const rest = [...parts.slice(0, at), ...parts.slice(at + 1)];
  // Back to markdown, so bold and code in the rest still render.
  const text = rest
    .map((p) => (p.kind === 'bold' ? `**${p.text}**` : p.kind === 'code' ? `\`${p.text}\`` : p.kind === 'link' ? `[${p.text}](${p.href})` : p.text))
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  return { text, link: { text: link.text, href: link.href } };
}

/** The text of a highlight without its marks (for a plain view, such as a test or a screen reader name). */
export function plainHighlight(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|\*|`|~~|==)(?=\S)([^\n]*?\S)\1/g, '$2')
    // An underscore marks only at the edge of a word: snake_case stays.
    .replace(/(^|[^\p{L}\p{N}_])(__?)(?=\S)([^\n]*?\S)\2(?![\p{L}\p{N}_])/gu, '$1$3')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The front matter (lowercase keys) and the lines of the body of a notes or promo file, or null. */
function frontMatter(source: string): { meta: Record<string, string>; body: string[] } | null {
  const lines = source.replace(BOM, '').split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return null;
  const end = lines.indexOf('---', 1);
  const close = end > 0 ? end : lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  if (close < 0) return null;
  const meta: Record<string, string> = {};
  for (const line of lines.slice(1, close)) {
    const m = /^([A-Za-z_]+)\s*:(.*)$/.exec(line);
    if (m) meta[m[1].toLowerCase()] = value(m[2]);
  }
  return { meta, body: lines.slice(close + 1) };
}

/** Read one notes file. Null when it has no front matter with a version, or no highlight. */
export function parseNotes(source: string): ReleaseNotes | null {
  const parsed = frontMatter(source);
  if (!parsed) return null;
  const { meta } = parsed;
  if (!meta.version) return null;
  const highlights: string[] = [];
  for (const line of parsed.body) {
    const item = /^\s{0,3}[-*+]\s+(.*)$/.exec(line);
    if (item) highlights.push(item[1]);
    // A wrapped highlight goes on with an indented line.
    else if (highlights.length && /^\s{2,}\S/.test(line)) highlights[highlights.length - 1] += ` ${line.trim()}`;
  }
  // The highlights keep their inline markdown (bold titles, code, links), and the card renders it.
  const clean = highlights.map((h) => h.replace(/\s+/g, ' ').trim()).filter((h) => h.length > 0);
  if (clean.length === 0) return null;
  const privacyChanged = meta.privacy_changed?.toLowerCase() === 'true';
  return {
    version: meta.version,
    date: meta.date || null,
    privacyChanged,
    privacyLine: privacyChanged ? meta.privacy_line ?? '' : '',
    highlights: clean,
  };
}

/** One finding of notesProblems: the rule it breaks (R1 to R11 of the format) and what is wrong. */
export interface NoteFinding {
  rule: string;
  text: string;
}

/** What notesProblems found in one file, and the values of a file without errors. */
export interface NoteCheck {
  errors: NoteFinding[];
  warnings: NoteFinding[];
  values: { version: string; date: string; privacyChanged: boolean; privacyLine: string | null; bullets: number } | null;
}

const NOTE_KEYS = ['version', 'date', 'privacy_changed', 'privacy_line'];
/** The longest body before a warning, in characters: German runs longer than English. */
const NOTE_BODY_LIMIT: Record<string, number> = { en: 600, de: 700 };

/**
 * Check one notes file against the format, strictly, as the tests and the release check do. `fileName` is
 * <version>.<en|de>.md. The body length is the number of characters after the closing "---", trimmed.
 */
export function notesProblems(source: string, fileName: string): NoteCheck {
  const errors: NoteFinding[] = [];
  const warnings: NoteFinding[] = [];
  const error = (rule: string, text: string) => errors.push({ rule, text });
  const fail = (): NoteCheck => ({ errors, warnings, values: null });
  // R1: UTF-8, a byte order mark is ignored, LF and CRLF both work.
  const lines = source.replace(BOM, '').split(/\r?\n/);
  // R2: the front matter is between two lines that are exactly ---.
  if (lines[0] !== '---') {
    error('R2', 'the first line is not ---');
    return fail();
  }
  const close = lines.indexOf('---', 1);
  if (close < 0) {
    error('R2', 'the front matter has no closing ---');
    return fail();
  }
  // R3, R4, R9: key: value lines, known keys once each, no quoted value.
  const meta = new Map<string, string>();
  for (const line of lines.slice(1, close)) {
    if (line.trim() === '') continue;
    const m = /^([a-z_]+):(?:$| (.*)$)/.exec(line);
    if (!m) {
      error('R3', `not a "key: value" line: ${line}`);
      continue;
    }
    const [, key, raw = ''] = m;
    if (meta.has(key)) error('R3', `the key ${key} appears twice`);
    if (!NOTE_KEYS.includes(key)) error('R4', `an unknown key: ${key}`);
    const v = raw.trim();
    if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v[v.length - 1] === v[0]) error('R9', `the value of ${key} is in quotes`);
    meta.set(key, v);
  }
  for (const key of ['version', 'date', 'privacy_changed']) if (!meta.has(key)) error('R4', `the key ${key} is missing`);
  // R5: the version of the file name.
  const name = /^(.+)\.(en|de)\.md$/.exec(fileName);
  const version = meta.get('version') ?? '';
  if (!name) error('R5', `the file name is not <version>.<en|de>.md: ${fileName}`);
  else if (meta.has('version') && version !== name[1]) error('R5', `version ${version} is not the version of the file name (${name[1]})`);
  // R6, R7, R8.
  const date = meta.get('date') ?? '';
  if (meta.has('date') && date !== 'TBD' && !/^\d{4}-\d{2}-\d{2}$/.test(date)) error('R6', `the date is not YYYY-MM-DD or TBD: ${date}`);
  const changed = meta.get('privacy_changed');
  if (changed !== undefined && changed !== 'true' && changed !== 'false') error('R7', `privacy_changed is not true or false: ${changed}`);
  const line = meta.get('privacy_line');
  if (changed === 'true' && !line) error('R8', 'privacy_changed is true, and privacy_line is missing or empty');
  if (changed === 'false' && line !== undefined) error('R8', 'privacy_changed is false, and privacy_line is there');
  // R10: 3 to 5 bullets that start with "- ", each continued on lines indented by two or more spaces.
  const body = lines.slice(close + 1);
  let bullets = 0;
  for (const l of body) {
    if (l.trim() === '') continue;
    if (l.startsWith('- ')) {
      bullets++;
      if (l.slice(2).trim() === '') error('R10', 'an empty bullet');
    } else if (!(bullets > 0 && /^ {2,}\S/.test(l))) error('R10', `not a bullet or its continuation: ${l}`);
  }
  if (bullets < 3 || bullets > 5) error('R10', `${bullets} bullets, not 3 to 5`);
  // R11: a warning for a long body.
  const limit = NOTE_BODY_LIMIT[name?.[2] ?? 'en'];
  const length = body.join('\n').trim().length;
  if (length > limit) warnings.push({ rule: 'R11', text: `the body has ${length} characters, more than ${limit}` });
  if (errors.length) return fail();
  return { errors, warnings, values: { version, date, privacyChanged: changed === 'true', privacyLine: line ?? null, bullets } };
}

/** The file name of the notes of one version and language. */
export function notesFileName(version: string, lang: Language): string {
  return `${version}.${lang}.md`;
}

/**
 * The notes of a version in the UI language, else in English. `files` maps a path that ends with the
 * file name to its text. Null when there are none (a development build, a version without notes).
 */
export function notesFor(files: Readonly<Record<string, string>>, version: string | null | undefined, lang: Language): ReleaseNotes | null {
  if (!version) return null;
  const find = (name: string) => Object.entries(files).find(([path]) => path === name || path.endsWith(`/${name}`))?.[1];
  for (const l of lang === 'en' ? (['en'] as const) : ([lang, 'en'] as const)) {
    const text = find(notesFileName(version, l));
    const notes = text === undefined ? null : parseNotes(text);
    // A file of another version (a copy that kept the old front matter) does not count.
    if (notes && notes.version === version) return notes;
  }
  return null;
}

/** The changelog and privacy pages of the website, in the UI language. */
export const CHANGELOG_URL: Readonly<Record<Language, string>> = {
  en: 'https://zettelblock.app/changelog/',
  de: 'https://zettelblock.app/de/aenderungen/',
};
export const PRIVACY_PAGE_URL: Readonly<Record<Language, string>> = {
  en: 'https://zettelblock.app/privacy/',
  de: 'https://zettelblock.app/de/datenschutz/',
};
/** The change log of the privacy notice: the pointer for changes in skipped versions. */
export const PRIVACY_CHANGES_URL: Readonly<Record<Language, string>> = {
  en: 'https://zettelblock.app/privacy/#changes',
  de: 'https://zettelblock.app/de/datenschutz/#changes',
};

/*
 * The promo slot of the What's new modal: an image, a short text and one button,
 * from one file for each language next to the release notes, so a later release can show other content
 * without a code change. The format of promo.<lang>.md:
 *
 *   ---
 *   image_light: publishing/release-notes/spot-support-light.svg
 *   image_dark: publishing/release-notes/spot-support-dark.svg
 *   button_label: Support Zettelblock
 *   button_url: https://zettelblock.app/support/
 *   ---
 *
 *   Enjoying Zettelblock? ... (2 to 3 short sentences, plain text)
 *
 * The images are paths from the repository root, WebP or SVG, a light and a dark variant (or one of the
 * two for both themes). The build bundles the images in publishing/release-notes, the ones a promo
 * may use. A missing German file falls back to the English one. The
 * button opens only an https address in the browser.
 */
export interface Promo {
  /** The bundled addresses of the light and the dark image, or null. */
  imageLight: string | null;
  imageDark: string | null;
  text: string;
  label: string;
  url: string;
  /**
   * An ad for another product (front matter `ad: true`): the slot shows "Ad" and "From the maker of
   * Zettelblock" above it.
   */
  ad: boolean;
}

/** Query parameters that track a click. A promo link must not carry one. */
const TRACKING = /^(utm_\w*|fbclid|gclid|dclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|_hsenc|_hsmi|igshid|yclid|twclid|ttclid|li_fat_id)$/i;

/** The tracking parameters of an address, or the empty list. */
export function trackingParams(url: string): string[] {
  try {
    return [...new URL(url).searchParams.keys()].filter((k) => TRACKING.test(k));
  } catch {
    return [];
  }
}

/** The bundled address of a repository path such as publishing/release-notes/..., or null. */
function bundled(path: string | undefined, images: Readonly<Record<string, string>>): string | null {
  if (!path || !/^[\w./-]+\.(svg|webp)$/i.test(path) || path.includes('..')) return null;
  const clean = path.replace(/^\.?\//, '');
  return Object.entries(images).find(([key]) => key.replace(/^(\.\.\/)+/, '') === clean)?.[1] ?? null;
}

/**
 * The problems of one promo file, as plain sentences, or empty when it is fine. A Vitest test runs this on
 * the files of the build, so a wrong image format or a tracking link stops the build.
 */
export function promoProblems(source: string, images: Readonly<Record<string, string>>): string[] {
  const parsed = frontMatter(source);
  if (!parsed) return ['The file has no front matter (--- lines).'];
  const { meta } = parsed;
  const out: string[] = [];
  if (!parsed.body.join(' ').trim()) out.push('The text below the front matter is missing.');
  if (!meta.button_label) out.push('button_label is missing.');
  if (!/^https:\/\/[^\s]+$/.test(meta.button_url ?? '')) out.push(`button_url must be an https address (got "${meta.button_url ?? ''}").`);
  const tracking = trackingParams(meta.button_url ?? '');
  if (tracking.length) out.push(`button_url has tracking parameters (${tracking.join(', ')}). Use a plain link.`);
  if (!meta.image_light && !meta.image_dark) out.push('image_light or image_dark is missing.');
  for (const key of ['image_light', 'image_dark'] as const) {
    const path = meta[key];
    if (!path) continue;
    if (!/\.(svg|webp)$/i.test(path)) out.push(`${key}: only WebP or SVG images (got "${path}").`);
    else if (!bundled(path, images)) out.push(`${key}: "${path}" is not in the build (the images in publishing/release-notes/).`);
  }
  if (meta.ad !== undefined && meta.ad !== 'true' && meta.ad !== 'false') out.push(`ad must be true or false (got "${meta.ad}").`);
  return out;
}

/** Read one promo file. Null without a text, a label, a plain https address, or a bundled image. */
export function parsePromo(source: string, images: Readonly<Record<string, string>>): Promo | null {
  const parsed = frontMatter(source);
  if (!parsed) return null;
  const { meta } = parsed;
  const text = parsed.body.join(' ').replace(/\s+/g, ' ').trim();
  const label = meta.button_label ?? '';
  const url = meta.button_url ?? '';
  if (!text || !label || !/^https:\/\/[^\s]+$/.test(url) || trackingParams(url).length) return null;
  const light = bundled(meta.image_light, images);
  const dark = bundled(meta.image_dark, images);
  // Without an image there is no promo, and the modal shows only the release notes.
  if (!light && !dark) return null;
  return { imageLight: light ?? dark, imageDark: dark ?? light, text, label, url, ad: meta.ad === 'true' };
}

/** The promo in the UI language, else in English, or null when the build has none. */
export function promoFor(files: Readonly<Record<string, string>>, images: Readonly<Record<string, string>>, lang: Language): Promo | null {
  const find = (l: Language) => Object.entries(files).find(([path]) => path.endsWith(`promo.${l}.md`))?.[1];
  for (const l of lang === 'en' ? (['en'] as const) : ([lang, 'en'] as const)) {
    const text = find(l);
    const promo = text === undefined ? null : parsePromo(text, images);
    if (promo) return promo;
  }
  return null;
}

/** Compare two versions such as 1.2.10 and 1.10.0 by their numbers. A pre-release part does not count. */
export function compareVersions(a: string, b: string): number {
  const nums = (v: string) => v.split(/[-+]/)[0].split('.').map((n) => Number.parseInt(n, 10) || 0);
  const x = nums(a);
  const y = nums(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * The privacy note that waits for the user. It shows on each start until the user opens its Privacy notice link or
 * closes it. `seen` comes from the Shell (19.4, host.privacyNoticeSeen): the
 * version of the last note that the user closed or opened. The answer is the newest note with
 * privacy_changed after `seen`, up to the running version, so an update over several versions still
 * shows a change from a version between them. Null: nothing waits.
 */
export function pendingPrivacyNote(files: Readonly<Record<string, string>>, current: string | null | undefined, seen: string, lang: Language): ReleaseNotes | null {
  return pendingPrivacyNotes(files, current, seen, lang)[0] ?? null;
}

/**
 * Every privacy note after `seen` up to the running version, the newest first. More than one: the
 * update skipped a version with its own change, and the card adds that earlier changes are in the
 * change log of the privacy notice.
 */
export function pendingPrivacyNotes(files: Readonly<Record<string, string>>, current: string | null | undefined, seen: string, lang: Language): ReleaseNotes[] {
  if (!current) return [];
  const versions = new Set<string>();
  for (const path of Object.keys(files)) {
    const m = /([^/]+)\.(en|de)\.md$/.exec(path);
    if (m) versions.add(m[1]);
  }
  const out: ReleaseNotes[] = [];
  for (const v of versions) {
    if (compareVersions(v, seen) <= 0 || compareVersions(v, current) > 0) continue;
    const notes = notesFor(files, v, lang);
    if (notes?.privacyChanged) out.push(notes);
  }
  return out.sort((a, b) => compareVersions(b.version, a.version));
}

/**
 * What the card shows on a start: nothing, only the privacy note, or the whole card. `updatedFrom`
 * comes from the Shell (19.4): the version that ran before, or null (an install, or not the first
 * start after an update). The privacy note ignores the setting and shows while `privacyWaits`.
 */
export function whatsNewOnStart(notes: ReleaseNotes | null, updatedFrom: string | null, setting: boolean, privacyWaits: boolean): 'none' | 'privacy' | 'full' {
  const updated = !!notes && !!updatedFrom && updatedFrom !== notes.version;
  if (updated && setting) return 'full';
  return privacyWaits ? 'privacy' : 'none';
}
