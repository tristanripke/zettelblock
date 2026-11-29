import { describe, expect, it } from 'vitest';
import { addCounts, cellText, countLine, countText, visibleText, type CountLabels } from '../src/count';
import { fragmentParser } from '../src/md/language';

const md = (text: string, from = 0, to = text.length) => visibleText((a, b) => text.slice(a, b), fragmentParser.parse(text), from, to);
const words = (text: string) => countText(md(text)).words;

describe('countText', () => {
  it('counts words between spaces, and characters with and without spaces', () => {
    expect(countText('Hello world')).toEqual({ words: 2, chars: 11, charsNoSpaces: 10 });
    expect(countText('')).toEqual({ words: 0, chars: 0, charsNoSpaces: 0 });
  });

  it('counts a run of spaces as one, and no spaces at the line ends or line breaks', () => {
    expect(countText('  a   b  \n\n c ')).toEqual({ words: 3, chars: 4, charsNoSpaces: 3 });
    expect(countText('a\tb\r\nc')).toEqual({ words: 3, chars: 4, charsNoSpaces: 3 });
  });

  it('counts a word with a hyphen or an apostrophe once, and punctuation alone as no word', () => {
    expect(countText("well-known, don't").words).toBe(2);
    expect(countText('- | * 42')).toEqual({ words: 1, chars: 8, charsNoSpaces: 5 });
    expect(countText('Grüße aus Köln').words).toBe(3);
  });

  it('counts each Chinese or Japanese character as a word, and a surrogate pair as one character', () => {
    expect(countText('これはペンです。').words).toBe(7);
    expect(countText('日本語text').words).toBe(4);
    expect(countText('ok 😀')).toEqual({ words: 1, chars: 4, charsNoSpaces: 3 });
  });

  it('gives the same sum for two line ranges as for the whole text', () => {
    const a = 'First line  with   words\n\n';
    const b = 'second, line. 日本\n  end ';
    expect(addCounts(countText(a), countText(b))).toEqual(countText(a + b));
  });

  it('counts a large text in time that grows in step with its length', { timeout: 60_000 }, () => {
    const line = 'The quick brown fox jumps over the lazy dog, again and again.\n';
    expect(countText(line.repeat(80_000)).words).toBe(12 * 80_000);
    // The fastest of five runs of each size, the two sizes in turn, so a busy moment of the machine slows both alike
    // and the fastest run of each comes from a quiet moment.
    const small = line.repeat(20_000);
    const large = line.repeat(80_000);
    const time = (text: string) => {
      const t0 = performance.now();
      countText(text);
      return performance.now() - t0;
    };
    let bestSmall = Infinity;
    let bestLarge = Infinity;
    for (let run = 0; run < 5; run++) {
      bestSmall = Math.min(bestSmall, time(small));
      bestLarge = Math.min(bestLarge, time(large));
    }
    // Four times the text takes about four times as long for a linear count (4.0 to 4.6 under full load), and about
    // sixteen times for a count that grows with the square of the lines, the words or the characters. A count with
    // a quadratic part beside the linear one lands at 7 to 10.
    expect(bestLarge / bestSmall).toBeLessThan(6);
  });
});

describe('visibleText of the markdown view', () => {
  it('leaves out the marks, the link address, the image, the fence and the info string', () => {
    const doc = [
      '# Title',
      '',
      'Some **bold** and *it* text with a [link](https://x.example "t").',
      '',
      '- [ ] task one',
      '> quote',
      '',
      '| a | b |',
      '|---|---|',
      '| c | d |',
      '',
      '![img](p.png)',
      '',
      '```js',
      'code here',
      '```',
    ].join('\n');
    expect(words(doc)).toBe(18);
    expect(md('Some **bold** text')).toBe('Some bold text');
    expect(countText(md('a [link](https://x.example) b'))).toEqual({ words: 3, chars: 8, charsNoSpaces: 6 });
  });

  it('keeps a mark inside a word one word, and the cells of a table apart', () => {
    expect(words('a**b**c')).toBe(1);
    expect(words('|a|b|\n|-|-|\n|c|d|')).toBe(4);
  });

  it('shows an escaped character, the alias of a wikilink, and the address of a bare link', () => {
    expect(md('\\*not\\* emphasis')).toBe('*not* emphasis');
    expect(md('See [[Page|the alias]].')).toBe('See the alias.');
    expect(md('See [[Page#Part]].')).toBe('See Page > Part.');
    expect(words('Go to https://zettelblock.app now')).toBe(4);
    expect(words('Mail <hello@zettelblock.app> today')).toBe(3);
  });

  it('leaves out frontmatter, math, comments, rules, link definitions and the callout type', () => {
    expect(words('---\ntitle: x\n---\nText')).toBe(1);
    expect(words('Area $a^2 + b^2$ here\n\n$$\nx = y\n$$')).toBe(2);
    expect(words('One <!-- hidden words --> two\n\n---\n\n[ref]: https://x.example')).toBe(2);
    expect(countText(md('> [!note] Title\n> body'))).toEqual({ words: 2, chars: 9, charsNoSpaces: 9 });
    expect(countText(md('> [!tip]- Folded\n\n> Plain [quote](https://x.example)'))).toEqual({ words: 3, chars: 17, charsNoSpaces: 16 });
    expect(words('<div class="box">\n<b>Boxed</b> text\n</div>')).toBe(2);
  });

  it('counts only the range, also when it cuts a link or a mark', () => {
    const doc = 'Start **bold words** and [the link](https://x.example) end';
    const from = doc.indexOf('words');
    const to = doc.indexOf('link') + 4;
    expect(md(doc, from, to)).toBe('words and the link');
    expect(md(doc, 0, 8)).toBe('Start ');
  });

  it('keeps the raw text after the end of the syntax tree', () => {
    const text = '**a** b';
    const tree = fragmentParser.parse('**a**');
    expect(visibleText((a, b) => text.slice(a, b), tree, 0, text.length)).toBe('a b');
  });
});

describe('the count line', () => {
  const labels: CountLabels = {
    words: (n, s) => `${s} ${n === 1 ? 'word' : 'words'}`,
    characters: (n, s) => `${s} ${n === 1 ? 'character' : 'characters'}`,
    wordsOf: (sel, n, s) => `${sel} of ${s} ${n === 1 ? 'word' : 'words'}`,
    charactersOf: (sel, n, s) => `${sel} of ${s} ${n === 1 ? 'character' : 'characters'}`,
  };
  const en = new Intl.NumberFormat('en');
  const de = new Intl.NumberFormat('de');

  it('shows the totals, and the selection out of the totals, with the separators of the language', () => {
    expect(countLine({ words: 1234, chars: 7890, charsNoSpaces: 6000 }, null, (n) => en.format(n), labels)).toBe('1,234 words, 7,890 characters');
    expect(countLine({ words: 1234, chars: 7890, charsNoSpaces: 6000 }, { words: 120, chars: 640, charsNoSpaces: 520 }, (n) => en.format(n), labels)).toBe(
      '120 of 1,234 words, 640 of 7,890 characters',
    );
    expect(countLine({ words: 1, chars: 1, charsNoSpaces: 1 }, null, (n) => en.format(n), labels)).toBe('1 word, 1 character');
    expect(countLine({ words: 1234, chars: 7890, charsNoSpaces: 6000 }, null, (n) => de.format(n), labels)).toBe('1.234 words, 7.890 characters');
  });

  it('joins the cells of a table view with spaces', () => {
    expect(countText(cellText([['Name', 'City'], ['Ada Lovelace', 'London']]))).toEqual({ words: 5, chars: 28, charsNoSpaces: 25 });
  });
});
