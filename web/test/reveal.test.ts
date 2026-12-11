// @vitest-environment happy-dom
// The view after Undo or Redo agent change, Restore and Use the disk version (reveal.ts, ARCHITECTURE.md 3.5 and the
// scroll rule of section 5): it does not move when the start of the changed text is in view, and it centres that start
// when it is not. happy-dom has no layout, so the tests give the scroller and the text their places, and read the
// scroll requests that the view's transactions carry.
import type { TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Doc, type DocHost } from '../src/doc';
import { setLanguage } from '../src/i18n';

beforeAll(() => {
  setLanguage('en');
  // Reduced motion, so the edit bar shows at once: happy-dom rejects the promise of a slide that the end of a test cancels.
  window.matchMedia = ((query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});

const host: DocHost = {
  options: { lineNumbers: false, wordCount: false, renderHtml: true },
  writeAcks: false,
  extensions: [],
  geometryChanged() {},
  undoOutside() {},
  showHistory() {},
  agentChanged() {},
  recoveryAction() {},
};

let doc: Doc | undefined;
afterEach(() => {
  doc?.destroy();
  doc = undefined;
  vi.restoreAllMocks();
});

/**
 * A document whose scroller shows y 100 to 500, and whose line N lies at y N * 20. `scrolledTo` gives the positions
 * that dispatched transactions asked the view to centre, since the last `track`.
 */
function mount(text: string) {
  doc = new Doc('reveal', text, '/notes.md', '/', document.body, host);
  const view = doc.view;
  vi.spyOn(view.scrollDOM, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 800, 400));
  vi.spyOn(view, 'coordsAtPos').mockImplementation((pos: number) => {
    const y = view.state.doc.lineAt(Math.min(pos, view.state.doc.length)).number * 20;
    return { left: 0, right: 10, top: y, bottom: y + 16 };
  });
  const made = new Map<unknown, number>();
  const scroll = EditorView.scrollIntoView;
  vi.spyOn(EditorView, 'scrollIntoView').mockImplementation((pos, options) => {
    const effect = scroll(pos, options);
    if (typeof pos === 'number' && options?.y === 'center') made.set(effect, pos);
    return effect;
  });
  // The flag scrollIntoView: true scrolls to the selection, so it counts as a scroll request too.
  const SELECTION = 'the selection';
  let sent: unknown[] = [];
  const dispatch = view.dispatch.bind(view);
  vi.spyOn(view, 'dispatch').mockImplementation(((...specs: TransactionSpec[]) => {
    for (const s of specs) {
      sent.push(...[s.effects ?? []].flat());
      if (s.scrollIntoView) sent.push(SELECTION);
    }
    return (dispatch as (...s: TransactionSpec[]) => void)(...specs);
  }) as typeof view.dispatch);
  return {
    doc,
    track: () => (sent = []),
    scrolledTo: () => sent.filter((e) => made.has(e) || e === SELECTION).map((e) => made.get(e) ?? e),
  };
}

const lines = (n: number) => Array.from({ length: n }, (_v, i) => `Line ${i + 1}.`).join('\n') + '\n';

describe('the view after a step of an outside change', () => {
  it('does not move when the changed text is in view', () => {
    const text = lines(40);
    const { doc, track, scrolledTo } = mount(text);
    // Line 10 lies at y 200, inside the scroller.
    doc.applyText(text.replace('Line 10.', 'Line ten, by an agent.'), 'agent');
    track();
    doc.runOutsideStep('undo');
    expect(doc.text).toBe(text);
    expect(scrolledTo()).toEqual([]);
  });

  it('centres the start of the changed text when it is out of view', () => {
    const text = lines(40);
    const { doc, track, scrolledTo } = mount(text);
    // Line 30 lies at y 600, below the scroller.
    doc.applyText(text.replace('Line 30.', 'Line thirty, by an agent.'), 'agent');
    track();
    doc.runOutsideStep('undo');
    expect(scrolledTo()).toEqual([text.indexOf('Line 30.') + 'Line '.length]);
  });
});

describe('the view after Use the disk version', () => {
  it('does not move when the disk text lands in view', () => {
    const text = lines(40);
    const { doc, track, scrolledTo } = mount(text);
    const at = text.indexOf('Line 10.');
    doc.view.dispatch({ changes: { from: at, to: at + 'Line 10.'.length, insert: 'Line ten, typed.' } });
    expect(doc.external(text.replace('Line 10.', 'Line ten, on disk.')).conflicts).toBe(1);
    track();
    expect(doc.useDiskVersion()).toBe(true);
    expect(doc.text).toContain('Line ten, on disk.');
    expect(scrolledTo()).toEqual([]);
  });
});

describe('the view after a restore', () => {
  it('centres the restored text when it is out of view, not the caret', () => {
    const text = lines(40);
    const { doc, track, scrolledTo } = mount(text);
    doc.applyText(text.replace('Line 30.', 'Line thirty, by an agent.'), 'agent');
    const round = doc.history.rounds[doc.history.rounds.length - 1];
    track();
    expect(doc.restore(round)).toBe(true);
    expect(scrolledTo()).toEqual([text.indexOf('Line 30.') + 'Line '.length]);
  });
});
