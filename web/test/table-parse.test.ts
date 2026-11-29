// @vitest-environment happy-dom
// Block widgets while the parse is behind (md/blocks.ts). An update parses for a short time only, and the rest of the
// tree comes later from the parser's background work. That happens on a large document or a busy machine. Here a
// parse wrapper makes each step of the parser slow, so the update after an edit stops short, on any machine. A drawn
// table and its open cell survive such an edit, keys typed meanwhile reach the cell, and a table whose text has
// stopped being a table goes once the tree can say so.
import { commonmarkLanguage, markdown } from '@codemirror/lang-markdown';
import { ensureSyntaxTree, syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { ParseWrapper, PartialParse } from '@lezer/common';
import { GFM } from '@lezer/markdown';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/i18n', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/i18n')>();
  return { ...real, t: (key: string) => key, tn: (key: string) => key };
});

// The test DOM sends selectionchange inside an editor update, where CodeMirror cannot handle it. The steps here set
// every selection through the editors, so the event is dropped.
const realDispatch = document.dispatchEvent.bind(document);
document.dispatchEvent = (event: Event) => (event.type === 'selectionchange' ? true : realDispatch(event));

const { syntaxExtensions } = await import('../src/md/syntax');
const { blockPreview } = await import('../src/md/blocks');
const { tableEditing, TableWidget } = await import('../src/md/table');
const { markdownMode } = await import('../src/md/context');
const { focusField, previewState } = await import('../src/md/state');

/** Milliseconds that each step of the parser takes on top of its work. 0: the parser runs at its own speed. */
let slowMs = 0;
/** With slowMs, the number of steps of each parse that run at their own speed before the slow ones. */
let fastSteps = 0;
/**
 * When set, the time that Date.now gives (see stillClock). It moves only by slowMs with each slow step, so the parse
 * of an update stops after the same step under any load.
 */
let clock: number | null = null;
const slow: ParseWrapper = (inner: PartialParse): PartialParse => {
  let steps = 0;
  return {
  advance() {
    if (++steps > fastSteps) {
      if (clock !== null) clock += slowMs;
      for (const end = performance.now() + slowMs; performance.now() < end; );
    }
    return inner.advance();
  },
  get parsedPos() {
    return inner.parsedPos;
  },
  stopAt(pos: number) {
    inner.stopAt(pos);
  },
  get stoppedAt() {
    return inner.stoppedAt;
  },
  };
};

const TABLE = ['| Name | Kind |', '| --- | --- |', '| one | two |', '| three | four |'];
const DOC = ['Text above', '', ...TABLE, '', 'Text between', '', '$$', 'a^2 + b^2', '$$', '', 'Text below', ''].join('\n');

let view: EditorView | null = null;
const widget = () => view!.dom.querySelector<HTMLElement>('.cm-table-widget');
const cellView = () => {
  const ed = widget()?.querySelector<HTMLElement>('.is-editing .cm-editor');
  return ed ? EditorView.findFromDOM(ed) : null;
};
const math = () => view!.dom.querySelector<HTMLElement>('.cm-math-block');
const parsed = () => syntaxTreeAvailable(view!.state);
const tick = () => new Promise((r) => setTimeout(r, 0));

/** Wait until `done` holds, at most `ms` milliseconds by the clock. */
async function until(done: () => boolean, ms: number, what: string) {
  for (const end = performance.now() + ms; !done(); ) {
    if (performance.now() > end) throw new Error(`${what} did not happen in ${ms} ms`);
    await tick();
  }
}

/** The document drawn and parsed to its end, with the parser at its own speed. */
async function mount() {
  const parent = document.createElement('div');
  document.body.replaceChildren(parent);
  const language = markdown({ base: commonmarkLanguage, extensions: [GFM, ...syntaxExtensions, { wrap: slow }] });
  view = new EditorView({ parent, state: EditorState.create({ doc: DOC, extensions: [markdownMode.of(true), language, previewState, tableEditing, blockPreview] }) });
  await until(() => !!widget() && !!math() && parsed(), 10_000, 'the first drawing');
}

/** Let the parser run at its own speed again, and wait until it has reached the end and the page has caught up. */
async function catchUp() {
  slowMs = 0;
  await until(parsed, 10_000, 'the rest of the parse');
  for (let i = 0; i < 5; i++) await tick();
}

/** Replace the first `find` in the main document, as an agent would. */
function replace(find: string, insert: string) {
  const from = view!.state.doc.toString().indexOf(find);
  view!.dispatch({ changes: { from, to: from + find.length, insert }, userEvent: 'input.agent' });
}

/**
 * Run `step` with a clock that stands still except for the slow steps. The parse of an update stops when its time by
 * Date.now is up, so the steps at the parser's own speed all run, and the first slow step ends the parse.
 */
function stillClock(step: () => void) {
  clock = Date.now();
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => clock!);
  try {
    step();
  } finally {
    spy.mockRestore();
    clock = null;
  }
}

afterEach(() => {
  slowMs = 0;
  fastSteps = 0;
  view?.destroy();
  view = null;
  document.body.replaceChildren();
});

describe('block widgets while the parse is behind', { timeout: 30_000 }, () => {
  it('keep a table drawn and its cell open after an edit, and every key typed meanwhile reaches the cell', async () => {
    await mount();
    widget()!.querySelector<HTMLElement>('[data-row="1"][data-col="0"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    await until(() => !!cellView(), 5_000, 'the cell editor');
    slowMs = 30;
    for (const key of 'XYZ') {
      const cv = cellView();
      expect(cv, `the cell is open before the key ${key}`).not.toBeNull();
      cv!.dispatch({ changes: { from: cv!.state.doc.length, insert: key }, selection: { anchor: cv!.state.doc.length + 1 }, userEvent: 'input.type' });
      expect(parsed(), 'the parse is behind, as this test intends').toBe(false);
      expect(widget(), `the table is drawn after the key ${key}`).not.toBeNull();
    }
    expect(view!.state.doc.toString()).toContain('| oneXYZ |');
    expect(cellView()?.state.doc.toString()).toBe('oneXYZ');

    // Once the tree has caught up, the table is built from it again: the same cell is still open, with every key.
    await catchUp();
    expect(cellView()?.state.doc.toString(), 'the cell is open after the parse').toBe('oneXYZ');
    expect(widget()!.querySelector('[data-row="2"][data-col="0"]')?.textContent).toBe('three');
  });

  it('show the new text of a kept table at once, and after the tree has caught up', async () => {
    await mount();
    slowMs = 30;
    replace('| three |', '| three changed |');
    expect(parsed(), 'the parse is behind, as this test intends').toBe(false);
    expect(widget()!.querySelector('[data-row="2"][data-col="0"]')?.textContent, 'right after the edit').toBe('three changed');
    await catchUp();
    expect(widget()!.querySelector('[data-row="2"][data-col="0"]')?.textContent, 'after the parse').toBe('three changed');
  });

  it('show the new shape of a kept table at once, so its cells match the text', async () => {
    await mount();
    slowMs = 30;
    replace(TABLE.join('\n'), ['| Name |', '| --- |', '| one |', '| three |', '| five |'].join('\n'));
    expect(parsed(), 'the parse is behind, as this test intends').toBe(false);
    const shape = () => `${widget()?.querySelectorAll('tr').length} rows, ${widget()?.querySelectorAll('tr')[0]?.children.length} columns`;
    expect(shape(), 'right after the edit').toBe('4 rows, 1 columns');
    expect(widget()!.querySelector('[data-row="3"][data-col="0"]')?.textContent).toBe('five');
    await catchUp();
    expect(shape(), 'after the parse').toBe('4 rows, 1 columns');
  });

  it('drop a table when its delimiter row goes, as soon as the tree covers it', async () => {
    await mount();
    replace('| --- | --- |\n', '');
    // The parse is made complete here, so the case does not depend on the time an update may parse.
    ensureSyntaxTree(view!.state, view!.state.doc.length, 10_000);
    view!.dispatch({});
    expect(parsed()).toBe(true);
    expect(widget(), 'no grid without a delimiter row').toBeNull();
  });

  it('leave a kept table as it is when an edit elsewhere does not touch it', async () => {
    await mount();
    const tableWidget = () => {
      let found: unknown = null;
      view!.state.field(blockPreview).between(0, view!.state.doc.length, (_from, _to, deco) => {
        if (deco.spec.widget instanceof TableWidget) found = deco.spec.widget;
      });
      return found;
    };
    const before = tableWidget();
    expect(before).not.toBeNull();
    slowMs = 30;
    replace('Text above', 'Text above, longer');
    expect(parsed(), 'the parse is behind, as this test intends').toBe(false);
    expect(tableWidget(), 'the same widget, not parsed and made again').toBe(before);
  });

  it('drop a table when its delimiter row goes and the tree catches up, with no grid left', async () => {
    await mount();
    slowMs = 30;
    replace('| --- | --- |\n', '');
    expect(parsed(), 'the parse is behind, as this test intends').toBe(false);
    await catchUp();
    expect(widget(), 'no grid without a delimiter row').toBeNull();
    expect(view!.dom.querySelectorAll('.cm-table-widget').length).toBe(0);
  });

  it('show the source of a kept math block when the caret goes into it', async () => {
    await mount();
    view!.focus();
    await until(() => view!.state.field(focusField), 5_000, 'the focus');
    slowMs = 30;
    replace('Text above', 'Text above, longer');
    expect(parsed(), 'the parse is behind, as this test intends').toBe(false);
    expect(math(), 'the math block is drawn right after the edit').not.toBeNull();
    const inside = view!.state.doc.toString().indexOf('a^2') + 1;
    view!.dispatch({ selection: { anchor: inside } });
    expect(parsed(), 'the parse is still behind').toBe(false);
    expect(view!.dom.querySelector('.cm-math-block:not(.cm-math-preview)'), 'no drawn math block over the caret').toBeNull();
    expect(view!.contentDOM.textContent).toContain('a^2 + b^2');
  });

  it('draw a new table past the parsed point only once the tree holds all of it', async () => {
    await mount();
    slowMs = 30;
    const rows = Array.from({ length: 40 }, (_v, i) => `| new ${i} | cell ${i} |`);
    view!.dispatch({ changes: { from: view!.state.doc.length, insert: ['', '| New | Table |', '| --- | --- |', ...rows, ''].join('\n') } });
    expect(parsed(), 'the parse is behind, as this test intends').toBe(false);
    const drawn = () => [...view!.dom.querySelectorAll('.cm-table-widget')].map((w) => w.querySelectorAll('tr').length);
    expect(drawn(), 'only the first table, no grid from a part of the new one').toEqual([3]);
    await catchUp();
    expect(drawn(), 'both tables, the new one whole').toEqual([3, 41]);
  });

  it('fold a callout past the parsed point only once the tree holds all of it', async () => {
    await mount();
    view!.focus();
    const body = Array.from({ length: 300 }, (_v, i) => [`> para ${i}`, '>']).flat();
    const callout = ['', '> [!note]- Folded', ...body, '> end', ''].join('\n');
    const start = view!.state.doc.length;
    // A few steps at the parser's own speed, then slow ones: the update's tree ends inside the callout. Under load
    // the fast steps alone can use up the time of the update, so the clock stands still for them.
    slowMs = 30;
    fastSteps = 6;
    stillClock(() => view!.dispatch({ changes: { from: start, insert: callout } }));
    const cut = syntaxTree(view!.state).length;
    expect(cut > start + 20 && cut < view!.state.doc.length - 20, `the tree ends inside the callout (at ${cut})`).toBe(true);
    /** The ranges that the block decorations replace inside the callout. */
    const folds = () => {
      const out: string[] = [];
      view!.state.field(blockPreview).between(start, view!.state.doc.length, (from, to) => {
        if (from > start && to > from) out.push(`${from}-${to}`);
      });
      return out;
    };
    expect(folds(), 'no fold over a part of the body').toEqual([]);
    await catchUp();
    const first = view!.state.doc.toString().indexOf('> para 0');
    const last = view!.state.doc.toString().indexOf('> end') + '> end'.length;
    expect(folds(), 'the whole body folded').toEqual([`${first}-${last}`]);
  });

  it('keep a math block drawn after an edit above it', async () => {
    await mount();
    slowMs = 30;
    replace('Text above', 'Text above, longer');
    expect(parsed(), 'the parse is behind, as this test intends').toBe(false);
    expect(math(), 'the math block is drawn right after the edit').not.toBeNull();
    await catchUp();
    expect(math()).not.toBeNull();
  });
});
