// Column widths and row heights of the table grid (ARCHITECTURE.md 12.1 and
// 15). The sizes are not part of the file. Each document keeps them in a
// SizeStore, and the Editor sends them with the view state. This module has
// no DOM, so Vitest can test it in Node.
import { invertedEffects } from '@codemirror/commands';
import { StateEffect } from '@codemirror/state';

/** The sizes of one table. Null means automatic. */
export interface TableSizes {
  /** Column widths in CSS pixels. */
  w: (number | null)[];
  /** Row heights in CSS pixels. */
  h: (number | null)[];
}

/** The sizes of one table as code outside their owner reads them: no write of a width or a height. */
export interface ReadonlySizes {
  readonly w: readonly (number | null)[];
  readonly h: readonly (number | null)[];
}

/** The smallest column width. */
export const MIN_COLUMN = 48;
/** The width of a column that a structural edit inserts into a sized table. */
export const NEW_COLUMN = 120;
/** The largest width that a double-click fit gives. */
export const FIT_MAX = 480;
/** The smallest row height that a drag gives. The content can make a row taller. */
export const MIN_ROW = 24;
const MAX_SIZE = 4000;
const MAX_HEADER = 200;

/** The key of a table: its position among the tables of the file, and its header line. */
export function tableKey(index: number, header: string): string {
  return `${index}|${header.trim().slice(0, MAX_HEADER)}`;
}

function headerOf(key: string): string {
  const bar = key.indexOf('|');
  return bar < 0 ? '' : key.slice(bar + 1);
}

/** True when the sizes set nothing: no width and no height. */
export function isEmpty(sizes: ReadonlySizes | null | undefined): boolean {
  return !sizes || (sizes.w.every((v) => v === null) && sizes.h.every((v) => v === null));
}

export function copySizes(s: ReadonlySizes): TableSizes {
  return { w: s.w.slice(), h: s.h.slice() };
}

/** Cut a list or fill it with `fill` to length `n`. */
export function fitLength<T>(list: readonly T[], n: number, fill: T): T[] {
  const out = list.slice(0, n);
  while (out.length < n) out.push(fill);
  return out;
}

/** Fit the sizes to a table shape. A table with widths gets NEW_COLUMN for added columns. */
export function fitSizes(sizes: TableSizes, columns: number, rows: number): TableSizes {
  const hasWidths = sizes.w.some((v) => v !== null);
  return { w: fitLength(sizes.w, columns, hasWidths ? NEW_COLUMN : null), h: fitLength(sizes.h, rows, null) };
}

/* Remaps for structural edits. They mirror the grid edits of table-model.ts. */

export function insertAt<T>(list: readonly T[], at: number, value: T): T[] {
  const out = list.slice();
  out.splice(Math.max(0, Math.min(at, out.length)), 0, value);
  return out;
}

/** Remove the items `from` to `to` (both included). */
export function removeRange<T>(list: readonly T[], from: number, to: number): T[] {
  return list.filter((_v, i) => i < from || i > to);
}

/** Move the block `from` to `to` before item `before` of the original list (like moveRows). */
export function moveBlock<T>(list: readonly T[], from: number, to: number, before: number): T[] {
  const out = list.slice();
  const block = out.splice(from, to - from + 1);
  const at = before > to ? before - block.length : before;
  out.splice(Math.max(0, Math.min(at, out.length)), 0, ...block);
  return out;
}

/**
 * The widths for a new header row, from the widths of the old one. An edit from outside (an agent, the disk) changed
 * the number of columns, and the widths must stay with their columns (12.1). A header text that is in each row once
 * keeps its width. Another header (empty, or in a row more than once) keeps the width at its position, but only
 * where the text there is the same as before. Any other column is new and gets NEW_COLUMN (null in a table without
 * widths). The widths of removed columns are gone.
 */
export function matchWidths(oldHeaders: readonly string[], widths: readonly (number | null)[], newHeaders: readonly string[]): (number | null)[] {
  const old = oldHeaders.map((h) => h.trim());
  const now = newHeaders.map((h) => h.trim());
  const count = (list: string[]) => {
    const m = new Map<string, number>();
    for (const h of list) m.set(h, (m.get(h) ?? 0) + 1);
    return m;
  };
  const inOld = count(old);
  const inNew = count(now);
  const fill = widths.some((v) => v !== null) ? NEW_COLUMN : null;
  return now.map((h, j) => {
    if (h !== '' && inOld.get(h) === 1 && inNew.get(h) === 1) return widths[old.indexOf(h)] ?? fill;
    if (j < old.length && old[j] === h) return widths[j] ?? fill;
    return fill;
  });
}

/**
 * The sizes of one table before and after a structural edit (12.1). The edit carries this effect, so undo and redo
 * give back the sizes together with the text. `from` is the start of the table, which a structural edit keeps.
 */
export interface SizesChange {
  from: number;
  sizes: TableSizes | null;
  prev: TableSizes | null;
}

// Text inserted right at the table start goes above the table (a line typed above it): the start moves after it.
export const sizesEffect = StateEffect.define<SizesChange>({ map: (v, mapping) => ({ ...v, from: mapping.mapPos(v.from, 1) }) });

/** Puts the sizes effect into the history: undo gets the old sizes, redo the new ones. */
export const sizesHistory = invertedEffects.of((tr) =>
  tr.effects.filter((e) => e.is(sizesEffect)).map((e) => sizesEffect.of({ from: e.value.from, sizes: e.value.prev, prev: e.value.sizes })),
);

function clampSize(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.round(Math.min(MAX_SIZE, Math.max(1, value)));
}

function readSizes(value: unknown): TableSizes | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as { w?: unknown; h?: unknown };
  const list = (x: unknown) => (Array.isArray(x) ? x.slice(0, 1000).map(clampSize) : []);
  const sizes = { w: list(v.w), h: list(v.h) };
  return isEmpty(sizes) ? null : sizes;
}

/** The sizes of all tables of one document, by table key. */
export class SizeStore {
  private readonly map = new Map<string, TableSizes>();

  /** Read the `tables` field of a view state. Bad values are dropped. Never throws. */
  load(value: unknown) {
    this.map.clear();
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    for (const [key, sizes] of Object.entries(value as Record<string, unknown>)) {
      const s = readSizes(sizes);
      if (s) this.map.set(key, s);
    }
  }

  get size(): number {
    return this.map.size;
  }

  /**
   * The sizes of a table. When no key matches, the one entry with the same
   * header (if there is exactly one) moves to the new key: a table above
   * was inserted or deleted.
   */
  get(key: string): TableSizes | undefined {
    const exact = this.map.get(key);
    if (exact) return exact;
    const header = headerOf(key);
    const same = [...this.map.keys()].filter((k) => headerOf(k) === header);
    if (same.length !== 1) return undefined;
    const sizes = this.map.get(same[0])!;
    this.map.delete(same[0]);
    this.map.set(key, sizes);
    return sizes;
  }

  /** Store the sizes of a table. Empty sizes remove the entry. */
  set(key: string, sizes: TableSizes | null) {
    if (isEmpty(sizes)) this.map.delete(key);
    else this.map.set(key, { w: sizes!.w.slice(), h: sizes!.h.slice() });
  }

  /** Move an entry to a new key (the header text changed). */
  rename(from: string, to: string) {
    if (from === to) return;
    const sizes = this.map.get(from);
    if (!sizes) return;
    this.map.delete(from);
    this.map.set(to, sizes);
  }

  /**
   * The entries for the view state. With `keep`, only the keys in it stay:
   * the Editor drops the entries of tables that are gone (15).
   */
  toJSON(keep?: ReadonlySet<string>): Record<string, TableSizes> {
    const out: Record<string, TableSizes> = {};
    for (const [key, sizes] of this.map) if (!keep || keep.has(key)) out[key] = sizes;
    return out;
  }
}
