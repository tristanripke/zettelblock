import { parser, GFM } from '@lezer/markdown';
import { describe, expect, it } from 'vitest';
import { syntaxExtensions } from '../src/md/syntax';
import { errorSpans, hasWords, maskLine, skipSpans, SpellBook } from '../src/spell/prose';

const md = parser.configure([GFM, ...syntaxExtensions]);

/** The masked text of each line of a document. */
function masked(doc: string): string[] {
  const tree = md.parse(doc);
  const out: string[] = [];
  let from = 0;
  for (const text of doc.split('\n')) {
    const to = from + text.length;
    out.push(maskLine(text, from, skipSpans(tree, from, to, (a, b) => doc.slice(a, b))));
    from = to + 1;
  }
  return out;
}

describe('prose masking', () => {
  it('keeps prose and the line length', () => {
    const [line] = masked('Hello wrold, this is prose.');
    expect(line).toBe('Hello wrold, this is prose.');
  });

  it('blanks inline code, math, URLs, and HTML', () => {
    const doc = 'Use `cnst x` and $\\alpha$ at https://exmple.com <span>tagg</span> ok';
    const [line] = masked(doc);
    expect(line.length).toBe(doc.length);
    expect(line).not.toContain('cnst');
    expect(line).not.toContain('alpha');
    expect(line).not.toContain('exmple');
    expect(line).not.toContain('span');
    expect(line).toContain('Use');
    expect(line).toContain('tagg');
    expect(line).toContain(' ok');
  });

  it('keeps a link label and blanks its target', () => {
    const [line] = masked('See [the lable](https://targt.example/pth "titel") now');
    expect(line).toContain('the lable');
    expect(line).not.toContain('targt');
    expect(line).not.toContain('titel');
  });

  it('keeps only the alias of a wikilink', () => {
    const [a, b] = masked('Open [[Some Notte|my alyas]] here\nand [[Targett]] there');
    expect(a).not.toContain('Notte');
    expect(a).toContain('my alyas');
    expect(b).not.toContain('Targett');
    expect(b).toContain('there');
  });

  it('blanks fenced code, frontmatter, and math blocks', () => {
    const doc = '---\ntitel: Foo\n---\n\nText\n\n```js\nconst wrng = 1;\n```\n\n$$\nx = yy\n$$';
    const lines = masked(doc);
    expect(lines[1].trim()).toBe('');
    expect(lines[4]).toBe('Text');
    expect(lines[7].trim()).toBe('');
    expect(lines[11].trim()).toBe('');
  });

  it('blanks tags', () => {
    const [line] = masked('A note #projekt/blatt about stuff');
    expect(line).not.toContain('projekt');
    expect(line).toContain('about stuff');
  });

  it('checks the prose in table cells and maps offsets to the cell text', () => {
    const doc = '| Naem | Note |\n| --- | --- |\n| `cde` | Somthing **bold** |';
    const lines = masked(doc);
    expect(lines[0]).toContain('Naem');
    expect(lines[2]).not.toContain('cde');
    const start = lines[2].indexOf('Somthing');
    const lineFrom = doc.lastIndexOf('\n') + 1;
    const [span] = errorSpans(lineFrom, [{ start, length: 8 }]);
    expect(doc.slice(span.from, span.to)).toBe('Somthing');
  });

  it('keeps UTF-16 offsets after an emoji', () => {
    const doc = 'Smile \u{1F600} wrold';
    const [line] = masked(doc);
    const start = line.indexOf('wrold');
    expect(start).toBe(9);
    const [span] = errorSpans(0, [{ start, length: 5 }]);
    expect(doc.slice(span.from, span.to)).toBe('wrold');
  });

  it('knows when a line has words', () => {
    expect(hasWords('   | --- |  ')).toBe(false);
    expect(hasWords('  ok ')).toBe(true);
  });
});

describe('SpellBook', () => {
  it('sends each unknown text once', () => {
    const book = new SpellBook();
    const chunks = book.chunks(['one text', 'one text', '   ', 'two']);
    expect(chunks.map((c) => c.text)).toEqual(['one text', 'two']);
    expect(book.chunks(['one text'])).toEqual([]);
  });

  it('keeps results for each text and filters bad offsets', () => {
    const book = new SpellBook();
    const chunks = book.chunks(['a wrold']);
    book.open('r1', chunks);
    const n = book.accept('r1', [{ id: chunks[0].id, errors: [{ start: 2, length: 5 }, { start: 6, length: 9 }] }]);
    expect(n).toBe(1);
    expect(book.errors('a wrold')).toEqual([{ start: 2, length: 5 }]);
    expect(book.chunks(['a wrold'])).toEqual([]);
  });

  it('drops results from before a reset (stale)', () => {
    const book = new SpellBook();
    const chunks = book.chunks(['old text']);
    book.open('r1', chunks);
    book.reset();
    expect(book.accept('r1', [{ id: chunks[0].id, errors: [{ start: 0, length: 3 }] }])).toBe(0);
    expect(book.errors('old text')).toBeUndefined();
  });

  it('drops results for unknown chunk ids', () => {
    const book = new SpellBook();
    expect(book.accept('rX', [{ id: 'nope', errors: [] }])).toBe(0);
  });

  it('can send a text again when a result leaves it out', () => {
    const book = new SpellBook();
    const chunks = book.chunks(['startup text']);
    book.open('r1', chunks);
    // During the Shell start, a request can get an empty result.
    expect(book.accept('r1', [])).toBe(0);
    expect(book.chunks(['startup text']).length).toBe(1);
  });
});
