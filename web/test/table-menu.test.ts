// The items of the context menu of a table (md/table-menu.ts): their labels and order, which are disabled or checked,
// and which edit each one calls with which cells.
import { describe, expect, it, vi } from 'vitest';
import type { MenuItem } from '../src/widgets/menu';

// The texts show as their catalog keys, so a change of wording in a catalog does not change the test.
vi.mock('../src/i18n', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/i18n')>();
  return { ...real, t: (key: string) => key, tn: (key: string, count: number) => `${key}#${count}` };
});

const { tableMenuItems } = await import('../src/md/table-menu');
type Context = Parameters<typeof tableMenuItems>[0];

/** The items as lines, and the calls of each item's action. */
function menu(ctx: Partial<Context> & Pick<Context, 'rect' | 'at'>): { lines: string[]; calls: string[] } {
  const calls: string[] = [];
  const record = (name: string) => (...args: unknown[]) => void calls.push(`${name} ${JSON.stringify(args)}`);
  const items = tableMenuItems(
    { columns: 3, aligns: [null, 'center', 'right'], kind: 'gfm', hasSizes: false, ...ctx },
    {
      insertRowAt: record('insertRowAt'),
      insertColumnAt: record('insertColumnAt'),
      deleteRows: record('deleteRows'),
      deleteColumns: record('deleteColumns'),
      resetSizes: record('resetSizes'),
      align: record('align'),
      editAsMarkdown: record('editAsMarkdown'),
    },
  );
  const lines = items.map((item: MenuItem) => {
    if (item === 'separator') return '---';
    const it = item as { label: string; disabled?: boolean; checked?: boolean; radio?: boolean; action?: () => void };
    it.action?.();
    return `${it.label}${it.disabled ? ' (disabled)' : ''}${it.radio ? ' (radio)' : ''}${it.checked ? ' (checked)' : ''}`;
  });
  return { lines, calls };
}

describe('the context menu of a table', () => {
  it('for one body cell of a GFM table', () => {
    const { lines, calls } = menu({ rect: { top: 2, bottom: 2, left: 1, right: 1 }, at: { row: 2, col: 1 } });
    expect(lines).toEqual([
      'editor.table.insert_row_above',
      'editor.table.insert_row_below',
      'editor.table.insert_column_left',
      'editor.table.insert_column_right',
      '---',
      'editor.table.delete_rows#1',
      'editor.table.delete_columns#1',
      '---',
      'editor.table.reset_sizes (disabled)',
      '---',
      'editor.table.align_left (radio)',
      'editor.table.align_center (radio) (checked)',
      'editor.table.align_right (radio)',
      '---',
      'editor.table.edit_as_markdown',
    ]);
    expect(calls).toEqual([
      'insertRowAt [2,1]',
      'insertRowAt [3,1]',
      'insertColumnAt [1,2]',
      'insertColumnAt [2,2]',
      'deleteRows [{"top":2,"bottom":2,"left":1,"right":1}]',
      'deleteColumns [{"top":2,"bottom":2,"left":1,"right":1}]',
      'resetSizes []',
      'align [{"top":2,"bottom":2,"left":1,"right":1},"left",{"row":2,"col":1}]',
      'align [{"top":2,"bottom":2,"left":1,"right":1},"center",{"row":2,"col":1}]',
      'align [{"top":2,"bottom":2,"left":1,"right":1},"right",{"row":2,"col":1}]',
      'editAsMarkdown [{"row":2,"col":1}]',
    ]);
  });

  it('for a header cell: no row above, and no row to delete', () => {
    const { lines } = menu({ rect: { top: 0, bottom: 0, left: 0, right: 0 }, at: { row: 0, col: 0 } });
    expect(lines.slice(0, 7)).toEqual([
      'editor.table.insert_row_above (disabled)',
      'editor.table.insert_row_below',
      'editor.table.insert_column_left',
      'editor.table.insert_column_right',
      '---',
      'editor.table.delete_rows#1 (disabled)',
      'editor.table.delete_columns#1',
    ]);
  });

  it('for a whole column and for whole rows', () => {
    const column = menu({ rect: { top: 0, bottom: 4, left: 2, right: 2 }, at: { row: 0, col: 2 } });
    expect(column.lines).toContain('editor.table.delete_rows#4');
    expect(column.lines).toContain('editor.table.align_right (radio) (checked)');
    const rows = menu({ rect: { top: 1, bottom: 3, left: 0, right: 2 }, at: { row: 1, col: 0 } });
    expect(rows.lines).toContain('editor.table.delete_rows#3');
    // The last column cannot go: a table keeps one.
    expect(rows.lines).toContain('editor.table.delete_columns#3 (disabled)');
    expect(rows.lines.filter((l) => l.endsWith('(checked)'))).toEqual([]);
  });

  // The clicked cell lies inside the selection, away from its corners: the inserts follow the clicked cell's row or
  // column, the alignment and the markdown source act from the clicked cell.
  it('for a selection clicked inside, not at a corner', () => {
    const rect = { top: 1, bottom: 3, left: 0, right: 2 };
    const { calls } = menu({ rect, at: { row: 2, col: 1 } });
    const r = JSON.stringify(rect);
    expect(calls).toEqual([
      'insertRowAt [1,1]',
      'insertRowAt [4,1]',
      'insertColumnAt [0,2]',
      'insertColumnAt [3,2]',
      `deleteRows [${r}]`,
      `deleteColumns [${r}]`,
      'resetSizes []',
      `align [${r},"left",{"row":2,"col":1}]`,
      `align [${r},"center",{"row":2,"col":1}]`,
      `align [${r},"right",{"row":2,"col":1}]`,
      'editAsMarkdown [{"row":2,"col":1}]',
    ]);
  });

  it('with stored sizes', () => {
    expect(menu({ rect: { top: 1, bottom: 1, left: 0, right: 0 }, at: { row: 1, col: 0 }, hasSizes: true }).lines).toContain('editor.table.reset_sizes');
  });

  it('for a CSV grid: no alignment and no markdown source', () => {
    const { lines } = menu({ rect: { top: 1, bottom: 1, left: 0, right: 0 }, at: { row: 1, col: 0 }, kind: 'csv' });
    expect(lines).toEqual([
      'editor.table.insert_row_above',
      'editor.table.insert_row_below',
      'editor.table.insert_column_left',
      'editor.table.insert_column_right',
      '---',
      'editor.table.delete_rows#1',
      'editor.table.delete_columns#1',
      '---',
      'editor.table.reset_sizes (disabled)',
    ]);
  });
});
