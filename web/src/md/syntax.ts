// Lezer markdown extensions for Zettelblock syntax: frontmatter, math,
// ==highlight==, and wikilinks.
import type { BlockContext, InlineContext, Line, MarkdownConfig } from '@lezer/markdown';
import { Tag, tags } from '@lezer/highlight';

export const highlightTag = Tag.define();
export const wikilinkTag = Tag.define(tags.link);
export const mathTag = Tag.define();

const DOLLAR = 36;
const EQUALS = 61;
const BRACKET_OPEN = 91;
const BRACKET_CLOSE = 93;
const BANG = 33;
const BACKSLASH = 92;

const punctuation = /[\p{P}\p{S}]/u;

// Frontmatter: a block of YAML between two `---` lines at the start of the
// document. The parser reads ahead in the input, so an open `---` with no
// closing line stays a normal horizontal rule.
const Frontmatter: MarkdownConfig = {
  defineNodes: [
    { name: 'Frontmatter', block: true },
    { name: 'FrontmatterMark', style: tags.processingInstruction },
    { name: 'FrontmatterContent', style: tags.monospace },
  ],
  parseBlock: [
    {
      name: 'Frontmatter',
      before: 'HorizontalRule',
      parse(cx: BlockContext, line: Line) {
        if (cx.lineStart !== 0 || !/^---\s*$/.test(line.text)) return false;
        const input = (cx as unknown as { input: { length: number; read(from: number, to: number): string } }).input;
        const head = input.read(0, Math.min(input.length, 200000));
        const m = /\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(head.slice(3));
        if (!m) return false;
        const closeStart = 3 + m.index + 1;
        const closeLineEnd = head.indexOf('\n', closeStart);
        const end = closeLineEnd < 0 ? head.length : closeLineEnd;
        const children = [cx.elt('FrontmatterMark', 0, 3)];
        if (closeStart - 1 > 4) children.push(cx.elt('FrontmatterContent', 4, closeStart - 1));
        children.push(cx.elt('FrontmatterMark', closeStart, closeStart + 3));
        while (cx.lineStart + line.text.length < end && cx.nextLine()) {
          /* consume the lines of the block */
        }
        cx.nextLine();
        cx.addElement(cx.elt('Frontmatter', 0, end, children));
        return true;
      },
    },
  ],
};

// Block math: `$$` on a line opens a block, the next `$$` closes it.
// `$$x$$` on one line is a block too.
const MathBlock: MarkdownConfig = {
  defineNodes: [
    { name: 'MathBlock', block: true, style: mathTag },
    { name: 'MathMark', style: tags.processingInstruction },
  ],
  parseBlock: [
    {
      name: 'MathBlock',
      before: 'FencedCode',
      // A `$$` line ends a paragraph.
      endLeaf: (_cx: BlockContext, line: Line) =>
        line.next === DOLLAR && line.text.charCodeAt(line.pos + 1) === DOLLAR,
      parse(cx: BlockContext, line: Line) {
        if (line.next !== DOLLAR || line.text.charCodeAt(line.pos + 1) !== DOLLAR) return false;
        const start = cx.lineStart + line.pos;
        const firstRest = line.text.slice(line.pos + 2);
        const sameLine = firstRest.indexOf('$$');
        if (sameLine >= 0) {
          // A one-line block must have only spaces after the closing marks.
          if (firstRest.slice(sameLine + 2).trim() !== '') return false;
          const closeFrom = start + 2 + sameLine;
          cx.nextLine();
          cx.addElement(
            cx.elt('MathBlock', start, closeFrom + 2, [
              cx.elt('MathMark', start, start + 2),
              cx.elt('MathMark', closeFrom, closeFrom + 2),
            ]),
          );
          return true;
        }
        const marks = [cx.elt('MathMark', start, start + 2)];
        let end = cx.lineStart + line.text.length;
        while (cx.nextLine()) {
          const idx = line.text.indexOf('$$');
          end = cx.lineStart + line.text.length;
          if (idx >= 0) {
            const closeFrom = cx.lineStart + idx;
            marks.push(cx.elt('MathMark', closeFrom, closeFrom + 2));
            end = closeFrom + 2;
            cx.nextLine();
            break;
          }
        }
        cx.addElement(cx.elt('MathBlock', start, end, marks));
        return true;
      },
    },
  ],
};

// Inline math: `$x$`. The opening `$` must not have a space after it. The
// closing `$` must not have a space before it or a digit after it. Thus
// prices such as "$5 and $10" stay plain text.
const InlineMath: MarkdownConfig = {
  defineNodes: [{ name: 'InlineMath', style: mathTag }],
  parseInline: [
    {
      name: 'InlineMath',
      before: 'Emphasis',
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== DOLLAR) return -1;
        const display = cx.char(pos + 1) === DOLLAR;
        const open = display ? 2 : 1;
        const first = cx.char(pos + open);
        if (first === DOLLAR || first === 32 || first === 9 || first === -1 || first === 10) return -1;
        for (let i = pos + open + 1; i < cx.end; i++) {
          const ch = cx.char(i);
          if (ch === BACKSLASH) {
            i++;
            continue;
          }
          if (ch !== DOLLAR) continue;
          if (display) {
            if (cx.char(i + 1) !== DOLLAR) continue;
            return cx.addElement(
              cx.elt('InlineMath', pos, i + 2, [cx.elt('MathMark', pos, pos + 2), cx.elt('MathMark', i, i + 2)]),
            );
          }
          const before = cx.char(i - 1);
          const after = cx.char(i + 1);
          if (before === 32 || before === 9) continue;
          if (after >= 48 && after <= 57) continue;
          return cx.addElement(
            cx.elt('InlineMath', pos, i + 1, [cx.elt('MathMark', pos, pos + 1), cx.elt('MathMark', i, i + 1)]),
          );
        }
        return -1;
      },
    },
  ],
};

const HighlightDelim = { resolve: 'Highlight', mark: 'HighlightMark' };

// ==highlight== works like ~~strikethrough~~ in the GFM extension.
const Highlight: MarkdownConfig = {
  defineNodes: [
    { name: 'Highlight', style: highlightTag },
    { name: 'HighlightMark', style: tags.processingInstruction },
  ],
  parseInline: [
    {
      name: 'Highlight',
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== EQUALS || cx.char(pos + 1) !== EQUALS || cx.char(pos + 2) === EQUALS) return -1;
        const before = cx.slice(pos - 1, pos);
        const after = cx.slice(pos + 2, pos + 3);
        const sBefore = /\s|^$/.test(before);
        const sAfter = /\s|^$/.test(after);
        const pBefore = punctuation.test(before);
        const pAfter = punctuation.test(after);
        return cx.addDelimiter(
          HighlightDelim,
          pos,
          pos + 2,
          !sAfter && (!pAfter || sBefore || pBefore),
          !sBefore && (!pBefore || sAfter || pAfter),
        );
      },
      after: 'Emphasis',
    },
  ],
};

// Wikilinks `[[Target]]`, `[[Target|alias]]`, `[[Target#Heading]]`, and
// embeds `![[image.png]]`.
function parseWiki(cx: InlineContext, start: number, open: number): number {
  for (let i = open + 2; i < cx.end; i++) {
    const ch = cx.char(i);
    if (ch === 10 || ch === BRACKET_OPEN) return -1;
    if (ch === BRACKET_CLOSE) {
      if (cx.char(i + 1) !== BRACKET_CLOSE || i === open + 2) return -1;
      const name = start === open ? 'Wikilink' : 'WikiEmbed';
      return cx.addElement(
        cx.elt(name, start, i + 2, [cx.elt('WikilinkMark', start, open + 2), cx.elt('WikilinkMark', i, i + 2)]),
      );
    }
  }
  return -1;
}

const Wikilink: MarkdownConfig = {
  defineNodes: [
    { name: 'Wikilink', style: wikilinkTag },
    { name: 'WikiEmbed', style: wikilinkTag },
    { name: 'WikilinkMark', style: tags.processingInstruction },
  ],
  parseInline: [
    {
      name: 'Wikilink',
      before: 'Link',
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== BRACKET_OPEN || cx.char(pos + 1) !== BRACKET_OPEN) return -1;
        return parseWiki(cx, pos, pos);
      },
    },
    {
      name: 'WikiEmbed',
      before: 'Image',
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== BANG || cx.char(pos + 1) !== BRACKET_OPEN || cx.char(pos + 2) !== BRACKET_OPEN) return -1;
        return parseWiki(cx, pos, pos + 1);
      },
    },
  ],
};

export const syntaxExtensions: MarkdownConfig[] = [Frontmatter, MathBlock, InlineMath, Highlight, Wikilink];

/** Split the inside of a wikilink into target, heading, and display text. */
export function parseWikiInner(inner: string): { target: string; display: string; file: string; heading: string } {
  const pipe = inner.indexOf('|');
  const target = (pipe >= 0 ? inner.slice(0, pipe) : inner).trim();
  const alias = pipe >= 0 ? inner.slice(pipe + 1).trim() : '';
  const hash = target.indexOf('#');
  const file = hash >= 0 ? target.slice(0, hash) : target;
  const heading = hash >= 0 ? target.slice(hash + 1).replace(/^\^/, '') : '';
  let display = alias;
  if (!display) display = file && heading ? `${file} > ${heading}` : file || heading;
  return { target, display, file, heading };
}
