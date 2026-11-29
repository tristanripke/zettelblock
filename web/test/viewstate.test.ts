import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { clampLineColumn, resolveViewState } from '../src/viewstate';

const doc = Text.of(['# Title', '', 'Some text here.', 'Last']);

describe('clampLineColumn', () => {
  it('gives the offset for a valid line and column', () => {
    expect(clampLineColumn(doc, { line: 1, column: 1 })).toBe(0);
    expect(clampLineColumn(doc, { line: 3, column: 6 })).toBe(doc.line(3).from + 5);
  });

  it('clamps to the document', () => {
    expect(clampLineColumn(doc, { line: 3, column: 999 })).toBe(doc.line(3).to);
    expect(clampLineColumn(doc, { line: 99, column: 1 })).toBe(doc.length);
    expect(clampLineColumn(doc, { line: 0, column: -5 })).toBe(0);
    expect(clampLineColumn(doc, { line: 2.7, column: 1 })).toBe(doc.line(2).from);
  });

  it('gives null for values that are not positions', () => {
    expect(clampLineColumn(doc, null)).toBeNull();
    expect(clampLineColumn(doc, 'x')).toBeNull();
    expect(clampLineColumn(doc, { line: 'a', column: 1 })).toBeNull();
    expect(clampLineColumn(doc, { line: Number.NaN, column: 1 })).toBeNull();
  });
});

describe('resolveViewState', () => {
  it('resolves a valid state', () => {
    const r = resolveViewState(doc, { anchor: { line: 3, column: 1 }, head: { line: 3, column: 5 }, topLine: 2, topOffset: 12 });
    expect(r).toEqual({ anchor: doc.line(3).from, head: doc.line(3).from + 4, topLine: 2, topOffset: 12 });
  });

  it('clamps a state from a longer document', () => {
    const r = resolveViewState(doc, { anchor: { line: 50, column: 3 }, head: { line: 50, column: 3 }, topLine: 40, topOffset: -3 });
    expect(r).toEqual({ anchor: doc.length, head: doc.length, topLine: 4, topOffset: 0 });
  });

  it('fills in missing parts', () => {
    expect(resolveViewState(doc, { head: { line: 3, column: 2 } })).toEqual({
      anchor: doc.line(3).from + 1,
      head: doc.line(3).from + 1,
      topLine: 3,
      topOffset: 0,
    });
    expect(resolveViewState(doc, { topLine: 2, topOffset: Number.POSITIVE_INFINITY })).toEqual({ anchor: 0, head: 0, topLine: 2, topOffset: 0 });
  });

  it('never throws on a bad state', () => {
    for (const bad of [null, undefined, 42, 'state', [], { anchor: 5 }, { topLine: '3' }]) {
      expect(() => resolveViewState(doc, bad)).not.toThrow();
    }
    expect(resolveViewState(doc, null)).toBeNull();
    expect(resolveViewState(Text.of(['']), { anchor: { line: 3, column: 3 }, topLine: 3 })).toEqual({ anchor: 0, head: 0, topLine: 1, topOffset: 0 });
  });
});
