// isMarkdownView (md/context.ts): true only for a view whose own extensions say it shows a markdown document.
import { Compartment, EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { docContext, isMarkdownView, markdownMode } from '../src/md/context';

describe('isMarkdownView', () => {
  it('is true for a view of a markdown document, and false for any other view', () => {
    expect(isMarkdownView({ state: EditorState.create({ extensions: markdownMode.of(true) }) })).toBe(true);
    expect(isMarkdownView({ state: EditorState.create() })).toBe(false);
  });

  it('follows a change of the view mode', () => {
    const mode = new Compartment();
    let state = EditorState.create({ extensions: mode.of(markdownMode.of(true)) });
    expect(isMarkdownView({ state })).toBe(true);
    state = state.update({ effects: mode.reconfigure([]) }).state;
    expect(isMarkdownView({ state })).toBe(false);
  });

  it('does not reach a view that only shares the document context, such as the editor of a table cell', () => {
    const ctx = EditorState.create({ extensions: [markdownMode.of(true)] }).facet(docContext);
    expect(isMarkdownView({ state: EditorState.create({ extensions: docContext.of(ctx) }) })).toBe(false);
  });
});
