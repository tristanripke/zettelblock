import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOGS, fill, readCatalog, resolveLanguage, setLanguage, t, tn } from '../src/i18n';

describe('the UI language', () => {
  it('takes the setting, else the system language, else English', () => {
    expect(resolveLanguage('de', 'en-US')).toBe('de');
    expect(resolveLanguage('en', 'de-DE')).toBe('en');
    expect(resolveLanguage('system', 'de-DE')).toBe('de');
    expect(resolveLanguage('system', 'de_AT.UTF-8')).toBe('de');
    expect(resolveLanguage(undefined, 'fr-FR')).toBe('en');
    expect(resolveLanguage('xx', null)).toBe('en');
  });

  it('fills named placeholders and keeps unknown ones', () => {
    expect(fill('No setting matches "{text}".', { text: 'zoom' })).toBe('No setting matches "zoom".');
    expect(fill('{count} of {total}', { count: 2 })).toBe('2 of {total}');
  });

  it('reads only the texts of a catalog file', () => {
    expect(readCatalog({ '@meta': { language: 'de' }, 'format.bold': 'Fett', n: 3 })).toEqual({ 'format.bold': 'Fett' });
    expect(readCatalog([1, 2])).toEqual({});
  });

  it('shows the key itself for a missing text', () => {
    setLanguage('en');
    expect(t('no.such.key.for.the.test')).toBe('no.such.key.for.the.test');
    expect(tn('no.such.plural', 3)).toBe('no.such.plural.other');
  });
});

// Every key that the web code uses must be in the English catalog: a missing one shows as the key itself.
describe.skipIf(!CATALOGS.en)('the keys of the code', () => {
  it('are all in en.json, with the placeholders that the code fills', () => {
    const dir = fileURLToPath(new URL('../src/', import.meta.url));
    const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.ts'));
    const missing: string[] = [];
    const holesMissing: string[] = [];
    for (const f of files) {
      const code = readFileSync(join(dir, f), 'utf8');
      // A key that the code reads only after hasText('key') is optional: the code has a fallback for it.
      const optional = new Set([...code.matchAll(/\bhasText\('([a-z][\w.]*)'\)/g)].map((m) => m[1]));
      // t('key'), tr('key'), tn('key', ...), and t('key', { a, b: x }).
      for (const m of code.matchAll(/\b(t|tr|tn)\('([a-z][\w.]*)'(,\s*\{)?/g)) {
        const [, fn, key, open] = m;
        if (!(key in (CATALOGS.en ?? {})) && !(`${key}.other` in (CATALOGS.en ?? {})) && !optional.has(key)) missing.push(`${f}: ${key}`);
        const text = CATALOGS.en?.[key] ?? CATALOGS.en?.[`${key}.other`];
        if (text === undefined || !open || fn === 'tn') continue;
        const given = topLevelNames(code, (m.index ?? 0) + m[0].length);
        if (holes(text) !== given) holesMissing.push(`${f}: ${key} needs {${holes(text)}}, gets {${given}}`);
      }
    }
    expect(missing).toEqual([]);
    expect(holesMissing).toEqual([]);
  });
});

/**
 * The property names of an object literal that starts at `from` (after its `{`), sorted: the names at
 * the top level only, so nested templates, calls, and strings with commas do not count.
 */
function topLevelNames(code: string, from: number): string {
  const names: string[] = [];
  let depth = 0;
  let part = '';
  let quote: string | null = null;
  for (let i = from; i < code.length; i++) {
    const c = code[i];
    if (quote) {
      if (c === quote && code[i - 1] !== String.fromCharCode(92)) quote = null;
      if (depth === 0) part += ' ';
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c;
      continue;
    }
    if ('({['.includes(c)) depth++;
    else if (')]'.includes(c)) depth--;
    else if (c === '}') {
      if (depth === 0) break;
      depth--;
    } else if (c === ',' && depth === 0) {
      names.push(part);
      part = '';
      continue;
    }
    if (depth === 0) part += c;
  }
  names.push(part);
  return names
    .map((p) => p.split(':')[0].trim())
    .filter(Boolean)
    .sort()
    .join();
}

/** The en-dash and the em-dash, built from their code points so this file holds neither character. */
const DASHES = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);

/** The placeholders of a text, sorted. */
const holes = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();

// The catalog checks run when the catalog files exist (publishing/copy/i18n/).
describe.skipIf(!CATALOGS.en || !CATALOGS.de)('the catalogs en and de', () => {
  const en = CATALOGS.en ?? {};
  const de = CATALOGS.de ?? {};

  it('have the same keys', () => {
    expect(Object.keys(de).filter((k) => !(k in en))).toEqual([]);
    expect(Object.keys(en).filter((k) => !(k in de))).toEqual([]);
  });

  it('have the same placeholders for each key', () => {
    expect(Object.keys(en).filter((k) => k in de && holes(en[k]) !== holes(de[k]))).toEqual([]);
  });

  it('have no empty text and no dash characters', () => {
    for (const cat of [en, de]) {
      expect(Object.entries(cat).filter(([, v]) => !v.trim()).map(([k]) => k)).toEqual([]);
      expect(Object.entries(cat).filter(([, v]) => DASHES.test(v)).map(([k]) => k)).toEqual([]);
    }
  });

  it('give each plural .one an .other', () => {
    expect(Object.keys(en).filter((k) => k.endsWith('.one') && !(`${k.slice(0, -4)}.other` in en))).toEqual([]);
  });

  it('list the German texts that are much longer, for the layout check', () => {
    const long = Object.keys(en)
      .filter((k) => k in de && en[k].length >= 12 && de[k].length > en[k].length * 1.4)
      .map((k) => `${k}: ${en[k].length} to ${de[k].length}`);
    // Not an error: the harness with ?lang=de checks these places. The list shows in the test output.
    if (long.length) console.info(`German texts over 140 % of the English length (${long.length}):\n${long.join('\n')}`);
    expect(Array.isArray(long)).toBe(true);
  });
});
