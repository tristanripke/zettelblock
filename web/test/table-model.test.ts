import { describe, expect, it } from 'vitest';
import {
  backspacePlan,
  cellAt,
  deleteColumns,
  deleteRows,
  displayOffset,
  escapeCell,
  insertColumn,
  insertRow,
  minimalChange,
  moveColumns,
  moveRows,
  parseTable,
  planAppendCell,
  planCellWrite,
  planClear,
  rawOffset,
  rectOf,
  serializeTable,
  setAlign,
  textWidth,
  toGrid,
  toTSV,
  unescapeCell,
  type TextEdit,
} from '../src/md/table-model';

function apply(doc: string, edits: (TextEdit | null)[]): string {
  const sorted = edits.filter((e): e is TextEdit => !!e).sort((a, b) => b.from - a.from);
  for (const e of sorted) doc = doc.slice(0, e.from) + e.insert + doc.slice(e.to);
  return doc;
}

const raws = (src: string) => parseTable(src)!.rows.map((r) => r.cells.map((c) => c.raw));

describe('parseTable', () => {
  it('reads cells, ranges, and alignments', () => {
    const src = '| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3 |';
    const m = parseTable(src)!;
    expect(m.columns).toBe(3);
    expect(m.aligns).toEqual(['left', 'center', 'right']);
    expect(raws(src)).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
    for (const row of m.rows) for (const cell of row.cells) expect(src.slice(cell.from, cell.to)).toBe(cell.raw);
    expect(m.rows[1].closed).toBe(true);
  });

  it('reads the default alignment and rows without outer pipes', () => {
    const src = 'a | b\n--- | ---\n1 | 2';
    const m = parseTable(src)!;
    expect(m.aligns).toEqual([null, null]);
    expect(raws(src)).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(m.rows[1].closed).toBe(false);
  });

  it('keeps escaped pipes in the cell', () => {
    const src = '| a \\| b | c |\n| --- | --- |\n| x | y |';
    expect(raws(src)[0]).toEqual(['a \\| b', 'c']);
    expect(unescapeCell('a \\| b')).toBe('a | b');
  });

  it('splits at a pipe in inline code, like GFM, unless it is escaped', () => {
    expect(raws('| `a|b` | c |\n|---|---|\n| 1 | 2 |')[0]).toEqual(['`a', 'b`', 'c']);
    expect(raws('| `a\\|b` | c |\n|---|---|\n| 1 | 2 |')[0]).toEqual(['`a\\|b`', 'c']);
  });

  it('splits at a pipe after an escaped backslash', () => {
    expect(raws('| a\\\\| b |\n|---|---|')[0]).toEqual(['a\\\\', 'b']);
  });

  it('reads empty cells with an insert point inside the padding', () => {
    const src = '| a |  | |\n|---|---|---|\n||x||';
    const m = parseTable(src)!;
    const [h, r] = m.rows;
    expect(h.cells.map((c) => c.raw)).toEqual(['a', '', '']);
    expect(src.slice(h.cells[1].from - 2, h.cells[1].from + 2)).toBe('|  |'.slice(0, 4));
    expect(h.cells[1].from).toBe(h.cells[1].to);
    expect(r.cells.map((c) => c.raw)).toEqual(['', 'x', '']);
  });

  it('counts columns from the longest row (ragged rows)', () => {
    const src = '| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |';
    const m = parseTable(src)!;
    expect(m.columns).toBe(3);
    expect(m.rows[1].cells.length).toBe(1);
    expect(toGrid(m).cells).toEqual([
      ['a', 'b', ''],
      ['1', '', ''],
      ['1', '2', '3'],
    ]);
  });

  it('keeps the indent', () => {
    expect(parseTable('  | a |\n  |---|')!.indent).toBe('  ');
  });

  it('returns null for one line', () => {
    expect(parseTable('| a |')).toBeNull();
  });
});

describe('escapes and offsets', () => {
  it('escapes pipes that the user types', () => {
    expect(escapeCell('a|b')).toBe('a\\|b');
    expect(escapeCell('a\\|b')).toBe('a\\|b');
    expect(escapeCell('a\\\\|b')).toBe('a\\\\\\|b');
    expect(escapeCell('`x|y`')).toBe('`x\\|y`');
    expect(escapeCell('one\ntwo')).toBe('one two');
  });

  it('round-trips text without backslashes before pipes', () => {
    for (const t of ['a|b', '|', '||', 'x | y | z', '`a|b`']) expect(unescapeCell(escapeCell(t))).toBe(t);
  });

  it('maps offsets between raw and display text', () => {
    const raw = 'a\\|b\\|c';
    expect(unescapeCell(raw)).toBe('a|b|c');
    expect(rawOffset(raw, 0)).toBe(0);
    expect(rawOffset(raw, 1)).toBe(1);
    expect(rawOffset(raw, 2)).toBe(3);
    expect(rawOffset(raw, 5)).toBe(raw.length);
    expect(displayOffset(raw, 3)).toBe(2);
    expect(displayOffset(raw, raw.length)).toBe(5);
    for (let d = 0; d <= 5; d++) expect(displayOffset(raw, rawOffset(raw, d))).toBe(d);
  });
});

describe('cell writes', () => {
  const src = '| abc | def |\n| --- | --- |\n| x | y |';

  it('changes only the text range of the cell', () => {
    const m = parseTable(src)!;
    const cell = m.rows[0].cells[1];
    const plan = planCellWrite(src, cell.from, cell.to, 'dXf');
    expect(plan.change).toEqual({ from: cell.from + 1, to: cell.from + 2, insert: 'X' });
    expect(apply(src, [plan.change])).toBe('| abc | dXf |\n| --- | --- |\n| x | y |');
    expect(plan.to - plan.from).toBe(3);
  });

  it('writes into an empty padded cell', () => {
    const s = '| a |  |\n|---|---|';
    const cell = parseTable(s)!.rows[0].cells[1];
    const plan = planCellWrite(s, cell.from, cell.to, 'new');
    expect(apply(s, [plan.change])).toBe('| a | new |\n|---|---|');
  });

  it('adds padding when a pipe touches the cell', () => {
    const s = '|a||\n|---|---|';
    const cell = parseTable(s)!.rows[0].cells[1];
    const plan = planCellWrite(s, cell.from, cell.to, 'b');
    const next = apply(s, [plan.change]);
    expect(next).toBe('|a| b |\n|---|---|');
    expect(next.slice(plan.from, plan.to)).toBe('b');
  });

  it('keeps a trailing backslash away from the pipe', () => {
    const s = '|a|\n|---|';
    const cell = parseTable(s)!.rows[0].cells[0];
    const next = apply(s, [planCellWrite(s, cell.from, cell.to, 'a\\').change]);
    // The backslash escapes the padding space, but the pipe still ends the cell.
    expect(next).toBe('| a\\ |\n|---|');
    expect(raws(next)[0].length).toBe(1);
  });

  it('stores a typed pipe escaped and keeps the table shape', () => {
    const m = parseTable(src)!;
    const cell = m.rows[1].cells[0];
    const next = apply(src, [planCellWrite(src, cell.from, cell.to, escapeCell('x|z')).change]);
    expect(next).toBe('| abc | def |\n| --- | --- |\n| x\\|z | y |');
    expect(parseTable(next)!.rows[1].cells.length).toBe(2);
  });

  it('appends missing cells to a short row', () => {
    const s = '| a | b | c |\n|---|---|---|\n| 1 |';
    const m = parseTable(s)!;
    const row = m.rows[1];
    const plan = planAppendCell(row, row.to, 2, 'z');
    const next = apply(s, [plan.change]);
    expect(next).toBe('| a | b | c |\n|---|---|---|\n| 1 |  | z |');
    expect(next.slice(plan.from, plan.to)).toBe('z');
    expect(raws(next)[1]).toEqual(['1', '', 'z']);
  });

  it('closes an open row before it appends', () => {
    const s = 'a | b\n--- | ---\n1';
    const row = parseTable(s)!.rows[1];
    const next = apply(s, [planAppendCell(row, row.to, 1, 'q').change]);
    expect(raws(next)[1]).toEqual(['1', 'q']);
  });

  it('clears cells without reformatting', () => {
    const m = parseTable(src)!;
    const next = apply(src, planClear(m, rectOf({ row: 0, col: 0 }, { row: 1, col: 0 })));
    expect(next).toBe('|  | def |\n| --- | --- |\n|  | y |');
  });
});

describe('cellAt', () => {
  const src = '| ab | cd |\n|----|----|\n|x|y|';
  const m = parseTable(src)!;

  it('finds the cell and the offset in it', () => {
    expect(cellAt(m, src.indexOf('ab') + 1)).toEqual({ row: 0, col: 0, offset: 1 });
    expect(cellAt(m, src.indexOf('cd'))).toEqual({ row: 0, col: 1, offset: 0 });
    expect(cellAt(m, src.indexOf('cd') + 2)).toEqual({ row: 0, col: 1, offset: 2 });
    expect(cellAt(m, 0)).toEqual({ row: 0, col: 0, offset: 0 });
  });

  it('handles rows without padding', () => {
    const base = src.lastIndexOf('|x|');
    expect(cellAt(m, base + 1)).toEqual({ row: 1, col: 0, offset: 0 });
    expect(cellAt(m, base + 2)).toEqual({ row: 1, col: 0, offset: 1 });
    expect(cellAt(m, base + 3)).toEqual({ row: 1, col: 1, offset: 0 });
    expect(cellAt(m, src.length)).toEqual({ row: 1, col: 1, offset: 1 });
  });

  it('sends the delimiter row to the header', () => {
    expect(cellAt(m, src.indexOf('----') + 1).row).toBe(0);
  });
});

describe('normalized form', () => {
  it('pads columns and writes alignment colons', () => {
    const grid = {
      cells: [
        ['Name', 'Qty', 'Note'],
        ['Apple', '3', ''],
        ['Kiwi', '12', 'green'],
      ],
      aligns: ['left' as const, 'right' as const, 'center' as const],
    };
    expect(serializeTable(grid)).toBe(
      [
        '| Name  | Qty | Note  |',
        '| :---- | --: | :---: |',
        '| Apple |   3 |       |',
        '| Kiwi  |  12 | green |',
      ].join('\n'),
    );
  });

  it('uses at least three dashes and keeps escaped pipes', () => {
    const grid = { cells: [['a', 'b\\|c'], ['', '']], aligns: [null, null] };
    expect(serializeTable(grid, '  ')).toBe(['  | a   | b\\|c |', '  | --- | ---- |', '  |     |      |'].join('\n'));
  });

  it('round-trips through parse', () => {
    const src = '| a | b |\n|:-:|---|\n| `x\\|y` | **z** |';
    const out = serializeTable(toGrid(parseTable(src)!));
    expect(toGrid(parseTable(out)!)).toEqual(toGrid(parseTable(src)!));
  });

  it('counts wide characters as two', () => {
    expect(textWidth('ab')).toBe(2);
    expect(textWidth('漢字')).toBe(4);
  });
});

describe('structural edits', () => {
  const grid = {
    cells: [
      ['h1', 'h2'],
      ['a', 'b'],
      ['c', 'd'],
    ],
    aligns: [null, 'right' as const],
  };

  it('inserts rows, never above the header', () => {
    expect(insertRow(grid, 1).cells).toEqual([['h1', 'h2'], ['', ''], ['a', 'b'], ['c', 'd']]);
    expect(insertRow(grid, 3).cells[3]).toEqual(['', '']);
    expect(insertRow(grid, 0).cells[0]).toEqual(['h1', 'h2']);
  });

  it('deletes rows but keeps the header', () => {
    expect(deleteRows(grid, 1, 1).cells).toEqual([['h1', 'h2'], ['c', 'd']]);
    expect(deleteRows(grid, 0, 2).cells).toEqual([['h1', 'h2']]);
  });

  it('inserts and deletes columns, and keeps one column', () => {
    const wide = insertColumn(grid, 1);
    expect(wide.cells[0]).toEqual(['h1', '', 'h2']);
    expect(wide.aligns).toEqual([null, null, 'right']);
    expect(deleteColumns(grid, 0, 0).cells).toEqual([['h2'], ['b'], ['d']]);
    expect(deleteColumns(grid, 0, 1).cells).toEqual([['h1'], ['a'], ['c']]);
  });

  it('sets the alignment', () => {
    expect(setAlign(grid, 0, 1, 'center').aligns).toEqual(['center', 'center']);
  });

  it('does not change the input grid', () => {
    insertRow(grid, 1);
    deleteColumns(grid, 0, 0);
    expect(grid.cells.length).toBe(3);
    expect(grid.cells[0].length).toBe(2);
  });
});

describe('moving rows and columns', () => {
  const grid = {
    cells: [
      ['h1', 'h2', 'h3'],
      ['a1', 'a2', 'a3'],
      ['b1', 'b2', 'b3'],
      ['c1', 'c2', 'c3'],
    ],
    aligns: ['left' as const, null, 'right' as const],
  };
  const firsts = (g: { cells: string[][] }) => g.cells.map((r) => r[0]);

  it('moves a row down and up', () => {
    const down = moveRows(grid, 1, 1, 3)!;
    expect(firsts(down.grid)).toEqual(['h1', 'b1', 'a1', 'c1']);
    expect(down.from).toBe(2);
    const toEnd = moveRows(grid, 1, 1, 4)!;
    expect(firsts(toEnd.grid)).toEqual(['h1', 'b1', 'c1', 'a1']);
    expect(toEnd.from).toBe(3);
    const up = moveRows(grid, 3, 3, 1)!;
    expect(firsts(up.grid)).toEqual(['h1', 'c1', 'a1', 'b1']);
    expect(up.from).toBe(1);
  });

  it('moves a block of rows together', () => {
    const r = moveRows(grid, 1, 2, 4)!;
    expect(firsts(r.grid)).toEqual(['h1', 'c1', 'a1', 'b1']);
    expect(r.from).toBe(2);
  });

  it('keeps the header first', () => {
    expect(moveRows(grid, 0, 0, 2)).toBeNull();
    const r = moveRows(grid, 2, 2, 0)!;
    expect(firsts(r.grid)).toEqual(['h1', 'b1', 'a1', 'c1']);
  });

  it('returns null for a drop at the original place', () => {
    expect(moveRows(grid, 1, 1, 1)).toBeNull();
    expect(moveRows(grid, 1, 1, 2)).toBeNull();
    expect(moveRows(grid, 1, 2, 3)).toBeNull();
    expect(moveColumns(grid, 1, 1, 2)).toBeNull();
  });

  it('moves columns with their alignment', () => {
    const r = moveColumns(grid, 0, 0, 3)!;
    expect(r.grid.cells[0]).toEqual(['h2', 'h3', 'h1']);
    expect(r.grid.cells[2]).toEqual(['b2', 'b3', 'b1']);
    expect(r.grid.aligns).toEqual([null, 'right', 'left']);
    expect(r.from).toBe(2);
    const left = moveColumns(grid, 2, 2, 0)!;
    expect(left.grid.cells[1]).toEqual(['a3', 'a1', 'a2']);
    expect(left.grid.aligns).toEqual(['right', 'left', null]);
  });

  it('moves a block of columns', () => {
    const r = moveColumns(grid, 1, 2, 0)!;
    expect(r.grid.cells[0]).toEqual(['h2', 'h3', 'h1']);
    expect(r.from).toBe(0);
  });

  it('does not change the input grid', () => {
    moveRows(grid, 1, 1, 3);
    moveColumns(grid, 0, 0, 3);
    expect(firsts(grid)).toEqual(['h1', 'a1', 'b1', 'c1']);
    expect(grid.aligns).toEqual(['left', null, 'right']);
  });
});

describe('selection', () => {
  it('normalizes a rectangle', () => {
    expect(rectOf({ row: 2, col: 0 }, { row: 1, col: 3 })).toEqual({ top: 1, bottom: 2, left: 0, right: 3 });
  });

  it('plans Backspace for rows, columns, and cells', () => {
    expect(backspacePlan({ top: 1, bottom: 2, left: 0, right: 2 }, 4, 3)).toEqual({ kind: 'rows', from: 1, to: 2, clearHeader: false });
    expect(backspacePlan({ top: 0, bottom: 1, left: 0, right: 2 }, 4, 3)).toEqual({ kind: 'rows', from: 1, to: 1, clearHeader: true });
    expect(backspacePlan({ top: 0, bottom: 3, left: 1, right: 1 }, 4, 3)).toEqual({ kind: 'columns', from: 1, to: 1 });
    expect(backspacePlan({ top: 1, bottom: 2, left: 1, right: 2 }, 4, 3)).toEqual({ kind: 'clear' });
  });

  it('copies cells as tab-separated text', () => {
    const m = parseTable('| a | b \\| c |\n|---|---|\n| 1 | 2 |')!;
    expect(toTSV(m, { top: 0, bottom: 1, left: 0, right: 1 })).toBe('a\tb | c\n1\t2');
    expect(toTSV(m, { top: 1, bottom: 1, left: 1, right: 1 })).toBe('2');
  });
});

describe('minimalChange', () => {
  it('gives the smallest single change', () => {
    expect(minimalChange('abcdef', 'abXdef', 10)).toEqual({ from: 12, to: 13, insert: 'X' });
    expect(minimalChange('same', 'same')).toBeNull();
    expect(apply('aaa', [minimalChange('aaa', 'aaaa')])).toBe('aaaa');
  });
});
