// The items of the context menu of a table (ARCHITECTURE.md section 12.1). The menu has no state of its own: the table
// controller (table-controller.ts) decides when it opens and gives it the cells it acts on and the edits it calls.
import { t, tn } from '../i18n';
import type { MenuItem } from '../widgets/menu';
import type * as M from './table-model';

/** What the menu shows its items for. */
export interface TableMenuContext {
  /** The cells the items act on: the cell selection, or the clicked cell. */
  rect: M.Rect;
  /** The clicked cell. */
  at: M.CellPos;
  /** The number of columns of the table. */
  columns: number;
  /** The alignment of each column. */
  aligns: readonly M.Align[];
  /** The text format: a GFM table, or a CSV or TSV file (17.4). */
  kind: M.TableDialect['kind'];
  /** True when the table has stored column widths or row heights. */
  hasSizes: boolean;
}

/** The edits that the items call. */
export interface TableMenuActions {
  insertRowAt(index: number, col: number): void;
  insertColumnAt(index: number, row: number): void;
  deleteRows(rect: M.Rect): void;
  deleteColumns(rect: M.Rect): void;
  resetSizes(): void;
  align(rect: M.Rect, align: M.Align, at: M.CellPos): void;
  editAsMarkdown(at: M.CellPos): void;
}

/** The items of the context menu of a table, in their order. */
export function tableMenuItems(ctx: TableMenuContext, actions: TableMenuActions): MenuItem[] {
  const { rect, at } = ctx;
  const rows = rect.bottom - Math.max(1, rect.top) + 1;
  const cols = rect.right - rect.left + 1;
  const current = ctx.aligns[rect.left] ?? null;
  const items: MenuItem[] = [
    { label: t('editor.table.insert_row_above'), disabled: rect.top === 0, action: () => actions.insertRowAt(rect.top, at.col) },
    { label: t('editor.table.insert_row_below'), action: () => actions.insertRowAt(rect.bottom + 1, at.col) },
    { label: t('editor.table.insert_column_left'), action: () => actions.insertColumnAt(rect.left, at.row) },
    { label: t('editor.table.insert_column_right'), action: () => actions.insertColumnAt(rect.right + 1, at.row) },
    'separator',
    { label: tn('editor.table.delete_rows', Math.max(1, rows)), disabled: rows < 1, action: () => actions.deleteRows(rect) },
    { label: tn('editor.table.delete_columns', Math.max(1, cols)), disabled: cols >= ctx.columns, action: () => actions.deleteColumns(rect) },
    'separator',
    { label: t('editor.table.reset_sizes'), disabled: !ctx.hasSizes, action: () => actions.resetSizes() },
  ];
  // CSV has no alignment and no markdown source (17.4).
  if (ctx.kind === 'gfm') {
    items.push(
      'separator',
      { label: t('editor.table.align_left'), checked: current === 'left', radio: true, action: () => actions.align(rect, 'left', at) },
      { label: t('editor.table.align_center'), checked: current === 'center', radio: true, action: () => actions.align(rect, 'center', at) },
      { label: t('editor.table.align_right'), checked: current === 'right', radio: true, action: () => actions.align(rect, 'right', at) },
      'separator',
      { label: t('editor.table.edit_as_markdown'), action: () => actions.editAsMarkdown(at) },
    );
  }
  return items;
}
