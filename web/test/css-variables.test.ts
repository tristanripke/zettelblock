// Every CSS variable that a stylesheet of web/src reads is set somewhere: in a stylesheet, or by a script. A variable
// that nothing sets falls back silently, so a typo or a missing token would go unseen.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../src', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
}

describe('CSS variables', () => {
  it('are all set somewhere', () => {
    const set = new Set<string>();
    const read = new Map<string, string[]>();
    for (const path of files(SRC).filter((p) => /\.(css|ts)$/.test(p))) {
      const text = readFileSync(path, 'utf8');
      // A declaration in a stylesheet, or a name that a script passes to setProperty or writes in a style.
      for (const m of text.matchAll(/--([\w-]+)\s*:/g)) set.add(m[1]);
      for (const m of text.matchAll(/['"`]--([\w-]+)['"`]/g)) set.add(m[1]);
      if (!path.endsWith('.css')) continue;
      for (const m of text.matchAll(/var\(\s*--([\w-]+)/g)) read.set(m[1], [...(read.get(m[1]) ?? []), path.slice(SRC.length + 1)]);
    }
    const unset = [...read].filter(([name]) => !set.has(name)).map(([name, where]) => `--${name} in ${[...new Set(where)].join(', ')}`);
    expect(unset).toEqual([]);
  });
});
