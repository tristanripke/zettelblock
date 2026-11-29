// Checks the release notes against their format (publishing/release-notes/format-samples/README.md,
// "The rules", R1 to R11).
//
//   node check-release-notes.mjs <strict|warn> [version]
//     Checks <version>.en.md and <version>.de.md. Without a version it reads the version
//     of the app from shell-tauri/app/tauri.conf.json. A release also needs a real date,
//     not TBD. strict (a public release): a problem stops with exit 1. warn (a test build):
//     every problem prints as a warning, and the exit code is 0.
//   node check-release-notes.mjs --file <path> <name>
//     Checks one file as if it had that name, and prints the result as JSON (for the tests).

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KEYS = ['version', 'date', 'privacy_changed', 'privacy_line'];
const NEEDED = ['version', 'date', 'privacy_changed'];
const MAX_BODY = { en: 600, de: 700 };

/**
 * Checks the text of one notes file. `name` is its file name, <version>.<en|de>.md.
 * Returns the values that it read and the problems, each { level: 'E' or 'W', rule, message }.
 */
export function check(text, name) {
  const problems = [];
  const error = (rule, message) => problems.push({ level: 'E', rule, message });
  // R1: UTF-8, a byte order mark is ignored, LF and CRLF both work.
  const lines = text.replace(/^\uFEFF/, '').split('\n').map((l) => l.replace(/\r$/, ''));
  // R2: the front matter between two lines that are exactly ---.
  if (lines[0] !== '---') {
    error('R2', 'the first line must be ---');
    return { values: null, problems };
  }
  const close = lines.indexOf('---', 1);
  if (close < 0) {
    error('R2', 'the front matter has no closing --- line');
    return { values: null, problems };
  }
  // R3, R4, R9: key: value lines, known keys once each, no quoted values.
  const fields = new Map();
  for (const line of lines.slice(1, close)) {
    if (line.trim() === '') continue;
    const m = /^([a-z_]+):(?: (.*))?$/.exec(line);
    if (!m) {
      error('R3', `"${line}" is not a "key: value" line with a lowercase key`);
      continue;
    }
    const [, key, raw = ''] = m;
    if (fields.has(key)) error('R3', `the key ${key} is there twice`);
    if (!KEYS.includes(key)) error('R4', `the key ${key} is not one of ${KEYS.join(', ')}`);
    const value = raw.trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) {
      error('R9', `the value of ${key} is in quote marks`);
    }
    fields.set(key, value);
  }
  for (const key of NEEDED) {
    if (!fields.has(key)) error('R4', `the key ${key} is missing`);
  }
  // R5: the version of the file name.
  const named = /^(.+)\.(en|de)\.md$/.exec(name);
  const version = fields.get('version');
  if (version !== undefined && (!named || version !== named[1])) error('R5', `version ${version} is not the version of the file name ${name}`);
  // R6: a date or TBD.
  const date = fields.get('date');
  if (date !== undefined && date !== 'TBD' && !/^\d{4}-\d{2}-\d{2}$/.test(date)) error('R6', `date ${date} is not YYYY-MM-DD or TBD`);
  // R7, R8: privacy_changed, and privacy_line only with true.
  const privacy = fields.get('privacy_changed');
  if (privacy !== undefined && privacy !== 'true' && privacy !== 'false') error('R7', 'privacy_changed must be true or false');
  const line = fields.get('privacy_line');
  if (privacy === 'true' && !line) error('R8', 'privacy_changed is true, so it needs a privacy_line');
  if (privacy === 'false' && line !== undefined) error('R8', 'privacy_changed is false, so privacy_line must be left out');
  // R10: 3 to 5 "- " bullets, continued by lines indented by two or more spaces.
  const body = lines.slice(close + 1);
  let bullets = 0;
  for (const text of body) {
    if (text.trim() === '') continue;
    if (/^- \S/.test(text)) {
      bullets++;
    } else if (/^- *$/.test(text)) {
      error('R10', 'a bullet is empty');
    } else if (/^ {2,}\S/.test(text) && bullets > 0 && !/^\s*[-*+] /.test(text)) {
      // A continuation line of the bullet before it.
    } else {
      error('R10', `"${text.trim()}" is not a "- " bullet or its continuation`);
    }
  }
  if (bullets < 3 || bullets > 5) error('R10', `the body has ${bullets} bullets, not 3 to 5`);
  // R11: the length of the body, a warning only.
  const lang = named ? named[2] : 'en';
  const length = [...body.join('\n').trim()].length;
  if (length > MAX_BODY[lang]) problems.push({ level: 'W', rule: 'R11', message: `the body has ${length} characters, more than ${MAX_BODY[lang]}` });
  const values = { version: version ?? null, date: date ?? null, privacy_changed: privacy === 'true', privacy_line: line ?? null, bullets };
  return { values, problems };
}

/** Whether a checked file may ship in a release: no error, and a real date. */
export function releaseOk(result) {
  return !result.problems.some((p) => p.level === 'E') && result.values?.date !== 'TBD';
}

function main(args) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  if (args[0] === '--file') {
    const [, path, name] = args;
    const result = check(readFileSync(path, 'utf8'), name);
    const valid = !result.problems.some((p) => p.level === 'E');
    console.log(JSON.stringify({ valid, release_ok: releaseOk(result), warnings: result.problems.filter((p) => p.level === 'W').map((p) => p.rule), values: valid ? result.values : null, problems: result.problems }));
    return 0;
  }
  const mode = args[0] ?? 'strict';
  const version = args[1] ?? JSON.parse(readFileSync(join(root, 'shell-tauri', 'app', 'tauri.conf.json'), 'utf8')).version;
  const problems = [];
  const warnings = [];
  for (const lang of ['en', 'de']) {
    const name = `${version}.${lang}.md`;
    const shown = `publishing/release-notes/${name}`;
    const file = join(root, 'publishing', 'release-notes', name);
    if (!existsSync(file)) {
      problems.push(`${shown} is missing`);
      continue;
    }
    const result = check(readFileSync(file, 'utf8'), name);
    for (const p of result.problems) (p.level === 'E' ? problems : warnings).push(`${shown}: ${p.message} (${p.rule})`);
    if (result.values?.date === 'TBD') problems.push(`${shown}: a release needs its date as "date: YYYY-MM-DD", not TBD`);
  }
  for (const w of warnings) console.log(`::warning::Release notes: ${w}`);
  if (problems.length === 0) {
    console.log(`Release notes of ${version}: English and German are there and complete.`);
    return 0;
  }
  for (const p of problems) console.log(mode === 'strict' ? `::error::No release without notes: ${p}` : `::warning::Release notes not ready: ${p}`);
  return mode === 'strict' ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
