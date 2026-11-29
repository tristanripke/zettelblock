// The CSV and TSV dialect of the table grid (ARCHITECTURE.md 17.4). This
// module has no DOM and no CodeMirror code, so Vitest can test it in Node.
//
// Terms are the same as in table-model.ts:
// - "source" is the text of the records, without the final line break.
// - "raw" is the source text of one field, with its quotes.
// - "display" is the text that the user edits in a cell.
import type { CellInfo, Grid, RowInfo, TableDialect, TableModel, TextEdit } from './table-model';

/** The delimiters that the Editor detects in a `.csv` file, in the order that wins a tie. */
const CANDIDATES = [',', ';', '\t', '|'];
/** The number of records that the detection reads. */
const SAMPLE_RECORDS = 50;

const QUOTE = '"';

/**
 * Count each candidate delimiter outside quotes, for each record of the
 * first records of a text. A line break inside quotes does not end a record.
 */
function countPerRecord(text: string): number[][] {
  const counts: number[][] = [];
  let current = CANDIDATES.map(() => 0);
  let quoted = false;
  for (let i = 0; i < text.length && counts.length < SAMPLE_RECORDS; i++) {
    const ch = text[i];
    if (ch === QUOTE) {
      quoted = !quoted;
      continue;
    }
    if (quoted) continue;
    if (ch === '\n') {
      counts.push(current);
      current = CANDIDATES.map(() => 0);
      continue;
    }
    const k = CANDIDATES.indexOf(ch);
    if (k >= 0) current[k]++;
  }
  if (counts.length < SAMPLE_RECORDS && current.some((n) => n > 0)) counts.push(current);
  return counts;
}

/**
 * Find the delimiter of a CSV or TSV text. A `.tsv` file uses the tab. For a
 * `.csv` file, the winner is the candidate that has the same count (more than
 * zero) in the most records. A tie goes to the earlier candidate, so an
 * empty file or a file with one column gives a comma.
 */
export function detectDelimiter(text: string, fileType: string | null): string {
  if (fileType === 'tsv') return '\t';
  const records = countPerRecord(text);
  let best = ',';
  let bestScore = 0;
  CANDIDATES.forEach((candidate, k) => {
    const frequency = new Map<number, number>();
    for (const record of records) {
      const n = record[k];
      if (n > 0) frequency.set(n, (frequency.get(n) ?? 0) + 1);
    }
    let score = 0;
    for (const f of frequency.values()) score = Math.max(score, f);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  });
  return best;
}

/** True when a raw field starts with a quote. */
export function isQuoted(raw: string): boolean {
  return raw.startsWith(QUOTE);
}

/** The end of the text inside the quotes of a quoted raw field. */
function innerEnd(raw: string): number {
  return raw.length >= 2 && raw.endsWith(QUOTE) ? raw.length - 1 : raw.length;
}

/** Raw field text to the text that the user edits: no outer quotes, and `""` becomes `"`. */
export function unescapeField(raw: string): string {
  if (!isQuoted(raw)) return raw;
  return raw.slice(1, innerEnd(raw)).replace(/""/g, QUOTE);
}

/**
 * The text that the user edits to raw field text. The field gets quotes when
 * the text holds the delimiter, a quote, or a line break, or when the field
 * had quotes before.
 */
export function escapeField(text: string, delimiter: string, previous?: string): string {
  const needs = text.includes(delimiter) || text.includes(QUOTE) || text.includes('\n') || text.includes('\r');
  if (!needs && !(previous !== undefined && isQuoted(previous))) return text;
  return QUOTE + text.replace(/"/g, '""') + QUOTE;
}

/** The raw offset for an offset in the unescaped text. */
export function fieldRawOffset(raw: string, display: number): number {
  if (!isQuoted(raw)) return Math.max(0, Math.min(display, raw.length));
  const end = innerEnd(raw);
  let d = 0;
  for (let i = 1; i < end; i++) {
    if (d >= display) return i;
    if (raw[i] === QUOTE && raw[i + 1] === QUOTE && i + 1 < end) i++;
    d++;
  }
  return end;
}

/** The offset in the unescaped text for a raw offset. */
export function fieldDisplayOffset(raw: string, offset: number): number {
  if (!isQuoted(raw)) return Math.max(0, Math.min(offset, raw.length));
  const end = Math.min(Math.max(0, offset), innerEnd(raw));
  let d = 0;
  for (let i = 1; i < end; i++) {
    if (raw[i] === QUOTE && raw[i + 1] === QUOTE && i + 1 < innerEnd(raw)) i++;
    d++;
  }
  return d;
}

/**
 * Parse the records of a CSV or TSV source. A line break ends a record,
 * except inside quotes. A line break at the very end makes no empty record.
 * The parse is lenient: text after a closing quote stays part of the field.
 */
export function parseCsv(source: string, delimiter: string): TableModel {
  const rows: RowInfo[] = [];
  const n = source.length;
  let i = 0;
  let rowFrom = 0;
  let cells: CellInfo[] = [];
  for (;;) {
    const start = i;
    if (source[i] === QUOTE) {
      i++;
      while (i < n) {
        if (source[i] === QUOTE) {
          if (source[i + 1] === QUOTE) {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
    }
    while (i < n && source[i] !== delimiter && source[i] !== '\n') i++;
    cells.push({ raw: source.slice(start, i), from: start, to: i, slot: start });
    if (i < n && source[i] === delimiter) {
      i++;
      continue;
    }
    rows.push({ cells, from: rowFrom, to: i, closed: true });
    if (i >= n) break;
    i++;
    if (i >= n) break;
    rowFrom = i;
    cells = [];
  }
  let columns = 1;
  for (const r of rows) columns = Math.max(columns, r.cells.length);
  return { rows, aligns: new Array(columns).fill(null), columns, indent: '' };
}

/** Write a grid as CSV records: the raw fields joined with the delimiter, one record per line. */
export function serializeCsv(grid: Grid, delimiter: string): string {
  const columns = Math.max(1, grid.aligns.length, ...grid.cells.map((r) => r.length));
  return grid.cells
    .map((r) => {
      const fields: string[] = [];
      for (let c = 0; c < columns; c++) fields.push(r[c] ?? '');
      return fields.join(delimiter);
    })
    .join('\n');
}

/** Plan the change that writes `raw` into the field range [from, to]: the smallest change, no padding. */
function planFieldWrite(doc: string, from: number, to: number, raw: string): { change: TextEdit | null; from: number; to: number } {
  const old = doc.slice(from, to);
  if (old === raw) return { change: null, from, to };
  let pre = 0;
  while (pre < old.length && pre < raw.length && old[pre] === raw[pre]) pre++;
  let suf = 0;
  while (suf < old.length - pre && suf < raw.length - pre && old[old.length - 1 - suf] === raw[raw.length - 1 - suf]) suf++;
  return { change: { from: from + pre, to: to - suf, insert: raw.slice(pre, raw.length - suf) }, from, to: from + raw.length };
}

/** The CSV dialect for one delimiter. */
export function csvDialect(delimiter: string): TableDialect {
  return {
    kind: 'csv',
    parse: (source) => parseCsv(source, delimiter),
    unescape: unescapeField,
    escape: (text, previous) => escapeField(text, delimiter, previous),
    rawOffset: fieldRawOffset,
    displayOffset: fieldDisplayOffset,
    planCellWrite: planFieldWrite,
    planAppendCell(row, lineEnd, col, raw) {
      // A short record gets the missing fields at its end.
      const missing = Math.max(1, col - row.cells.length + 1);
      const insert = delimiter.repeat(missing) + raw;
      const start = lineEnd + missing;
      return { change: { from: lineEnd, to: lineEnd, insert }, from: start, to: start + raw.length };
    },
    serialize: (grid) => serializeCsv(grid, delimiter),
  };
}
