import { describe, expect, it } from 'vitest';
import { markdownToHtml } from '../src/md/html';

describe('Copy as rich text: markdown to HTML (19.6)', () => {
  it('keeps headings, paragraphs and the inline formats', () => {
    expect(markdownToHtml('# Title\n\nSome **bold**, *italic*, ~~gone~~, ==marked== and `code`.')).toBe(
      '<h1>Title</h1><p>Some <strong>bold</strong>, <em>italic</em>, <s>gone</s>, <mark>marked</mark> and <code>code</code>.</p>',
    );
  });

  it('keeps lists, task lists and quotes', () => {
    expect(markdownToHtml('- one\n- two')).toBe('<ul><li><p>one</p></li><li><p>two</p></li></ul>');
    expect(markdownToHtml('1. first\n2. second')).toBe('<ol><li><p>first</p></li><li><p>second</p></li></ol>');
    expect(markdownToHtml('- [x] done\n- [ ] open')).toBe('<ul><li><p>&#9745; done</p></li><li><p>&#9744; open</p></li></ul>');
    expect(markdownToHtml('> quoted')).toBe('<blockquote><p>quoted</p></blockquote>');
  });

  it('keeps links with a safe address only', () => {
    expect(markdownToHtml('[site](https://zettelblock.app)')).toBe('<p><a href="https://zettelblock.app">site</a></p>');
    expect(markdownToHtml('[notes](notes.md)')).toBe('<p><a href="notes.md">notes</a></p>');
    expect(markdownToHtml('[bad](javascript:alert(1))')).not.toContain('href');
  });

  it('escapes text, so HTML in the markdown stays text', () => {
    expect(markdownToHtml('a <b>tag</b> & "quotes"')).not.toContain('<b>');
    expect(markdownToHtml('a <b>tag</b> & "quotes"')).toContain('&amp;');
  });

  it('keeps code blocks, rules and tables', () => {
    expect(markdownToHtml('```js\nlet a = 1 < 2;\n```')).toBe('<pre><code>let a = 1 &lt; 2;</code></pre>');
    expect(markdownToHtml('one\n\n---\n\ntwo')).toBe('<p>one</p><hr><p>two</p>');
    expect(markdownToHtml('| A | B |\n| --- | --- |\n| 1 | 2 |')).toBe('<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>');
  });
});
