// @vitest-environment happy-dom
// maskedLines (spell/spell.ts) masks a range of lines with one walk of the syntax tree. It must give, byte for byte,
// the masked text that a walk for each line on its own gives. This test keeps that per-line way as the reference and
// compares both on real markdown, on samples of each kind of syntax that the mask blanks, and on a CSV grid.
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { EditorState, type Extension, type Line } from '@codemirror/state';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { markdownSupport } from '../src/md/language';
import { maskLine, plainSkipSpans, skipSpans } from '../src/spell/prose';
import { maskedLines, plainSpell } from '../src/spell/spell';

/** The masked text of one line, with a tree walk over that line only. */
function oneLine(state: EditorState, line: Line): string {
  const skip = state.facet(plainSpell)
    ? plainSkipSpans(line.text, line.from)
    : skipSpans(syntaxTree(state), line.from, line.to, (a, b) => state.sliceDoc(a, b));
  return maskLine(line.text, line.from, skip);
}

function stateOf(doc: string, extensions: Extension = markdownSupport()): EditorState {
  const state = EditorState.create({ doc, extensions });
  // The whole document is parsed, so both ways read the same complete tree.
  ensureSyntaxTree(state, state.doc.length, 60_000);
  return state;
}

/** Compare both ways on the whole document, on windows of a few lines, and on single lines. */
function compare(state: EditorState) {
  const lines = state.doc.lines;
  const reference = Array.from({ length: lines }, (_v, i) => oneLine(state, state.doc.line(i + 1)));
  // The document has text that the mask blanks, so the comparison tests something.
  expect(reference.some((m, i) => m !== state.doc.line(i + 1).text)).toBe(true);
  // maskedLines relies on this: the skipped spans come in document order and do not overlap.
  if (!state.facet(plainSpell)) {
    const spans = skipSpans(syntaxTree(state), 0, state.doc.length, (a, b) => state.sliceDoc(a, b));
    expect(spans.length).toBeGreaterThan(0);
    spans.forEach((s, i) => {
      expect(s.from).toBeLessThanOrEqual(s.to);
      if (i > 0) expect(spans[i - 1].to).toBeLessThanOrEqual(s.from);
    });
  }
  expect(maskedLines(state, 1, lines).map((m) => m.masked)).toEqual(reference);
  for (let first = 1; first <= lines; first += 5) {
    const last = Math.min(lines, first + 6);
    const got = maskedLines(state, first, last);
    expect(got.map((m) => m.line.number)).toEqual(Array.from({ length: last - first + 1 }, (_v, i) => first + i));
    expect(got.map((m) => m.masked)).toEqual(reference.slice(first - 1, last));
  }
  for (let n = 1; n <= lines; n += 3) expect(maskedLines(state, n, n).map((m) => m.masked)).toEqual([reference[n - 1]]);
}

const words = (n: number, seed: number) =>
  Array.from({ length: n }, (_v, i) => ['clause', 'tremn', 'party', 'Straße', 'notise', 'período', '契約', 'scope'][(i + seed) % 8]).join(' ');

const SAMPLE = [
  '---',
  'title: A wrold of front matter',
  'tags: [one, twoo]',
  '---',
  '',
  '# Heading with `cnst code` and $\\alphha$ math',
  '',
  'Prose with a [link lable](https://example.com/path "Titel") and <https://autolink.example> and https://bare.example.org.',
  'A [[Wikilnk target]] and a [[target|alias wrod]] and an embed ![[Embd.png]] and #tagg and (#otherr).',
  'Inline <span class="x">tagg</span> HTML, an entity &amp; and &#169; here, and <!-- a commnt --> too.',
  '',
  '<div class="note">',
  'Text in an HTML blok with <b>bold</b> and &nbsp; entities.',
  '</div>',
  '',
  '<script>',
  'const notProse = "wrold";',
  '</script>',
  '',
  '```js',
  'const fenced = "codde";',
  '```',
  '',
  '    indented codde block',
  '',
  '$$',
  '\\frac{a}{bb} + \\sqrtt{c}',
  '$$',
  '',
  '[reff]: https://example.com/ref "Ref titel"',
  '',
  '> A quote with **bold wrods** and _emphasis_.',
  '- a list itemm with `code`',
  '  1. nested ordred item',
  '',
  'Non-ASCII: Grüße, naïve café, 日本語の文章, emoji 🎉 here, and a tab\there.',
  '',
  '| Name | Kind | Note |',
  '| --- | :-: | --: |',
  '| one | `code cell` | a \\| pipe and [lnk](https://x.example) |',
  '| two | <b>htmll</b> | aVeryLongWordThatHasNoBreakAnywhereInItAtAll |',
  '| short |',
  '',
  'After the table, a line with a footnote[^1] and ~~strikee~~.',
  '',
  '[^1]: The footnoote text.',
  '',
].join('\n');

describe('maskedLines: one tree walk for a range of lines', () => {
  it('masks real markdown as the per-line walk does', () => {
    const fixture = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'merge-markdown.md'), 'utf8').replace(/\r\n/g, '\n');
    compare(stateOf(fixture));
  });

  it('masks each kind of syntax as the per-line walk does', () => {
    compare(stateOf(SAMPLE));
  });

  it('masks a document with CRLF line ends as the per-line walk does', () => {
    compare(stateOf(SAMPLE.replace(/\n/g, '\r\n')));
  });

  it('masks large tables as the per-line walk does', () => {
    const table = (t: number) => [
      '| No. | Item | Description | Notes |',
      '| --- | --- | --- | --- |',
      ...Array.from({ length: 300 }, (_v, i) => `| ${t}.${i + 1} | Item \`${t}-${i}\` | ${words(12, i)} | ${words(5, i + 3)}<br>[lnk](https://e.example/${i}) |`),
    ];
    const doc = ['# Tables', '', ...table(1), '', words(20, 1), '', ...table(2), ''].join('\n');
    compare(stateOf(doc));
  });

  it('masks a CSV grid as the per-line walk does', () => {
    const csv = ['name,url,note', ...Array.from({ length: 200 }, (_v, i) => `"Item ${i}",https://example.com/${i},"${words(6, i)} C:\\Users\\u\\file.txt mail@example.com"`)].join('\n');
    compare(stateOf(csv, plainSpell.of(true)));
  });

  it('gives nothing for an empty range', () => {
    expect(maskedLines(stateOf(SAMPLE), 5, 4)).toEqual([]);
  });
});
