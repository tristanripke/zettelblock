// A small, read-only markdown view for text that the Shell gives the page:
// the release notes of an update and the third-party licenses (ARCHITECTURE.md
// 19.5). It builds the DOM with text nodes only, so no HTML in the text runs.
// Images show their alt text, and links have no href: the view loads nothing
// from the network, and a link opens in the browser only through `openLink`.
import type { SyntaxNode } from '@lezer/common';
import { GFM, parser as baseParser } from '@lezer/markdown';

const mdParser = baseParser.configure(GFM);

export interface MdOptions {
  /** Open a link in the browser. The view gives only https URLs. */
  openLink(url: string): void;
  /** The HTML heading level of a "#" heading (default 3). Deeper headings follow, up to h6. */
  topLevel?: number;
}

/** Marks and other syntax that the view does not show. */
const HIDDEN = new Set([
  'EmphasisMark',
  'HeaderMark',
  'CodeMark',
  'CodeInfo',
  'LinkMark',
  'QuoteMark',
  'ListMark',
  'StrikethroughMark',
  'TableDelimiter',
  'LinkTitle',
  'LinkLabel',
  'TaskMarker',
  'Comment',
  'ProcessingInstruction',
  'HTMLTag',
  'LinkReference',
  'CommentBlock',
  'ProcessingInstructionBlock',
]);

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: String.fromCharCode(0xa0),
  copy: String.fromCharCode(0xa9),
};

function decodeEntity(raw: string): string {
  const name = raw.slice(1, -1);
  if (name.startsWith('#')) {
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : raw;
  }
  return ENTITIES[name] ?? raw;
}

/** The https form of a link target, or null: the view opens no other scheme. */
export function safeUrl(raw: string): string | null {
  const url = raw.trim().replace(/^<|>$/g, '');
  if (/^https:\/\/[^\s]+$/i.test(url)) return url;
  if (/^www\.[^\s]+$/i.test(url)) return `https://${url}`;
  return null;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
}

/** Remove the spaces at the start and the end. The inline nodes stay. */
function trimEdges(e: HTMLElement) {
  const first = e.firstChild;
  if (first instanceof Text) first.data = first.data.trimStart();
  const last = e.lastChild;
  if (last instanceof Text) last.data = last.data.trimEnd();
}

class Renderer {
  constructor(
    private src: string,
    private opts: MdOptions,
  ) {}

  /* Inline content. */

  /** Add the text and the inline nodes of `node` between `from` and `to`. */
  inline(node: SyntaxNode, out: HTMLElement, from = node.from, to = node.to) {
    let pos = from;
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.to <= from) continue;
      if (c.from >= to) break;
      if (c.from > pos) out.append(this.src.slice(pos, c.from));
      this.inlineNode(c, out);
      pos = Math.max(pos, c.to);
    }
    if (pos < to) out.append(this.src.slice(pos, to));
  }

  private inlineNode(n: SyntaxNode, out: HTMLElement) {
    if (HIDDEN.has(n.name)) return;
    switch (n.name) {
      case 'Escape':
        out.append(this.src.slice(n.from + 1, n.to));
        return;
      case 'Entity':
        out.append(decodeEntity(this.src.slice(n.from, n.to)));
        return;
      case 'HardBreak':
        out.append(el('br'));
        return;
      case 'Emphasis':
        return this.wrap('em', n, out);
      case 'StrongEmphasis':
        return this.wrap('strong', n, out);
      case 'Strikethrough':
        return this.wrap('s', n, out);
      case 'InlineCode':
        return this.wrap('code', n, out);
      case 'Link':
      case 'Image': {
        // The label is between "[" (or "![") and "]".
        const marks = n.getChildren('LinkMark');
        const labelFrom = marks[0]?.to ?? n.from;
        const labelTo = marks[1]?.from ?? n.to;
        const target = n.getChild('URL');
        const url = n.name === 'Link' && target ? safeUrl(this.src.slice(target.from, target.to)) : null;
        const label = url ? this.link(url) : el('span');
        this.inline(n, label, labelFrom, labelTo);
        out.append(label);
        return;
      }
      case 'Autolink':
      case 'URL': {
        const target = n.name === 'URL' ? n : n.getChild('URL');
        const text = target ? this.src.slice(target.from, target.to) : this.src.slice(n.from, n.to);
        const url = safeUrl(text);
        const label = url ? this.link(url) : el('span');
        label.append(text);
        out.append(label);
        return;
      }
      default:
        this.inline(n, out);
    }
  }

  private wrap(tag: 'em' | 'strong' | 's' | 'code', n: SyntaxNode, out: HTMLElement) {
    const e = el(tag);
    this.inline(n, e);
    out.append(e);
  }

  private link(url: string): HTMLElement {
    // No href: a click in the WebView can never load the page itself.
    const a = el('a', 'md-link');
    a.setAttribute('role', 'link');
    a.tabIndex = 0;
    a.title = url;
    a.addEventListener('click', (e) => {
      e.preventDefault();
      this.opts.openLink(url);
    });
    a.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      this.opts.openLink(url);
    });
    return a;
  }

  /* Blocks. */

  blocks(parent: SyntaxNode, out: HTMLElement) {
    for (let c = parent.firstChild; c; c = c.nextSibling) this.block(c, out);
  }

  private block(n: SyntaxNode, out: HTMLElement) {
    if (HIDDEN.has(n.name)) return;
    const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(n.name);
    if (heading) {
      const level = Math.min(6, (this.opts.topLevel ?? 3) + Number(heading[1]) - 1) as 1 | 2 | 3 | 4 | 5 | 6;
      const e = el(`h${level}`, `md-h md-h${heading[1]}`);
      this.inline(n, e);
      trimEdges(e);
      out.append(e);
      return;
    }
    switch (n.name) {
      case 'Paragraph': {
        const p = el('p');
        this.inline(n, p);
        out.append(p);
        return;
      }
      case 'BulletList':
      case 'OrderedList': {
        const list = el(n.name === 'BulletList' ? 'ul' : 'ol');
        if (n.name === 'OrderedList') {
          const mark = n.firstChild?.getChild('ListMark');
          const start = mark ? parseInt(this.src.slice(mark.from, mark.to), 10) : 1;
          if (Number.isFinite(start) && start !== 1) list.setAttribute('start', String(start));
        }
        for (let item = n.firstChild; item; item = item.nextSibling) {
          if (item.name !== 'ListItem') continue;
          const li = el('li');
          this.blocks(item, li);
          list.append(li);
        }
        out.append(list);
        return;
      }
      case 'Task': {
        const p = el('p', 'md-task');
        const box = el('input');
        box.type = 'checkbox';
        box.disabled = true;
        const marker = n.getChild('TaskMarker');
        box.checked = !!marker && /x/i.test(this.src.slice(marker.from, marker.to));
        p.append(box, ' ');
        this.inline(n, p, marker ? marker.to : n.from);
        out.append(p);
        return;
      }
      case 'Blockquote': {
        const q = el('blockquote');
        this.blocks(n, q);
        out.append(q);
        return;
      }
      case 'FencedCode': {
        const text = n.getChild('CodeText');
        out.append(this.pre(text ? this.src.slice(text.from, text.to) : ''));
        return;
      }
      case 'CodeBlock': {
        const lineStart = this.src.lastIndexOf('\n', n.from - 1) + 1;
        const lines = this.src.slice(lineStart, n.to).split('\n');
        out.append(this.pre(lines.map((l) => l.replace(/^(?: {1,4}|\t)/, '')).join('\n')));
        return;
      }
      case 'HorizontalRule':
        out.append(el('hr'));
        return;
      case 'Table':
        out.append(this.table(n));
        return;
      case 'HTMLBlock': {
        // Shown as text without the tags: the view never runs HTML.
        const text = this.src.slice(n.from, n.to).replace(/<[^>]*>/g, '').trim();
        if (text) {
          const p = el('p');
          p.append(text);
          out.append(p);
        }
        return;
      }
      default:
        if (n.firstChild) this.blocks(n, out);
    }
  }

  private pre(text: string): HTMLElement {
    const pre = el('pre');
    const code = el('code');
    code.append(text);
    pre.append(code);
    return pre;
  }

  private table(n: SyntaxNode): HTMLElement {
    const wrap = el('div', 'md-table');
    const table = el('table');
    for (let row = n.firstChild; row; row = row.nextSibling) {
      if (row.name !== 'TableHeader' && row.name !== 'TableRow') continue;
      const tr = el('tr');
      for (let cell = row.firstChild; cell; cell = cell.nextSibling) {
        if (cell.name !== 'TableCell') continue;
        const td = el(row.name === 'TableHeader' ? 'th' : 'td');
        this.inline(cell, td);
        tr.append(td);
      }
      if (row.name === 'TableHeader') {
        const head = el('thead');
        head.append(tr);
        table.append(head);
      } else {
        let body = table.tBodies[0];
        if (!body) {
          body = el('tbody');
          table.append(body);
        }
        body.append(tr);
      }
    }
    wrap.append(table);
    return wrap;
  }
}

/** Render markdown into a `div.md`. */
export function renderMarkdown(text: string, opts: MdOptions): HTMLElement {
  const out = el('div', 'md');
  const tree = mdParser.parse(text);
  new Renderer(text, opts).blocks(tree.topNode, out);
  return out;
}
