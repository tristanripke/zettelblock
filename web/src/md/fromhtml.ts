// Formatted paste (ARCHITECTURE.md 19.6): HTML from a web page,
// an email or a word processor becomes markdown. Bold, italic, strikethrough, highlight, links, lists
// (nested, task lists), headings, quotes, inline code, code blocks, rules, and simple tables. Everything
// else becomes plain text.
//
// Safety: the HTML is parsed into an inert document (DOMParser runs no script and loads no image). Only
// the text and a few tags count. Scripts, styles, forms and media go, and no attribute survives except a
// link address (absolute http, https or mailto) and an image source (http or https). A relative link
// stays as text, and an image from a data blob becomes its alt text.
import { absoluteHref } from './safeurl';

const SKIP = new Set([
  'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'META', 'LINK', 'TITLE', 'IFRAME', 'FRAME', 'OBJECT', 'EMBED',
  'SVG', 'CANVAS', 'FORM', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'AUDIO', 'VIDEO', 'MAP', 'DIALOG',
]);
const BLOCK = new Set([
  'P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'NAV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR', 'DL', 'DT', 'DD', 'FIGURE', 'FIGCAPTION', 'ADDRESS', 'CENTER',
]);
const BLOCK_SELECTOR = [...BLOCK].map((t) => t.toLowerCase()).join(', ');
/** Elements that show that the HTML carries formatting. Without them, the plain text is the better paste. */
const SIGNAL = 'strong, b, em, i, s, strike, del, mark, a[href], h1, h2, h3, h4, h5, h6, ul, ol, blockquote, pre, code, table, img, hr';

interface Ctx {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  mark: boolean;
}
const NONE: Ctx = { bold: false, italic: false, strike: false, mark: false };

/** Plain text that stays text in markdown: the syntax characters get a backslash. */
function escapeText(s: string): string {
  return s
    .replace(/([\\`*[\]])/g, '\\$1')
    .replace(/(^|[^\p{L}\p{N}])_|_(?=[^\p{L}\p{N}]|$)/gu, (m) => m.replace('_', '\\_'))
    .replace(/~~/g, '\\~\\~')
    .replace(/==/g, '\\=\\=')
    .replace(/</g, '\\<');
}

/** A line that would start a heading, a quote, or a list gets a backslash before its mark. */
function escapeLineStarts(block: string): string {
  return block
    .split('\n')
    .map((l) => l.replace(/^(\s*)([#>+-])(?=\s|$)/, '$1\\$2').replace(/^(\s*\d+)([.)])(?=\s)/, '$1\\$2'))
    .join('\n');
}

/** Wrap text in marks. Spaces at the ends go outside, and empty text gets no marks. */
function wrap(content: string, mark: string): string {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(content)!;
  return m[2] ? `${m[1]}${mark}${m[2]}${mark}${m[3]}` : content;
}

/** Inline code with a fence longer than any run of backticks in it. */
function codeSpan(text: string): string {
  const code = text.replace(/\s+/g, ' ');
  if (!code.trim()) return '';
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((r) => r.length));
  const fence = '`'.repeat(longest + 1);
  const pad = code.startsWith('`') || code.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${code}${pad}${fence}`;
}

/** A link address for markdown: angle brackets when it has spaces or parentheses. */
function mdUrl(url: string): string {
  return /[\s()<>]/.test(url) ? `<${url.replace(/[<>]/g, (c) => encodeURIComponent(c))}>` : url;
}

/** The formats of an element: its tag, or its inline style (Google Docs and Word use styles). */
function formatsOf(el: Element): Partial<Ctx> {
  const tag = el.tagName;
  const style = (el.getAttribute('style') ?? '').toLowerCase();
  const weight = /font-weight\s*:\s*([a-z0-9]+)/.exec(style)?.[1];
  const heavy = weight === 'bold' || weight === 'bolder' || (weight !== undefined && Number(weight) >= 600);
  const light = weight === 'normal' || weight === 'lighter' || (weight !== undefined && Number(weight) > 0 && Number(weight) < 600);
  const out: Partial<Ctx> = {};
  if (tag === 'B' || tag === 'STRONG') out.bold = !light;
  else if (heavy) out.bold = true;
  if (tag === 'I' || tag === 'EM' || tag === 'CITE' || tag === 'VAR') out.italic = !/font-style\s*:\s*normal/.test(style);
  else if (/font-style\s*:\s*italic/.test(style)) out.italic = true;
  if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL' || /text-decoration[^;]*line-through/.test(style)) out.strike = true;
  if (tag === 'MARK') out.mark = true;
  return out;
}

/**
 * The context inside an element. A format that the element turns on is marked where the text is (the
 * inline pass adds the marks). A <b> with font-weight normal turns bold off.
 */
function withFormats(ctx: Ctx, f: Partial<Ctx>): Ctx {
  return { ...ctx, ...(f.bold === false ? { bold: false } : {}) };
}

function inlineOf(el: Node, ctx: Ctx): string {
  let out = '';
  for (const child of Array.from(el.childNodes)) out += inlineNode(child, ctx);
  return out;
}

function inlineNode(n: Node, ctx: Ctx): string {
  if (n.nodeType === 3) return escapeText((n.nodeValue ?? '').replace(/\s+/g, ' '));
  if (n.nodeType !== 1) return '';
  const el = n as Element;
  const tag = el.tagName;
  if (SKIP.has(tag)) return '';
  if (tag === 'BR') return '\\\n';
  if (tag === 'IMG') {
    const src = absoluteHref(el.getAttribute('src') ?? '');
    const alt = escapeText((el.getAttribute('alt') ?? '').replace(/\s+/g, ' ').trim());
    return src && /^https?:/i.test(src) ? `![${alt}](${mdUrl(src)})` : alt;
  }
  if (tag === 'CODE' || tag === 'KBD' || tag === 'SAMP' || tag === 'TT') return codeSpan(el.textContent ?? '');
  if (tag === 'A') {
    const label = inlineOf(el, ctx);
    const href = absoluteHref(el.getAttribute('href') ?? '');
    return href && label.trim() ? `[${label.trim()}](${mdUrl(href)})` : label;
  }
  const f = formatsOf(el);
  const next: Ctx = {
    bold: ctx.bold || !!f.bold,
    italic: ctx.italic || !!f.italic,
    strike: ctx.strike || !!f.strike,
    mark: ctx.mark || !!f.mark,
  };
  // A <b> with font-weight normal (the wrapper of Google Docs) ends bold for its content.
  if (f.bold === false) next.bold = false;
  let content = inlineOf(el, next);
  if (BLOCK.has(tag)) content = ` ${content} `;
  if (next.mark && !ctx.mark) content = wrap(content, '==');
  if (next.strike && !ctx.strike) content = wrap(content, '~~');
  if (next.italic && !ctx.italic) content = wrap(content, '*');
  if (next.bold && !ctx.bold) content = wrap(content, '**');
  return content;
}

/** The markdown blocks of the children of an element: runs of inline content become paragraphs. */
function blocksOf(parent: Element, ctx: Ctx): string[] {
  const out: string[] = [];
  let buf = '';
  const flush = () => {
    let lines = buf.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim());
    // A hard break (a line that ends in a backslash) at the start or the end of a paragraph means
    // nothing there: an empty <div><br></div> of an email, the last <br> of Google Docs.
    const bare = (l: string) => l === '' || l === '\\';
    while (lines.length && bare(lines[0])) lines.shift();
    while (lines.length && bare(lines[lines.length - 1])) lines.pop();
    if (lines.length) lines[lines.length - 1] = lines[lines.length - 1].replace(/\\$/, '').trimEnd();
    lines = lines.filter((l, i) => !(l === '\\' && bare(lines[i - 1] ?? '')));
    const text = lines.join('\n').trim();
    if (text) out.push(escapeLineStarts(text));
    buf = '';
  };
  for (const child of Array.from(parent.childNodes)) {
    const el = child.nodeType === 1 ? (child as Element) : null;
    if (el && BLOCK.has(el.tagName)) {
      flush();
      out.push(...block(el, ctx));
    } else if (el && !SKIP.has(el.tagName) && el.querySelector(BLOCK_SELECTOR)) {
      // An inline element around blocks (Google Docs wraps the whole document in a <b>): its blocks
      // stay blocks, with its formats.
      flush();
      out.push(...blocksOf(el, withFormats(ctx, formatsOf(el))));
    } else buf += inlineNode(child, ctx);
  }
  flush();
  return out.filter((b) => b.trim() !== '');
}

function block(el: Element, ctx: Ctx): string[] {
  const tag = el.tagName;
  const heading = /^H([1-6])$/.exec(tag);
  if (heading) {
    const text = inlineOf(el, ctx).replace(/\s+/g, ' ').trim();
    return text ? [`${'#'.repeat(Number(heading[1]))} ${text}`] : [];
  }
  switch (tag) {
    case 'BLOCKQUOTE': {
      const inner = blocksOf(el, ctx).join('\n\n');
      return inner ? [inner.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n')] : [];
    }
    case 'PRE': {
      const code = (el.textContent ?? '').replace(/\n$/, '');
      const cls = `${el.getAttribute('class') ?? ''} ${el.querySelector('code')?.getAttribute('class') ?? ''}`;
      const lang = /(?:language|lang)-([\w+#.-]+)/.exec(cls)?.[1] ?? '';
      const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((r) => r.length));
      const fence = '`'.repeat(longest + 1);
      return [`${fence}${lang}\n${code}\n${fence}`];
    }
    case 'UL':
    case 'OL':
      return [list(el, ctx)];
    case 'HR':
      return ['---'];
    case 'TABLE':
      return table(el, ctx);
    default:
      return blocksOf(el, ctx);
  }
}

/** A list, with nested lists indented under their item. A checkbox makes a task item. */
function list(el: Element, ctx: Ctx): string {
  const ordered = el.tagName === 'OL';
  let n = Number(el.getAttribute('start')) || 1;
  const items: string[] = [];
  for (const li of Array.from(el.children)) {
    if (li.tagName !== 'LI') {
      if (li.tagName === 'UL' || li.tagName === 'OL') items.push(list(li, ctx));
      continue;
    }
    const box = li.querySelector('input[type="checkbox"]');
    const task = box && box.closest('li') === li ? (box.hasAttribute('checked') ? '[x] ' : '[ ] ') : '';
    const marker = ordered ? `${n++}. ` : '- ';
    const body = blocksOf(li, ctx).join('\n');
    const lines = (body || '').split('\n');
    const indent = ' '.repeat(marker.length);
    items.push(lines.map((l, i) => (i === 0 ? `${marker}${task}${l}` : l ? `${indent}${l}` : '')).join('\n'));
  }
  return items.join('\n');
}

/** A simple table as a GFM table, and a table with merged cells or blocks in its cells as plain rows. */
function table(el: Element, ctx: Ctx): string[] {
  const rows = Array.from(el.querySelectorAll('tr')).filter((r) => r.closest('table') === el);
  if (rows.length === 0) return blocksOf(el, ctx);
  const cellsOf = (r: Element) => Array.from(r.children).filter((c) => c.tagName === 'TD' || c.tagName === 'TH');
  const merged = rows.some((r) =>
    cellsOf(r).some((c) => Number(c.getAttribute('colspan') || 1) > 1 || Number(c.getAttribute('rowspan') || 1) > 1 || c.querySelector('table, ul, ol, pre, blockquote')),
  );
  const text = (c: Element) => inlineOf(c, ctx).replace(/\\\n/g, ' ').replace(/\s+/g, ' ').trim();
  const grid = rows.map((r) => cellsOf(r).map(text));
  if (merged) return grid.map((r) => escapeLineStarts(r.filter(Boolean).join(' '))).filter(Boolean);
  const width = Math.max(...grid.map((r) => r.length));
  const cell = (s: string | undefined) => (s ?? '').replace(/\|/g, '\\|');
  const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => cell(r[i])).join(' | ')} |`;
  const [head, ...body] = grid;
  return [[line(head), `|${' --- |'.repeat(width)}`, ...body.map(line)].join('\n')];
}

/**
 * The markdown for formatted clipboard content, or null when the HTML carries no formatting (then the
 * plain text of the clipboard is the better paste).
 */
/** The block elements that end a line in the plain text of htmlToPlainText. */
const LINE_END = 'p, div, li, h1, h2, h3, h4, h5, h6, tr, pre, blockquote, dt, dd, figcaption';

/**
 * The plain text of clipboard HTML, for a clipboard that has HTML but no text (some programs write only
 * HTML). Block elements and <br> end a line, the cells of a row get a tab, and no script or style text
 * survives. The document is inert (DOMParser), so nothing in it runs or loads.
 */
export function htmlToPlainText(html: string, parse: (html: string) => Document = (h) => new DOMParser().parseFromString(h, 'text/html')): string {
  const doc = parse(html);
  const body = doc.body;
  if (!body) return '';
  body.querySelectorAll('script, style, template, noscript, head, title').forEach((e) => e.remove());
  body.querySelectorAll('br').forEach((e) => e.replaceWith(doc.createTextNode('\n')));
  body.querySelectorAll('td + td, th + th, td + th, th + td').forEach((e) => e.before(doc.createTextNode('\t')));
  body.querySelectorAll(LINE_END).forEach((e) => e.append(doc.createTextNode('\n')));
  return (body.textContent ?? '')
    .replace(/[ \t]*\n[ \t]*(?=\n)/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function htmlToMarkdown(html: string, parse: (html: string) => Document = (h) => new DOMParser().parseFromString(h, 'text/html')): string | null {
  const doc = parse(html);
  const body = doc.body;
  if (!body) return null;
  const styled = Array.from(body.querySelectorAll('[style]')).some((e) => /font-weight\s*:\s*(bold|[6-9]00)|font-style\s*:\s*italic|line-through/i.test(e.getAttribute('style') ?? ''));
  if (!body.querySelector(SIGNAL) && !styled) return null;
  const md = blocksOf(body, NONE)
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return md || null;
}
