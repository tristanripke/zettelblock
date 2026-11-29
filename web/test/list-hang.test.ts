// @vitest-environment happy-dom
// The hanging indent of a numbered list (ARCHITECTURE.md 5): a list whose widest number has two digits or more marks
// each of its lines with that digit count, so the box of the mark is wide enough in any font and every item's text
// starts at the same place. A list of single digits, a bullet list and a task list keep the box of a fixed width.
import { ensureSyntaxTree } from '@codemirror/language';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Doc, type DocHost } from '../src/doc';
import { setLanguage } from '../src/i18n';

beforeAll(() => {
  setLanguage('en');
  window.matchMedia = ((query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});

const host: DocHost = {
  options: { lineNumbers: false, wordCount: false, renderHtml: true },
  writeAcks: false,
  extensions: [],
  geometryChanged: () => {},
  undoOutside: () => {},
  showHistory: () => {},
  agentChanged: () => {},
  recoveryAction: () => {},
};

let docs: Doc[] = [];
afterEach(() => {
  for (const doc of docs) doc.destroy();
  docs = [];
});

/** The width classes of each line of a list item, in the order of the text. */
function lineClasses(text: string): string[] {
  const doc = new Doc(`l${docs.length}`, text, 'C:\\Notes\\lists.md', 'C:\\Notes', document.body, host);
  docs.push(doc);
  doc.show();
  // The first parse stops when its time is up, which a busy machine can reach before the list: parse to the end,
  // and let the view draw the decorations of the whole tree.
  ensureSyntaxTree(doc.view.state, doc.view.state.doc.length, 10_000);
  doc.view.dispatch({});
  return [...doc.view.contentDOM.querySelectorAll<HTMLElement>('.cm-line.cm-list-line, .cm-line.cm-list-cont')].map((line) =>
    [...line.classList]
      .filter((c) => /^cm-list-(wide|digits-)/.test(c))
      .sort()
      .join(' '),
  );
}

const items = (from: number, to: number, more = '') => Array.from({ length: to - from + 1 }, (_, i) => `${from + i}. item ${from + i}${more}`).join('\n');

describe('the hanging indent of a numbered list', () => {
  it('marks every line of a list from 8 to 12 with two digits, and of one from 98 to 102 with three', () => {
    expect(lineClasses(`${items(8, 12)}\n`)).toEqual(Array(5).fill('cm-list-digits-2 cm-list-wide'));
    expect(lineClasses(`${items(98, 102)}\n`)).toEqual(Array(5).fill('cm-list-digits-3 cm-list-wide'));
  });

  it('takes the widest number of a list wherever it stands', () => {
    expect(lineClasses('10. ten\n9. nine\n')).toEqual(Array(2).fill('cm-list-digits-2 cm-list-wide'));
  });

  it('marks the further lines of an item too, so they keep the indent of its text', () => {
    const text = '9. first\n10. second\n    more of the second\n';
    expect(lineClasses(text)).toEqual(Array(3).fill('cm-list-digits-2 cm-list-wide'));
  });

  it('counts each list on its own: a nested list and a list of single digits keep the fixed box', () => {
    const text = '1. one\n2. two\n\n- a bullet\n\n10. ten\n    1. nested one\n11. eleven\n';
    const classes = lineClasses(text);
    // The order of the lines: one, two, the bullet, ten, nested one, eleven.
    expect(classes).toEqual(['', '', '', 'cm-list-digits-2 cm-list-wide', '', 'cm-list-digits-2 cm-list-wide']);
  });

  it('keeps the fixed box for task lists', () => {
    expect(lineClasses('- [ ] one\n- [x] two\n')).toEqual(['', '']);
    expect(lineClasses('9. [ ] one\n10. [x] two\n')).toEqual(['', '']);
  });
});
