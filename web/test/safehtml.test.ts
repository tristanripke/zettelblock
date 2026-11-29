// @vitest-environment happy-dom
// The safe HTML subset (ARCHITECTURE.md 5.1): an allowlist of formatting elements and images, the URL rules of
// markdown links and images, and a block with anything else that stays its source.
import { describe, expect, it } from 'vitest';
import { buildSafeHtml, parseSafeHtml, safeHtmlString, safeImageUrl, safeLink, type SafeImage, type SafeNode } from '../src/md/safehtml';
import { setFileUrlBase, setPathStyle } from '../src/paths';

setPathStyle('linux');
setFileUrlBase('zettelblockfile://localhost/');
const dir = '/home/u/notes';
const local = (p: string) => `zettelblockfile://localhost/${encodeURIComponent(p)}`;
const all = (list: readonly SafeNode[]): SafeNode[] => list.flatMap((n) => [n, ...(n.kind === 'el' ? all(n.children) : [])]);
const images = (src: string) => all(parseSafeHtml(src, dir) ?? []).filter((n): n is SafeImage => n.kind === 'image');
const build = (src: string) =>
  buildSafeHtml(parseSafeHtml(src, dir)!, (s, part) => {
    const img = document.createElement('img');
    img.src = s;
    img.alt = part.alt;
    return img;
  });

describe('the safe HTML subset: images', () => {
  it('reads an image with a local relative path, alt and a size', () => {
    expect(images('<img src="assets/a.svg" alt="Zettelblock" width="320" height="80">')).toEqual([
      { kind: 'image', light: local('/home/u/notes/assets/a.svg'), dark: local('/home/u/notes/assets/a.svg'), alt: 'Zettelblock', width: 320, height: 80 },
    ]);
  });

  it('chooses the images of a <picture> by the theme, with the <img> as the other one', () => {
    const [img] = images('<picture><source media="(prefers-color-scheme: dark)" srcset="hero-dark.svg 2x"><img src="hero-light.svg" alt="Z"></picture>');
    expect([img.light, img.dark]).toEqual([local('/home/u/notes/hero-light.svg'), local('/home/u/notes/hero-dark.svg')]);
    const [data] = images('<picture><source media="(prefers-color-scheme: dark)" srcset="data:image/svg+xml,%3Csvg%3E, other.svg 2x"><img src="x.svg"></picture>');
    expect(data.dark).toBe('data:image/svg+xml,%3Csvg%3E');
    const [plain] = images('<picture><source media="(min-width: 800px)" srcset="wide.svg"><img src="x.svg"></picture>');
    expect([plain.light, plain.dark]).toEqual([local('/home/u/notes/x.svg'), local('/home/u/notes/x.svg')]);
  });

  it('follows the URL rules of markdown images, and drops other schemes', () => {
    expect(safeImageUrl(dir, 'https://example.com/a.png')).toBe('https://example.com/a.png');
    expect(safeImageUrl(dir, 'data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'vbscript:x', 'data:text/html,<script>x</script>', 'blob:x', '']) expect(safeImageUrl(dir, bad)).toBeNull();
  });

  it('renders both images of a <picture>, a link around an image, and an image with no allowed source as its alt', () => {
    const el = build('<p align="center"><a href="https://x.example"><img src="b.svg"></a></p><picture><source media="(prefers-color-scheme: dark)" srcset="d.svg"><img src="l.svg"></picture><img src="javascript:x" alt="Gone">');
    expect(el.querySelector('p.is-center .cm-html-image.is-link')?.getAttribute('data-link-target')).toBe('https://x.example');
    expect([...el.querySelectorAll('picture, img')].length).toBe(3);
    expect(el.querySelector('.cm-image-missing')?.textContent).toBe('Gone');
  });
});

describe('the safe HTML subset: basic formatting', () => {
  it('keeps headings, paragraphs, breaks, links, lists, quotes, code and inline marks', () => {
    const src =
      '<h2>Title</h2><br><p>Some <strong>bold</strong>, <b>b</b>, <em>em</em>, <i>i</i>, <u>u</u>, <s>s</s>, <del>del</del>, <code>c</code>, <sub>2</sub>, <sup>3</sup>, <kbd>K</kbd> and <span>span</span> with <a href="https://example.com/a">a link</a>.</p>' +
      '<ul><li>one</li><li>two</li></ul><ol><li>first</li></ol><blockquote>quoted</blockquote><hr><pre>  kept   space</pre><h1>H1</h1><h6>H6</h6>';
    const el = build(src);
    for (const tag of ['h2', 'br', 'p', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'code', 'sub', 'sup', 'kbd', 'span', 'ul', 'ol', 'li', 'blockquote', 'hr', 'pre', 'h1', 'h6']) {
      expect([tag, !!el.querySelector(tag)]).toEqual([tag, true]);
    }
    const link = el.querySelector<HTMLElement>('.cm-rendered-link');
    expect([link?.dataset.linkKind, link?.dataset.linkTarget, link?.textContent]).toEqual(['url', 'https://example.com/a', 'a link']);
    expect(el.querySelector('pre')?.textContent).toBe('  kept   space');
    expect(el.querySelector('a')).toBeNull();
  });

  it('opens http, https, mailto and relative links as markdown links do, and keeps other schemes as text', () => {
    expect(safeLink('https://example.com')).toEqual({ kind: 'url', target: 'https://example.com' });
    expect(safeLink('mailto:a@b.example')?.target).toBe('mailto:a@b.example');
    expect(safeLink('docs/x.md')).toEqual({ kind: 'file', target: 'docs/x.md' });
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'vbscript:x', '']) expect([bad, safeLink(bad)]).toEqual([bad, null]);
    const el = build('<p><a href="javascript:alert(1)">click</a></p>');
    expect(el.querySelector('[data-link-target]')).toBeNull();
    expect(el.textContent).toBe('click');
  });

  it('keeps a block with any other element as its source', () => {
    for (const src of [
      '<div><p>x</p></div>',
      '<p>x</p><script>alert(1)</script>',
      '<style>p{}</style><p>x</p>',
      '<iframe src="x"></iframe>',
      '<form><input></form>',
      '<p>a <unknown-tag>b</unknown-tag></p>',
      '<table><tr><td>x</td></tr></table>',
      '<details><summary>More</summary>x</details>',
      '<p>   </p>',
      '<!-- only a comment -->',
    ]) {
      expect([src, parseSafeHtml(src, dir)]).toEqual([src, null]);
    }
  });

  it('builds fresh elements: no event handler, style, class, id or target of the source', () => {
    const el = build('<h2 style="color:red" class="evil" id="x" onclick="alert(1)">T</h2><p onmouseover="alert(2)"><a href="https://x.example" target="_blank" onclick="alert(3)">l</a> <img src="a.svg" onerror="alert(4)" style="position:fixed" alt="A"></p>');
    for (const node of [el, ...el.querySelectorAll('*')]) {
      for (const attr of node.getAttributeNames()) expect(['class', 'src', 'alt', 'data-link-kind', 'data-link-target']).toContain(attr);
    }
    expect(el.innerHTML).not.toMatch(/\s(on\w+|style|target|id)=|evil|alert/);
  });

  it('writes the same formatting for copy as rich text, escaped, with only web links as links', () => {
    const html = safeHtmlString(parseSafeHtml('<h2>A &amp; B</h2><p>x <b>y</b><br><a href="https://e.example/?a=1&amp;b=2">w</a> <a href="docs/x.md">f</a> <img src="a.svg" alt="pic"></p>', dir)!);
    expect(html).toBe('<h2>A &amp; B</h2><p>x <b>y</b><br><a href="https://e.example/?a=1&amp;b=2">w</a> f pic</p>');
  });
});
