// Render a short markdown fragment (a table cell, a property value) to DOM.
// Only inline syntax is rendered. Block syntax shows as plain text.
import type { SyntaxNode } from '@lezer/common';
import { fragmentParser } from './language';
import { mathElement } from './math';
import { hasHtmlTags, markdownToHtml } from './html';
import { buildSafeHtml, isBrTag, parseSafeHtml, type SafeNode } from './safehtml';
import { parseWikiInner } from './syntax';
import { classifyLink, imageUrl, isImagePath } from '../paths';
import { zoomImage } from '../zoom';

export interface RenderContext {
  dir: string | null;
  /** Render HTML (renderHtmlFacet). False: a <br> shows its source. Default true. */
  html?: boolean;
}

const MARK_NODES = new Set([
  'EmphasisMark',
  'CodeMark',
  'StrikethroughMark',
  'HighlightMark',
  'LinkMark',
  'MathMark',
  'WikilinkMark',
  'LinkTitle',
  'LinkLabel',
]);

function linkElement(kind: string, target: string, cls = 'cm-rendered-link'): HTMLElement {
  const a = document.createElement('span');
  a.className = cls;
  a.dataset.linkKind = kind;
  a.dataset.linkTarget = target;
  return a;
}

function renderChildren(node: SyntaxNode, text: string, from: number, to: number, ctx: RenderContext, out: Node) {
  let pos = from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.to <= from || child.from >= to) continue;
    if (child.from > pos) out.appendChild(document.createTextNode(text.slice(pos, child.from)));
    renderNode(child, text, ctx, out);
    pos = Math.max(pos, child.to);
  }
  if (pos < to) out.appendChild(document.createTextNode(text.slice(pos, to)));
}

function renderNode(node: SyntaxNode, text: string, ctx: RenderContext, out: Node) {
  const name = node.name;
  if (MARK_NODES.has(name)) return;
  const wrap = (tag: string, cls?: string) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    renderChildren(node, text, node.from, node.to, ctx, el);
    out.appendChild(el);
  };
  switch (name) {
    case 'Emphasis':
      return wrap('em');
    case 'StrongEmphasis':
      return wrap('strong');
    case 'Strikethrough':
      return wrap('del');
    case 'Highlight':
      return wrap('mark', 'cm-highlight');
    case 'InlineCode': {
      const el = document.createElement('code');
      el.className = 'cm-inline-code';
      el.textContent = text.slice(node.from, node.to).replace(/^`+|`+$/g, '');
      out.appendChild(el);
      return;
    }
    case 'InlineMath': {
      const src = text.slice(node.from, node.to);
      const display = src.startsWith('$$');
      out.appendChild(mathElement(src.slice(display ? 2 : 1, display ? -2 : -1), false, 'cm-math-inline'));
      return;
    }
    case 'Escape':
      out.appendChild(document.createTextNode(text.slice(node.from + 1, node.to)));
      return;
    case 'HTMLTag': {
      // A <br> is a line break (ARCHITECTURE.md 5.1). Any other tag stays its text.
      const src = text.slice(node.from, node.to);
      out.appendChild(ctx.html !== false && isBrTag(src) ? document.createElement('br') : document.createTextNode(src));
      return;
    }
    case 'Link': {
      const url = node.getChild('URL');
      const marks = node.getChildren('LinkMark');
      const labelFrom = marks[0] ? marks[0].to : node.from;
      const labelTo = marks[1] ? marks[1].from : node.to;
      const dest = url ? text.slice(url.from, url.to) : '';
      const { kind, target } = classifyLink(dest);
      const el = linkElement(kind, target);
      renderChildren(node, text, labelFrom, labelTo, ctx, el);
      out.appendChild(el);
      return;
    }
    case 'Autolink':
    case 'URL': {
      const raw = text.slice(node.from, node.to).replace(/^<|>$/g, '');
      const el = linkElement('url', raw);
      el.textContent = raw;
      out.appendChild(el);
      return;
    }
    case 'Wikilink':
    case 'WikiEmbed': {
      const inner = text.slice(node.from + (name === 'WikiEmbed' ? 3 : 2), node.to - 2);
      const info = parseWikiInner(inner);
      if (name === 'WikiEmbed' && isImagePath(info.file)) {
        const src = imageUrl(ctx.dir, info.file);
        if (src) {
          const img = document.createElement('img');
          img.src = src;
          img.alt = info.display;
          img.className = 'cm-inline-image';
          zoomImage(img);
          out.appendChild(img);
          return;
        }
      }
      const el = linkElement('wiki', info.target, 'cm-rendered-link cm-wikilink');
      el.textContent = info.display;
      out.appendChild(el);
      return;
    }
    case 'Image': {
      const url = node.getChild('URL');
      const marks = node.getChildren('LinkMark');
      const alt = marks.length >= 2 ? text.slice(marks[0].to, marks[1].from) : '';
      const src = url ? imageUrl(ctx.dir, text.slice(url.from, url.to)) : null;
      if (src) {
        const img = document.createElement('img');
        img.src = src;
        img.alt = alt;
        img.className = 'cm-inline-image';
        zoomImage(img);
        out.appendChild(img);
      } else {
        out.appendChild(document.createTextNode(alt));
      }
      return;
    }
    default:
      renderChildren(node, text, node.from, node.to, ctx, out);
  }
}

/**
 * The safe HTML model of a text that mixes markdown and HTML (a table cell or a paragraph, 5.1): the markdown becomes
 * HTML, its tags stay, and the safe subset reads the whole. Null when anything is outside the subset.
 */
export function parseMixedHtml(text: string, dir: string | null): SafeNode[] | null {
  return parseSafeHtml(markdownToHtml(text, { rawTags: true }), dir);
}

/** Fresh elements for a model of the safe subset, with images as markdown images show them. */
export function buildMixedHtml(model: readonly SafeNode[], cls: string): HTMLElement {
  const el = buildSafeHtml(model, (src, part) => {
    const img = document.createElement('img');
    img.src = src;
    img.alt = part.alt;
    img.className = 'cm-inline-image';
    zoomImage(img);
    return img;
  });
  el.classList.add(cls);
  return el;
}

/** Render inline markdown `text` into a document fragment. */
export function renderInline(text: string, ctx: RenderContext): DocumentFragment {
  const frag = document.createDocumentFragment();
  if (!text.trim()) return frag;
  // A cell with HTML: the whole cell through the safe subset.
  if (ctx.html !== false && hasHtmlTags(text)) {
    const model = parseMixedHtml(text, ctx.dir);
    if (model) {
      frag.appendChild(buildMixedHtml(model, 'is-cell'));
      return frag;
    }
  }
  const tree = fragmentParser.parse(text);
  const top = tree.topNode;
  let pos = 0;
  for (let block = top.firstChild; block; block = block.nextSibling) {
    if (block.from > pos) frag.appendChild(document.createTextNode(text.slice(pos, block.from)));
    if (block.name === 'Paragraph') renderChildren(block, text, block.from, block.to, ctx, frag);
    // A cell that starts with a lone <br> is an HTML block to the parser.
    else if (block.name === 'HTMLBlock' && ctx.html !== false && isBrTag(text.slice(block.from, block.to).trim())) frag.appendChild(document.createElement('br'));
    else frag.appendChild(document.createTextNode(text.slice(block.from, block.to)));
    pos = block.to;
  }
  if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
  return frag;
}
