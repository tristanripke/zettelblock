// The window UI reaches the editor of a markdown table cell through its table (editor-ui.ts, md/table.ts).
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { editorUi, type EditorUi } from '../src/editor-ui';
import { docContext } from '../src/md/context';
import { forwardedToCell } from '../src/md/table-cell-editor';

const fakeUi: EditorUi = {
  openMenu: () => {},
  menuItems: () => [],
  openSpellSettings: () => {},
  hideFormatBar: () => {},
};

describe('editorUi', () => {
  it('is null in a view without a window UI', () => {
    expect(EditorState.create().facet(editorUi)).toBeNull();
  });

  it('reaches the editor of a markdown cell from the view of its table', () => {
    const table = EditorState.create({ extensions: editorUi.of(fakeUi) });
    const cell = EditorState.create({ extensions: forwardedToCell(table) });
    expect(cell.facet(editorUi)).toBe(fakeUi);
    expect(cell.facet(docContext)).toBe(table.facet(docContext));
  });

  it('stays null in a cell whose table has none', () => {
    const cell = EditorState.create({ extensions: forwardedToCell(EditorState.create()) });
    expect(cell.facet(editorUi)).toBeNull();
  });
});
