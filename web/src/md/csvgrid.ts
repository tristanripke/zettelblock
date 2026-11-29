// The table mode of a CSV or TSV file (ARCHITECTURE.md 17.4). One block
// widget replaces the whole document. The widget is the grid of the table
// editor (table.ts) with the CSV dialect. All typing goes to the cell
// editors.
import { EditorState, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import { docContext, refreshPreview } from './context';
import { isTableEdit, TableWidget } from './table';
import type { TableDialect } from './table-model';

/** The source of the grid: the document without its final line break, which stays outside the grid. */
export function gridSource(text: string): string {
  return text.endsWith('\n') ? text.slice(0, -1) : text;
}

function build(state: EditorState, dialect: TableDialect): DecorationSet {
  const doc = state.doc;
  const widget = new TableWidget(gridSource(doc.toString()), state.facet(docContext).dir(), dialect, 0, true, state.facet(docContext).tableHeights);
  // A block replace must not be empty. An empty file gets a block widget instead.
  const deco = doc.length === 0 ? Decoration.widget({ widget, block: true, side: 1 }).range(0) : Decoration.replace({ widget, block: true }).range(0, doc.length);
  return Decoration.set([deco]);
}

/**
 * Drop typing in the main view. The main view keeps the cursor only at the
 * edges of the grid, and text there would join the first or the last record.
 * The view stays editable on purpose: CodeMirror then reads the DOM
 * selection only when the main content has the focus, not when a cell
 * editor inside the grid has it.
 */
const onlyTableEdits = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || isTableEdit(tr)) return tr;
  const typed = ['input.type', 'input.paste', 'input.drop', 'input.complete', 'delete'].some((e) => tr.isUserEvent(e));
  return typed ? [] : tr;
});

/** The extensions of the table mode for one document. */
export function csvGrid(dialect: TableDialect): Extension {
  const field = StateField.define<DecorationSet>({
    create: (state) => build(state, dialect),
    update(deco, tr) {
      if (tr.docChanged || tr.effects.some((e) => e.is(refreshPreview))) return build(tr.state, dialect);
      return deco;
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  return [field, onlyTableEdits];
}
