// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { htmlToMarkdown, htmlToPlainText } from '../src/md/fromhtml';

// A clipboard with HTML but no text (19.6): the menu Paste and Paste as plain text use this text.
describe('htmlToPlainText', () => {
  it('ends a line at each block and <br>, and drops scripts and styles', () => {
    expect(htmlToPlainText('<h2>Title</h2><p>One <b>two</b><br>three</p><ul><li>a</li><li>b</li></ul><script>x()</script><style>p{}</style>')).toBe(
      'Title\nOne two\nthree\na\nb',
    );
  });

  it('puts a tab between the cells of a row', () => {
    expect(htmlToPlainText('<table><tr><th>Name</th><th>City</th></tr><tr><td>Ada</td><td>London</td></tr></table>')).toBe('Name\tCity\nAda\tLondon');
  });

  it('keeps an empty clipboard empty', () => {
    expect(htmlToPlainText('')).toBe('');
    expect(htmlToPlainText('<p>  </p>')).toBe('');
  });
});

// Clipboard samples in the shape that the programs put on the clipboard (CF_HTML on Windows, the
// text/html flavor elsewhere), cut down to what matters.

const CHROME_PAGE = `<html><body>
<!--StartFragment--><h2 id="intro" onclick="steal()">Getting started</h2>
<p>Read the <a href="https://zettelblock.app/docs?utm_source=x" data-track="1">docs</a> and the <a href="/relative/page">local page</a>.</p>
<p>Some <strong>bold</strong>, <em>italic</em> and <del>old</del> text with <code>npm run build</code>.</p>
<script>alert('x')</script><style>p{color:red}</style>
<ul><li>One</li><li>Two<ul><li>Two A</li></ul></li></ul>
<ol start="3"><li>Three</li><li>Four</li></ol>
<blockquote><p>A quote.</p></blockquote>
<p><img src="https://zettelblock.app/logo.png" alt="Logo"> <img src="data:image/png;base64,AAAA" alt="Inline"></p>
<!--EndFragment--></body></html>`;

const GOOGLE_DOCS = `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1234"><p dir="ltr" style="line-height:1.38;margin-top:0pt;"><span style="font-size:11pt;font-family:Arial;font-weight:700;">Bold words</span><span style="font-size:11pt;font-family:Arial;font-weight:400;"> then plain </span><span style="font-size:11pt;font-family:Arial;font-weight:400;font-style:italic;">and italic</span></p><ul style="margin-top:0;"><li dir="ltr" style="list-style-type:disc;"><p dir="ltr" role="presentation"><span style="font-weight:400;">First</span></p></li><li dir="ltr" style="list-style-type:disc;"><p dir="ltr" role="presentation"><span style="font-weight:400;">Second</span></p></li></ul></b><br class="Apple-interchange-newline">`;

const WORD = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p.MsoNormal{margin:0cm;font-family:Calibri}</style></head>
<body lang=EN-US><!--StartFragment--><p class=MsoNormal><b><span lang=EN-US>Report</span></b><span lang=EN-US> for <i>March</i><o:p></o:p></span></p>
<p class=MsoNormal><span lang=EN-US style='text-decoration:line-through'>dropped</span><o:p></o:p></p><!--EndFragment--></body></html>`;

const EMAIL = `<div dir="ltr">Hi <b>there</b>,<div><br></div><div>See <a href="https://example.com/x?utm_source=mail" target="_blank">this page</a>.</div></div>`;

const CODE_EDITOR = `<div style="color: #d4d4d4;background-color: #1e1e1e;font-family: Consolas;white-space: pre;"><div><span style="color: #569cd6;">const</span><span style="color: #d4d4d4;"> a = b * c_d;</span></div></div>`;

const GITHUB = `<div class="markdown-body"><div class="highlight highlight-source-js"><pre class="notranslate"><code class="language-js">let x = 1;
const y = \`a\`;</code></pre></div>
<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" checked="" disabled=""> Done</li><li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled=""> Open</li></ul></div>`;

describe('formatted paste: HTML to markdown (19.6)', () => {
  it('turns a web page fragment into markdown and drops scripts, styles and attributes', () => {
    const md = htmlToMarkdown(CHROME_PAGE)!;
    expect(md).toContain('## Getting started');
    expect(md).toContain('Read the [docs](https://zettelblock.app/docs?utm_source=x) and the local page.');
    expect(md).toContain('Some **bold**, *italic* and ~~old~~ text with `npm run build`.');
    expect(md).toContain('- One\n- Two\n  - Two A');
    expect(md).toContain('3. Three\n4. Four');
    expect(md).toContain('> A quote.');
    expect(md).toContain('![Logo](https://zettelblock.app/logo.png) Inline');
    expect(md).not.toMatch(/alert|steal|color:red|data:|onclick|data-track/);
  });

  it('reads the styles of Google Docs, including its normal-weight wrapper', () => {
    expect(htmlToMarkdown(GOOGLE_DOCS)).toBe('**Bold words** then plain *and italic*\n\n- First\n- Second');
  });

  it('keeps the formats of Word and drops its CSS', () => {
    const md = htmlToMarkdown(WORD)!;
    expect(md).toBe('**Report** for *March*\n\n~~dropped~~');
  });

  it('keeps the formats and links of an email', () => {
    expect(htmlToMarkdown(EMAIL)).toBe('Hi **there**,\n\nSee [this page](https://example.com/x?utm_source=mail).');
  });

  it('leaves code from a code editor to the plain text paste', () => {
    expect(htmlToMarkdown(CODE_EDITOR)).toBeNull();
  });

  it('keeps code blocks with their language, and task lists', () => {
    const md = htmlToMarkdown(GITHUB)!;
    expect(md).toContain('```js\nlet x = 1;\nconst y = `a`;\n```');
    expect(md).toContain('- [x] Done\n- [ ] Open');
  });

  it('makes a simple table a GFM table, and a table with merged cells plain rows', () => {
    expect(htmlToMarkdown('<table><tr><th>Name</th><th>Size</th></tr><tr><td>a|b</td><td><b>2</b></td></tr></table>')).toBe(
      '| Name | Size |\n| --- | --- |\n| a\\|b | **2** |',
    );
    expect(htmlToMarkdown('<table><tr><td colspan="2"><b>Total</b></td></tr><tr><td>1</td><td>2</td></tr></table>')).toBe('**Total**\n\n1 2');
  });

  it('escapes markdown characters in plain text, so the text stays text', () => {
    expect(htmlToMarkdown('<p><b>Note</b></p><p>1. not a list, *no star*, [no link], # no heading</p>')).toBe(
      '**Note**\n\n1\\. not a list, \\*no star\\*, \\[no link\\], # no heading',
    );
    expect(htmlToMarkdown('<p><b>x</b> snake_case stays, _this_ does not</p>')).toBe('**x** snake_case stays, \\_this\\_ does not');
  });

  it('keeps only safe link and image addresses', () => {
    expect(htmlToMarkdown('<p><a href="javascript:alert(1)">bad</a> <a href="mailto:a@b.c">mail</a></p>')).toBe('bad [mail](mailto:a@b.c)');
    expect(htmlToMarkdown('<p><b>x</b><img src="javascript:alert(1)" alt="bad"></p>')).toBe('**x**bad');
  });

  it('gives nothing for plain HTML, so the plain text is pasted', () => {
    expect(htmlToMarkdown('<span>just text</span>')).toBeNull();
    expect(htmlToMarkdown('')).toBeNull();
  });
});
