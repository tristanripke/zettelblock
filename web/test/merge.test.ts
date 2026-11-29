import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { applyChanges, diffToChanges, findAll, merge3 } from '../src/merge';

/**
 * Time to spare for a merge in a test about its result. With the merge's own limit of 750 ms, a busy test machine
 * could spend that time, and the merge would then keep the editor text with a conflict, which is right but not what
 * such a test checks. The tests of the time limit use the merge's own limit.
 */
const AMPLE_MS = 60_000;

function roundTrip(a: string, b: string) {
  const changes = diffToChanges(a, b);
  expect(applyChanges(a, changes)).toBe(b);
  // The changes must be sorted and must not overlap.
  for (let i = 1; i < changes.length; i++) {
    expect(changes[i].from).toBeGreaterThanOrEqual(changes[i - 1].to);
  }
  return changes;
}

describe('diffToChanges', () => {
  it('gives no change for equal text', () => {
    expect(diffToChanges('abc', 'abc')).toEqual([]);
  });

  it('gives one small change for a single edit', () => {
    const changes = roundTrip('hello world', 'hello brave world');
    expect(changes).toEqual([{ from: 6, to: 6, insert: 'brave ' }]);
  });

  it('handles empty text on either side', () => {
    expect(roundTrip('', 'new text')).toEqual([{ from: 0, to: 0, insert: 'new text' }]);
    expect(roundTrip('old text', '')).toEqual([{ from: 0, to: 8, insert: '' }]);
    expect(roundTrip('', '')).toEqual([]);
  });

  it('keeps unchanged lines between two far edits', () => {
    const lines = Array.from({ length: 200 }, (_, i) => `line ${i} with some words`);
    const a = lines.join('\n');
    const b = ['changed first line', ...lines.slice(1, 199), 'changed last line'].join('\n');
    const changes = roundTrip(a, b);
    expect(changes.length).toBeGreaterThanOrEqual(2);
    const touched = changes.reduce((n, c) => n + (c.to - c.from), 0);
    expect(touched).toBeLessThan(80);
  });

  it('does not split a surrogate pair', () => {
    const a = 'x \u{1F600} y';
    const b = 'x \u{1F601} y';
    const changes = roundTrip(a, b);
    for (const c of changes) {
      expect(c.insert.length % 2).toBe(0);
    }
  });

  it('is fast on a large file', () => {
    const big = Array.from({ length: 20000 }, (_, i) => `Paragraph ${i}: lorem ipsum dolor sit amet.`).join('\n');
    const edited = big.replace('Paragraph 10000:', 'Paragraph 10000 (edited):') + '\nNew tail.';
    const t0 = performance.now();
    roundTrip(big, edited);
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});

describe('merge3', () => {
  const base = ['# Title', '', 'First paragraph.', '', 'Second paragraph.', '', 'Third paragraph.'].join('\n');

  it('takes the disk text when there are no local edits', () => {
    const disk = base.replace('Second', 'Changed second');
    expect(merge3(base, base, disk)).toEqual({ text: disk, conflicts: 0 });
  });

  it('keeps the local text when the disk did not change', () => {
    const local = base + '\nLocal tail.';
    expect(merge3(base, local, base).text).toBe(local);
  });

  it('merges local and disk edits in different places', () => {
    const local = base.replace('First paragraph.', 'First paragraph, typed by the user.');
    const disk = base.replace('Third paragraph.', 'Third paragraph, written by the agent.');
    const result = merge3(base, local, disk);
    expect(result.conflicts).toBe(0);
    expect(result.text).toContain('typed by the user');
    expect(result.text).toContain('written by the agent');
  });

  it('merges a disk insert above a local edit', () => {
    const local = base.replace('Third paragraph.', 'Third paragraph!');
    const disk = base.replace('# Title', '# Title\n\nAn agent note.');
    const result = merge3(base, local, disk);
    expect(result.text).toBe(local.replace('# Title', '# Title\n\nAn agent note.'));
  });

  it('keeps the local text when both sides edit the same place', () => {
    const local = base.replace('Second paragraph.', 'Second paragraph by the user.');
    const disk = base.replace('Second paragraph.', 'A totally different second line from the agent.');
    const result = merge3(base, local, disk);
    expect(result.text).toContain('by the user');
    // The disk hunk either applies next to the local edit or is a conflict.
    // It must never remove the local edit.
    expect(result.conflicts + (result.text.includes('agent') ? 1 : 0)).toBeGreaterThan(0);
  });

  it('gives the same result when both sides make the same edit', () => {
    const same = base.replace('First', 'Same');
    expect(merge3(base, same, same).text).toBe(same);
  });

  it('handles an empty base, local, or disk', () => {
    expect(merge3('', '', 'new disk').text).toBe('new disk');
    expect(merge3('', 'typed', '').text).toBe('typed');
    expect(merge3('abc', 'abc', '').text).toBe('');
    expect(merge3('', 'typed', 'disk').text).toContain('typed');
  });

  it('never sees CRLF from the Shell, and keeps LF only', () => {
    const disk = base + '\nAppended line.';
    const local = base.replace('First', 'Edited first');
    const result = merge3(base, local, disk);
    expect(result.text.includes('\r')).toBe(false);
    expect(result.text.endsWith('Appended line.')).toBe(true);
  });

  it('merges a large file', { timeout: 60_000 }, () => {
    const big = Array.from({ length: 20000 }, (_, i) => `Line ${i}: the quick brown fox.`).join('\n');
    const local = big.replace('Line 100:', 'Line 100 (user):');
    const disk = big.replace('Line 19000:', 'Line 19000 (agent):');
    // Time to spare, so a busy test machine cannot run into the merge's own time limit: this test is about the result.
    // The tests of rewritten blocks check that time limit.
    const result = merge3(big, local, disk, AMPLE_MS);
    expect(result.conflicts).toBe(0);
    expect(result.text).toContain('Line 100 (user):');
    expect(result.text).toContain('Line 19000 (agent):');
    expect(result.text.length).toBe(big.length + 7 + 8);
  });
});

describe('merge3 with a change that both sides made', () => {
  it('takes a change once when the editor and the disk both made it', () => {
    const base = 'one two three\n';
    const local = 'one two TWO three\n';
    const disk = 'one two TWO three\nfour\n';
    expect(merge3(base, local, disk)).toEqual({ text: disk, conflicts: 0 });
  });

  it('takes a shared new line once, and the disk line after it', () => {
    const base = '# Notes\n\nSome text.\n';
    const local = base + 'AGENT TYPED THIS\n';
    const disk = local + 'FROM DISK\n';
    expect(merge3(base, local, disk)).toEqual({ text: disk, conflicts: 0 });
  });

  it('keeps a disk change apart from a shared change', () => {
    const base = 'a\nb\nc\nd\n';
    const local = 'a\nb CHANGED\nc\nd\n';
    const disk = 'a\nb CHANGED\nc\nd\nNEW\n';
    expect(merge3(base, local, disk)).toEqual({ text: disk, conflicts: 0 });
  });

  it('keeps the editor text when the two sides change the same place in different ways', () => {
    const base = 'Alpha beta gamma.\n';
    const local = 'Alpha BETA gamma.\n';
    const disk = 'Alpha bEtA gamma.\n';
    expect(merge3(base, local, disk)).toEqual({ text: local, conflicts: 1 });
  });

  it('merges a disk change right beside an editor change, as both are kept', () => {
    const base = 'one two three four\n';
    const local = 'one twoX three four\n';
    const disk = 'one two Ythree four\n';
    expect(merge3(base, local, disk)).toEqual({ text: 'one twoX Ythree four\n', conflicts: 0 });
  });

  it('takes the text of one side when it holds all the text that the other side added at the same place', () => {
    expect(merge3('', 'typed\n', 'typed\nfrom disk\n')).toEqual({ text: 'typed\nfrom disk\n', conflicts: 0 });
    expect(merge3('', 'typed\nby the user\n', 'typed\n')).toEqual({ text: 'typed\nby the user\n', conflicts: 0 });
  });

  it('keeps a line that the editor added after a line that the disk changed', () => {
    const base = 'title\n\nlast line\n';
    const local = 'title\n\nlast line\nmore\n';
    const disk = 'title\n\nlast line, from an agent\n';
    expect(merge3(base, local, disk)).toEqual({ text: 'title\n\nlast line, from an agent\nmore\n', conflicts: 0 });
  });

  it('keeps the editor text where the editor deleted text that the disk changed', () => {
    expect(merge3('one two three\n', 'one three\n', 'one TWO three\n')).toEqual({ text: 'one three\n', conflicts: 1 });
  });
});

/** A small seeded random generator, so a failure repeats. */
function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] };
}

const WORDS = ['note', 'text', 'Größe', 'über', 'naïve', 'café', '漢字', 'テスト', 'emoji 😀', 'ok', 'line', 'the', 'a', 'Straße', '«quote»', 'tab\there'];

/** Base text of the given shape: lines of words, with LF or CRLF, with or without a last line break. */
function baseText(r: ReturnType<typeof random>, lines: number, eol: '\n' | '\r\n', lastBreak: boolean) {
  const out: string[] = [];
  for (let i = 0; i < lines; i++) {
    const n = 2 + r.int(8);
    out.push(Array.from({ length: n }, () => r.pick(WORDS)).join(' '));
  }
  return out.join(eol) + (lastBreak && lines > 0 ? eol : '');
}

interface Edit {
  from: number;
  to: number;
  insert: string;
  side: 'local' | 'disk' | 'both';
}

/**
 * Edits at places far enough apart that no two of them are at the same place: each sits at a line start of its own
 * line, with whole lines between. The inserted text is unique, so the merge cannot mistake it for base text.
 */
function farEdits(r: ReturnType<typeof random>, base: string, eol: string, count: number): Edit[] {
  const starts: number[] = [0];
  for (let i = base.indexOf(eol); i >= 0; i = base.indexOf(eol, i + eol.length)) starts.push(i + eol.length);
  const usable = starts.filter((s) => s <= base.length);
  const chosen: number[] = [];
  for (const s of usable) if (r.next() < 0.35 && (chosen.length === 0 || s - chosen[chosen.length - 1] > 40)) chosen.push(s);
  const edits: Edit[] = [];
  for (const at of chosen.slice(0, count)) {
    const end = base.indexOf(eol, at);
    const lineEnd = end < 0 ? base.length : end;
    const kind = r.int(3);
    const insert = `[new ${edits.length} ${r.pick(WORDS)}]`;
    const side = r.pick(['local', 'disk', 'both'] as const);
    // An insert at the line start, a replace of the line, or a delete of the line text.
    if (kind === 0) edits.push({ from: at, to: at, insert: insert + ' ', side });
    else if (kind === 1) edits.push({ from: at, to: lineEnd, insert, side });
    else edits.push({ from: at, to: lineEnd, insert: '', side });
  }
  return edits;
}

const apply = (base: string, edits: readonly Edit[]) => applyChanges(base, edits);

describe('merge3, generated texts', () => {
  const shapes: { lines: number; eol: '\n' | '\r\n'; lastBreak: boolean }[] = [
    { lines: 30, eol: '\n', lastBreak: true },
    { lines: 30, eol: '\n', lastBreak: false },
    { lines: 30, eol: '\r\n', lastBreak: true },
    { lines: 30, eol: '\r\n', lastBreak: false },
    { lines: 3, eol: '\n', lastBreak: false },
  ];

  /**
   * The checks that hold for every merge of generated edits: with no conflict the result is the expected text, the
   * text the editor added is in the result once, and no added text is there twice. Repeated text, such as two empty
   * lines, can make a place ambiguous. The merge then keeps the editor text and counts a conflict, so `conflicted`
   * says how often that happened.
   */
  const checkMerge = (seed: number, base: string, edits: Edit[], expected: string, local: string, disk: string) => {
    const result = merge3(base, local, disk, AMPLE_MS);
    if (result.conflicts === 0) expect([seed, result.text]).toEqual([seed, expected]);
    for (const e of edits) {
      const marker = e.insert.match(/^\[new \d+ /)?.[0];
      if (!marker) continue;
      const count = result.text.split(marker).length - 1;
      expect([seed, marker, count <= 1]).toEqual([seed, marker, true]);
      if (e.side !== 'disk') expect([seed, marker, count]).toEqual([seed, marker, 1]);
    }
    return result;
  };

  it('takes each change once: a change of one side, and a change that both sides made', { timeout: 60_000 }, () => {
    let conflicted = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const r = random(seed);
      const shape = shapes[seed % shapes.length];
      const base = baseText(r, shape.lines, shape.eol, shape.lastBreak);
      const edits = farEdits(r, base, shape.eol, 6);
      const local = apply(base, edits.filter((e) => e.side !== 'disk'));
      const disk = apply(base, edits.filter((e) => e.side !== 'local'));
      if (checkMerge(seed, base, edits, apply(base, edits), local, disk).conflicts > 0) conflicted++;
    }
    // Far apart changes of generated text merge without a conflict nearly always.
    expect(conflicted).toBeLessThanOrEqual(15);
  });

  it('keeps the editor text and counts a conflict where the sides differ at one place, and merges the rest', { timeout: 60_000 }, () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = random(seed + 10_000);
      const shape = shapes[seed % shapes.length];
      const base = baseText(r, shape.lines, shape.eol, shape.lastBreak);
      const edits = farEdits(r, base, shape.eol, 5);
      if (edits.length === 0) continue;
      // One place where both sides write different text.
      const clash = edits[r.int(edits.length)];
      const localEdits = edits.filter((e) => e.side !== 'disk' && e !== clash).concat({ ...clash, insert: '<editor>' });
      const diskEdits = edits.filter((e) => e.side !== 'local' && e !== clash).concat({ ...clash, insert: '<disk>' });
      const sort = (list: Edit[]) => [...list].sort((a, b) => a.from - b.from);
      const local = apply(base, sort(localEdits));
      const disk = apply(base, sort(diskEdits));
      const expected = apply(base, sort(edits.filter((e) => e !== clash).concat({ ...clash, insert: '<editor>' })));
      const result = merge3(base, local, disk, AMPLE_MS);
      expect([seed, result.text.split('<editor>').length - 1, result.text.includes('<disk>')]).toEqual([seed, 1, false]);
      expect([seed, result.conflicts >= 1]).toEqual([seed, true]);
      if (result.conflicts === 1) expect([seed, result.text]).toEqual([seed, expected]);
    }
  });

  it('returns the other side exactly when one side did not change', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const r = random(seed + 20_000);
      const shape = shapes[seed % shapes.length];
      const base = baseText(r, shape.lines, shape.eol, shape.lastBreak);
      const other = apply(base, farEdits(r, base, shape.eol, 4));
      expect(merge3(base, base, other)).toEqual({ text: other, conflicts: 0 });
      expect(merge3(base, other, base)).toEqual({ text: other, conflicts: 0 });
      expect(merge3(base, other, other)).toEqual({ text: other, conflicts: 0 });
    }
  });

  it('merges an empty file and a file that became empty', () => {
    expect(merge3('', 'typed\n', 'typed\nfrom disk\n')).toEqual({ text: 'typed\nfrom disk\n', conflicts: 0 });
    expect(merge3('', 'typed', 'other')).toEqual({ text: 'typed', conflicts: 1 });
    // The disk removed the text that the editor added to: the editor text stays, and the place counts as a conflict.
    expect(merge3('some text', 'some text, typed', '')).toEqual({ text: 'some text, typed', conflicts: 1 });
  });

  it('merges a large generated file in time', { timeout: 60_000 }, () => {
    const r = random(7);
    const base = baseText(r, 20_000, '\n', true);
    const edits = farEdits(r, base, '\n', 200);
    const local = apply(base, edits.filter((e) => e.side !== 'disk'));
    const disk = apply(base, edits.filter((e) => e.side !== 'local'));
    const t0 = performance.now();
    const result = checkMerge(0, base, edits, apply(base, edits), local, disk);
    // A busy test machine passes. A merge that grows with the square of the length would not.
    expect(performance.now() - t0).toBeLessThan(15_000);
    expect(result.conflicts).toBeLessThanOrEqual(4);
  });
});

/** Few short words, so lines repeat and a diff can line them up in more than one way. */
const FEW_WORDS = ['a', 'b', 'the', 'ab', 'ä', '😀', 'x'];

type Side = 'local' | 'disk';
interface LineEdit {
  kind: 'prefix' | 'suffix' | 'replace' | 'empty' | 'newAfter' | 'drop';
  text: string;
  side: Side | 'both';
}

/**
 * Three texts of few words for one seed: each line gets at most one edit, by one side or by both in the same way, and
 * an edit often copies another line. `expected` applies every edit once. `traceless` applies them too, but leaves out
 * the edits of a side that drops a line and adds the same line back in its place: the texts keep no trace of such a
 * pair, so a merge can only see that the line stayed.
 */
function fewWordsCase(seed: number) {
  const r = random(seed);
  const eol = seed % 3 === 0 ? '\r\n' : '\n';
  const lines = Array.from({ length: 3 + r.int(12) }, () => Array.from({ length: 1 + r.int(5) }, () => r.pick(FEW_WORDS)).join(' '));
  const lastBreak = r.next() < 0.5;
  const edits: (LineEdit | null)[] = lines.map(() => {
    if (r.next() < 0.45) return null;
    const kind = r.pick(['prefix', 'suffix', 'replace', 'empty', 'newAfter', 'drop'] as const);
    const text = r.next() < 0.5 ? r.pick(lines) : r.pick(FEW_WORDS) + ' ' + r.pick(FEW_WORDS);
    return { kind, text, side: r.pick(['local', 'disk', 'both'] as const) };
  });
  const build = (list: (string | null)[]) => {
    const kept = list.filter((l): l is string => l !== null);
    return kept.map((l, i) => l + (i < kept.length - 1 || lastBreak ? eol : '')).join('');
  };
  const covers = (e: LineEdit | null, side: Side | 'all') => !!e && (side === 'all' || e.side === 'both' || e.side === side);
  const textOf = (side: Side | 'all', list: readonly (LineEdit | null)[]) => {
    const out: (string | null)[] = [];
    lines.forEach((l, i) => {
      const e = list[i];
      if (!e || !covers(e, side)) return void out.push(l);
      if (e.kind === 'prefix') out.push(e.text + ' ' + l);
      else if (e.kind === 'suffix') out.push(l + ' ' + e.text);
      else if (e.kind === 'replace') out.push(e.text);
      else if (e.kind === 'empty') out.push('');
      else if (e.kind === 'newAfter') out.push(l, e.text);
    });
    return build(out);
  };
  // Leave out a side's pair of "add a copy of the next line" and "drop the next line".
  const without = edits.map((e) => (e ? { ...e } : null));
  for (let j = 1; j < lines.length; j++) {
    const add = without[j - 1];
    const drop = without[j];
    if (add?.kind !== 'newAfter' || add.text !== lines[j] || drop?.kind !== 'drop') continue;
    for (const side of ['local', 'disk'] as const) {
      if (!covers(add, side) || !covers(drop, side)) continue;
      const other = side === 'local' ? 'disk' : 'local';
      for (const k of [j - 1, j]) without[k] = without[k]!.side === 'both' ? { ...without[k]!, side: other } : null;
    }
  }
  return {
    base: build(lines),
    local: textOf('local', edits),
    disk: textOf('disk', edits),
    expected: textOf('all', edits),
    traceless: textOf('all', without),
  };
}

describe('merge3, texts of few words and repeated lines', () => {
  it('never gives a wrong text without a conflict, on 3,000 fixed seeds', { timeout: 60_000 }, () => {
    const silent: number[] = [];
    const otherHistory: number[] = [];
    let conflicted = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const c = fewWordsCase(seed);
      const result = merge3(c.base, c.local, c.disk, AMPLE_MS);
      if (result.conflicts > 0) conflicted++;
      else if (result.text === c.expected) continue;
      else if (result.text === c.traceless) otherHistory.push(seed);
      else silent.push(seed);
    }
    expect(silent).toEqual([]);
    // The other true history, in the two seeds of the next test only.
    expect(otherHistory).toEqual([1939, 2790]);
    // Repeated lines make many places unclear, and each one keeps the editor text with a conflict. A rise here means
    // the merge became more careful than it needs to be.
    expect(conflicted).toBeLessThanOrEqual(1300);
  });

  it.each([
    [1939, 'the whole editor text is the base text'],
    [2790, 'the editor text there is the base text'],
  ])('seed %i: gives the result of the other true history, as %s', (seed) => {
    // The editor dropped a line and added the same line back in its place. The three texts are the same as when the
    // editor left that line alone, so the merge takes it as unchanged.
    const c = fewWordsCase(seed);
    expect(c.traceless).not.toBe(c.expected);
    expect(merge3(c.base, c.local, c.disk, AMPLE_MS)).toEqual({ text: c.traceless, conflicts: 0 });
  });

  it.each([
    [8, 'the disk adds a copy of the line that the editor changed, so which copy the edit belongs to is unclear'],
    [65, 'the editor adds a copy of the last line, which the disk may have moved'],
    [763, 'the disk adds a copy of a line next to the line that the editor emptied'],
    [1300, 'the editor drops a line and changes the next one into it'],
    [171, 'the editor drops the last line and the disk the line before it, so both remove the same line break'],
    [2167, 'both sides change two lines next to each other'],
  ])('seed %i: counts a conflict where %s', (seed) => {
    const c = fewWordsCase(seed);
    expect(merge3(c.base, c.local, c.disk, AMPLE_MS).conflicts).toBeGreaterThan(0);
  });

  it('counts a conflict where the editor deletes a character right next to a character that the disk changed', () => {
    expect(merge3('AXB\n', 'AB\n', 'AXC\n')).toEqual({ text: 'AB\n', conflicts: 1 });
    // With a character between them, the two changes are apart, and both apply.
    expect(merge3('A X B\n', 'A  B\n', 'A X C\n')).toEqual({ text: 'A  C\n', conflicts: 0 });
  });
});

/** Text of a rewritten block test: lines of about 76 characters from a few words. */
function proseLine(r: ReturnType<typeof random>) {
  let s = '';
  while (s.length < 76) s += r.pick(WORDS) + ' ';
  return s.trimEnd();
}

/** The disk rewrites a block of `n` lines as `m` new lines, while the editor typed in a line above the block. */
function rewrittenBlock(n: number, m: number) {
  const r = random(n * 7 + m);
  const lines = (k: number) => Array.from({ length: k }, () => proseLine(r));
  const before = lines(20);
  const block = lines(n);
  const after = lines(20);
  const rewritten = lines(m);
  const join = (list: string[]) => list.join('\n') + '\n';
  const typed = before.map((l, i) => (i === 3 ? l + ' typed' : l));
  return {
    base: join([...before, ...block, ...after]),
    local: join([...typed, ...block, ...after]),
    disk: join([...before, ...rewritten, ...after]),
    merged: join([...typed, ...rewritten, ...after]),
  };
}

describe('merge3, time', () => {
  it('keeps the editor text and counts one conflict when its time is spent', () => {
    const c = rewrittenBlock(20, 20);
    expect(merge3(c.base, c.local, c.disk, 0)).toEqual({ text: c.local, conflicts: 1 });
  });

  it.each([
    [200, 199, 500],
    [2000, 1999, 3000],
    [2000, 2000, 3000],
  ])('merges a block of %i lines that the disk rewrote as %i lines in under %i ms', { timeout: 60_000 }, (n, m, limit) => {
    const c = rewrittenBlock(n, m);
    // With time to spare, the merge takes the rewritten block and keeps the typed line.
    expect(merge3(c.base, c.local, c.disk, AMPLE_MS)).toEqual({ text: c.merged, conflicts: 0 });
    // Within its own time limit, the merge never takes much longer than the limit. That limit counts clock time, so
    // a busy test machine still stops near it: a ratio of two sizes would not test it.
    const t0 = performance.now();
    merge3(c.base, c.local, c.disk);
    expect(performance.now() - t0).toBeLessThan(limit);
  });
});

/** A markdown document: headings, paragraphs and lists, with the blank lines between them. */
function markdownDocument(r: ReturnType<typeof random>): string[] {
  const lines: string[] = ['# Notes', ''];
  for (let section = 0; lines.length < 120; section++) {
    lines.push(`## Section ${section}`, '');
    for (let p = 1 + r.int(3); p > 0; p--) {
      for (let k = 1 + r.int(3); k > 0; k--) lines.push(proseLine(r));
      lines.push('');
    }
    if (r.next() < 0.5) {
      for (let k = 2 + r.int(3); k > 0; k--) lines.push(`- ${r.pick(WORDS)} ${r.pick(WORDS)}`);
      lines.push('');
    }
  }
  return lines;
}

/**
 * Edits of the editor and the disk on lines of a document at least three apart: typing in a line, a new paragraph, a
 * replaced line and a deleted line. `expected` holds the edits of both sides.
 */
function editsFarApart(r: ReturnType<typeof random>, lines: readonly string[]) {
  const edits: { at: number; side: Side; kind: number; n: number }[] = [];
  for (let k = 0; k < 6; k++) {
    const at = r.int(lines.length);
    if (edits.some((e) => Math.abs(e.at - at) < 3)) continue;
    edits.push({ at, side: k % 2 ? 'disk' : 'local', kind: r.int(4), n: k });
  }
  const textOf = (side: Side | 'all') => {
    const out: string[] = [];
    lines.forEach((l, i) => {
      const e = edits.find((x) => x.at === i && (side === 'all' || x.side === side));
      if (!e) return void out.push(l);
      if (e.kind === 0) out.push(`${l} typed ${e.n}`);
      else if (e.kind === 1) out.push(l, '', `A new paragraph ${e.n}.`);
      else if (e.kind === 2) out.push(`Replaced line ${e.n}.`);
      else if (l === '') out.push(l);
    });
    return out.join('\n') + '\n';
  };
  return { base: lines.join('\n') + '\n', local: textOf('local'), disk: textOf('disk'), expected: textOf('all') };
}

/** Merge the far-apart edits of many documents: no wrong text, and the number of merges that count a conflict. */
function mergeFarApart(documents: (r: ReturnType<typeof random>, seed: number) => string[], runs: number, seedBase: number): number {
  let conflicted = 0;
  for (let seed = 1; seed <= runs; seed++) {
    const r = random(seed + seedBase);
    const c = editsFarApart(r, documents(r, seed));
    const result = merge3(c.base, c.local, c.disk, AMPLE_MS);
    if (result.conflicts > 0) conflicted++;
    else expect([seed, result.text]).toEqual([seed, c.expected]);
  }
  return conflicted;
}

describe('merge3, markdown documents', () => {
  it('merges edits of the two sides at least three lines apart without a wrong text, and nearly always without a conflict', { timeout: 60_000 }, () => {
    expect(mergeFarApart((r) => markdownDocument(r), 300, 30_000)).toBeLessThanOrEqual(3);
  });

  it('does the same on 1,000 windows of 120 lines of real markdown', { timeout: 60_000 }, () => {
    // A fixed copy of documentation, so the text and the count stay the same in every tree and over time.
    const lines = readFileSync(fileURLToPath(new URL('./fixtures/merge-markdown.md', import.meta.url)), 'utf8').replace(/\r\n/g, '\n').split('\n');
    const windowOf = (r: ReturnType<typeof random>) => {
      const start = r.int(Math.max(1, lines.length - 120));
      return lines.slice(start, start + 120);
    };
    // 4 today. A merge that misplaces paragraphs next to blank lines counts dozens here.
    expect(mergeFarApart(windowOf, 1000, 40_000)).toBeLessThanOrEqual(6);
  });
});

describe('findAll', () => {
  it('finds non-overlapping matches', () => {
    expect(findAll('aaaa', 'aa')).toEqual([0, 2]);
    expect(findAll('abc', 'x')).toEqual([]);
    expect(findAll('abc', '')).toEqual([]);
  });
});
