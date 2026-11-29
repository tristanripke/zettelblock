// Shared state for the live preview: focus, callout fold toggles, and the
// "touch" test that decides when syntax shows.
import { EditorState, RangeSet, RangeValue, StateEffect, StateField } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

export const setFocused = StateEffect.define<boolean>();

/** True when the editor has focus. Syntax shows only in a focused editor. */
export const focusField = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setFocused)) value = e.value;
    return value;
  },
});

class FoldMarker extends RangeValue {
  point = true;
}
const foldMarker = new FoldMarker();

/** Toggle the fold state of the callout that starts at this position. */
export const toggleCallout = StateEffect.define<number>({ map: (pos, mapping) => mapping.mapPos(pos) });

/** Callout start positions where the user toggled the fold state. */
export const foldToggles = StateField.define<RangeSet<FoldMarker>>({
  create: () => RangeSet.empty,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(toggleCallout)) continue;
      const pos = e.value;
      let found = false;
      value.between(pos, pos, (from) => {
        if (from === pos) found = true;
      });
      value = found
        ? value.update({ filter: (from) => from !== pos, filterFrom: pos, filterTo: pos })
        : value.update({ add: [foldMarker.range(pos)] });
    }
    return value;
  },
});

export function isToggled(state: EditorState, pos: number): boolean {
  let found = false;
  state.field(foldToggles).between(pos, pos, (from) => {
    if (from === pos) found = true;
  });
  return found;
}

export const previewState = [
  focusField,
  foldToggles,
  EditorView.focusChangeEffect.of((_state, focusing) => setFocused.of(focusing)),
];

/** Return a test that is true when the selection touches [from, to]. */
export function touchTest(state: EditorState): (from: number, to: number) => boolean {
  if (!state.field(focusField, false)) return () => false;
  const ranges = state.selection.ranges;
  return (from, to) => ranges.some((r) => r.from <= to && r.to >= from);
}

export const CALLOUT_RE = /^(\s*>\s*)\[!([\w-]+)\]([+-]?)[ \t]*(.*)$/;
