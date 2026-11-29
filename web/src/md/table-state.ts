// State for "Edit as markdown" (ARCHITECTURE.md 12.1). One table at a time
// can show its source. It goes back to the grid when the cursor leaves it.
import { EditorState, StateEffect, StateField } from '@codemirror/state';

export interface RawRange {
  from: number;
  to: number;
}

/** Show the source of the table in this range. */
export const setRawTable = StateEffect.define<RawRange | null>({
  map: (v, mapping) => (v ? { from: mapping.mapPos(v.from, -1), to: mapping.mapPos(v.to, 1) } : null),
});

export const rawTableField = StateField.define<RawRange | null>({
  create: () => null,
  update(value, tr) {
    if (value && tr.docChanged) value = { from: tr.changes.mapPos(value.from, -1), to: tr.changes.mapPos(value.to, 1) };
    for (const e of tr.effects) if (e.is(setRawTable)) value = e.value;
    if (value && (tr.selection || tr.docChanged)) {
      const sel = tr.state.selection.main;
      if (sel.from < value.from || sel.to > value.to) value = null;
    }
    return value;
  },
});

/** True when the table that starts at `from` shows its source. */
export function isRawTable(state: EditorState, from: number, to: number): boolean {
  const raw = state.field(rawTableField, false);
  return !!raw && raw.from <= to && raw.to >= from;
}
