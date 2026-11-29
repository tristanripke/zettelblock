// The word and character count of the count bar (ARCHITECTURE.md 5).
// No DOM code, so Vitest can test it.
//
// Rules:
// - A word is a run of characters between spaces that has a letter or a digit. Each Chinese or
//   Japanese character is one word, as in a word processor.
// - Characters include spaces. A run of spaces counts as one, spaces at the ends of a line do not
//   count, and line breaks do not count. `charsNoSpaces` leaves out every space.
// - The markdown view counts the text that the reader sees: the marks, link addresses, images,
//   math, frontmatter and HTML tags do not count. Plain text counts all of the text.
//
// The counts of two line ranges add up (no word or space crosses a line break), so the count bar
// can count a large file in parts.
import type { SyntaxNodeRef, Tree } from '@lezer/common';
import { parseWikiInner } from './md/syntax';

export interface Counts {
  words: number;
  /** With spaces. */
  chars: number;
  charsNoSpaces: number;
}

export const ZERO: Counts = { words: 0, chars: 0, charsNoSpaces: 0 };

export function addCounts(a: Counts, b: Counts): Counts {
  return { words: a.words + b.words, chars: a.chars + b.chars, charsNoSpaces: a.charsNoSpaces + b.charsNoSpaces };
}

const TOKEN = /\S+/g;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
/** Han, Hiragana, Katakana, and the CJK punctuation block (punctuation is no word, see below). */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;
/** The first code unit of a script that CJK can match. Text below it skips the slow test. */
const CJK_START = 0x2e80;

/** The number of code points: a surrogate pair is one character. */
function codePoints(s: string): number {
  let n = s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xdc00 && c <= 0xdfff) n--;
  }
  return n;
}

function hasCjkRange(s: string): boolean {
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) >= CJK_START) return true;
  return false;
}

/** The words of one token (a run without spaces). */
function tokenWords(token: string): number {
  if (!hasCjkRange(token)) return LETTER_OR_DIGIT.test(token) ? 1 : 0;
  const cjk = token.match(CJK)?.length ?? 0;
  if (cjk === 0) return LETTER_OR_DIGIT.test(token) ? 1 : 0;
  // The other letters of the token ("日本語text" has one more word).
  return cjk + (LETTER_OR_DIGIT.test(token.replace(CJK, ' ')) ? 1 : 0);
}

/** Count a text by the rules above. */
export function countText(text: string): Counts {
  let words = 0;
  let noSpaces = 0;
  let gaps = 0;
  // The end of the line of the last token: a token before it is on the same line.
  let lineEnd = -1;
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(text); m; m = TOKEN.exec(text)) {
    const token = m[0];
    if (m.index < lineEnd) gaps++;
    else {
      const nl = text.indexOf('\n', m.index);
      lineEnd = nl < 0 ? text.length : nl;
    }
    noSpaces += codePoints(token);
    words += tokenWords(token);
  }
  return { words, chars: noSpaces + gaps, charsNoSpaces: noSpaces };
}

/* The visible text of the markdown view. */

/** Nodes that the reader does not see as text: they count as nothing. */
const DROP = new Set([
  'Image',
  'WikiEmbed',
  'HorizontalRule',
  'LinkReference',
  'Comment',
  'CommentBlock',
  'ProcessingInstruction',
  'ProcessingInstructionBlock',
  'Frontmatter',
  'MathBlock',
  'InlineMath',
]);
/** Marks inside a word: they go away, so "a**b**c" stays one word. */
const REMOVE = new Set(['EmphasisMark', 'StrikethroughMark', 'HighlightMark', 'CodeMark', 'LinkMark', 'LinkTitle', 'LinkLabel', 'WikilinkMark']);
/** Marks between words or at a line start: they become a space, so the cells of "|a|b|" stay two words. */
const SPACE = new Set(['TableDelimiter', 'HTMLTag', 'HardBreak', 'QuoteMark', 'ListMark', 'TaskMarker', 'HeaderMark', 'CodeInfo']);
/** The quote mark and the `[!note]` of a callout on the first line of a quote. */
const CALLOUT = /^[ \t]*>[ \t]*\[![\w-]+\][+-]?/;
const TAG = /<[^>]*>/g;

/**
 * The text that the markdown view shows between `from` and `to`: `slice` reads the source, and
 * `tree` is the syntax tree (it can end before `to`, and the rest stays raw text).
 */
export function visibleText(slice: (from: number, to: number) => string, tree: Tree, from: number, to: number): string {
  const parts: string[] = [];
  let pos = from;
  const cut = (a: number, b: number, insert: string) => {
    a = Math.max(a, from);
    b = Math.min(b, to);
    if (b <= a || a < pos) return;
    parts.push(slice(pos, a), insert);
    pos = b;
  };
  tree.iterate({
    from,
    to,
    enter(node: SyntaxNodeRef) {
      const name = node.name;
      if (node.to <= from || node.from >= to) return;
      if (DROP.has(name)) {
        cut(node.from, node.to, '');
        return false;
      }
      if (REMOVE.has(name)) return void cut(node.from, node.to, '');
      if (SPACE.has(name)) return void cut(node.from, node.to, ' ');
      if (name === 'URL') {
        // A link shows its text, not its address. An autolink or a bare address shows the address.
        if (node.node.parent?.name === 'Link') cut(node.from, node.to, '');
        return;
      }
      if (name === 'Escape') {
        // "\*" shows "*".
        if (node.from >= from) cut(node.from, node.from + 1, '');
        return;
      }
      if (name === 'Blockquote' && node.from >= from) {
        // The parser reads "[!note]" as link text, so the type goes before the marks do.
        const head = slice(node.from, Math.min(node.to, node.from + 200));
        const m = CALLOUT.exec(head.split('\n', 1)[0]);
        if (m) cut(node.from, node.from + m[0].length, ' ');
        return;
      }
      if (name === 'Wikilink' && node.from >= from && node.to <= to) {
        cut(node.from, node.to, parseWikiInner(slice(node.from + 2, node.to - 2)).display);
        return false;
      }
      if (name === 'HTMLBlock') {
        const a = Math.max(node.from, from);
        const b = Math.min(node.to, to);
        cut(a, b, slice(a, b).replace(TAG, ' '));
        return false;
      }
    },
  });
  parts.push(slice(pos, to));
  return parts.join('');
}

/** The cell texts of a table view, one row a line, with a space between the cells. */
export function cellText(rows: readonly (readonly string[])[]): string {
  return rows.map((r) => r.join(' ')).join('\n');
}

/* The text of the count bar. */

export interface CountLabels {
  /** "{count} words" (plural by count). */
  words(count: number, shown: string): string;
  characters(count: number, shown: string): string;
  /** "{selected} of {count} words" (plural by count). */
  wordsOf(selected: string, count: number, shown: string): string;
  charactersOf(selected: string, count: number, shown: string): string;
}

/** "1,234 words, 7,890 characters", or with a selection "120 of 1,234 words, 640 of 7,890 characters". */
export function countLine(total: Counts, selection: Counts | null, format: (n: number) => string, labels: CountLabels): string {
  if (!selection) return `${labels.words(total.words, format(total.words))}, ${labels.characters(total.chars, format(total.chars))}`;
  return `${labels.wordsOf(format(selection.words), total.words, format(total.words))}, ${labels.charactersOf(format(selection.chars), total.chars, format(total.chars))}`;
}
