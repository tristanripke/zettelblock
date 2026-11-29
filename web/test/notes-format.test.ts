// The release-note format (notesProblems in src/whatsnew.ts) against the shared samples of every rule
// (publishing/release-notes/format-samples/, with the expected result of each in cases.json), and the shipped notes.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { notesProblems } from '../src/whatsnew';

const root = fileURLToPath(new URL('../../publishing/release-notes/', import.meta.url));
const samples = `${root}format-samples/`;
const cases = JSON.parse(readFileSync(`${samples}cases.json`, 'utf8')) as {
  cases: {
    name: string;
    read_as: string;
    valid: boolean;
    warnings: string[];
    rule?: string;
    values?: { version: string; date: string; privacy_changed: boolean; privacy_line: string | null; bullets: number };
  }[];
};

describe('the release-note format', () => {
  for (const c of cases.cases) {
    it(`${c.name}: ${c.valid ? 'valid' : `breaks ${c.rule}`}`, () => {
      const r = notesProblems(readFileSync(`${samples}${c.name}`, 'utf8'), c.read_as);
      expect(r.errors.length === 0).toBe(c.valid);
      if (c.rule) expect(r.errors.map((e) => e.rule)).toContain(c.rule);
      expect(r.warnings.map((w) => w.rule)).toEqual(c.warnings);
      if (c.values) {
        const v = c.values;
        expect(r.values).toEqual({ version: v.version, date: v.date, privacyChanged: v.privacy_changed, privacyLine: v.privacy_line, bullets: v.bullets });
      }
    });
  }

  it('holds for every shipped notes file', () => {
    const shipped = readdirSync(root).filter((n) => /^\d.*\.(en|de)\.md$/.test(n));
    expect(shipped.length).toBeGreaterThan(0);
    for (const name of shipped) expect([name, notesProblems(readFileSync(`${root}${name}`, 'utf8'), name).errors]).toEqual([name, []]);
  });
});
