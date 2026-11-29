// A safe subset of HTML in markdown (ARCHITECTURE.md 5.1). The block is parsed in an inert <template>, so nothing in it runs or loads, and only a model of
// allowed parts comes out. The page never inserts the parsed nodes: the builder below makes fresh elements from the
// model, with no attribute of the source. A block with any other element stays its source text.
import { Facet } from '@codemirror/state';
import { classifyLink, imageUrl, isExternalUrl } from '../paths';

/**
 * Render HTML in this view (a global setting, and a switch in the tab menu). False: HTML blocks,
 * HTML images and <br> show their source, and markdown stays formatted. The last value wins, and the default is true.
 */
export const renderHtmlFacet = Facet.define<boolean, boolean>({ combine: (values) => (values.length ? values[values.length - 1] : true) });

/** A link of the model: the kind and target of a markdown link (classifyLink). */
export interface SafeLink {
  kind: string;
  target: string;
}

/** One image. `dark` differs from `light` only for a <picture> with a dark or light source. */
export interface SafeImage {
  kind: 'image';
  light: string | null;
  dark: string | null;
  alt: string;
  width: number | null;
  height: number | null;
}

/** The formatting elements of the subset. */
export const FORMAT_TAGS = [
  'p',
  'br',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'code',
  'pre',
  'ul',
  'ol',
  'li',
  'blockquote',
  'hr',
  'sub',
  'sup',
  'kbd',
  'span',
  'a',
  // ==Highlight== of markdown, when a cell or paragraph mixes markdown and HTML (parseMixedHtml).
  'mark',
] as const;
export type FormatTag = (typeof FORMAT_TAGS)[number];

/** All elements of the subset: the formatting elements and the images. Anything else keeps the block as text. */
export const ALLOWED_ELEMENTS: readonly string[] = [...FORMAT_TAGS, 'img', 'picture', 'source'];

export type SafeNode =
  | { kind: 'text'; text: string }
  | SafeImage
  | {
      kind: 'el';
      tag: FormatTag;
      children: SafeNode[];
      /** Only for `a`: where it goes, or null when the address is not allowed (it stays plain text). */
      link?: SafeLink | null;
      /** Only for `p`: align="center". */
      center?: boolean;
    };

/**
 * A line break tag: `<br>`, `<br/>`, `<br />`, also with attributes, which are ignored (for values on their own lines in a table cell). Inline, it renders as a line break.
 */
export function isBrTag(source: string): boolean {
  return /^<br(?:\s[^<>]*?)?\s*\/?>$/i.test(source);
}

const SIZE = /^\d{1,5}$/;
const COLOR_SCHEME = /^\s*\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)\s*$/i;
const FORMAT = new Set<string>(FORMAT_TAGS);

/**
 * The URL of an image: the same function as markdown images (`imageUrl`), so a relative path is a local file and a
 * web address follows the same rules. A scheme other than http, https, file or data:image never reaches it.
 */
export function safeImageUrl(dir: string | null, raw: string | null): string | null {
  const dest = (raw ?? '').trim();
  if (!dest) return null;
  if (isExternalUrl(dest) && !/^(https?|file):/i.test(dest) && !/^data:image\//i.test(dest)) return null;
  return imageUrl(dir, dest);
}

/** The target of a link: http, https, mailto, a relative file or an anchor, as markdown links. Else none. */
export function safeLink(raw: string | null): SafeLink | null {
  const href = (raw ?? '').trim();
  if (!href) return null;
  if (isExternalUrl(href) && !/^(https?|mailto):/i.test(href)) return null;
  return classifyLink(href);
}

/**
 * The first URL of a srcset. As in HTML, a URL is a run without white space, and a comma at its end separates it
 * from the next candidate. A data URL keeps its own commas.
 */
function firstSrc(srcset: string | null): string | null {
  const first = (srcset ?? '').trim().split(/\s+/)[0]?.replace(/,+$/, '');
  return first || null;
}

const tag = (n: Node) => (n.nodeType === Node.ELEMENT_NODE ? (n as Element).localName : null);

function size(el: Element, name: string): number | null {
  const v = el.getAttribute(name)?.trim() ?? '';
  return SIZE.test(v) ? Number(v) : null;
}

function image(el: Element, dir: string | null): SafeImage | null {
  if (tag(el) === 'img') {
    const src = safeImageUrl(dir, el.getAttribute('src'));
    return { kind: 'image', light: src, dark: src, alt: el.getAttribute('alt') ?? '', width: size(el, 'width'), height: size(el, 'height') };
  }
  // <picture>: sources and one <img>, nothing else. The app's theme chooses, not the system.
  let img: Element | null = null;
  const bySchema: Record<'dark' | 'light', string | null> = { dark: null, light: null };
  for (const child of el.childNodes) {
    if (child.nodeType === Node.COMMENT_NODE || (child.nodeType === Node.TEXT_NODE && !(child.textContent ?? '').trim())) continue;
    const name = tag(child);
    if (name === 'img' && !img) img = child as Element;
    else if (name === 'source') {
      const m = COLOR_SCHEME.exec((child as Element).getAttribute('media') ?? '');
      const scheme = m?.[1].toLowerCase() as 'dark' | 'light' | undefined;
      if (scheme && !bySchema[scheme]) bySchema[scheme] = safeImageUrl(dir, firstSrc((child as Element).getAttribute('srcset')));
    } else return null;
  }
  if (!img) return null;
  const base = image(img, dir)!;
  return { ...base, light: bySchema.light ?? base.light, dark: bySchema.dark ?? base.dark };
}

/** The model of the children of a node, or null when one of them is outside the subset. */
function nodes(parent: Node, dir: string | null): SafeNode[] | null {
  const out: SafeNode[] = [];
  for (const child of parent.childNodes) {
    if (child.nodeType === Node.COMMENT_NODE) continue;
    if (child.nodeType === Node.TEXT_NODE) {
      if (child.textContent) out.push({ kind: 'text', text: child.textContent });
      continue;
    }
    const name = tag(child);
    if (name === 'img' || name === 'picture') {
      const img = image(child as Element, dir);
      if (!img) return null;
      out.push(img);
      continue;
    }
    if (!name || !FORMAT.has(name)) return null;
    const children = nodes(child, dir);
    if (!children) return null;
    const el: SafeNode = { kind: 'el', tag: name as FormatTag, children };
    if (name === 'a') el.link = safeLink((child as Element).getAttribute('href'));
    if (name === 'p') el.center = ((child as Element).getAttribute('align') ?? '').trim().toLowerCase() === 'center';
    out.push(el);
  }
  return out;
}

/** True when a model shows something: an image, a rule, a break, or text that is not only white space. */
function visible(list: readonly SafeNode[]): boolean {
  return list.some((n) => n.kind === 'image' || (n.kind === 'text' ? !!n.text.trim() : n.tag === 'hr' || n.tag === 'br' || visible(n.children)));
}

/** The model of an HTML block, or null when it holds anything outside the subset or shows nothing. */
export function parseSafeHtml(source: string, dir: string | null): SafeNode[] | null {
  if (typeof document === 'undefined') return null;
  const template = document.createElement('template');
  template.innerHTML = source;
  const out = nodes(template.content, dir);
  return out && visible(out) ? out : null;
}

/** Fresh elements for a model: the allowed elements, text and link marks, with no attribute from the source. */
export function buildSafeHtml(model: readonly SafeNode[], img: (src: string, part: SafeImage) => HTMLElement): HTMLElement {
  const root = document.createElement('div');
  root.className = 'cm-html-block';
  const add = (list: readonly SafeNode[], into: Node, link: SafeLink | null) => {
    for (const n of list) {
      if (n.kind === 'text') {
        into.appendChild(document.createTextNode(n.text));
        continue;
      }
      if (n.kind === 'image') {
        const wrap = document.createElement('span');
        wrap.className = 'cm-html-image';
        if (link) {
          wrap.dataset.linkKind = link.kind;
          wrap.dataset.linkTarget = link.target;
          wrap.classList.add('is-link');
        }
        if (n.light === n.dark) {
          if (n.light) wrap.appendChild(img(n.light, n));
        } else {
          // Both, and the theme shows one (styles.css), so a theme switch needs no new render.
          if (n.light) wrap.appendChild(img(n.light, n)).classList.add('is-light');
          if (n.dark) wrap.appendChild(img(n.dark, n)).classList.add('is-dark');
        }
        if (!wrap.firstChild) {
          wrap.classList.add('cm-image-missing');
          wrap.textContent = n.alt || 'Image';
        }
        into.appendChild(wrap);
        continue;
      }
      if (n.tag === 'a') {
        // A link opens as a markdown link does (openFromElement), never in the app's page.
        const a = document.createElement('span');
        if (n.link) {
          a.className = 'cm-rendered-link';
          a.dataset.linkKind = n.link.kind;
          a.dataset.linkTarget = n.link.target;
        }
        add(n.children, a, n.link ?? link);
        into.appendChild(a);
        continue;
      }
      const el = document.createElement(n.tag);
      if (n.center) el.className = 'is-center';
      add(n.children, el, link);
      into.appendChild(el);
    }
  };
  add(model, root, null);
  return root;
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The model as HTML for copy as rich text: the same elements, links with their address, images as their alt text. */
export function safeHtmlString(model: readonly SafeNode[]): string {
  return model
    .map((n) => {
      if (n.kind === 'text') return escapeHtml(n.text);
      if (n.kind === 'image') return escapeHtml(n.alt);
      if (n.tag === 'br' || n.tag === 'hr') return `<${n.tag}>`;
      const inner = safeHtmlString(n.children);
      if (n.tag === 'a') return n.link && n.link.kind === 'url' ? `<a href="${escapeHtml(n.link.target)}">${inner}</a>` : inner;
      return `<${n.tag}${n.center ? ' align="center"' : ''}>${inner}</${n.tag}>`;
    })
    .join('');
}
