// Per-document context that the live preview reads: the folder of the file
// and the link callback.
import { Facet, StateEffect, type EditorState } from '@codemirror/state';
import type { LinkKind } from '../paths';
import { SizeStore } from './table-sizes';

export interface DocContext {
  docId: string;
  /** The folder of the document, or null for an untitled document. */
  dir(): string | null;
  openLink(kind: LinkKind, target: string): void;
  /** Scroll to a heading in the same document. */
  scrollToHeading(text: string): void;
  /** Scroll to the heading with this generated anchor ID. */
  scrollToAnchor(id: string): void;
  /** The column widths and row heights of the tables (12.1). */
  sizes: SizeStore;
  /** The user changed table sizes: send the view state soon (15). */
  sizesChanged(): void;
  /**
   * The last drawn height of each table in px, by its size key. A table widget gives it to CodeMirror as its
   * estimated height (md/table.ts), so the height map does not shrink a tall table while its text changes.
   */
  tableHeights: Map<string, number>;
}

/** The context of a view without a document (a test). */
const NO_DOC: DocContext = {
  docId: '',
  dir: () => null,
  openLink: () => {},
  scrollToHeading: () => {},
  scrollToAnchor: () => {},
  sizes: new SizeStore(),
  sizesChanged: () => {},
  tableHeights: new Map(),
};

export const docContext = Facet.define<DocContext, DocContext>({
  combine: (values) => values[0] ?? NO_DOC,
});

/**
 * Set by a document in the markdown view (17) among the extensions of that mode. The editor of a table cell has
 * its own extensions, so it never has it.
 */
export const markdownMode = Facet.define<boolean, boolean>({
  combine: (values) => values.some(Boolean),
});

/** True when the view shows a markdown document, so the format actions and the markdown paste apply. */
export function isMarkdownView(view: { state: EditorState }): boolean {
  return view.state.facet(markdownMode);
}

/** An empty effect that makes the live preview build its decorations again. */
export const refreshPreview = StateEffect.define<null>();
