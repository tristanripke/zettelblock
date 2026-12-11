// Showing the text of a change that the user asked for from outside the text (ARCHITECTURE.md 3.5 and the scroll
// rule of section 5): Undo and Redo agent change, Restore and Use the disk version. The view does not move when the
// start of the changed text is in view, so a user who sees the text keeps their place. Else the start goes to the
// centre of the view.
import type { ChangeSet, StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

/**
 * The effects that show the text of `changes`, for the transaction that applies them. Call it ahead of the dispatch:
 * the text up to the first changed position stays the same, so that position sits on screen where it is now.
 */
export function revealEffects(view: EditorView, changes: ChangeSet): StateEffect<unknown>[] {
  let before = -1;
  let after = -1;
  changes.iterChangedRanges((fromA, _toA, fromB) => {
    if (before >= 0) return;
    before = fromA;
    after = fromB;
  });
  if (before < 0) return [];
  const at = view.coordsAtPos(before);
  const box = view.scrollDOM.getBoundingClientRect();
  if (at && at.top >= box.top && at.bottom <= box.bottom) return [];
  return [EditorView.scrollIntoView(after, { y: 'center' })];
}
