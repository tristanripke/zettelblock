// Markdown to HTML for "Copy as rich text" (ARCHITECTURE.md 19.6). It uses the parser
// of the editor, so it knows the same syntax (GFM, highlight, task lists, tables). The output is for the
// clipboard of another program (an email, a word processor): headings, paragraphs, bold, italic,
// strikethrough, highlight, code, links, lists, task lists, quotes, code blocks, rules, and tables.
// All text is escaped, and a link keeps only an http, https, mailto, or relative address.
import type { SyntaxNode } from '@lezer/common';
import { fragmentParser } from './language';
import { isBrTag, parseSafeHtml, safeHtmlString } from './safehtml';
import { safeHref } from './safeurl';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');


/** Marks that the HTML does not show: they are the markdown syntax. */
const MARKS = new Set([
  'EmphasisMark',
  'CodeMark',
  'StrikethroughMark',
  'HighlightMark',
  'HeaderMark',
  'QuoteMark',
  'ListMark',
  'LinkMark',
  'TaskMarker',
  'CodeInfo',
  'TableDelimiter',
  'HardBreak',
]);

const INLINE_TAGS: Readonly<Record<string, string>> = {
  Emphasis: 'em',
  StrongEmphasis: 'strong',
  Strikethrough: 's',
  Highlight: 'mark',
};

/** True when a text holds an HTML tag other than <br> (a cell or a paragraph that mixes markdown and HTML, 5.1). */
export function hasHtmlTags(text: string): boolean {
  return (text.match(/<\/?[a-zA-Z][^<>]*>/g) ?? []).some((tag) => !isBrTag(tag));
}

/**
 * Markdown to HTML. With `rawTags`, HTML tags and HTML blocks stay as they are, for the safe HTML subset to read
 * (5.1, parseMixedHtml): never insert that output as it is.
 */
export function markdownToHtml(markdown: string, options: { rawTags?: boolean } = {}): string {
  const raw = options.rawTags === true;
  const tree = fragmentParser.parse(markdown);
  const text = (from: number, to: number) => markdown.slice(from, to);
  /** True when a node holds an HTML tag other than <br>. */
  const mixed = (node: SyntaxNode) => !raw && hasHtmlTags(text(node.from, node.to));
  /** The inline content of a node that mixes markdown and HTML: through the safe subset, else as text (5.1). */
  const safeInline = (node: SyntaxNode, wrap: string): string => {
    const model = mixed(node) ? parseSafeHtml(markdownToHtml(text(node.from, node.to), { rawTags: true }), null) : null;
    if (!model) return `<${wrap}>${inline(node).trim()}</${wrap}>`;
    const html = safeHtmlString(model);
    // A paragraph is its sanitized HTML as it is: one <p>, or blocks such as an <h2> that need no <p> around them.
    if (wrap === 'p') return html;
    // A cell keeps its own wrapper, and a single <p> in it gives its content.
    const single = /^<p>((?:(?!<\/?p>)[\s\S])*)<\/p>$/.exec(html);
    return `<${wrap}>${single ? single[1] : html}</${wrap}>`;
  };

  /** The inline content of a node: the text between the children, and each child rendered. */
  const inline = (node: SyntaxNode, from = node.from, to = node.to): string => {
    let out = '';
    let pos = from;
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.to <= from || c.from >= to) continue;
      out += esc(text(pos, c.from)).replace(/\n[ \t>]*/g, ' ');
      out += render(c);
      pos = c.to;
    }
    return out + esc(text(pos, to)).replace(/\n[ \t>]*/g, ' ');
  };

  /** The block children of a container, without the text between them. */
  const blocks = (node: SyntaxNode): string => {
    let out = '';
    for (let c = node.firstChild; c; c = c.nextSibling) out += render(c);
    return out;
  };

  const render = (node: SyntaxNode): string => {
    const name = node.name;
    if (MARKS.has(name)) return name === 'HardBreak' ? '<br>' : '';
    if (INLINE_TAGS[name]) return `<${INLINE_TAGS[name]}>${inline(node)}</${INLINE_TAGS[name]}>`;
    const heading = /^(?:ATXHeading|SetextHeading)(\d)$/.exec(name);
    if (heading) return `<h${heading[1]}>${inline(node).trim()}</h${heading[1]}>`;
    switch (name) {
      case 'Document':
        return blocks(node);
      case 'Paragraph':
        return safeInline(node, 'p');
      case 'BulletList':
        return `<ul>${blocks(node)}</ul>`;
      case 'OrderedList':
        return `<ol>${blocks(node)}</ol>`;
      case 'ListItem':
        return `<li>${blocks(node)}</li>`;
      case 'Task': {
        const marker = node.getChild('TaskMarker');
        const done = marker ? /x/i.test(text(marker.from, marker.to)) : false;
        return `<p>${done ? '&#9745;' : '&#9744;'} ${inline(node, marker ? marker.to : node.from).trim()}</p>`;
      }
      case 'Blockquote':
        return `<blockquote>${blocks(node)}</blockquote>`;
      case 'FencedCode':
      case 'CodeBlock': {
        const code = node.getChildren('CodeText').map((c) => text(c.from, c.to)).join('\n');
        return `<pre><code>${esc(code)}</code></pre>`;
      }
      case 'HorizontalRule':
        return '<hr>';
      case 'InlineCode': {
        const marks = node.getChildren('CodeMark');
        const from = marks[0]?.to ?? node.from;
        const to = marks.length > 1 ? marks[marks.length - 1].from : node.to;
        return `<code>${esc(text(from, to))}</code>`;
      }
      case 'Link': {
        const marks = node.getChildren('LinkMark');
        const url = node.getChild('URL');
        const label = marks.length >= 2 ? inline(node, marks[0].to, marks[1].from) : esc(text(node.from, node.to));
        const href = url ? safeHref(text(url.from, url.to)) : null;
        return href !== null ? `<a href="${esc(href)}">${label}</a>` : label;
      }
      case 'URL': {
        const href = safeHref(text(node.from, node.to));
        const shown = esc(text(node.from, node.to).replace(/^<(.*)>$/, '$1'));
        return href !== null ? `<a href="${esc(href)}">${shown}</a>` : shown;
      }
      case 'Autolink': {
        const url = node.getChild('URL');
        return url ? render(url) : esc(text(node.from, node.to));
      }
      case 'Image': {
        const marks = node.getChildren('LinkMark');
        return marks.length >= 2 ? esc(text(marks[0].to, marks[1].from)) : '';
      }
      case 'Escape':
        return esc(text(node.from + 1, node.to));
      case 'HTMLTag':
        if (raw) return text(node.from, node.to);
        // A <br> is a real line break (ARCHITECTURE.md 5.1). Any other tag stays its text.
        return isBrTag(text(node.from, node.to)) ? '<br>' : esc(text(node.from, node.to));
      case 'Table':
        return `<table>${blocks(node)}</table>`;
      case 'TableHeader':
        return `<tr>${node.getChildren('TableCell').map((c) => safeInline(c, 'th')).join('')}</tr>`;
      case 'TableRow':
        return `<tr>${node.getChildren('TableCell').map((c) => safeInline(c, 'td')).join('')}</tr>`;
      case 'Frontmatter':
      case 'Comment':
      case 'CommentBlock':
      case 'ProcessingInstructionBlock':
        return '';
      case 'HTMLBlock': {
        if (raw) return text(node.from, node.to);
        // The safe subset keeps its formatting (5.1). Any other block stays its text.
        const model = parseSafeHtml(text(node.from, node.to), null);
        return model ? safeHtmlString(model) : `<p>${esc(text(node.from, node.to))}</p>`;
      }
      default:
        // Other nodes (wikilinks, math, HTML tags, entities): their text, escaped.
        return node.firstChild ? inline(node) : esc(text(node.from, node.to));
    }
  };
  return render(tree.topNode);
}
