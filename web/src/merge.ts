// Pure text functions for the merge of disk changes (ARCHITECTURE.md 3.3).
// This module has no dependency on CodeMirror or on the DOM.
import DiffMatchPatch from 'diff-match-patch';

const DIFF_DELETE = -1;
const DIFF_INSERT = 1;
const DIFF_EQUAL = 0;

/** One text change. `from` and `to` are offsets in the old text. */
export interface TextChange {
  from: number;
  to: number;
  insert: string;
}

export interface MergeResult {
  /** The merged text. */
  text: string;
  /** The number of places where the disk changed the text in another way than the editor. The editor text stayed. */
  conflicts: number;
}

function makeDmp(): DiffMatchPatch {
  const dmp = new DiffMatchPatch();
  // Stop a slow diff after one second and use the best result found.
  dmp.Diff_Timeout = 1;
  return dmp;
}

/**
 * How long one merge may work, in milliseconds. The merge runs on the page's main thread, so a longer merge would hold
 * up the window. When the time is spent, the merge keeps the editor text and counts one conflict.
 */
const MERGE_BUDGET_MS = 750;

/** The merge spent its time. */
class OverBudget extends Error {}

/** The diffs of one merge, within its time: each diff may use the time that is left, and no more. */
class Differ {
  readonly dmp = new DiffMatchPatch();
  private readonly end: number;

  constructor(ms: number) {
    this.end = performance.now() + ms;
  }

  /** Stop the merge when its time is spent. */
  check(): void {
    if (performance.now() >= this.end) throw new OverBudget();
  }

  diff(a: string, b: string): [number, string][] {
    this.check();
    // diff-match-patch takes 0 as no limit, so the timeout never goes below a millisecond.
    this.dmp.Diff_Timeout = Math.max(0.001, (this.end - performance.now()) / 1000);
    return this.dmp.diff_main(a, b, false);
  }
}

/** True when `to` is `from` with text added and nothing removed: the characters of `from` appear in `to` in order. */
function onlyAdds(d: Differ, from: string, to: string): boolean {
  if (to.length < from.length) return false;
  d.check();
  let j = 0;
  // By characters, not by UTF-16 units, so half of an emoji never matches half of another.
  for (const ch of from) {
    j = to.indexOf(ch, j);
    if (j < 0) return false;
    j += ch.length;
  }
  return true;
}

/**
 * The text of a place that both sides changed, when the merge can take both without a loss: the same text once, or
 * the longer text when it holds all that the other side added. Null when the sides differ.
 */
function agreed(d: Differ, original: string, mine: string, theirs: string): string | null {
  if (mine === theirs) return mine;
  if (onlyAdds(d, original, mine) && onlyAdds(d, mine, theirs)) return theirs;
  if (onlyAdds(d, original, theirs) && onlyAdds(d, theirs, mine)) return mine;
  return null;
}

/** A stretch of text that one side kept from the base: `len` characters at `base` in the base and at `side` in the side. */
interface Kept {
  base: number;
  side: number;
  len: number;
}

/** The stretches of `base` that `side` kept, in order. */
function keptOf(d: Differ, base: string, side: string): Kept[] {
  const kept: Kept[] = [];
  let b = 0;
  let s = 0;
  for (const [op, text] of lineFirstDiff(d, base, side)) {
    if (op === DIFF_EQUAL) {
      if (text) kept.push({ base: b, side: s, len: text.length });
      b += text.length;
      s += text.length;
    } else if (op === DIFF_DELETE) b += text.length;
    else s += text.length;
  }
  return kept;
}

/**
 * The base offset of offset `p` of a side. Inside a stretch that the side kept, it is the same character in the base.
 * At the edge of a stretch or inside a change of that side, the start of a range maps to the earliest base offset and
 * the end of a range to the latest, so a range that touches a change takes in the base text that the change replaced.
 */
function toBase(kept: readonly Kept[], baseLength: number, p: number, end: boolean): number {
  // The first stretch that starts at p or after it.
  let lo = 0;
  let hi = kept.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (kept[mid].side < p) lo = mid + 1;
    else hi = mid;
  }
  const after = kept[lo];
  const before = kept[lo - 1];
  if (before && p < before.side + before.len) return before.base + (p - before.side);
  if (end) return after ? after.base : baseLength;
  return before ? before.base + before.len : 0;
}

/** The largest block, in removed lines times added lines, whose lines are paired one by one. */
const PAIR_LIMIT = 2_500;

/** The largest place, in characters of both sides, that gets a second, finer look when it conflicts. */
const FINER_LIMIT = 4_000;

/** A cheap test for a large block: two lines are alike when their common start and end cover half the longer one. */
function cheaplyAlike(d: Differ, a: string, b: string): boolean {
  const start = d.dmp.diff_commonPrefix(a, b);
  const end = d.dmp.diff_commonSuffix(a.slice(start), b.slice(start));
  return 2 * (start + end) >= Math.max(a.length, b.length);
}

/**
 * Pair the removed and the added lines of a block in order, so that the pairs need the fewest characters added and
 * removed: a line changed in place pairs with its new form, and a line without a partner is removed or added whole.
 * Null stands for the missing side.
 */
function pairLines(d: Differ, removed: readonly string[], added: readonly string[]): [string | null, string | null][] {
  const m = removed.length;
  const n = added.length;
  // The cost of a pair: the characters that the diff of the two lines adds and removes. Two lines are alike when one
  // only adds to the other, only removes from it, or shares four fifths of the longer line with it. Pairing two
  // lines that are not alike costs as much as removing one and adding the other, so a few letters that two unrelated
  // lines happen to share never pull them together. Each pair is diffed once.
  const pairCost = new Array<number>(m * n).fill(-1);
  const change = (i: number, j: number) => {
    const at = (i - 1) * n + (j - 1);
    if (pairCost[at] < 0) {
      const r = removed[i - 1];
      const a = added[j - 1];
      const diffs = d.diff(r, a);
      const changed = diffs.reduce((sum, [op, text]) => (op === DIFF_EQUAL ? sum : sum + text.length), 0);
      const shared = (r.length + a.length - changed) / 2;
      const oneWay = diffs.every(([op]) => op !== DIFF_DELETE) || diffs.every(([op]) => op !== DIFF_INSERT);
      pairCost[at] = oneWay || 5 * shared >= 4 * Math.max(r.length, a.length) ? changed : r.length + a.length;
    }
    return pairCost[at];
  };
  // cost[i][j]: the least cost for the first i removed and the first j added lines.
  const cost = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 1; i <= m; i++) cost[i][0] = cost[i - 1][0] + removed[i - 1].length;
  for (let j = 1; j <= n; j++) cost[0][j] = cost[0][j - 1] + added[j - 1].length;
  for (let i = 1; i <= m; i++) {
    d.check();
    for (let j = 1; j <= n; j++)
      cost[i][j] = Math.min(cost[i - 1][j] + removed[i - 1].length, cost[i][j - 1] + added[j - 1].length, cost[i - 1][j - 1] + change(i, j));
  }
  const out: [string | null, string | null][] = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && cost[i][j] === cost[i - 1][j - 1] + change(i, j)) out.push([removed[--i], added[--j]]);
    else if (i > 0 && cost[i][j] === cost[i - 1][j] + removed[i - 1].length) out.push([removed[--i], null]);
    else out.push([null, added[--j]]);
  }
  return out.reverse();
}

/**
 * Move each run of only added or only removed lines up, as far as the line before it is equal to its last line. Such
 * a run can sit at several places that give the same text, for example a new paragraph next to a blank line. With one
 * rule for every diff, the diffs of the merge place the run at the same spot. Each character of `diffs` stands for a
 * line.
 */
function slideUp(diffs: [number, string][]): [number, string][] {
  const out = diffs.map(([op, text]) => [op, text] as [number, string]);
  for (let i = 1; i < out.length; i++) {
    const before = out[i - 1];
    const run = out[i];
    if (run[0] === DIFF_EQUAL || before[0] !== DIFF_EQUAL || (out[i + 1] && out[i + 1][0] !== DIFF_EQUAL)) continue;
    while (before[1] && run[1] && before[1].at(-1) === run[1].at(-1)) {
      const line = run[1].at(-1)!;
      before[1] = before[1].slice(0, -1);
      run[1] = line + run[1].slice(0, -1);
      if (!out[i + 1]) out.push([DIFF_EQUAL, '']);
      out[i + 1][1] = line + out[i + 1][1];
    }
  }
  // A match that the moves emptied goes, so the runs on both sides of it meet.
  return out.filter(([op, text]) => op !== DIFF_EQUAL || text !== '');
}

/**
 * The diff of two texts, lines first. In a block of changed lines, each line is paired with its new form by
 * `pairLines` and compared on its own, so text of one line is never matched with text of a neighbouring line. An empty
 * match ends each pair. In a block too large to pair, lines are paired in order when both sides have as many, and the
 * rest goes out and in as whole lines. Runs of only added or only removed lines are moved up by `slideUp`. A semantic
 * cleanup runs inside each line, never across an unchanged line.
 */
function lineFirstDiff(d: Differ, a: string, b: string): [number, string][] {
  const { chars1, chars2, lineArray } = d.dmp.diff_linesToChars_(a, b);
  const linesOf = (chars: string) => Array.from({ length: chars.length }, (_, i) => lineArray[chars.charCodeAt(i)]);
  const out: [number, string][] = [];
  let removed: string[] = [];
  let added: string[] = [];
  const chars = (x: string, y: string) => {
    const diffs = d.diff(x, y);
    // Inside one line or block only: drop the short matches inside a rewritten text.
    d.dmp.diff_cleanupSemantic(diffs);
    for (const part of diffs) out.push(part);
  };
  const flush = () => {
    if (removed.length && added.length) {
      if (removed.length * added.length > PAIR_LIMIT) {
        // A large rewritten block: lines in order when both sides have as many, else whole lines out and in. A run
        // of line pairs that are not alike goes out and in as one, so a rewritten stretch is one place.
        if (removed.length === added.length) {
          let gone = '';
          let come = '';
          const run = () => {
            if (gone) out.push([DIFF_DELETE, gone], [DIFF_INSERT, come], [DIFF_EQUAL, '']);
            gone = '';
            come = '';
          };
          removed.forEach((line, i) => {
            if (!cheaplyAlike(d, line, added[i])) {
              gone += line;
              come += added[i];
              return;
            }
            run();
            chars(line, added[i]);
            out.push([DIFF_EQUAL, '']);
          });
          run();
        } else out.push([DIFF_DELETE, removed.join('')], [DIFF_INSERT, added.join('')]);
      } else
        for (const [r, x] of pairLines(d, removed, added)) {
          if (r !== null && x !== null) chars(r, x);
          else if (r !== null) out.push([DIFF_DELETE, r]);
          else if (x !== null) out.push([DIFF_INSERT, x]);
          // An empty match ends the pair, so the change of one line is never read with the next.
          out.push([DIFF_EQUAL, '']);
        }
    } else if (removed.length) out.push([DIFF_DELETE, removed.join('')]);
    else if (added.length) out.push([DIFF_INSERT, added.join('')]);
    removed = [];
    added = [];
  };
  for (const [op, text] of slideUp(d.diff(chars1, chars2))) {
    if (op === DIFF_EQUAL) {
      flush();
      out.push([DIFF_EQUAL, linesOf(text).join('')]);
    } else if (op === DIFF_DELETE) removed.push(...linesOf(text));
    else added.push(...linesOf(text));
  }
  flush();
  return out;
}

/**
 * The whole lines of `text` that the range from `start` to `end` touches, as offsets. An empty range at the start of a
 * line touches no line.
 */
function linesAround(text: string, start: number, end: number): { from: number; to: number } {
  const from = text.lastIndexOf('\n', start - 1) + 1;
  if (start === end && from === start) return { from, to: from };
  if (end > start && text[end - 1] === '\n') return { from, to: end };
  const next = text.indexOf('\n', end);
  return { from, to: next < 0 ? text.length : next + 1 };
}

/** The lines of a run of whole lines, without their line breaks. */
const splitLines = (s: string) => (s ? s.replace(/\r?\n$/, '').split(/\r?\n/) : []);

/**
 * True when a place repeats a line next to it. The place covers base offsets `from` to `to`, and the side that changed
 * it holds `side` from `start` to `end`. It repeats a line when a whole line that it removes from the base, or a whole
 * line that the side holds there, is the same as the base line just before or just after the lines it touches. Blank
 * lines do not count, because a document has many of them.
 */
function repeatsNeighbour(base: string, from: number, to: number, side: string, start: number, end: number): boolean {
  const touched = linesAround(base, from, to);
  const before = touched.from > 0 ? splitLines(base.slice(base.lastIndexOf('\n', touched.from - 2) + 1, touched.from)) : [];
  const next = base.indexOf('\n', touched.to);
  const after = splitLines(base.slice(touched.to, next < 0 ? base.length : next + 1));
  const neighbours = [...before, ...after].filter((line) => line.trim() !== '');
  if (neighbours.length === 0) return false;
  const held = linesAround(side, start, end);
  const lines = [...splitLines(base.slice(touched.from, touched.to)), ...splitLines(side.slice(held.from, held.to))];
  return lines.some((line) => line.trim() !== '' && neighbours.includes(line));
}

/** The decision for one place where the editor text and the disk text differ. */
interface Decision {
  text: string;
  /** The base range of the place when the editor text stayed against a different disk change, else null. */
  conflict: [number, number] | null;
  /** True when the two look-ups put the place at the same spot of the base. */
  sameSpot: boolean;
}

/**
 * Three-way merge. `base` is the text that the disk and the editor shared last. `local` is the editor text. `disk` is
 * the new disk text.
 *
 * The merge compares the editor text with the disk text, so a text that both hold is in the result once. Each place
 * where they differ is looked up in the base twice: through the editor's changes and through the disk's. A side left
 * a place unchanged only when both look-ups find its text there. When only the disk changed a place, the disk text
 * applies. When only the editor changed it, the editor text stays. When both changed it, a text that holds all that
 * the other side added applies. Else the place is compared again character by character, and when every part of it
 * has an answer, those apply. Else the editor text stays for the place, and `conflicts` counts it. So a place that the
 * two look-ups find in different spots, which repeated text can cause, keeps the editor text and counts as a conflict.
 * So does a change of one side that adds or removes a copy of the line next to it: the side may have moved that line
 * instead, and the texts cannot tell which.
 *
 * The merge works for at most `budgetMs`. When that time is spent, it keeps the editor text and counts one conflict.
 */
export function merge3(base: string, local: string, disk: string, budgetMs = MERGE_BUDGET_MS): MergeResult {
  if (local === base) return { text: disk, conflicts: 0 };
  if (disk === base || disk === local) return { text: local, conflicts: 0 };
  try {
    return mergeWithin(new Differ(budgetMs), base, local, disk);
  } catch (e) {
    if (e instanceof OverBudget) return { text: local, conflicts: 1 };
    throw e;
  }
}

function mergeWithin(d: Differ, base: string, local: string, disk: string): MergeResult {
  const keptLocal = keptOf(d, base, local);
  const keptDisk = keptOf(d, base, disk);

  /** One place: `mine` at offset `lp` of the editor text, `theirs` at offset `dp` of the disk text. */
  const decide = (mine: string, theirs: string, lp: number, dp: number): Decision => {
    const fromL = toBase(keptLocal, base.length, lp, false);
    const toL = toBase(keptLocal, base.length, lp + mine.length, true);
    const fromD = toBase(keptDisk, base.length, dp, false);
    const toD = toBase(keptDisk, base.length, dp + theirs.length, true);
    // True when the base holds `text` from `from` to `to`. The length comes first, so a long range is never copied.
    const holds = (from: number, to: number, text: string) => to - from === text.length && base.startsWith(text, from);
    const localSame = holds(fromL, toL, mine) && holds(fromD, toD, mine);
    const diskSame = holds(fromL, toL, theirs) && holds(fromD, toD, theirs);
    const from = Math.min(fromL, fromD);
    const to = Math.max(toL, toD);
    const sameSpot = fromL <= toD && fromD <= toL;
    // A side that adds or removes a copy of the line next to it may have moved that line instead, and the three texts
    // cannot tell which. The editor text stays there, with a conflict.
    if (localSame && !diskSame && repeatsNeighbour(base, from, to, disk, dp, dp + theirs.length)) return { text: mine, conflict: [from, to], sameSpot };
    if (diskSame && !localSame && repeatsNeighbour(base, from, to, local, lp, lp + mine.length)) return { text: mine, conflict: [from, to], sameSpot };
    if (localSame && !diskSame) return { text: theirs, conflict: null, sameSpot };
    if (diskSame && !localSame) return { text: mine, conflict: null, sameSpot };
    const both = !localSame && !diskSame ? agreed(d, base.slice(from, to), mine, theirs) : null;
    return both === null ? { text: mine, conflict: [from, to], sameSpot } : { text: both, conflict: null, sameSpot };
  };

  /** A conflicting place compared again in its parts. Null when a part still conflicts. */
  const finer = (mine: string, theirs: string, lp: number, dp: number): string | null => {
    let text = '';
    let a = 0;
    let b = 0;
    let partMine = '';
    let partTheirs = '';
    const close = () => {
      if (!partMine && !partTheirs) return true;
      const part = decide(partMine, partTheirs, lp + a - partMine.length, dp + b - partTheirs.length);
      text += part.text;
      partMine = '';
      partTheirs = '';
      return part.conflict === null;
    };
    for (const [op, chunk] of d.diff(mine, theirs)) {
      if (op === DIFF_EQUAL) {
        if (!close()) return null;
        text += chunk;
        a += chunk.length;
        b += chunk.length;
      } else if (op === DIFF_DELETE) {
        partMine += chunk;
        a += chunk.length;
      } else {
        partTheirs += chunk;
        b += chunk.length;
      }
    }
    return close() ? text : null;
  };

  let text = '';
  let lp = 0;
  let dp = 0;
  let mine = '';
  let theirs = '';
  const conflictRanges: [number, number][] = [];
  type Settled = { text: string; conflict: [number, number] | null };
  /** The text of a place that ends at `endL` and `endD`, and its base range when the editor text stays. */
  const settle = (m: string, t: string, endL: number, endD: number): Settled => {
    const startL = endL - m.length;
    const startD = endD - t.length;
    const place = decide(m, t, startL, startD);
    if (place.conflict === null) return place;
    // A finer look only for a small place that both look-ups find at the same spot of the base.
    const small = m.length + t.length <= FINER_LIMIT;
    const parts = place.sameSpot && small ? finer(m, t, startL, startD) : null;
    return parts !== null ? { text: parts, conflict: null } : place;
  };
  const emit = (place: Settled) => {
    text += place.text;
    if (place.conflict !== null) conflictRanges.push(place.conflict);
  };
  /** A place of one line pair that did not settle on its own, held to be read once more with the next pair. */
  let held: { mine: string; theirs: string; settled: Settled } | null = null;
  /**
   * Close the open place. One change of a side can span two line pairs, so at the empty match between two pairs
   * (`joinable`), a place that does not settle on its own is held and read once more together with the next pair.
   */
  const flush = (joinable: boolean) => {
    if (held && (mine || theirs)) {
      const joined = settle(held.mine + mine, held.theirs + theirs, lp, dp);
      if (joined.conflict === null) {
        emit(joined);
        held = null;
        mine = '';
        theirs = '';
        return;
      }
    }
    if (held) emit(held.settled);
    held = null;
    if (!mine && !theirs) return;
    const own = settle(mine, theirs, lp, dp);
    if (own.conflict !== null && joinable) held = { mine, theirs, settled: own };
    else emit(own);
    mine = '';
    theirs = '';
  };
  for (const [op, chunk] of lineFirstDiff(d, local, disk)) {
    if (op === DIFF_EQUAL) {
      flush(chunk === '');
      // A text that both sides hold must sit at the same spot of the base for both look-ups. Else the two sides
      // place the text around it differently, so the merge cannot trust its answers there: a conflict.
      if (chunk) {
        // The bounds of the text itself: its start to the latest base offset, its end to the earliest, so the
        // change of one side next to it does not count.
        const fromL = toBase(keptLocal, base.length, lp, true);
        const toL = toBase(keptLocal, base.length, lp + chunk.length, false);
        const fromD = toBase(keptDisk, base.length, dp, true);
        const toD = toBase(keptDisk, base.length, dp + chunk.length, false);
        if (fromL !== fromD || toL !== toD) conflictRanges.push([Math.min(fromL, fromD), Math.max(toL, toD)]);
      }
      text += chunk;
      lp += chunk.length;
      dp += chunk.length;
    } else if (op === DIFF_DELETE) {
      mine += chunk;
      lp += chunk.length;
    } else {
      theirs += chunk;
      dp += chunk.length;
    }
  }
  flush(false);
  // Places that overlap or touch in the base count as one.
  conflictRanges.sort((x, y) => x[0] - y[0]);
  let conflicts = 0;
  let reach = -1;
  for (const [from, to] of conflictRanges) {
    if (from > reach) conflicts++;
    reach = Math.max(reach, to);
  }
  return { text, conflicts };
}

/**
 * Compute a small set of changes that turns `from` into `to`.
 * The function strips the common prefix and suffix first. Then it uses
 * diff-match-patch with a semantic cleanup on the middle part, so the
 * changes follow word bounds. Adjacent delete and insert pairs become one
 * replace. The offsets refer to the old text and the changes do not overlap.
 */
export function diffToChanges(from: string, to: string): TextChange[] {
  if (from === to) return [];
  let start = 0;
  const minLen = Math.min(from.length, to.length);
  while (start < minLen && from.charCodeAt(start) === to.charCodeAt(start)) start++;
  let endA = from.length;
  let endB = to.length;
  while (endA > start && endB > start && from.charCodeAt(endA - 1) === to.charCodeAt(endB - 1)) {
    endA--;
    endB--;
  }
  // Do not split a surrogate pair at the bounds.
  if (start > 0 && isLowSurrogate(from.charCodeAt(start)) ) start--;
  if (endA < from.length && isLowSurrogate(from.charCodeAt(endA))) {
    endA++;
    endB++;
  }
  const midA = from.slice(start, endA);
  const midB = to.slice(start, endB);
  if (midA.length === 0 || midB.length === 0) {
    return [{ from: start, to: endA, insert: midB }];
  }
  // A small middle part gives one replace. It is clear and fast.
  if (midA.length + midB.length < 64) {
    return [{ from: start, to: endA, insert: midB }];
  }
  const dmp = makeDmp();
  const diffs = dmp.diff_main(midA, midB);
  dmp.diff_cleanupSemantic(diffs);
  const changes: TextChange[] = [];
  let pos = start;
  let cur: TextChange | null = null;
  for (const [op, text] of diffs) {
    if (op === DIFF_EQUAL) {
      if (cur) changes.push(cur);
      cur = null;
      pos += text.length;
    } else if (op === DIFF_DELETE) {
      if (!cur) cur = { from: pos, to: pos, insert: '' };
      cur.to += text.length;
      pos += text.length;
    } else if (op === DIFF_INSERT) {
      if (!cur) cur = { from: pos, to: pos, insert: '' };
      cur.insert += text;
    }
  }
  if (cur) changes.push(cur);
  return changes;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Apply changes (offsets in the old text, sorted, not overlapping). */
export function applyChanges(text: string, changes: readonly TextChange[]): string {
  let out = '';
  let pos = 0;
  for (const c of changes) {
    out += text.slice(pos, c.from) + c.insert;
    pos = c.to;
  }
  return out + text.slice(pos);
}

/** Find all non-overlapping start offsets of `needle` in `text`. */
export function findAll(text: string, needle: string): number[] {
  const result: number[] = [];
  if (needle.length === 0) return result;
  let i = text.indexOf(needle);
  while (i >= 0) {
    result.push(i);
    i = text.indexOf(needle, i + needle.length);
  }
  return result;
}

export { DIFF_DELETE, DIFF_INSERT, DIFF_EQUAL };
