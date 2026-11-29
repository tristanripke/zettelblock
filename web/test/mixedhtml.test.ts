// @vitest-environment happy-dom
// HTML inside table cells and markdown paragraphs (ARCHITECTURE.md 5.1). The text is made up. The shape is a table
// whose cells hold whole HTML bodies.
import { describe, expect, it } from 'vitest';
import { hasHtmlTags, markdownToHtml } from '../src/md/html';
import { parseMixedHtml, renderInline } from '../src/md/render';

const BODY =
  '<h2>Ideas for the season</h2><br><p>Looking for a gift? Start with the <a href="https://example.com/shoes/classic">classic shoe</a> and go from there.</p><br><br><h2>For everyone</h2><br><p>Something for <strong>each</strong> person, from <em>small</em> to large.</p>';

const cell = (text: string, html = true) => {
  const div = document.createElement('div');
  div.appendChild(renderInline(text, { dir: null, html }));
  return div;
};

describe('HTML in a table cell', () => {
  it('knows when a text has HTML other than <br>', () => {
    expect(hasHtmlTags('a<br>b<br/>c')).toBe(false);
    expect(hasHtmlTags('a <b>b</b>')).toBe(true);
    expect(hasHtmlTags(BODY)).toBe(true);
    expect(hasHtmlTags('a < b > c')).toBe(false);
  });

  it('renders a whole HTML body: headings, paragraphs, breaks, links and marks', () => {
    const el = cell(BODY);
    const block = el.querySelector('.cm-html-block.is-cell');
    expect(block).not.toBeNull();
    expect(block!.querySelectorAll('h2')).toHaveLength(2);
    expect(block!.querySelectorAll('p')).toHaveLength(2);
    expect(block!.querySelectorAll('br').length).toBeGreaterThanOrEqual(3);
    const link = block!.querySelector<HTMLElement>('.cm-rendered-link');
    expect([link?.dataset.linkKind, link?.dataset.linkTarget, link?.textContent]).toEqual(['url', 'https://example.com/shoes/classic', 'classic shoe']);
    expect(block!.querySelector('p strong')?.textContent).toBe('each');
    expect(el.textContent).not.toMatch(/<\/?(h2|p|a|br|strong)/);
  });

  it('mixes the markdown of a cell with its HTML', () => {
    const el = cell('Plain **bold** and <u>under</u> with [a link](https://example.com/x) and `<b>code</b>`');
    const block = el.querySelector('.cm-html-block.is-cell')!;
    expect(block.querySelector('strong')?.textContent).toBe('bold');
    expect(block.querySelector('u')?.textContent).toBe('under');
    expect(block.querySelector<HTMLElement>('.cm-rendered-link')?.dataset.linkTarget).toBe('https://example.com/x');
    expect(block.querySelector('code')?.textContent).toBe('<b>code</b>');
  });

  it('keeps a cell with any other element, or with Render HTML off, as its text', () => {
    for (const text of ['<p>x</p><script>alert(1)</script>', '<div>x</div>', 'a <font color="red">b</font>']) {
      const el = cell(text);
      expect([text, !!el.querySelector('.cm-html-block'), el.textContent]).toEqual([text, false, text]);
    }
    const off = cell(BODY, false);
    expect(off.querySelector('.cm-html-block, br, h2')).toBeNull();
    expect(off.textContent).toBe(BODY);
  });

  it('drops event handlers, styles and other schemes inside a cell', () => {
    const el = cell('<p onclick="alert(1)" style="color:red">x <a href="javascript:alert(2)">bad</a> <a href="https://ok.example">ok</a></p>');
    expect(el.innerHTML).not.toMatch(/onclick|style=|javascript|alert/);
    expect([...el.querySelectorAll<HTMLElement>('[data-link-target]')].map((l) => l.dataset.linkTarget)).toEqual(['https://ok.example']);
  });

  it('copies a table with HTML cells as rich text with the formatting', () => {
    const html = markdownToHtml(`| EN | DE |\n| --- | --- |\n| ${BODY} | Plain **bold** <u>u</u> |\n`);
    expect(html).toContain('<td><h2>Ideas for the season</h2><br><p>Looking for a gift? Start with the <a href="https://example.com/shoes/classic">classic shoe</a>');
    expect(html).toContain('<td>Plain <strong>bold</strong> <u>u</u></td>');
  });

  it('reads a markdown paragraph with HTML tags through the same subset', () => {
    const model = parseMixedHtml('A line with <b>bold</b> and *em*', null);
    expect(model).not.toBeNull();
    expect(markdownToHtml('A line with <b>bold</b> and *em*\n')).toBe('<p>A line with <b>bold</b> and <em>em</em></p>');
  });
});
