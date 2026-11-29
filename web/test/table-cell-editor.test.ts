// @vitest-environment happy-dom
// The editor of an open table cell (md/table-cell-editor.ts): which keys it binds and what each one calls, the line
// break of Alt+Enter in a GFM cell and in a CSV field, the paste and the updates it hands on, and that a cell stays
// one line.
import { redo, undo } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The texts show as their catalog keys.
vi.mock('../src/i18n', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/i18n')>();
  return { ...real, t: (key: string) => key, tn: (key: string) => key };
});

const { cellEditorExtensions } = await import('../src/md/table-cell-editor');
type Actions = Parameters<typeof cellEditorExtensions>[1];

let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
  document.body.replaceChildren();
});

/** A cell editor of `kind` with `doc`, and the calls of its actions as text. */
function open(kind: 'gfm' | 'csv', doc = 'text') {
  const calls: string[] = [];
  const record = (name: string, result = true) => (...args: unknown[]) => {
    calls.push([name, ...args.map((a) => (a instanceof EditorView ? 'view' : JSON.stringify(a)))].join(' '));
    return result;
  };
  const actions: Actions = {
    update: (u) => void (u.docChanged && calls.push('update')),
    paste: (e) => (calls.push(`paste ${JSON.stringify(e.clipboardData?.getData('text/plain'))}`), true),
    moveBy: record('moveBy'),
    moveDown: record('moveDown'),
    moveUp: record('moveUp'),
    arrowVertical: record('arrowVertical'),
    arrowSide: record('arrowSide'),
    selectCell: record('selectCell'),
    history: (cmd) => void calls.push(`history ${cmd === undo ? 'undo' : cmd === redo ? 'redo' : '?'}`),
  };
  view = new EditorView({
    parent: document.body.appendChild(document.createElement('div')),
    state: EditorState.create({ doc, extensions: cellEditorExtensions({ kind, main: EditorState.create() }, actions) }),
  });
  view.dispatch({ selection: { anchor: doc.length } });
  return calls;
}

const press = (key: string, init: KeyboardEventInit = {}) =>
  view!.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
/** The modifier of Mod- bindings: Cmd on macOS, Ctrl elsewhere. */
const mod: KeyboardEventInit = /Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };

describe('the editor of a table cell', () => {
  for (const kind of ['gfm', 'csv'] as const) {
    it(`binds the moves, Escape and the history in a ${kind} cell`, () => {
      const calls = open(kind);
      press('Tab');
      press('Tab', { shiftKey: true });
      press('Enter');
      press('Enter', { shiftKey: true });
      press('ArrowUp');
      press('ArrowDown');
      press('ArrowLeft');
      press('ArrowRight');
      press('Escape');
      press('z', mod);
      press('y', mod);
      // With Shift, a browser sends the capital letter.
      press('Z', { ...mod, shiftKey: true, keyCode: 90 } as KeyboardEventInit);
      press('q');
      expect(calls).toEqual([
        'moveBy 1',
        'moveBy -1',
        'moveDown',
        'moveUp',
        'arrowVertical view -1',
        'arrowVertical view 1',
        'arrowSide view -1',
        'arrowSide view 1',
        'selectCell',
        'history undo',
        'history redo',
        'history redo',
      ]);
    });
  }

  it('puts <br> in a GFM cell and a line break in a CSV field on Alt+Enter, as one typed edit', () => {
    const gfm = open('gfm', 'ab');
    press('Enter', { altKey: true });
    expect(view!.state.doc.toString()).toBe('ab<br>');
    expect(gfm).toEqual(['update']);
    const csv = open('csv', 'ab');
    press('Enter', { altKey: true });
    expect(view!.state.doc.toString()).toBe('ab\n');
    expect(csv).toEqual(['update']);
  });

  it('keeps a cell to one line: other line breaks become spaces', () => {
    for (const kind of ['gfm', 'csv'] as const) {
      open(kind, '');
      view!.dispatch({ changes: { from: 0, insert: 'one\ntwo' }, userEvent: 'input.paste' });
      expect(view!.state.doc.toString(), kind).toBe('one two');
    }
  });

  for (const kind of ['gfm', 'csv'] as const) {
    it(`hands a paste in a ${kind} cell to the table`, () => {
      const calls = open(kind);
      const data = new DataTransfer();
      data.setData('text/plain', 'a\tb');
      view!.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      expect(calls).toEqual(['paste "a\\tb"']);
    });
  }

  it('names the cell for screen readers, and turns the browser spell check off in a CSV field', () => {
    open('csv');
    expect(view!.contentDOM.getAttribute('aria-label')).toBe('editor.table.cell');
    expect(view!.contentDOM.getAttribute('spellcheck')).toBe('false');
    open('gfm');
    expect(view!.contentDOM.getAttribute('aria-label')).toBe('editor.table.cell');
  });
});
