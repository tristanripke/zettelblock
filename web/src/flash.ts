// A soft highlight that marks text that an agent or a disk change wrote.
// The highlight fades out in the time of the Settings key flashSeconds
// (ARCHITECTURE.md 3.5): a CSS animation on --zb-flash-duration. A timer
// removes the decorations 100 ms after the fade ends.
import { ChangeSet, Prec, StateEffect, StateField, type Range } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';

/** The choices of Settings, Advanced, in seconds. 0 is off. The Rust shell checks the same list (settings::FLASH_SECONDS). */
export const FLASH_CHOICES = [0, 1, 2, 3, 5] as const;
/** The default is 5 s. A settings file keeps the value that it holds. */
export const FLASH_DEFAULT = 5;
/** The clear timer waits this much longer than the fade, so the fade always ends first. */
const CLEAR_EXTRA_MS = 100;

let flashSeconds: number = FLASH_DEFAULT;

/** A value of FLASH_CHOICES, or null for anything else. */
export function readFlashSeconds(v: unknown): number | null {
  return typeof v === 'number' && (FLASH_CHOICES as readonly number[]).includes(v) ? v : null;
}

/** Use a new duration for the next highlights. A value that is not a choice changes nothing. */
export function setFlashSeconds(v: unknown) {
  const s = readFlashSeconds(v);
  if (s === null) return;
  flashSeconds = s;
  if (typeof document !== 'undefined') document.documentElement.style.setProperty('--zb-flash-duration', `${s}s`);
}

export function getFlashSeconds() {
  return flashSeconds;
}

/** The time from a highlight to its clear, in ms. Table cells use it too. */
export function flashClearMs() {
  return flashSeconds * 1000 + CLEAR_EXTRA_MS;
}

interface FlashSpec {
  id: number;
  decorations: Range<Decoration>[];
}

const addFlash = StateEffect.define<FlashSpec>({
  map: (spec, mapping) => ({
    id: spec.id,
    decorations: spec.decorations
      .map((r) => {
        const from = mapping.mapPos(r.from, 1);
        const to = mapping.mapPos(r.to, -1);
        return from <= to ? r.value.range(from, r.value.spec.line ? from : to) : null;
      })
      .filter((r): r is Range<Decoration> => r !== null),
  }),
});
const clearFlash = StateEffect.define<number>();

export const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(addFlash)) value = value.update({ add: e.value.decorations, sort: true });
      else if (e.is(clearFlash)) value = value.update({ filter: (_f, _t, d) => d.spec.flashId !== e.value });
    }
    return value;
  },
  // The highest precedence makes the highlight the innermost mark: it is a background only, so it splits itself
  // around the other marks of the line, and a box such as a list prefix or an inline code span stays whole.
  provide: (field) => Prec.highest(EditorView.decorations.from(field)),
});

let nextId = 1;

/**
 * Make the effect that flashes the new text of `changes`. `doc` is the
 * document after the changes. Call `scheduleClear` after the dispatch.
 */
export function flashEffect(changes: ChangeSet, newDoc: { lineAt(pos: number): { from: number; to: number; number: number }; line(n: number): { from: number } }): { effect: StateEffect<FlashSpec>; id: number } {
  const id = nextId++;
  const mark = Decoration.mark({ class: 'cm-flash', flashId: id });
  const line = Decoration.line({ class: 'cm-flash-line', flashId: id, line: true });
  const decorations: Range<Decoration>[] = [];
  // Off: the effect adds nothing, so the callers need no special case.
  if (flashSeconds === 0) return { effect: addFlash.of({ id, decorations }), id };
  const lines = new Set<number>();
  changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    if (toB === fromB) {
      // A pure deletion: flash the line where the text was.
      const l = newDoc.lineAt(fromB);
      if (!lines.has(l.from)) {
        lines.add(l.from);
        decorations.push(line.range(l.from));
      }
      return;
    }
    const first = newDoc.lineAt(fromB);
    const last = newDoc.lineAt(toB);
    if (first.number === last.number) {
      decorations.push(mark.range(fromB, toB));
    } else {
      // A change over many lines: flash the whole lines, so empty lines show too.
      for (let n = first.number; n <= last.number; n++) {
        const l = newDoc.line(n);
        if (n === last.number && toB === l.from && n > first.number) break;
        if (!lines.has(l.from)) {
          lines.add(l.from);
          decorations.push(line.range(l.from));
        }
      }
    }
  }, true);
  return { effect: addFlash.of({ id, decorations }), id };
}

export function scheduleClear(view: EditorView, id: number) {
  if (flashSeconds === 0) return;
  setTimeout(() => {
    if (!view.dom.isConnected) return;
    view.dispatch({ effects: clearFlash.of(id) });
  }, flashClearMs());
}
