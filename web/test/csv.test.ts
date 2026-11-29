import { describe, expect, it } from 'vitest';
import {
  csvDialect,
  detectDelimiter,
  escapeField,
  fieldDisplayOffset,
  fieldRawOffset,
  parseCsv,
  serializeCsv,
  unescapeField,
} from '../src/md/csv';
import { gridSource } from '../src/md/csvgrid';
import { deleteColumns, insertColumn, insertRow, moveRows, toGrid, toTSV } from '../src/md/table-model';
import { canShowTable, defaultMode, fileTypeOf, spellKind, usesTextFont } from '../src/modes';
import { plainSkipSpans } from '../src/spell/prose';

const raws = (source: string, d = ',') => parseCsv(source, d).rows.map((r) => r.cells.map((c) => c.raw));

describe('detectDelimiter', () => {
  it('uses the tab for .tsv', () => {
    expect(detectDelimiter('a,b\n1,2', 'tsv')).toBe('\t');
  });
  it('finds comma, semicolon, tab, and bar', () => {
    expect(detectDelimiter('a,b,c\n1,2,3\n', 'csv')).toBe(',');
    expect(detectDelimiter('Name;Preis\nApfel;1,50\nBirne;2,30\n', 'csv')).toBe(';');
    expect(detectDelimiter('a\tb\n1\t2\n', 'csv')).toBe('\t');
    expect(detectDelimiter('a|b\n1|2\n', 'csv')).toBe('|');
  });
  it('ignores delimiters inside quotes', () => {
    expect(detectDelimiter('"a;b";c\n"1;2";3\n"x;y";z\n', 'csv')).toBe(';');
    expect(detectDelimiter('"a,b,c";d\n"1,2,3";4\n', 'csv')).toBe(';');
  });
  it('gives a comma for an empty file or one column', () => {
    expect(detectDelimiter('', 'csv')).toBe(',');
    expect(detectDelimiter('one\ntwo\n', 'csv')).toBe(',');
  });
});

describe('parseCsv', () => {
  it('splits records and fields with offsets', () => {
    const m = parseCsv('a,b\n1,2', ',');
    expect(m.columns).toBe(2);
    expect(m.rows.map((r) => [r.from, r.to])).toEqual([
      [0, 3],
      [4, 7],
    ]);
    expect(m.rows[1].cells.map((c) => [c.from, c.to])).toEqual([
      [4, 5],
      [6, 7],
    ]);
  });
  it('keeps quoted delimiters, quotes, and line breaks in one field', () => {
    expect(raws('"a,b","say ""hi""","line\nbreak"\nx,y,z')).toEqual([
      ['"a,b"', '"say ""hi"""', '"line\nbreak"'],
      ['x', 'y', 'z'],
    ]);
  });
  it('handles empty fields, short rows, and empty lines', () => {
    expect(raws('a,,c\n,\nonly\n\nlast,')).toEqual([['a', '', 'c'], ['', ''], ['only'], [''], ['last', '']]);
    const m = parseCsv('a,b,c\nx', ',');
    expect(m.columns).toBe(3);
  });
  it('makes no empty record for a final line break', () => {
    expect(raws('a,b\n1,2\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });
  it('gives one empty cell for an empty source', () => {
    const m = parseCsv('', ',');
    expect(m.rows.length).toBe(1);
    expect(m.rows[0].cells).toEqual([{ raw: '', from: 0, to: 0, slot: 0 }]);
  });
  it('is lenient with an open quote', () => {
    expect(raws('"open,field\nrest')).toEqual([['"open,field\nrest']]);
  });
});

describe('field escapes', () => {
  it('unescapes quotes', () => {
    expect(unescapeField('"a,b"')).toBe('a,b');
    expect(unescapeField('"say ""hi"""')).toBe('say "hi"');
    expect(unescapeField('plain')).toBe('plain');
    expect(unescapeField('""')).toBe('');
  });
  it('quotes only when needed, or when the field had quotes', () => {
    expect(escapeField('plain', ',')).toBe('plain');
    expect(escapeField('a,b', ',')).toBe('"a,b"');
    expect(escapeField('a;b', ',')).toBe('a;b');
    expect(escapeField('a;b', ';')).toBe('"a;b"');
    expect(escapeField('say "hi"', ',')).toBe('"say ""hi"""');
    expect(escapeField('two\nlines', ',')).toBe('"two\nlines"');
    expect(escapeField('plain', ',', '"old"')).toBe('"plain"');
  });
  it('round-trips through escape and unescape', () => {
    for (const text of ['', 'x', 'a,b', 'q"q', '"', 'a\nb', ' lead and trail ']) {
      expect(unescapeField(escapeField(text, ','))).toBe(text);
    }
  });
  it('maps offsets in quoted fields', () => {
    const raw = '"a""b"';
    // display: a"b
    expect(fieldRawOffset(raw, 0)).toBe(1);
    expect(fieldRawOffset(raw, 1)).toBe(2);
    expect(fieldRawOffset(raw, 2)).toBe(4);
    expect(fieldRawOffset(raw, 3)).toBe(5);
    expect(fieldDisplayOffset(raw, 1)).toBe(0);
    expect(fieldDisplayOffset(raw, 4)).toBe(2);
    expect(fieldDisplayOffset(raw, 5)).toBe(3);
    expect(fieldRawOffset('abc', 2)).toBe(2);
    expect(fieldDisplayOffset('abc', 9)).toBe(3);
  });
});

describe('csvDialect', () => {
  const d = csvDialect(';');
  it('writes a cell with the smallest change and no padding', () => {
    const doc = 'a;bc;d';
    expect(d.planCellWrite(doc, 2, 4, 'bx')).toEqual({ change: { from: 3, to: 4, insert: 'x' }, from: 2, to: 4 });
    expect(d.planCellWrite(doc, 2, 4, 'bc').change).toBeNull();
  });
  it('appends missing fields to a short record', () => {
    const m = d.parse('a;b;c\nx')!;
    const plan = d.planAppendCell(m.rows[1], m.rows[1].to, 2, 'z');
    expect(plan.change).toEqual({ from: 7, to: 7, insert: ';;z' });
    expect([plan.from, plan.to]).toEqual([9, 10]);
  });
  it('writes structural edits with the delimiter and no trimming', () => {
    const m = d.parse('h1;h2\n a ;"b;c"\n1;2')!;
    let grid = toGrid(m);
    grid = insertRow(grid, 1);
    grid = insertColumn(grid, 2);
    expect(d.serialize(grid, '')).toBe('h1;h2;\n;;\n a ;"b;c";\n1;2;');
    const moved = moveRows(toGrid(m), 2, 2, 1)!;
    expect(d.serialize(moved.grid, '')).toBe('h1;h2\n1;2\n a ;"b;c"');
    expect(d.serialize(deleteColumns(toGrid(m), 0, 0), '')).toBe('h2\n"b;c"\n2');
  });
  it('pads short records to the column count', () => {
    expect(serializeCsv({ cells: [['a', 'b'], ['x']], aligns: [null, null] }, ',')).toBe('a,b\nx,');
  });
  it('copies cells as tab-separated text without quotes', () => {
    const m = d.parse('a;"b;c"\n"x\ny";z')!;
    expect(toTSV(m, { top: 0, left: 0, bottom: 1, right: 1 }, d.unescape)).toBe('a\tb;c\nx y\tz');
  });
});

describe('gridSource', () => {
  it('leaves the final line break outside the grid', () => {
    expect(gridSource('a,b\n1,2\n')).toBe('a,b\n1,2');
    expect(gridSource('a,b')).toBe('a,b');
    expect(gridSource('')).toBe('');
  });
});

describe('modes', () => {
  it('reads the file type from a path', () => {
    expect(fileTypeOf('C:\\data\\Report.CSV')).toBe('csv');
    expect(fileTypeOf('/x/y/notes.md')).toBe('md');
    expect(fileTypeOf('C:\\x\\README')).toBeNull();
    expect(fileTypeOf('C:\\x\\.gitignore')).toBeNull();
    expect(fileTypeOf(null)).toBeNull();
  });
  it('gives the default modes of section 17.2', () => {
    expect(defaultMode('md')).toBe('markdown');
    expect(defaultMode(null)).toBe('markdown');
    for (const t of ['txt', 'text', 'log', 'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'xml', 'py']) expect(defaultMode(t)).toBe('plain');
    expect(defaultMode('csv')).toBe('table');
    expect(defaultMode('tsv')).toBe('table');
    expect(canShowTable('csv') && !canShowTable('txt') && !canShowTable(null)).toBe(true);
  });
  it('picks the spell check by file type, not by mode', () => {
    expect(spellKind('markdown', 'md')).toBe('prose');
    expect(spellKind('plain', 'md')).toBe('words');
    expect(spellKind('plain', 'txt')).toBe('words');
    expect(spellKind('markdown', 'txt')).toBe('prose');
    expect(spellKind('plain', 'log')).toBe('off');
    expect(spellKind('plain', 'json')).toBe('off');
    expect(spellKind('plain', 'csv')).toBe('off');
    expect(spellKind('table', 'csv')).toBe('off');
  });
  it('uses the text font for prose types only', () => {
    expect(usesTextFont('txt') && usesTextFont('md') && usesTextFont(null)).toBe(true);
    expect(usesTextFont('log') || usesTextFont('json') || usesTextFont('csv')).toBe(false);
  });
});

describe('plainSkipSpans', () => {
  it('skips URLs, e-mail addresses, and paths', () => {
    const text = 'See https://example.com/a?b=1 or mail me@example.org at C:\\Users\\x and src/app now';
    const skipped = plainSkipSpans(text, 100).map((s) => text.slice(s.from - 100, s.to - 100));
    expect(skipped).toContain('https://example.com/a?b=1');
    expect(skipped).toContain('me@example.org');
    expect(skipped).toContain('C:\\Users\\x');
    expect(skipped).toContain('src/app');
    expect(skipped.join(' ')).not.toMatch(/\bSee\b|\bnow\b/);
  });
});
