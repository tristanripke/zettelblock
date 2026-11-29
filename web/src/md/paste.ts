// The paste of formatted text (ARCHITECTURE.md 19.6). In a
// markdown view, a paste with HTML on the clipboard becomes markdown (md/fromhtml.ts), as one undo step.
// A block of cells (a spreadsheet range, comma-separated lines) on a normal line becomes a markdown table
// (md/pastegrid.ts).
// A paste without formatting, a plain text view, and a table cell keep the plain text of the clipboard.
// Paste as plain text (Ctrl+Shift+V) never comes here: main.ts inserts the text itself.
import { syntaxTree } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { isMarkdownView } from './context';
import { htmlToMarkdown } from './fromhtml';
import { blockToTable, clipboardBlock, onlyBlock } from './pastegrid';

/** Insert the markdown for clipboard HTML. False when the HTML has no formatting or the view is not markdown. */
export function pasteHtml(view: EditorView, html: string): boolean {
  if (view.state.readOnly || !isMarkdownView(view)) return false;
  const md = htmlToMarkdown(html);
  if (md === null) return false;
  view.dispatch(view.state.replaceSelection(md), { userEvent: 'input.paste', scrollIntoView: true });
  return true;
}

/**
 * Insert a block of cells as a new markdown table, with a blank line before and after it where text touches it: a
 * line right under a table belongs to the table. False when the clipboard holds no block of two rows and two
 * columns or more, the view is not markdown, or the cursor is in a table or a code block.
 */
export function pasteBlock(view: EditorView, text: string, html?: string | null): boolean {
  // A table cell editor pastes blocks itself (md/table-cell-editor.ts): never a new table inside a cell.
  if (view.state.readOnly || !isMarkdownView(view) || view.dom.closest('.cm-table-cell')) return false;
  const rows = clipboardBlock(text, html);
  if (!rows || rows.length < 2 || (rows[0]?.length ?? 0) < 2 || !onlyBlock(text, html)) return false;
  const state = view.state;
  const sel = state.selection.main;
  for (let n: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(sel.from, 1); n; n = n.parent) {
    if (n.name === 'Table' || n.name === 'FencedCode' || n.name === 'CodeBlock') return false;
  }
  const doc = state.doc;
  const first = doc.lineAt(sel.from);
  const last = doc.lineAt(sel.to);
  const before = doc.sliceString(first.from, sel.from);
  const after = doc.sliceString(sel.to, last.to);
  const above = first.number > 1 ? doc.line(first.number - 1).text : '';
  const below = last.number < doc.lines ? doc.line(last.number + 1).text : '';
  const pre = before.trim() ? '\n\n' : above.trim() ? '\n' : '';
  const post = after.trim() ? '\n\n' : below.trim() ? '\n' : '';
  const table = blockToTable(rows);
  const insert = pre + table + post;
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert },
    selection: { anchor: sel.from + pre.length + table.length },
    userEvent: 'input.paste',
    scrollIntoView: true,
  });
  return true;
}

export const formattedPaste = EditorView.domEventHandlers({
  paste(event, view) {
    const text = event.clipboardData?.getData('text/plain') ?? '';
    const html = event.clipboardData?.getData('text/html');
    if (pasteBlock(view, text, html)) {
      event.preventDefault();
      return true;
    }
    if (!html || !pasteHtml(view, html)) return false;
    event.preventDefault();
    return true;
  },
});
