// A block of cells on the clipboard.
// Tab-separated text from a spreadsheet, comma-separated text, or an HTML table becomes rows of plain values. A
// table pastes them cell by cell. A normal line turns them into a new markdown table.
import { parseCsv, unescapeField } from './csv';
import { gfmDialect, escapeCell, type Grid } from './table-model';

/** Rows of plain values with the same number of columns, or null. */
export type CellBlock = string[][];

function rowsOf(text: string, delimiter: string): CellBlock {
  return parseCsv(text, delimiter).rows.map((r) => r.cells.map((c) => unescapeField(c.raw)));
}

function square(rows: CellBlock): CellBlock {
  const columns = Math.max(0, ...rows.map((r) => r.length));
  return rows.map((r) => [...r, ...new Array<string>(columns - r.length).fill('')]);
}

/** The values of the first table in clipboard HTML (a web page, a word processor). A <br> is a line break. */
function htmlRows(html: string, parse: (html: string) => Document): CellBlock | null {
  if (!/<table[\s>]/i.test(html)) return null;
  const table = parse(html).querySelector('table');
  if (!table) return null;
  const rows: CellBlock = [];
  for (const tr of table.querySelectorAll('tr')) {
    const cells = [...tr.children].filter((c) => c.tagName === 'TD' || c.tagName === 'TH');
    rows.push(
      cells.map((cell) => {
        const copy = cell.cloneNode(true) as Element;
        for (const br of copy.querySelectorAll('br')) br.replaceWith('\n');
        return (copy.textContent ?? '').replace(/[ \t\r\f\v]+/g, ' ').replace(/ *\n */g, '\n').trim();
      }),
    );
  }
  return rows.length ? square(rows) : null;
}

/**
 * The block of cells on the clipboard, or null when there is none. In order: tab-separated text (what spreadsheets
 * and copied web or document tables put there), comma-separated text, an HTML table. Comma-separated text counts
 * only with two lines or more, the same number of fields in each, and no comma followed by a space, so that
 * sentences with commas stay text. One value alone is no block.
 */
export function clipboardBlock(text: string, html?: string | null, parse: (html: string) => Document = (h) => new DOMParser().parseFromString(h, 'text/html')): CellBlock | null {
  const plain = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  let rows: CellBlock | null = null;
  if (plain.includes('\t')) rows = square(rowsOf(plain, '\t'));
  else if (plain.includes('\n') && plain.includes(',')) {
    const csv = parseCsv(plain, ',');
    const counts = new Set(csv.rows.map((r) => r.cells.length));
    const spaced = csv.rows.some((r) => r.cells.slice(1).some((c) => c.raw.startsWith(' ')));
    if (csv.rows.length >= 2 && counts.size === 1 && csv.columns >= 2 && !spaced) rows = rowsOf(plain, ',');
  }
  if (!rows && html) rows = htmlRows(html, parse);
  if (!rows || rows.length * (rows[0]?.length ?? 0) < 2) return null;
  return rows;
}

/**
 * True when the clipboard is a clean grid and nothing else, for a paste on a normal line: every line has the same
 * number of fields, not every line starts with a tab (that is indented code), and clipboard HTML, if any, holds only
 * the table (a spreadsheet). A part of a web page with text and a table goes to the HTML paste, which keeps both.
 */
export function onlyBlock(text: string, html?: string | null, parse: (html: string) => Document = (h) => new DOMParser().parseFromString(h, 'text/html')): boolean {
  const plain = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  if (plain.includes('\t')) {
    const rows = parseCsv(plain, '\t').rows;
    if (new Set(rows.map((r) => r.cells.length)).size !== 1) return false;
    if (rows.every((r) => r.cells[0]?.raw === '')) return false;
  }
  if (html && /<table[\s>]/i.test(html)) {
    const body = parse(html).body;
    for (const t of body.querySelectorAll('table')) t.remove();
    if ((body.textContent ?? '').trim() !== '') return false;
  }
  return true;
}

/** A value as raw GFM cell text: a line break becomes <br>, a pipe gets a backslash. */
export function gfmCell(value: string): string {
  return escapeCell(value.replace(/\r?\n/g, '<br>'));
}

/** A new markdown table for a block: the first row is the header. */
export function blockToTable(rows: CellBlock): string {
  const columns = rows[0]?.length ?? 0;
  const grid: Grid = { cells: rows.map((r) => r.map(gfmCell)), aligns: new Array(columns).fill(null) };
  return gfmDialect.serialize(grid, '');
}
