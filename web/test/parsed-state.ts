// A syntax tree that covers the whole document, however busy the machine is. A state or a view parses only for a short
// time budget at first, and ensureSyntaxTree finishes the parse without putting the tree into that state, so an empty
// transaction takes the finished tree in. Without this, a document gives a partial tree under load, and a view draws
// the unparsed lines as plain text until its background parse catches up.
import { ensureSyntaxTree, language, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/** Finish the parse of `state`, and return the state of the empty transaction that `apply` makes. */
function finish(state: EditorState, apply: () => EditorState): EditorState {
  // A state without a language has no tree to parse.
  if (!state.facet(language)) return state;
  if (!ensureSyntaxTree(state, state.doc.length, 60_000)) throw new Error('The document did not parse within 60 s.');
  const next = apply();
  if (syntaxTree(next).length < next.doc.length) throw new Error('The state did not take the finished syntax tree.');
  return next;
}

export function fullyParsed(state: EditorState): EditorState {
  return finish(state, () => state.update({}).state);
}

/** The same for a mounted view: it takes the finished tree and draws the document from it. */
export function parseView(view: EditorView): void {
  finish(view.state, () => {
    view.dispatch({});
    return view.state;
  });
}
