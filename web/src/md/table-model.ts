// Pure logic for the table editor (ARCHITECTURE.md section 12). This module
// has no DOM and no CodeMirror code, so Vitest can test it in Node.
//
// Terms:
// - "source" is the markdown text of the whole table, all lines.
// - "raw" is the source text of one cell, without padding. Pipes in it stay
//   escaped (`\|`).
// - "display" is the text that the user edits in a cell. It shows `|` where
//   the source has `\|`.
// - Offsets in a TableModel are relative to the start of the source.

export type Align = 'left' | 'center' | 'right' | null;

export interface CellInfo {
  /** The source text of the cell without padding. Pipes stay escaped. */
  raw: string;
  /** The range of `raw` in the source. For an empty cell, from equals to. */
  from: number;
  to: number;
  /** The start of the space for the cell: after the pipe before it, or the line start. */
  slot: number;
}

export interface RowInfo {
  cells: CellInfo[];
  /** The start and end of the line in the source. */
  from: number;
  to: number;
  /** True when the row ends with a pipe (only whitespace after it). */
  closed: boolean;
}

export interface TableModel {
  /** rows[0] is the header row. The delimiter row is not in this list. */
  rows: RowInfo[];
  aligns: Align[];
  /** The largest cell count of all rows and the delimiter row. */
  columns: number;
  /** The leading whitespace of the first line. A rewrite keeps it. */
  indent: string;
}

export interface CellPos {
  row: number;
  col: number;
}

export interface Rect {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

/** A table as plain data: raw cell texts and alignments. Structural edits work on this. */
export interface Grid {
  cells: string[][];
  aligns: Align[];
}

const isBlank = (ch: string) => ch === ' ' || ch === '\t';

/**
 * Split one row line into cells, with the same rules as the Lezer GFM table
 * parser: a pipe after an odd number of backslashes is part of the cell
 * text, also inside inline code. An empty part before the first pipe or
 * after the last pipe is not a cell.
 */
function parseRow(text: string, lineFrom: number): { cells: CellInfo[]; closed: boolean } {
  let start = 0;
  while (start < text.length && isBlank(text[start])) start++;
  const pipes: number[] = [];
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === '|' && !esc) pipes.push(i);
    esc = !esc && ch === '\\';
  }
  const bounds: [number, number][] = [];
  let segStart = start;
  for (const p of pipes) {
    bounds.push([segStart, p]);
    segStart = p + 1;
  }
  bounds.push([segStart, text.length]);
  const blank = ([a, b]: [number, number]) => {
    for (let i = a; i < b; i++) if (!isBlank(text[i])) return false;
    return true;
  };
  let first = 0;
  let last = bounds.length - 1;
  if (pipes.length > 0 && blank(bounds[0])) first = 1;
  const closed = pipes.length > 0 && blank(bounds[last]);
  if (closed) last--;
  const cells: CellInfo[] = [];
  for (let k = first; k <= last; k++) {
    const [a, b] = bounds[k];
    let from = a;
    let to = b;
    while (from < to && isBlank(text[from])) from++;
    while (to > from && isBlank(text[to - 1])) to--;
    // Keep a backslash-escaped blank at the end as cell text.
    if (to < b && to > from && text[to - 1] === '\\') to++;
    if (from === to) {
      // An empty cell. Put the insert point after the first padding space.
      from = to = a + Math.min(1, b - a);
    }
    cells.push({ raw: text.slice(from, to), from: lineFrom + from, to: lineFrom + to, slot: lineFrom + a });
  }
  return { cells, closed };
}

function parseAlign(raw: string): Align {
  const t = raw.trim();
  const left = t.startsWith(':');
  const right = t.endsWith(':') && t.length > 1;
  if (left && right) return 'center';
  if (right) return 'right';
  if (left) return 'left';
  return null;
}

/** Parse the source of a GFM table. Return null when it has fewer than two lines. */
export function parseTable(source: string): TableModel | null {
  const lines = source.split('\n');
  if (lines.length < 2) return null;
  const rows: RowInfo[] = [];
  let aligns: Align[] = [];
  let offset = 0;
  lines.forEach((line, index) => {
    const parsed = parseRow(line, offset);
    if (index === 1) aligns = parsed.cells.map((c) => parseAlign(c.raw));
    else rows.push({ cells: parsed.cells, from: offset, to: offset + line.length, closed: parsed.closed });
    offset += line.length + 1;
  });
  let columns = aligns.length;
  for (const r of rows) columns = Math.max(columns, r.cells.length);
  columns = Math.max(1, columns);
  const indent = /^[ \t]*/.exec(lines[0])?.[0] ?? '';
  return { rows, aligns, columns, indent };
}

/* Escapes */

/** Turn the raw text of a cell into the text that the user edits (`\|` becomes `|`). */
export function unescapeCell(raw: string): string {
  return raw.replace(/\\\|/g, '|');
}

/**
 * Turn the text that the user edits into raw cell text. A pipe gets a
 * backslash, unless an odd number of backslashes is already before it.
 * Line breaks become spaces, because a row is one line.
 */
export function escapeCell(text: string): string {
  let out = '';
  let backslashes = 0;
  for (const ch of text.replace(/\r?\n/g, ' ')) {
    if (ch === '|' && backslashes % 2 === 0) out += '\\';
    out += ch;
    backslashes = ch === '\\' ? backslashes + 1 : 0;
  }
  return out;
}

/** Give the raw offset for an offset in the unescaped text. */
export function rawOffset(raw: string, display: number): number {
  let d = 0;
  for (let i = 0; i < raw.length; i++) {
    if (d >= display) return i;
    if (raw[i] === '\\' && raw[i + 1] === '|') continue;
    d++;
  }
  return raw.length;
}

/** Give the offset in the unescaped text for a raw offset. */
export function displayOffset(raw: string, offset: number): number {
  let d = 0;
  const end = Math.max(0, Math.min(offset, raw.length));
  for (let i = 0; i < end; i++) {
    if (raw[i] === '\\' && raw[i + 1] === '|') continue;
    d++;
  }
  return d;
}

/* Cell edits: change only the text range of one cell (12.2). */

/**
 * Plan the change that writes `raw` into the cell range [from, to] of
 * `doc`. The change is the smallest that does the job. When a pipe touches
 * the range, the change adds one space of padding. Return the change and
 * the new range of the cell text.
 */
export function planCellWrite(
  doc: string,
  from: number,
  to: number,
  raw: string,
): { change: TextEdit | null; from: number; to: number } {
  const old = doc.slice(from, to);
  const lead = raw.length > 0 && doc[from - 1] === '|' ? ' ' : '';
  const trail = raw.length > 0 && doc[to] === '|' ? ' ' : '';
  if (lead || trail) {
    const start = from + lead.length;
    return { change: { from, to, insert: lead + raw + trail }, from: start, to: start + raw.length };
  }
  if (old === raw) return { change: null, from, to };
  let pre = 0;
  while (pre < old.length && pre < raw.length && old[pre] === raw[pre]) pre++;
  let suf = 0;
  while (suf < old.length - pre && suf < raw.length - pre && old[old.length - 1 - suf] === raw[raw.length - 1 - suf]) suf++;
  return {
    change: { from: from + pre, to: to - suf, insert: raw.slice(pre, raw.length - suf) },
    from,
    to: from + raw.length,
  };
}

/**
 * Plan the change that writes `raw` into a cell that the row does not have
 * yet (a short row). The change appends the missing cells at the end of the
 * line. `lineEnd` is the offset of the line end in the document.
 */
export function planAppendCell(row: RowInfo, lineEnd: number, col: number, raw: string): { change: TextEdit; from: number; to: number } {
  let insert = row.closed ? '' : ' |';
  for (let k = row.cells.length; k < col; k++) insert += '  |';
  insert += ' ';
  const start = lineEnd + insert.length;
  insert += raw + ' |';
  return { change: { from: lineEnd, to: lineEnd, insert }, from: start, to: start + raw.length };
}

/** Find the cell at a source offset. Positions on the delimiter row go to the header. */
export function cellAt(model: TableModel, offset: number): CellPos & { offset: number } {
  let row = 0;
  for (let r = 0; r < model.rows.length; r++) {
    if (offset >= model.rows[r].from) row = r;
  }
  const info = model.rows[row];
  // The delimiter row sits between rows[0] and rows[1].
  if (row === 0 && offset > info.to) return { row: 0, col: 0, offset: 0 };
  const cells = info.cells;
  if (cells.length === 0) return { row, col: 0, offset: 0 };
  // A cell owns the space from the pipe before it to the pipe after it.
  let col = 0;
  for (let c = 1; c < cells.length; c++) if (cells[c].slot <= offset) col = c;
  const cell = cells[col];
  return { row, col, offset: Math.max(0, Math.min(cell.raw.length, offset - cell.from)) };
}

/* Normalized form (12.2): one space inside each pipe, equal column widths,
   and alignment colons in the delimiter row. */

function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

/** The width of a text in a monospace font: wide East Asian characters and emoji count two. */
export function textWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += isWide(ch.codePointAt(0) ?? 0) ? 2 : 1;
  return w;
}

function pad(text: string, width: number, align: Align): string {
  const space = Math.max(0, width - textWidth(text));
  if (align === 'right') return ' '.repeat(space) + text;
  if (align === 'center') {
    const left = Math.floor(space / 2);
    return ' '.repeat(left) + text + ' '.repeat(space - left);
  }
  return text + ' '.repeat(space);
}

function delimiter(width: number, align: Align): string {
  if (align === 'left') return ':' + '-'.repeat(width - 1);
  if (align === 'right') return '-'.repeat(width - 1) + ':';
  if (align === 'center') return ':' + '-'.repeat(width - 2) + ':';
  return '-'.repeat(width);
}

/** Write a grid as a normalized GFM table. Short rows get empty cells. */
export function serializeTable(grid: Grid, indent = ''): string {
  const columns = Math.max(1, grid.aligns.length, ...grid.cells.map((r) => r.length));
  const cell = (r: string[], c: number) => (r[c] ?? '').trim();
  const widths: number[] = [];
  for (let c = 0; c < columns; c++) {
    let w = 3;
    for (const r of grid.cells) w = Math.max(w, textWidth(cell(r, c)));
    widths.push(w);
  }
  const line = (parts: string[]) => `${indent}| ${parts.join(' | ')} |`;
  const out: string[] = [];
  grid.cells.forEach((r, i) => {
    out.push(line(widths.map((w, c) => pad(cell(r, c), w, grid.aligns[c] ?? null))));
    if (i === 0) out.push(line(widths.map((w, c) => delimiter(w, grid.aligns[c] ?? null))));
  });
  return out.join('\n');
}

/** Copy a model into a grid with full rows. */
export function toGrid(model: TableModel): Grid {
  const cells = model.rows.map((r) => {
    const row: string[] = [];
    for (let c = 0; c < model.columns; c++) row.push(r.cells[c]?.raw ?? '');
    return row;
  });
  const aligns: Align[] = [];
  for (let c = 0; c < model.columns; c++) aligns.push(model.aligns[c] ?? null);
  return { cells, aligns };
}

/* Structural edits. Each returns a new grid. */

/** Insert an empty row before row `at`. The header stays first, so `at` is at least 1. */
export function insertRow(grid: Grid, at: number): Grid {
  const columns = grid.aligns.length;
  const index = Math.max(1, Math.min(at, grid.cells.length));
  const cells = grid.cells.map((r) => r.slice());
  cells.splice(index, 0, new Array<string>(columns).fill(''));
  return { cells, aligns: grid.aligns.slice() };
}

/** Delete rows `from` to `to` (both included). The header row stays. */
export function deleteRows(grid: Grid, from: number, to: number): Grid {
  const a = Math.max(1, from);
  const cells = grid.cells.filter((_r, i) => i < a || i > to);
  return { cells, aligns: grid.aligns.slice() };
}

/** Insert an empty column before column `at`. */
export function insertColumn(grid: Grid, at: number): Grid {
  const index = Math.max(0, Math.min(at, grid.aligns.length));
  const cells = grid.cells.map((r) => {
    const row = r.slice();
    row.splice(index, 0, '');
    return row;
  });
  const aligns = grid.aligns.slice();
  aligns.splice(index, 0, null);
  return { cells, aligns };
}

/** Delete columns `from` to `to` (both included). At least one column stays. */
export function deleteColumns(grid: Grid, from: number, to: number): Grid {
  const columns = grid.aligns.length;
  const b = Math.min(to, columns - 1);
  // When the range covers all columns, the first column stays.
  const a = from <= 0 && b >= columns - 1 ? 1 : from;
  const keep = (_v: unknown, c: number) => c < a || c > b;
  return { cells: grid.cells.map((r) => r.filter(keep)), aligns: grid.aligns.filter(keep) };
}

/** Set the alignment of columns `from` to `to`. */
export function setAlign(grid: Grid, from: number, to: number, align: Align): Grid {
  const aligns = grid.aligns.map((a, c) => (c >= from && c <= to ? align : a));
  return { cells: grid.cells.map((r) => r.slice()), aligns };
}

/**
 * Move the rows `from` to `to` (a block) so that they stand before row
 * `before` of the original grid. The header row (0) does not move, and no
 * row goes above it. Return null when the move changes nothing. `from` in
 * the result is the new index of the first moved row.
 */
export function moveRows(grid: Grid, from: number, to: number, before: number): { grid: Grid; from: number } | null {
  const n = grid.cells.length;
  if (from < 1 || to < from || to >= n) return null;
  const at0 = Math.max(1, Math.min(before, n));
  if (at0 >= from && at0 <= to + 1) return null;
  const cells = grid.cells.map((r) => r.slice());
  const block = cells.splice(from, to - from + 1);
  const at = at0 > to ? at0 - block.length : at0;
  cells.splice(at, 0, ...block);
  return { grid: { cells, aligns: grid.aligns.slice() }, from: at };
}

/**
 * Move the columns `from` to `to` (a block) so that they stand before
 * column `before` of the original grid. The alignments move with them.
 * Return null when the move changes nothing.
 */
export function moveColumns(grid: Grid, from: number, to: number, before: number): { grid: Grid; from: number } | null {
  const n = grid.aligns.length;
  if (from < 0 || to < from || to >= n) return null;
  const at0 = Math.max(0, Math.min(before, n));
  if (at0 >= from && at0 <= to + 1) return null;
  const count = to - from + 1;
  const at = at0 > to ? at0 - count : at0;
  const move = <T>(list: T[]): T[] => {
    const out = list.slice();
    const block = out.splice(from, count);
    out.splice(at, 0, ...block);
    return out;
  };
  return { grid: { cells: grid.cells.map((r) => move(r)), aligns: move(grid.aligns) }, from: at };
}

/* Cell selection (12.1) */

export function rectOf(a: CellPos, b: CellPos): Rect {
  return {
    top: Math.min(a.row, b.row),
    bottom: Math.max(a.row, b.row),
    left: Math.min(a.col, b.col),
    right: Math.max(a.col, b.col),
  };
}

export function inRect(rect: Rect, row: number, col: number): boolean {
  return row >= rect.top && row <= rect.bottom && col >= rect.left && col <= rect.right;
}

export type BackspacePlan =
  | { kind: 'rows'; from: number; to: number; clearHeader: boolean }
  | { kind: 'columns'; from: number; to: number }
  | { kind: 'clear' };

/**
 * Decide what Backspace does with a cell selection. Whole rows: delete the
 * rows (the header row stays, but its text is cleared). Whole columns:
 * delete the columns. Else: clear the text of the cells.
 */
export function backspacePlan(rect: Rect, rows: number, columns: number): BackspacePlan {
  const wholeRows = rect.left === 0 && rect.right >= columns - 1;
  const wholeColumns = rect.top === 0 && rect.bottom >= rows - 1;
  if (wholeRows) return { kind: 'rows', from: Math.max(1, rect.top), to: rect.bottom, clearHeader: rect.top === 0 };
  if (wholeColumns) return { kind: 'columns', from: rect.left, to: rect.right };
  return { kind: 'clear' };
}

/** Plan the changes that clear the text of the cells in `rect`. They do not reformat the table. */
export function planClear(model: TableModel, rect: Rect): TextEdit[] {
  const out: TextEdit[] = [];
  for (let r = rect.top; r <= rect.bottom; r++) {
    const row = model.rows[r];
    if (!row) continue;
    for (let c = rect.left; c <= rect.right; c++) {
      const cell = row.cells[c];
      if (cell && cell.to > cell.from) out.push({ from: cell.from, to: cell.to, insert: '' });
    }
  }
  return out;
}

/** The selected cells as tab-separated text, one line for each row. */
export function toTSV(model: TableModel, rect: Rect, unescape: (raw: string) => string = unescapeCell): string {
  const lines: string[] = [];
  for (let r = rect.top; r <= rect.bottom; r++) {
    const parts: string[] = [];
    for (let c = rect.left; c <= rect.right; c++) {
      parts.push(unescape(model.rows[r]?.cells[c]?.raw ?? '').replace(/\t/g, ' ').replace(/\n/g, ' '));
    }
    lines.push(parts.join('\t'));
  }
  return lines.join('\n');
}

/* Dialects (ARCHITECTURE.md 17.4). The grid controller works with a table
   model and a dialect. The dialect knows the text format of the source. */

export interface TableDialect {
  /** `gfm` for a markdown table, `csv` for a CSV or TSV file. */
  readonly kind: 'gfm' | 'csv';
  /** Parse the source. Null when it is no table. */
  parse(source: string): TableModel | null;
  /** Raw cell text to the text that the user edits. */
  unescape(raw: string): string;
  /** The text that the user edits to raw cell text. `previous` is the raw text before the edit. */
  escape(text: string, previous?: string): string;
  /** The raw offset for an offset in the unescaped text. */
  rawOffset(raw: string, display: number): number;
  /** The offset in the unescaped text for a raw offset. */
  displayOffset(raw: string, offset: number): number;
  /** Plan the change that writes `raw` into the cell range [from, to] of `doc`. */
  planCellWrite(doc: string, from: number, to: number, raw: string): { change: TextEdit | null; from: number; to: number };
  /** Plan the change that writes `raw` into a cell that the row does not have yet. */
  planAppendCell(row: RowInfo, lineEnd: number, col: number, raw: string): { change: TextEdit; from: number; to: number };
  /** Write a grid as source text (a structural edit). */
  serialize(grid: Grid, indent: string): string;
}

/** The GFM table dialect: the markdown tables of section 12. */
export const gfmDialect: TableDialect = {
  kind: 'gfm',
  parse: parseTable,
  unescape: unescapeCell,
  escape: (text) => escapeCell(text),
  rawOffset,
  displayOffset,
  planCellWrite,
  planAppendCell,
  serialize: serializeTable,
};

/** The smallest single change that turns `a` into `b`. */
export function minimalChange(a: string, b: string, offset = 0): TextEdit | null {
  if (a === b) return null;
  let pre = 0;
  const max = Math.min(a.length, b.length);
  while (pre < max && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  return { from: offset + pre, to: offset + a.length - suf, insert: b.slice(pre, b.length - suf) };
}
