// @vitest-environment happy-dom
// The highlight of a change (flash.ts, ARCHITECTURE.md 3.5) is a background only, so it nests inside the other marks
// of a line and splits itself around them. A mark that the highlight split would draw its box twice.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Doc, type DocHost } from '../src/doc';
import { parseView } from './parsed-state';

const host: DocHost = {
  options: { lineNumbers: false, wordCount: false, renderHtml: true },
  writeAcks: false,
  extensions: [],
  geometryChanged() {},
  undoOutside() {},
  showHistory() {},
  agentChanged() {},
  recoveryAction() {},
};

let doc: Doc | undefined;
afterEach(() => {
  doc?.destroy();
  doc = undefined;
  vi.restoreAllMocks();
});

/**
 * An agent inserts `insert` after `before` on the last line. The caret stays on the first line, so the line renders.
 * The line is read once the whole document is parsed: on a busy machine the first parse stops early, and an unparsed
 * line has no marks yet.
 */
function agentInsert(text: string, before: string, insert: string, { starved = false } = {}) {
  // Starved: each read of the clock jumps a second ahead while the document opens and takes the change, so the first
  // parse stops at its first check, as on a busy machine.
  let now = Date.now();
  const clock = starved ? vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000)) : null;
  doc = new Doc('flash', text, '/notes.md', '/', document.body, host);
  const at = text.indexOf(before) + before.length;
  doc.applyChanges([{ from: at, to: at, insert }], 'agent');
  clock?.mockRestore();
  parseView(doc.view);
  const line = [...doc.view.dom.querySelectorAll('.cm-line')].find((l) => l.textContent?.includes(insert.trim()))!;
  return {
    count: (selector: string) => line.querySelectorAll(selector).length,
    flashed: [...line.querySelectorAll('.cm-flash')].map((e) => e.textContent).join(''),
  };
}

describe('the highlight of a change inside another mark', () => {
  it('keeps the prefix box of a list item whole when the change starts between the mark and its space', () => {
    const line = agentInsert('Intro\n\n- one\n', 'Intro\n\n-', ' new');
    expect(line.count('.cm-list-prefix')).toBe(1);
    expect(line.flashed).toBe(' new');
  });

  it('keeps an inline code span whole when the change starts inside it', () => {
    const line = agentInsert('Intro\n\nSome `code here` end\n', '`code', ' new');
    expect(line.count('.cm-inline-code')).toBe(1);
    expect(line.flashed).toBe(' new');
  });

  it('keeps a link whole, with one link icon, when the change starts inside its label', () => {
    const line = agentInsert('Intro\n\nA [link label](https://example.com/a) here\n', '[link', ' new');
    expect(line.count('.cm-external-link')).toBe(1);
    expect(line.flashed).toBe(' new');
  });

  it('keeps a highlight mark whole when the change starts inside it', () => {
    const line = agentInsert('Intro\n\nSome ==marked text== end\n', '==marked', ' new');
    expect(line.count('.cm-highlight')).toBe(1);
    expect(line.flashed).toBe(' new');
  });

  it('reads the line after the whole parse, also when the first parse stops early', () => {
    const line = agentInsert('Intro\n\n- one\n', 'Intro\n\n-', ' new', { starved: true });
    expect(line.count('.cm-list-prefix')).toBe(1);
    expect(line.flashed).toBe(' new');
  });
});
