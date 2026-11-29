// The layers of web/src and what each may import (ARCHITECTURE.md 19.8):
// - widgets/ holds parts with no knowledge of the app. It imports its own files and i18n, nothing else.
// - The editor is every other module except ui/ and main.ts. It imports no module of ui/: the window UI reaches it
//   through the DocHost and the editorUi facet that main.ts gives each document.
// - ui/ is the window UI, and may import any layer. main.ts joins the layers.
// - No module of web/src imports a file outside web/src, such as the test page or the tests.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../src', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
}

/** Each module of web/src with the relative imports it makes, both as paths relative to web/src with forward slashes. */
const modules = files(SRC)
  .filter((p) => p.endsWith('.ts'))
  .map((path) => {
    const text = readFileSync(path, 'utf8');
    const specs = [...text.matchAll(/(?:from\s+|import\s*\(?\s*)['"](\.[^'"]+)['"]/g)].map((m) => m[1]);
    const name = relative(SRC, path).split(sep).join('/');
    const imports = specs.map((s) => relative(SRC, resolve(dirname(path), s)).split(sep).join('/'));
    return { name, imports };
  });

const layer = (name: string) => (name.startsWith('widgets/') ? 'widgets' : name.startsWith('ui/') ? 'ui' : name === 'main.ts' ? 'main' : 'editor');

describe('the layers of web/src', () => {
  it('finds the modules and their imports', () => {
    expect(modules.length).toBeGreaterThan(50);
    expect(modules.some((m) => m.name === 'widgets/menu.ts' && m.imports.includes('i18n'))).toBe(true);
  });

  it('widgets/ imports only its own files and i18n', () => {
    const wrong = modules
      .filter((m) => layer(m.name) === 'widgets')
      .flatMap((m) => m.imports.filter((i) => !i.startsWith('widgets/') && i !== 'i18n').map((i) => `${m.name} imports ${i}`));
    expect(wrong).toEqual([]);
  });

  it('the editor imports nothing of ui/', () => {
    const wrong = modules
      .filter((m) => layer(m.name) === 'editor')
      .flatMap((m) => m.imports.filter((i) => i.startsWith('ui/')).map((i) => `${m.name} imports ${i}`));
    expect(wrong).toEqual([]);
  });

  it('nothing imports a file outside web/src', () => {
    const wrong = modules.flatMap((m) => m.imports.filter((i) => i.startsWith('..')).map((i) => `${m.name} imports ${i}`));
    expect(wrong).toEqual([]);
  });
});
