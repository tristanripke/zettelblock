// The page keeps no state in the web view's own storage (ARCHITECTURE.md 19.4). Every setting, tab and text lives in
// the Shell, so a web view process can end at any time, its data with it, and nothing is lost. This test fails when
// the page's own code in web/src starts to use web storage. It does not read the libraries that the build bundles.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** The names of the browser's stores, as code reaches them. A name may span lines, so each one reads the whole text. */
const STORES = [
  /\blocalStorage\b/g,
  /\bsessionStorage\b/g,
  /\bindexedDB\b/g,
  /\bIDBFactory\b/g,
  /\bcaches\b/g,
  /\bCacheStorage\b/g,
  /\bserviceWorker\b/g,
  /\bdocument\s*\.\s*cookie\b/g,
  /\bcookieStore\b/g,
  /\bopenDatabase\b/g,
  /\bnavigator\s*\.\s*storage\b/g,
];

/** The places of the store names in a source text, as "file:line name", in the order of the text. */
export function storeUses(file: string, code: string): string[] {
  const found: { at: number; text: string }[] = [];
  for (const re of STORES)
    for (const m of code.matchAll(re)) {
      const line = code.slice(0, m.index).split('\n').length;
      found.push({ at: m.index, text: `${file}:${line} ${m[0].replace(/\s+/g, '')}` });
    }
  return found.sort((a, b) => a.at - b.at).map((f) => f.text);
}

describe('the page and web storage', () => {
  it('finds a store name in code', () => {
    expect(storeUses('a.ts', "const x = 1;\nwindow.localStorage.setItem('k', 'v');\n")).toEqual(['a.ts:2 localStorage']);
    expect(storeUses('b.ts', 'await caches.open("x");\ndocument.cookie = "a=1";\n')).toEqual(['b.ts:1 caches', 'b.ts:2 document.cookie']);
  });

  it('finds a store reached through an alias or over two lines', () => {
    expect(storeUses('c.ts', 'const c = globalThis.caches;\n')).toEqual(['c.ts:1 caches']);
    expect(storeUses('d.ts', 'const a = 1;\nconst x = document\n  .cookie;\n')).toEqual(['d.ts:2 document.cookie']);
  });

  it('uses none of them in web/src', () => {
    const dir = fileURLToPath(new URL('../src/', import.meta.url));
    const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.(ts|js|mjs)$/.test(f));
    expect(files.length).toBeGreaterThan(50);
    const uses = files.flatMap((f) => storeUses(f, readFileSync(join(dir, f), 'utf8')));
    expect(uses).toEqual([]);
  });
});
