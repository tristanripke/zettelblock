// The editor of an open table cell (ARCHITECTURE.md section 12.1): its language, its extensions and its keys. A cell
// editor is a small CodeMirror view of one line of inline text. The extensions have no state of their own: the table
// controller (table-controller.ts) opens and closes the editor, and gives it the main state and the actions that its
// keys and events call.
import { defaultKeymap, redo, undo } from '@codemirror/commands';
import { commonmarkLanguage, markdown } from '@codemirror/lang-markdown';
import { syntaxHighlighting } from '@codemirror/language';
import { Annotation, EditorState, Prec, Transaction, type ChangeSpec, type Extension } from '@codemirror/state';
import { drawSelection, EditorView, keymap, type Command, type KeyBinding, type ViewUpdate } from '@codemirror/view';
import { GFM } from '@lezer/markdown';
import { editorUi } from '../editor-ui';
import { t } from '../i18n';
import { spellcheckExtension } from '../settings';
import { spellCheck } from '../spell/spell';
import { markdownHighlight } from '../theme';
import { docContext } from './context';
import { inlinePreview } from './inline';
import { linkHandlers } from './links';
import { renderHtmlFacet } from './safehtml';
import { proseSelection } from './selection';
import { previewState } from './state';
import { syntaxExtensions } from './syntax';
import type * as M from './table-model';

/**
 * What the editor of a markdown cell takes from the view of its table: the document context, and the window UI, so
 * the spelling menu of a cell shows the editor menu and opens the spell check settings. A cell editor has its own
 * extensions, so it sees neither unless the table passes them on.
 */
export function forwardedToCell(table: EditorState): Extension[] {
  const ui = table.facet(editorUi);
  return [docContext.of(table.facet(docContext)), ...(ui ? [editorUi.of(ui)] : [])];
}

/* The cell editor */

let cellLanguageExt: Extension | null = null;

/** Markdown with inline syntax only: a cell is one line of inline text. */
function cellLanguage(): Extension {
  if (!cellLanguageExt) {
    cellLanguageExt = markdown({
      base: commonmarkLanguage,
      extensions: [
        GFM,
        ...syntaxExtensions,
        {
          remove: [
            'Table',
            'Frontmatter',
            'MathBlock',
            'SetextHeading',
            'ATXHeading',
            'Blockquote',
            'BulletList',
            'OrderedList',
            'FencedCode',
            'IndentedCode',
            'HorizontalRule',
            'HTMLBlock',
            'LinkReference',
          ],
        },
      ],
      addKeymap: false,
    });
  }
  return cellLanguageExt;
}

/** A line break that Alt+Enter puts into a CSV field on purpose. singleLine lets it through. */
const keepBreak = Annotation.define<boolean>();

/** A cell is one line. Line breaks in typed or pasted text become spaces. */
const singleLine = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.newDoc.lines === 1 || tr.annotation(keepBreak)) return tr;
  const changes: ChangeSpec[] = [];
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    changes.push({ from: fromA, to: toA, insert: inserted.toString().replace(/\n/g, ' ') });
  });
  const event = tr.annotation(Transaction.userEvent);
  return {
    changes,
    selection: tr.selection,
    scrollIntoView: tr.scrollIntoView,
    annotations: event ? [Transaction.userEvent.of(event)] : [],
  };
});

/** What the extensions of a cell editor are for. */
export interface CellEditorContext {
  /** The text format: a GFM table, or a CSV or TSV file (17.4). */
  kind: M.TableDialect['kind'];
  /** The state of the main view. A markdown cell takes its document context and window UI from it. */
  main: EditorState;
}

/** What the keys and events of a cell editor call. */
export interface CellEditorActions {
  /** Each update of the cell editor: an edit or a caret move goes to the main document. */
  update(u: ViewUpdate): void;
  /** A paste in the cell. True when the table took it over (a block of cells). */
  paste(e: ClipboardEvent): boolean;
  /** Tab and Shift+Tab: the next or previous cell. */
  moveBy(delta: number): boolean;
  /** Enter: the cell below. */
  moveDown(): boolean;
  /** Shift+Enter: the cell above. */
  moveUp(): boolean;
  /** ArrowUp and ArrowDown. False when the caret stays in the cell. */
  arrowVertical(v: EditorView, dir: 1 | -1): boolean;
  /** ArrowLeft and ArrowRight. False when the caret stays in the cell. */
  arrowSide(v: EditorView, dir: 1 | -1): boolean;
  /** Escape: close the cell editor and select its cell. */
  selectCell(): void;
  /** Undo or redo in the main view, with the focus back in the cell at the cursor. */
  history(cmd: Command): void;
}

/** The extensions of a cell editor. */
export function cellEditorExtensions(ctx: CellEditorContext, actions: CellEditorActions): Extension[] {
  // A CSV cell is plain text: no markdown, no links, no spell check (17.4).
  if (ctx.kind === 'csv') {
    return [
      drawSelection(),
      // The highlight hugs the text, as in the main view. table.css hides the layer of drawSelection().
      proseSelection,
      EditorView.lineWrapping,
      singleLine,
      EditorView.contentAttributes.of({ 'aria-label': t('editor.table.cell'), spellcheck: 'false' }),
      Prec.highest(keymap.of(cellKeys(ctx, actions))),
      keymap.of(defaultKeymap),
      EditorView.updateListener.of((u) => actions.update(u)),
      cellPaste(actions),
    ];
  }
  return [
    ...forwardedToCell(ctx.main),
    // The cell editor is the source of the cell (5.1): its HTML, <br> too, shows as text also without the focus
    // (a cell opened from the table menu showed its breaks before).
    renderHtmlFacet.of(false),
    cellLanguage(),
    syntaxHighlighting(markdownHighlight),
    drawSelection(),
    // The highlight hugs the text, as in the main view (CSV cells above too).
    proseSelection,
    EditorView.lineWrapping,
    previewState,
    inlinePreview,
    linkHandlers,
    spellcheckExtension(),
    spellCheck(),
    singleLine,
    EditorView.contentAttributes.of({ 'aria-label': t('editor.table.cell') }),
    Prec.highest(keymap.of(cellKeys(ctx, actions))),
    keymap.of(defaultKeymap),
    EditorView.updateListener.of((u) => actions.update(u)),
    cellPaste(actions),
  ];
}

/** Ctrl+V in the open cell: a block of cells goes cell by cell from this cell. */
function cellPaste(actions: CellEditorActions): Extension {
  return EditorView.domEventHandlers({
    paste: (e) => actions.paste(e),
  });
}

function cellKeys(ctx: CellEditorContext, actions: CellEditorActions): KeyBinding[] {
  const history = (cmd: Command) => () => {
    actions.history(cmd);
    return true;
  };
  return [
    { key: 'Tab', run: () => actions.moveBy(1) },
    { key: 'Shift-Tab', run: () => actions.moveBy(-1) },
    { key: 'Enter', run: () => actions.moveDown() },
    { key: 'Shift-Enter', run: () => actions.moveUp() },
    // A GFM cell is one markdown row, so a line break in it is <br> (Option+Enter on macOS). A CSV field gets a real line break, and the file quotes the field.
    { key: 'Alt-Enter', run: (v) => (ctx.kind === 'csv' ? insertFieldBreak(v) : insertBreak(v)), preventDefault: true },
    { key: 'ArrowUp', run: (v) => actions.arrowVertical(v, -1) },
    { key: 'ArrowDown', run: (v) => actions.arrowVertical(v, 1) },
    { key: 'ArrowLeft', run: (v) => actions.arrowSide(v, -1) },
    { key: 'ArrowRight', run: (v) => actions.arrowSide(v, 1) },
    {
      key: 'Escape',
      run: () => {
        actions.selectCell();
        return true;
      },
    },
    { key: 'Mod-z', run: history(undo), preventDefault: true },
    { key: 'Mod-y', run: history(redo), preventDefault: true },
    { key: 'Mod-Shift-z', run: history(redo), preventDefault: true },
  ];
}

/** Put a line break in place of the selection of a CSV field, as one undo step. */
function insertFieldBreak(v: EditorView): boolean {
  v.dispatch(v.state.replaceSelection('\n'), { userEvent: 'input.type', scrollIntoView: true, annotations: keepBreak.of(true) });
  return true;
}

/** Put `<br>` in place of the selection of a cell editor, as one undo step. */
function insertBreak(v: EditorView): boolean {
  v.dispatch(v.state.replaceSelection('<br>'), { userEvent: 'input.type', scrollIntoView: true });
  return true;
}
