// @vitest-environment happy-dom
// The spelling underlines of a drawn table (md/table.ts). The table looks up the misspelled ranges of all its rows at
// once and splits them by cell. For each cell, the underlined words must be the words that spellErrorsIn finds in
// that cell's own range, the reference here. A fake checker in place of the Shell flags known words.
import { commonmarkLanguage, markdown } from '@codemirror/lang-markdown';
import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { ParseWrapper, PartialParse } from '@lezer/common';
import { GFM } from '@lezer/markdown';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** The words that the fake checker flags. */
const WRONG = ['teh', 'wrold', 'recieve', 'Naem', 'adress'];

const answers: (() => void)[] = [];
vi.mock('../src/bridge', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/bridge')>();
  return {
    ...real,
    post: (msg: { type: string; reqId?: string; chunks?: { id: string; text: string }[] }) => {
      if (msg.type !== 'spell' || !msg.chunks) return;
      const results = msg.chunks.map((c) => ({
        id: c.id,
        errors: [...c.text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])(?:${WRONG.join('|')})(?![\\p{L}\\p{N}])`, 'gu'))].map((m) => ({ start: m.index, length: m[0].length })),
      }));
      answers.push(() => spell.onSpellResult(msg.reqId!, results));
    },
  };
});

// The ranges in which a table looks up its misspelled words, to see which tables do that work after a change.
const lookups: [number, number][] = [];
vi.mock('../src/spell/spell', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/spell/spell')>();
  return {
    ...real,
    spellErrorsIn: (view: EditorView, from: number, to: number) => {
      lookups.push([from, to]);
      return real.spellErrorsIn(view, from, to);
    },
  };
});

// The test DOM sends selectionchange inside an editor update, where CodeMirror cannot handle it. The steps here set
// every selection through the editors, so the event is dropped.
const realDispatch = document.dispatchEvent.bind(document);
document.dispatchEvent = (event: Event) => (event.type === 'selectionchange' ? true : realDispatch(event));

const spell = await import('../src/spell/spell');
const { markdownSupport } = await import('../src/md/language');
const { syntaxExtensions } = await import('../src/md/syntax');
const { blockPreview } = await import('../src/md/blocks');
const { tableEditing } = await import('../src/md/table');
const { markdownMode } = await import('../src/md/context');
const { previewState } = await import('../src/md/state');
const M = await import('../src/md/table-model');

const FIRST = [
  '| Naem | Kind | Note |',
  '| --- | :-: | --: |',
  '| teh one | `teh code` | a wrold and [teh](https://teh.example) |',
  '|wrold|recieve| wrold\\|teh twice wrold |',
  '|  | **wrold** | <b>adress</b> |',
  '| short teh |',
  '| last | row | ends with wrold |',
];
// A link address is not checked, but its text shows in the cell. A word given to the wrong cell would show there.
const SECOND = ['| A | B |', '| --- | --- |', '| adress | <https://teh.example/adress> |', '| https://wrold.example | teh |'];
const DOC = ['A line with teh word above.', '', ...FIRST, '', 'Text between the tables.', '', ...SECOND, '', 'Text below.', ''].join('\n');

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Wait until the page holds still: three timer ticks in a row with no change to the elements. */
async function settle() {
  let changes = 0;
  const watch = new MutationObserver((list) => (changes += list.length));
  watch.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
  try {
    for (let i = 0, still = 0; i < 200; i++) {
      const before = changes;
      await tick();
      still = changes === before ? still + 1 : 0;
      if (still >= 3) return;
    }
    throw new Error('the page did not hold still in 200 ticks');
  } finally {
    watch.disconnect();
  }
}

/** Wait until `done` holds, at most `ms` milliseconds by the clock. True when it holds. */
async function waitFor(done: () => boolean, ms: number): Promise<boolean> {
  const end = performance.now() + ms;
  while (!done() && performance.now() < end) await new Promise((r) => setTimeout(r, 10));
  return done();
}

let view: EditorView | null = null;

afterEach(() => {
  slowMs = 0;
  fastSteps = 0;
  view?.destroy();
  view = null;
  // The checker's results are kept for the whole page. Each test starts with none.
  spell.onSpellChanged();
  document.body.replaceChildren();
  answers.length = 0;
  lookups.length = 0;
});

/**
 * Answer every request of the spell plugin until none comes. It asks the checker 300 ms after a change, and an answer
 * draws the underlines. The first request holds every line of this short document, so the checker knows all of them
 * after its answer. A second request could only follow a change of the view, within the same pause, so the wait for
 * it ends just after that pause.
 */
async function answerAll() {
  const requested = (ms: number) => waitFor(() => answers.length > 0, ms);
  expect(await requested(5_000)).toBe(true);
  do {
    for (const answer of answers.splice(0)) answer();
    await settle();
  } while (await requested(400));
}

/** Milliseconds that each slow step of the parser takes on top of its work, in the language of `slowLanguage`. */
let slowMs = 0;
/** With slowMs, the number of steps of each parse that run at the parser's own speed before the slow ones. */
let fastSteps = 0;
/** When set, the time that Date.now gives (see stillClock). It moves only by slowMs with each slow step. */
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
/** The markdown of the editor with a parser that runs as slow as `slowMs` says. */
const slowLanguage = () => markdown({ base: commonmarkLanguage, extensions: [GFM, ...syntaxExtensions, { wrap: slow }] });

/**
 * Run `step` with a clock that stands still except for the slow steps. The parse of an update stops when its time by
 * Date.now is up. With this clock it does not stop on a busy machine before a slow step, so it leaves no work for the
 * next update that a busy machine alone would leave.
 */
function stillClock<T>(step: () => T): T {
  clock = Date.now();
  const spy = vi.spyOn(Date, 'now').mockImplementation(() => clock!);
  try {
    return step();
  } finally {
    spy.mockRestore();
    clock = null;
  }
}

/** The document with both tables drawn and, unless `answer` is false, their underlines in place. */
async function mount(language: Extension = markdownSupport(), answer = true) {
  const parent = document.createElement('div');
  document.body.replaceChildren(parent);
  const extensions = [markdownMode.of(true), language, previewState, tableEditing, blockPreview, spell.spellCheck()];
  view = new EditorView({ parent, state: EditorState.create({ doc: DOC, extensions }) });
  // On a busy machine the first parse ends early, and the rest of the tree, with the second table, comes later.
  const drawn = () => syntaxTreeAvailable(view!.state) && view!.dom.querySelectorAll('.cm-table-widget').length === 2;
  expect(await waitFor(drawn, 10_000), 'the document is parsed and both tables are drawn').toBe(true);
  if (answer) await answerAll();
}

/** The cells whose content `work` draws again, as "table:row,col", in order. */
async function redrawnBy(work: () => unknown): Promise<string[]> {
  const widgets = [...view!.dom.querySelectorAll<HTMLElement>('.cm-table-widget')];
  const out = new Set<string>();
  const take = (list: MutationRecord[]) => {
    for (const m of list) {
      if (!(m.target instanceof HTMLElement) || !m.target.classList.contains('cm-table-cell')) continue;
      const td = m.target.closest<HTMLElement>('td, th')!;
      out.add(`${widgets.findIndex((w) => w.contains(td))}:${td.dataset.row},${td.dataset.col}`);
    }
  };
  const watch = new MutationObserver(take);
  for (const w of widgets) watch.observe(w, { childList: true, subtree: true });
  await work();
  take(watch.takeRecords());
  watch.disconnect();
  return [...out].sort();
}

/** The cells that show an underline now, as "table:row,col", in order. */
function underlinedCells(): string[] {
  const widgets = [...view!.dom.querySelectorAll<HTMLElement>('.cm-table-widget')];
  return widgets
    .flatMap((w, k) => [...w.querySelectorAll<HTMLElement>('td, th')].filter((td) => td.querySelector('.cm-spell')).map((td) => `${k}:${td.dataset.row},${td.dataset.col}`))
    .sort();
}

/**
 * Compare the underlined words of each cell with spellErrorsIn over that cell's own range. Returns their number.
 * `first` is the text of the first table now.
 */
function checkMarks(first = FIRST): number {
  const widgets = [...view!.dom.querySelectorAll<HTMLElement>('.cm-table-widget')];
  expect(widgets.length).toBe(2);
  const doc = view!.state.doc.toString();
  let underlined = 0;
  for (const [k, lines] of [first, SECOND].entries()) {
    const source = lines.join('\n');
    const base = doc.indexOf(source);
    const model = M.gfmDialect.parse(source)!;
    for (const [r, row] of model.rows.entries()) {
      for (const [c, cell] of row.cells.entries()) {
        const expected = spell.spellErrorsIn(view!, base + cell.from, base + cell.to).map((s) => view!.state.sliceDoc(s.from, s.to));
        const td = widgets[k].querySelector<HTMLElement>(`[data-row="${r}"][data-col="${c}"]`)!;
        const shown = [...td.querySelectorAll('.cm-spell')].map((s) => s.textContent);
        expect(shown, `table ${k + 1}, cell ${r},${c} "${cell.raw}"`).toEqual(expected);
        underlined += shown.length;
      }
    }
  }
  return underlined;
}

describe('spelling underlines in a drawn table', () => {
  // About one second on a quiet machine: two pauses of the spell plugin and one drawing of 24 cells. The limit is
  // there for a machine under full load, where the drawing in the test DOM takes many times longer. It is no speed claim.
  it('underline in each cell the words of that cell', { timeout: 20_000 }, async () => {
    await mount();
    // The tables have misspelled words, so the comparison tests something.
    expect(checkMarks()).toBeGreaterThan(10);
  });

  it('are looked up again only for a table that a change reaches, or on a spell result', { timeout: 20_000 }, async () => {
    await mount();
    // The lookups of each table. The second table keeps its text in this test, so its start divides them.
    const looked = () => {
      const second = view!.state.doc.toString().indexOf(SECOND.join('\n'));
      return [lookups.filter(([a]) => a < second).length, lookups.filter(([a]) => a >= second).length];
    };
    // Each update parses to the end, so each count holds only the work of its own change.
    const edit = (find: string, insert: string) => {
      const at = view!.state.doc.toString().indexOf(find);
      lookups.length = 0;
      stillClock(() => view!.dispatch({ changes: { from: at, to: at + find.length, insert }, userEvent: 'input.type' }));
      return looked();
    };
    expect(edit('Text between', 'Text with teh word between'), 'a change between the tables').toEqual([0, 0]);
    expect(edit('| short teh |', '| short teh more |'), 'a change in the first table').toEqual([1, 0]);
    lookups.length = 0;
    view!.dispatch({ effects: spell.spellRefresh.of(false) });
    expect(looked(), 'a spell result').toEqual([1, 1]);
    // The underlines are right after these changes, in both tables.
    await answerAll();
    expect(checkMarks(FIRST.map((line) => (line === '| short teh |' ? '| short teh more |' : line)))).toBeGreaterThan(10);
  });

  // Typing in an open cell changes no other cell, so no cell is drawn without its underlines. The table still looks
  // its words up again, because the change reaches it: the other cells of the typed line may now read differently.
  it('are looked up again for the table of a cell that is typed in', { timeout: 20_000 }, async () => {
    await mount();
    const cv = openCell(0, 5, 0);
    const second = () => view!.state.doc.toString().indexOf(SECOND.join('\n'));
    lookups.length = 0;
    cv.dispatch({ changes: { from: cv.state.doc.length, insert: 'X' }, selection: { anchor: cv.state.doc.length + 1 }, userEvent: 'input.type' });
    expect([lookups.filter(([a]) => a < second()).length, lookups.filter(([a]) => a >= second()).length]).toEqual([1, 0]);
  });

  // An edit above parses only a short way at first, and the parser's background work brings the rest of the tree
  // later. Without the tree, a table line reads differently for spelling: the text of a link address counts as words.
  // The checker may answer for that reading in the meantime. Once the tree reaches the table, its underlines follow
  // the tree's reading again.
  it('follow the syntax tree when it reaches a table after a spell result', { timeout: 30_000 }, async () => {
    await mount(slowLanguage());
    const second = () => view!.state.doc.toString().indexOf(SECOND.join('\n'));
    // Each step of the parser now takes a second, so the tree stays short of the second table while the checker answers.
    slowMs = 1_000;
    view!.dispatch({ changes: { from: 0, insert: 'More ' }, userEvent: 'input.type' });
    await answerAll();
    expect(syntaxTree(view!.state).length, 'the tree does not reach the second table yet').toBeLessThan(second());
    const link = () => [...view!.dom.querySelectorAll<HTMLElement>('.cm-table-widget')[1].querySelectorAll('[data-row="1"][data-col="1"] .cm-spell')].map((s) => s.textContent);
    expect(link(), 'without the tree, the words of the link address are underlined').toEqual(['teh', 'adress']);
    slowMs = 0;
    expect(await waitFor(() => syntaxTreeAvailable(view!.state), 10_000), 'the parse has caught up').toBe(true);
    await settle();
    expect(link(), 'with the tree, the link address has no underlines').toEqual([]);
    expect(checkMarks()).toBeGreaterThan(10);
  });

  // The tree of an update can end between the tables. Only a table that the tree reaches for the first time looks its
  // words up again, and the old end of the tree counts at its place after the change.
  it('are looked up again only for a table that the tree newly reaches', { timeout: 20_000 }, async () => {
    await mount(slowLanguage());
    const start = (lines: string[]) => view!.state.doc.toString().indexOf(lines.join('\n'));
    const tree = () => syntaxTree(view!.state).length;
    const insert = (find: string, text: string) => {
      const at = view!.state.doc.toString().indexOf(find);
      lookups.length = 0;
      stillClock(() => view!.dispatch({ changes: { from: at, insert: text }, userEvent: 'input.type' }));
      return [lookups.filter(([a]) => a < start(SECOND)).length, lookups.filter(([a]) => a >= start(SECOND)).length];
    };
    // Each step is slow: the tree ends above the first table.
    slowMs = 30;
    expect(insert('A line', 'More '), 'the tree reaches no table').toEqual([0, 0]);
    expect(tree(), 'the tree ends above the first table').toBeLessThan(start(FIRST));
    // A change between the tables, and one step at the parser's own speed: it takes the first table from the tree
    // that the parser keeps from before, up to the change. The tree ends between the tables.
    fastSteps = 1;
    expect(insert('Text between', 'Also '), 'the tree reaches the first table only').toEqual([1, 0]);
    expect(tree(), 'the tree ends after the first table').toBeGreaterThan(start(FIRST) + FIRST.join('\n').length);
    expect(tree(), 'the tree ends before the second table').toBeLessThan(start(SECOND));
    // At the parser's own speed the tree reaches the second table. The insert moves the first table past the old end
    // of the tree, so an old end that the change did not move would count the first table as newly reached.
    slowMs = 0;
    expect(insert('More ', `${'Long text. '.repeat(20)}\n\n`), 'the tree reaches the second table only').toEqual([0, 1]);
    expect(tree(), 'the tree holds the second table').toBeGreaterThan(start(SECOND) + SECOND.join('\n').length);
  });

  // A table is drawn before its words are known, without underlines. A cell with no misspelled word already shows
  // what it must, so a later drawing of the underlines draws again only the cells that get one. Drawing every cell of a
  // large table again made the first key typed after a table was drawn slow.
  it('draw again only the cells that get an underline, after a table is drawn without them', { timeout: 20_000 }, async () => {
    await mount(markdownSupport(), false);
    // No word is known yet: a change of the document looks the tables up and finds nothing to underline.
    const at = view!.state.doc.toString().indexOf('Text between');
    expect(await redrawnBy(() => stillClock(() => view!.dispatch({ changes: { from: at, insert: 'More ' }, userEvent: 'input.type' }))), 'no words known').toEqual([]);
    // The checker's answer underlines some cells, and only those are drawn again.
    const redrawn = await redrawnBy(answerAll);
    expect(redrawn.length, 'the answer underlines some cells').toBeGreaterThan(5);
    expect(redrawn, 'the cells drawn again are the underlined ones').toEqual(underlinedCells());
    expect(checkMarks()).toBeGreaterThan(10);
    // An underlined cell keeps its record too: a change in one row draws again only cells of that row, not every
    // underlined cell of the table.
    const last = view!.state.doc.toString().indexOf('| last |') + 2;
    const edited = await redrawnBy(() => stillClock(() => view!.dispatch({ changes: { from: last, to: last + 4, insert: 'lost' }, userEvent: 'input.type' })));
    expect(edited.length, 'the edit draws its cell again').toBeGreaterThan(0);
    expect(edited.filter((cell) => !cell.startsWith('0:5,')), 'cells drawn again outside the edited row').toEqual([]);
    expect(checkMarks(FIRST.map((line) => line.replace('| last |', '| lost |')))).toBeGreaterThan(10);
  });

  // A cell whose word the checker now accepts, with its text the same, loses its underline.
  it('go from a cell whose word the checker now accepts', { timeout: 20_000 }, async () => {
    await mount();
    const head = () => [...view!.dom.querySelectorAll('.cm-table-widget')[0].querySelectorAll('[data-row="0"][data-col="0"] .cm-spell')].map((s) => s.textContent);
    expect(head()).toEqual(['Naem']);
    WRONG.splice(WRONG.indexOf('Naem'), 1);
    try {
      spell.onSpellChanged();
      await answerAll();
      expect(head()).toEqual([]);
      expect(checkMarks()).toBeGreaterThan(10);
    } finally {
      WRONG.push('Naem');
    }
  });

  // Escape closes the cell editor after its key handler, and the cell shows its text without underlines. The next
  // change of the document, wherever it is, draws them again.
  it('come back on a cell closed with Escape at the next change anywhere', { timeout: 20_000 }, async () => {
    await mount();
    const cv = openCell(0, 1, 0);
    cv.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
    const cell = () => view!.dom.querySelector<HTMLElement>('.cm-table-widget [data-row="1"][data-col="0"]')!;
    expect(cell().querySelector('.cm-editor'), 'the cell editor is closed').toBeNull();
    const at = view!.state.doc.toString().indexOf('Text between');
    view!.dispatch({ changes: { from: at, insert: 'More ' }, userEvent: 'input.type' });
    await settle();
    expect([...cell().querySelectorAll('.cm-spell')].map((s) => s.textContent)).toEqual(['teh']);
  });
});

/** Open the cell editor of a cell of table `k` with a click, and return its view. */
function openCell(k: number, row: number, col: number): EditorView {
  const td = view!.dom.querySelectorAll<HTMLElement>('.cm-table-widget')[k].querySelector<HTMLElement>(`[data-row="${row}"][data-col="${col}"]`)!;
  td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  const ed = td.querySelector<HTMLElement>('.cm-editor');
  expect(ed, `the cell editor of ${row},${col} is open`).not.toBeNull();
  return EditorView.findFromDOM(ed!)!;
}
