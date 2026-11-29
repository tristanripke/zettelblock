// Pure logic for spell check (ARCHITECTURE.md section 16). This module has no
// DOM and no view code, so Vitest can test it in Node.
//
// The Editor checks only prose. For each line it makes a "masked" copy of
// the text: every character that is not prose (code, math, URLs, link
// targets, HTML, frontmatter) becomes a space. The masked line has the same
// length as the line, so an offset in it is also an offset in the line
// (UTF-16 code units, like the Shell reports).
import type { SyntaxNodeRef, Tree } from '@lezer/common';

export interface Span {
  from: number;
  to: number;
}

export interface SpellError {
  start: number;
  length: number;
}

export interface SpellChunk {
  id: string;
  text: string;
}

export interface SpellResult {
  id: string;
  errors: SpellError[];
}

/** Nodes whose whole text is not prose. */
const SKIP = new Set([
  'InlineCode',
  'FencedCode',
  'CodeBlock',
  'Frontmatter',
  'MathBlock',
  'InlineMath',
  'URL',
  'Autolink',
  'HTMLTag',
  'Comment',
  'CommentBlock',
  'ProcessingInstruction',
  'LinkReference',
  'LinkTitle',
  'LinkLabel',
]);

/**
 * Collect the ranges in [from, to] that are not prose. `slice` reads the
 * document text (absolute positions). A wikilink keeps only its alias text
 * (`[[target|alias]]`). Without an alias, the whole link is skipped.
 */
export function skipSpans(tree: Tree, from: number, to: number, slice: (a: number, b: number) => string): Span[] {
  const out: Span[] = [];
  tree.iterate({
    from,
    to,
    enter(node: SyntaxNodeRef) {
      const name = node.name;
      if (SKIP.has(name)) {
        out.push({ from: node.from, to: node.to });
        return false;
      }
      if (name === 'HTMLBlock') {
        // The text of an HTML block is prose (5.1): only its tags, entities, scripts and styles are skipped.
        const text = slice(node.from, node.to);
        if (/<(script|style)\b/i.test(text)) out.push({ from: node.from, to: node.to });
        else for (const m of text.matchAll(/<[^>]*>|&[#\w]+;/g)) out.push({ from: node.from + m.index, to: node.from + m.index + m[0].length });
        return false;
      }
      if (name === 'Wikilink' || name === 'WikiEmbed') {
        const open = name === 'WikiEmbed' ? 3 : 2;
        const inner = slice(node.from + open, node.to - 2);
        const bar = inner.indexOf('|');
        if (bar < 0 || name === 'WikiEmbed') {
          out.push({ from: node.from, to: node.to });
        } else {
          out.push({ from: node.from, to: node.from + open + bar + 1 });
          out.push({ from: node.to - 2, to: node.to });
        }
        return false;
      }
      return undefined;
    },
  });
  return out;
}

/** Tags (#tag) are names, not words. */
const TAG = /(^|[\s(])#[\p{L}\p{N}_/-]+/gu;

/**
 * Make the masked copy of a line. `lineFrom` is the document position of the
 * line start, and `skip` holds document ranges.
 */
export function maskLine(text: string, lineFrom: number, skip: Span[]): string {
  const chars = text.split('');
  const blank = (a: number, b: number) => {
    for (let i = Math.max(0, a); i < Math.min(chars.length, b); i++) chars[i] = ' ';
  };
  for (const s of skip) blank(s.from - lineFrom, s.to - lineFrom);
  let out = chars.join('');
  out = out.replace(TAG, (m, lead: string) => lead + ' '.repeat(m.length - lead.length));
  return out;
}

/** URLs, e-mail addresses, and paths in plain text (17.2). */
const PLAIN_SKIP = [
  /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi,
  /\bwww\.\S+/gi,
  /[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g,
  /\S*[\\/]\S*/g,
];

/**
 * The ranges of a plain text line that are not words to check: URLs, e-mail
 * addresses, and paths (a word with a slash or a backslash). `lineFrom` is
 * the document position of the line start. The ranges are document ranges.
 */
export function plainSkipSpans(text: string, lineFrom: number): Span[] {
  const out: Span[] = [];
  for (const re of PLAIN_SKIP) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      out.push({ from: lineFrom + m.index, to: lineFrom + m.index + m[0].length });
    }
  }
  return out;
}

/** True when the masked text has a letter, so it is worth a check. */
export function hasWords(masked: string): boolean {
  return /\p{L}/u.test(masked);
}

/** Turn the errors of a masked line into document ranges. */
export function errorSpans(lineFrom: number, errors: readonly SpellError[]): Span[] {
  return errors.map((e) => ({ from: lineFrom + e.start, to: lineFrom + e.start + e.length }));
}

const MAX_CACHE = 4000;

/**
 * The results of the Shell, kept for each masked text. A request gets a
 * generation number. A reset (the languages or the word list changed, or
 * spell check went off) starts a new generation, and the book drops each
 * result from an older one.
 */
export class SpellBook {
  private generation = 0;
  private nextId = 1;
  private cache = new Map<string, SpellError[]>();
  /** Chunk id to its text and generation, while the request is open. */
  private pending = new Map<string, { text: string; generation: number }>();
  /** Request id to its chunk ids. */
  private requests = new Map<string, string[]>();
  /** Texts in an open request, so they are not sent twice. */
  private inFlight = new Set<string>();

  /** The errors of a text, or undefined when the book does not know it yet. */
  errors(text: string): SpellError[] | undefined {
    return this.cache.get(text);
  }

  /** Make chunks for the texts that the book does not know and that are not in an open request. */
  chunks(texts: Iterable<string>): SpellChunk[] {
    const out: SpellChunk[] = [];
    for (const text of texts) {
      if (!hasWords(text) || this.cache.has(text) || this.inFlight.has(text)) continue;
      const id = `c${this.nextId++}`;
      this.pending.set(id, { text, generation: this.generation });
      this.inFlight.add(text);
      out.push({ id, text });
    }
    return out;
  }

  /** Remember which chunks a request carries. */
  open(reqId: string, chunks: readonly SpellChunk[]) {
    this.requests.set(reqId, chunks.map((c) => c.id));
  }

  /**
   * Take the result of a request. Return the number of texts that got
   * results. A chunk that the result does not name can go out again.
   */
  accept(reqId: string, results: readonly SpellResult[]): number {
    let count = 0;
    for (const r of results ?? []) {
      const p = this.pending.get(r.id);
      if (!p) continue;
      this.pending.delete(r.id);
      this.inFlight.delete(p.text);
      if (p.generation !== this.generation) continue;
      const errors = (r.errors ?? [])
        .filter((e) => Number.isInteger(e.start) && Number.isInteger(e.length) && e.start >= 0 && e.length > 0 && e.start + e.length <= p.text.length)
        .sort((a, b) => a.start - b.start);
      if (this.cache.size >= MAX_CACHE) {
        let n = 0;
        for (const key of this.cache.keys()) {
          this.cache.delete(key);
          if (++n >= MAX_CACHE / 4) break;
        }
      }
      this.cache.set(p.text, errors);
      count++;
    }
    for (const id of this.requests.get(reqId) ?? []) {
      const p = this.pending.get(id);
      if (!p) continue;
      this.pending.delete(id);
      this.inFlight.delete(p.text);
    }
    this.requests.delete(reqId);
    return count;
  }

  /** Forget all results and drop the open requests. */
  reset() {
    this.generation++;
    this.cache.clear();
    this.pending.clear();
    this.requests.clear();
    this.inFlight.clear();
  }
}
