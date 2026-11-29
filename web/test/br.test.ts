// @vitest-environment happy-dom
// <br> as a line break (ARCHITECTURE.md 5.1): in drawn table cells and in copy as rich text. An escaped \<br>, a code
// span and other tags stay text. Word count and spell check skip the tag.
import { parser, GFM } from '@lezer/markdown';
import { describe, expect, it } from 'vitest';
import { countText, visibleText } from '../src/count';
import { markdownToHtml } from '../src/md/html';
import { fragmentParser } from '../src/md/language';
import { renderInline } from '../src/md/render';
import { isBrTag } from '../src/md/safehtml';
import { syntaxExtensions } from '../src/md/syntax';
import { maskLine, skipSpans } from '../src/spell/prose';

const cell = (text: string) => {
  const div = document.createElement('div');
  div.appendChild(renderInline(text, { dir: null }));
  return div;
};

describe('<br>', () => {
  it('knows the three forms, with attributes, and nothing else', () => {
    for (const yes of ['<br>', '<br/>', '<br />', '<BR>', '<br class="x">', '<br\tdata-a="1" />']) expect([yes, isBrTag(yes)]).toEqual([yes, true]);
    for (const no of ['<b>', '<brx>', '</br>', '<br', 'br', '<br><br>', '<bR >x']) expect([no, isBrTag(no)]).toEqual([no, false]);
  });

  it('breaks a table cell into lines, several times', () => {
    const el = cell('one<br>two<br/>three<br />four');
    expect(el.querySelectorAll('br')).toHaveLength(3);
    expect([...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent)).toEqual(['one', 'two', 'three', 'four']);
    expect(cell('<br>first').querySelectorAll('br')).toHaveLength(1);
    expect(cell('**bold**<br>next').querySelector('strong + br')).not.toBeNull();
  });

  it('keeps an escaped tag, a code span and other tags as text', () => {
    expect(cell('a \\<br> b').querySelector('br')).toBeNull();
    expect(cell('a \\<br> b').textContent).toBe('a <br> b');
    const code = cell('use `<br>` here');
    expect(code.querySelector('br')).toBeNull();
    expect(code.querySelector('code')?.textContent).toBe('<br>');
    // A tag outside the safe subset keeps the cell as text (<b> is in it, see mixedhtml.test.ts).
    const other = cell('a <font>odd</font> b');
    expect(other.querySelector('font, br')).toBeNull();
    expect(other.textContent).toBe('a <font>odd</font> b');
  });

  it('is a real line break in copy as rich text, in a table and in a paragraph', () => {
    const html = markdownToHtml('| A | B |\n| --- | --- |\n| one<br>two | x |\n\nline<br/>next and \\<br> and `<br>`\n');
    expect(html).toContain('<td>one<br>two</td>');
    expect(html).toContain('line<br>next and &lt;br&gt; and <code>&lt;br&gt;</code>');
  });

  it('counts no word and checks no spelling in the tag', () => {
    const text = '| A |\n| --- |\n| one<br>two<br />three |\n';
    expect(countText(visibleText((a, b) => text.slice(a, b), fragmentParser.parse(text), 0, text.length)).words).toBe(4);
    const md = parser.configure([GFM, ...syntaxExtensions]);
    const doc = 'one<br>two<br class="x">three';
    const masked = maskLine(doc, 0, skipSpans(md.parse(doc), 0, doc.length, (a, b) => doc.slice(a, b)));
    expect(masked.replace(/\s+/g, ' ').trim()).toBe('one two three');
  });

  it('spell checks the text of an HTML block, not its tags, entities or scripts (5.1)', () => {
    const md = parser.configure([GFM, ...syntaxExtensions]);
    const mask = (doc: string) => maskLine(doc, 0, skipSpans(md.parse(doc), 0, doc.length, (a, b) => doc.slice(a, b))).replace(/\s+/g, ' ').trim();
    expect(mask('<h2>Gift ideas</h2><p>Some <a href="https://example.com/x">text</a> &amp; more</p>')).toBe('Gift ideas Some text more');
    expect(mask('<p>Words</p><script>var misspeled = 1</script>')).toBe('');
  });
});
