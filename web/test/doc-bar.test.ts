// @vitest-environment happy-dom
// The edit bar of a document (doc.ts, ARCHITECTURE.md 3.5) in each of its states, mounted with a fake page host. These
// pins hold the bar's text, buttons and visibility while the bar's code moves.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Doc, type DocHost } from '../src/doc';
import { clockTime } from '../src/editbar';
import { setLanguage } from '../src/i18n';
import { docContext } from '../src/md/context';

beforeAll(() => {
  setLanguage('en');
  // Reduced motion, so the bar shows and goes at once instead of sliding.
  window.matchMedia = ((query: string) => ({ matches: query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});

/** A page host that records what the document asks of it. */
function fakeHost() {
  const asked: string[] = [];
  const host: DocHost = {
    options: { lineNumbers: false, wordCount: false, renderHtml: true },
    writeAcks: false,
    extensions: [],
    geometryChanged: () => {},
    undoOutside: () => asked.push('undoOutside'),
    showHistory: () => asked.push('showHistory'),
    agentChanged: () => asked.push('agentChanged'),
    recoveryAction: (_doc, action) => asked.push(`recovery ${action}`),
  };
  return { host, asked };
}

let docs: Doc[] = [];
function mount(text: string) {
  const { host, asked } = fakeHost();
  const doc = new Doc(`d${docs.length}`, text, 'C:\\Notes\\notes.md', 'C:\\Notes', document.body, host);
  docs.push(doc);
  return { doc, asked };
}

/** The bar as a reader sees it: shown or not, its line, and its buttons. */
function bar(doc: Doc) {
  const dom = doc.view.dom.querySelector<HTMLElement>('.zb-agentbar');
  if (!dom || dom.hidden) return null;
  return {
    text: dom.querySelector('.zb-agentbar-text')?.textContent ?? '',
    buttons: [...dom.querySelectorAll<HTMLElement>('button')].map((b) => b.dataset.fk),
  };
}
/** The time of day that the bar shows for a change now. Its format follows the locale, which the machine sets. */
const now = () => clockTime(Date.now());
const click = (doc: Doc, fk: string) => doc.view.dom.querySelector<HTMLButtonElement>(`[data-fk="${fk}"]`)?.click();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 0, 2, 9, 30, 0));
});
afterEach(() => {
  for (const doc of docs) doc.destroy();
  docs = [];
  vi.useRealTimers();
});

describe('the edit bar of a document', () => {
  it('names the time of day of a change in hours and minutes, on any locale', () => {
    // 09:30 under the fake clock: 09:30 or 9:30, with or without AM, and no seconds.
    const time = now();
    expect(time).toMatch(/\b0?9\D30\b/);
    expect(time).not.toMatch(/30\D\d\d/);
  });

  it('shows nothing for a document that nobody else changed', () => {
    const { doc } = mount('one\ntwo\n');
    expect(bar(doc)).toBeNull();
  });

  it('shows an agent change with its counts, Undo agent change, History and the close button', () => {
    const { doc, asked } = mount('one\ntwo\n');
    doc.applyText('one\ntwo\nthree\nfour\n', 'agent');
    expect(bar(doc)).toEqual({ text: 'An agent changed this file at ' + now() + ' (+2 −0 lines).', buttons: ['agentbar:undo', 'agentbar:history', 'agentbar:close'] });
    click(doc, 'agentbar:undo');
    click(doc, 'agentbar:history');
    expect(asked).toEqual(['agentChanged', 'undoOutside', 'showHistory']);
  });

  it('shows a change on disk', () => {
    const { doc } = mount('one\ntwo\n');
    doc.external('one\nTWO\n');
    expect(bar(doc)).toEqual({ text: 'A program on disk changed this file at ' + now() + ' (+1 −1 lines).', buttons: ['agentbar:undo', 'agentbar:history', 'agentbar:close'] });
  });

  it('shows a conflict with Use the disk version, which takes the disk text', () => {
    const { doc } = mount('one two three\n');
    doc.view.dispatch({ changes: { from: 4, to: 7, insert: 'TWO' } });
    expect(doc.external('one 2 three\n').conflicts).toBe(1);
    const shown = bar(doc);
    expect(shown?.text).toBe('1 change from disk was not applied, because you edited the same place.');
    expect(shown?.buttons[0]).toBe('agentbar:disk');
    click(doc, 'agentbar:disk');
    expect(doc.text).toBe('one 2 three\n');
  });

  it('offers Undo agent change only while there is an agent change to take back', () => {
    const { doc } = mount('one\n');
    doc.applyText('one\ntwo\n', 'agent');
    expect(bar(doc)?.buttons).toContain('agentbar:undo');
    doc.runOutsideStep('undo');
    expect(doc.text).toBe('one\n');
    // The page draws the bar again with its note after the step, as main.ts does.
    doc.showBarNote('Took back the agent change.');
    expect(bar(doc)).toEqual({ text: 'Took back the agent change.', buttons: ['agentbar:history', 'agentbar:close'] });
  });

  it('puts the focus back in the text when the bar closes', () => {
    const { doc } = mount('one\n');
    // A document that does not show is inert and takes no focus, so it shows, as the page does for the active tab.
    doc.show();
    doc.applyText('one\ntwo\n', 'agent');
    click(doc, 'agentbar:close');
    expect(document.activeElement).toBe(doc.view.contentDOM);
  });

  describe('the focus after a button that draws the bar again', () => {
    /** A shown document whose Undo agent change does what the page does: the step, then the note. */
    function mountForUndo(text: string) {
      const { host } = fakeHost();
      let doc!: Doc;
      host.undoOutside = () => {
        doc.runOutsideStep('undo');
        doc.showBarNote('Took back the agent change.');
      };
      doc = new Doc(`u${docs.length}`, text, 'C:\\Notes\\notes.md', 'C:\\Notes', document.body, host);
      docs.push(doc);
      // A document that does not show is inert and takes no focus, so it shows, as the page does for the active tab.
      doc.show();
      return doc;
    }
    const button = (doc: Doc, fk: string) => doc.view.dom.querySelector<HTMLButtonElement>(`[data-fk="${fk}"]`)!;
    /** A press focuses the button, then the click runs: detail counts the presses, and a key's click has 0. */
    const press = (doc: Doc, fk: string, by: 'pointer' | 'key') => {
      const b = button(doc, fk);
      b.focus();
      b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: by === 'pointer' ? 1 : 0 }));
    };

    it('a pointer click on Undo agent change puts the focus in the text at its caret', () => {
      const doc = mountForUndo('one\n');
      doc.view.dispatch({ selection: { anchor: 2 } });
      doc.applyText('one\ntwo\n', 'agent');
      press(doc, 'agentbar:undo', 'pointer');
      expect(doc.text).toBe('one\n');
      expect(document.activeElement).toBe(doc.view.contentDOM);
      expect(doc.view.state.selection.main.head).toBe(2);
    });

    it('a pointer click puts the focus in the text also while the bar still offers Undo agent change', () => {
      const doc = mountForUndo('one\n');
      doc.applyText('one\ntwo\n', 'agent');
      doc.applyText('one\ntwo\nthree\n', 'agent');
      press(doc, 'agentbar:undo', 'pointer');
      expect(bar(doc)?.buttons).toContain('agentbar:undo');
      expect(document.activeElement).toBe(doc.view.contentDOM);
    });

    it('Enter on Undo agent change keeps the focus on the button while the bar still offers it', () => {
      const doc = mountForUndo('one\n');
      doc.applyText('one\ntwo\n', 'agent');
      doc.applyText('one\ntwo\nthree\n', 'agent');
      press(doc, 'agentbar:undo', 'key');
      expect(document.activeElement).toBe(button(doc, 'agentbar:undo'));
    });

    it('Enter on the last Undo agent change puts the focus in the text', () => {
      const doc = mountForUndo('one\n');
      doc.applyText('one\ntwo\n', 'agent');
      press(doc, 'agentbar:undo', 'key');
      expect(bar(doc)?.buttons).toEqual(['agentbar:history', 'agentbar:close']);
      expect(document.activeElement).toBe(doc.view.contentDOM);
    });

    it('a pointer click on History leaves the focus to the History list', () => {
      const doc = mountForUndo('one\n');
      doc.applyText('one\ntwo\n', 'agent');
      // The fake host opens no list, so the focus stays where the press put it.
      press(doc, 'agentbar:history', 'pointer');
      expect(document.activeElement).toBe(button(doc, 'agentbar:history'));
    });

    it('a button keeps the focus when an agent write draws the bar again', () => {
      const doc = mountForUndo('one\n');
      doc.applyText('one\ntwo\n', 'agent');
      button(doc, 'agentbar:history').focus();
      doc.applyText('one\ntwo\nthree\n', 'agent');
      expect(document.activeElement).toBe(button(doc, 'agentbar:history'));
    });
  });

  it('shows a note, and hides on close until the next outside change', () => {
    const { doc } = mount('one\n');
    doc.showBarNote('A note.');
    expect(bar(doc)?.text).toBe('A note.');
    click(doc, 'agentbar:close');
    expect(bar(doc)).toBeNull();
    doc.applyText('one\ntwo\n', 'agent');
    expect(bar(doc)?.text).toBe('An agent changed this file at ' + now() + ' (+1 −0 lines).');
  });
});

describe('the position of a document', () => {
  const text = 'one\ntwo two\nthree\n';
  const at = (doc: Doc) => [doc.view.state.selection.main.anchor, doc.view.state.selection.main.head];

  it('takes the selection of a saved view state when it opens', () => {
    const { host } = fakeHost();
    const doc = new Doc('vs', text, 'C:\\Notes\\notes.md', 'C:\\Notes', document.body, host, { anchor: { line: 2, column: 2 }, head: { line: 2, column: 5 } });
    docs.push(doc);
    expect(at(doc)).toEqual([5, 8]);
  });

  it('opens with a saved view state that does not fit, with no error', () => {
    const { host } = fakeHost();
    // A line past the end clamps to the end, an anchor that cannot be read follows the head, and a state that is not
    // an object leaves the cursor at the start.
    const cases: [unknown, number[]][] = [
      [{ anchor: 'x', head: { line: 99, column: -4 } }, [text.length, text.length]],
      ['nonsense', [0, 0]],
      [null, [0, 0]],
    ];
    for (const [saved, selection] of cases) {
      const doc = new Doc(`bad${docs.length}`, text, 'C:\\Notes\\notes.md', 'C:\\Notes', document.body, host, saved);
      docs.push(doc);
      expect(doc.text).toBe(text);
      expect([saved, at(doc)]).toEqual([saved, selection]);
    }
  });

  it('keeps the selection when the view mode changes', () => {
    const { doc } = mount(text);
    doc.view.dispatch({ selection: { anchor: 5, head: 8 } });
    doc.setMode({ mode: 'plain' });
    expect(doc.mode.mode).toBe('plain');
    expect(at(doc)).toEqual([5, 8]);
  });
});

describe('the view state that a document reports', () => {
  let sent: { type: string; docId?: string; state?: Record<string, unknown> }[] = [];
  const viewStates = () => sent.filter((m) => m.type === 'viewState');
  beforeEach(() => {
    sent = [];
    (window as unknown as { chrome: unknown }).chrome = { webview: { postMessage: (m: (typeof sent)[number]) => sent.push(m), addEventListener() {} } };
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date(2026, 0, 2, 9, 30, 0));
  });
  afterEach(() => {
    delete (window as unknown as { chrome?: unknown }).chrome;
  });

  it('sends the selection once, a second after the last change of a burst', () => {
    const { doc } = mount('one\ntwo two\nthree\n');
    for (const anchor of [1, 2, 5]) {
      doc.view.dispatch({ selection: { anchor } });
      vi.advanceTimersByTime(500);
    }
    expect(viewStates()).toHaveLength(0);
    vi.advanceTimersByTime(500);
    expect(viewStates()).toHaveLength(1);
    expect(viewStates()[0]).toMatchObject({ docId: doc.id, state: { anchor: { line: 2, column: 2 }, head: { line: 2, column: 2 } } });
  });

  it('does not send the same state twice', () => {
    const { doc } = mount('one\ntwo\n');
    doc.view.dispatch({ selection: { anchor: 1 } });
    vi.advanceTimersByTime(1000);
    doc.view.dispatch({ selection: { anchor: 2 } });
    doc.view.dispatch({ selection: { anchor: 1 } });
    vi.advanceTimersByTime(1000);
    expect(viewStates()).toHaveLength(1);
  });

  it('sends at once after a table size changed, and keeps the tab’s own Render HTML choice in the state', () => {
    const { doc } = mount('one\n');
    doc.setRenderHtml(false);
    doc.view.state.facet(docContext).sizesChanged();
    vi.advanceTimersByTime(0);
    expect(viewStates()).toHaveLength(1);
    expect(viewStates()[0].state?.renderHtml).toBe(false);
  });

  it('sends nothing after the document closed', () => {
    const { doc } = mount('one\ntwo\n');
    doc.view.dispatch({ selection: { anchor: 2 } });
    doc.destroy();
    docs = docs.filter((d) => d !== doc);
    vi.advanceTimersByTime(2000);
    expect(viewStates()).toHaveLength(0);
  });
});
