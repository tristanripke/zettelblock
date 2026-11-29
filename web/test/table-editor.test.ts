// @vitest-environment happy-dom
// The table editor (md/table.ts) in a real editor view: what the grid draws, and what each click, key, menu item,
// paste and outside edit does to the text, the main selection, the open cell, the cell selection and the focus. The
// files in golden/table/ hold one scenario after another. Layout is out of scope here (happy-dom measures nothing):
// sizes on screen, the hover controls, the drags and the scroll rules are pinned by the test page.
import { history, historyKeymap, undo, undoDepth, undoSelection } from '@codemirror/commands';
import { EditorState, StateEffect, Transaction, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The texts show as their catalog keys, so a change of wording in a catalog does not change the files.
vi.mock('../src/i18n', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/i18n')>();
  const show = (key: string, values?: Readonly<Record<string, string | number>>) => (values ? `${key} ${JSON.stringify(values)}` : key);
  return { ...real, t: show, tn: (key: string, count: number, values?: Readonly<Record<string, string | number>>) => show(`${key}#${count}`, values) };
});

// happy-dom sends selectionchange inside the selection change of an editor update, where CodeMirror cannot handle it,
// and without layout the selection it reads back never settles. The steps here set every selection through the
// editors, so the event is dropped.
const realDispatch = document.dispatchEvent.bind(document);
document.dispatchEvent = (event: Event) => (event.type === 'selectionchange' ? true : realDispatch(event));

const copied: string[] = [];
Object.defineProperty(navigator, 'clipboard', {
  configurable: true,
  value: { writeText: (text: string) => (copied.push(text), Promise.resolve()) },
});

const { markdownSupport } = await import('../src/md/language');
const { docContext } = await import('../src/md/context');
const { SizeStore, tableKey: sizeKey } = await import('../src/md/table-sizes');
const { blockPreview } = await import('../src/md/blocks');
const { tableEditing } = await import('../src/md/table');
const { markdownMode } = await import('../src/md/context');
const { previewState } = await import('../src/md/state');
const { csvGrid } = await import('../src/md/csvgrid');
const { csvDialect } = await import('../src/md/csv');

const GFM = [
  'Text above',
  '',
  '| Name | Kind | Note |',
  '| --- | :-: | --: |',
  '| one | **bold** | `code` |',
  '| two | [link](https://example.com) | a \\| pipe |',
  '| three | <b>html</b> | aVeryLongWordThatHasNoBreakAnywhereInItAtAll |',
  '| short |',
  '',
  'Text below',
  '',
].join('\n');

const CSV = 'name,count,note\nalpha,1,"with, comma"\nbeta,2,"two\nlines"\ngamma,3,\n';

const tick = () => new Promise((r) => setTimeout(r, 0));

/**
 * Wait until the page holds still: three timer ticks in a row with no change to the elements. A page that keeps
 * changing for 200 ticks fails the test, so a state is never written half drawn.
 */
async function settle(what = 'the page') {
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
    throw new Error(`${what} did not hold still in 200 ticks`);
  } finally {
    watch.disconnect();
  }
}

let view: EditorView | null = null;

/** The main view with the extensions that the app gives a markdown document or a CSV file, with the undo history. */
async function mount(doc: string, csv = false, extra: Extension[] = []): Promise<EditorView> {
  const parent = document.createElement('div');
  document.body.replaceChildren(parent);
  const base: Extension[] = [history(), keymap.of(historyKeymap), ...extra];
  const extensions: Extension[] = csv
    ? [...base, tableEditing, csvGrid(csvDialect(','))]
    : [...base, markdownMode.of(true), markdownSupport(), previewState, tableEditing, blockPreview];
  // The first parse stops when its time by Date.now is up. Under load it can stop before the table, and the rest of
  // the tree then comes later and draws the cells again. The clock stands still here, so the first parse always runs
  // to the end, and each case starts from the same drawing.
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  try {
    view = new EditorView({ parent, state: EditorState.create({ doc, extensions }) });
  } finally {
    clock.mockRestore();
  }
  for (let i = 0; i < 200 && !widget(); i++) await tick();
  if (!widget()) throw new Error('the table was not drawn in 200 ticks');
  await settle('the first drawing');
  return view;
}

afterEach(() => {
  view?.destroy();
  view = null;
  document.body.replaceChildren();
  copied.length = 0;
});

const widget = () => view!.dom.querySelector<HTMLElement>('.cm-table-widget');
const td = (r: number, c: number) => widget()!.querySelector<HTMLElement>(`[data-row="${r}"][data-col="${c}"]`)!;
const openCell = () => widget()?.querySelector<HTMLElement>('.is-editing') ?? null;
const cellView = () => {
  const ed = openCell()?.querySelector<HTMLElement>('.cm-editor');
  return ed ? EditorView.findFromDOM(ed) : null;
};

/** The state that a step can change, as text lines. */
function snapshot(): string[] {
  const v = view!;
  const sel = v.state.selection.main;
  const out = [`doc ${JSON.stringify(v.state.doc.toString())}`, `main ${sel.anchor}-${sel.head}`];
  const w = widget();
  out.push(`grid ${w ? `${w.querySelectorAll('tr').length} rows, ${w.querySelectorAll('tr')[0]?.children.length ?? 0} columns` : 'none'}`);
  const open = openCell();
  const cv = cellView();
  out.push(`cell ${open && cv ? `${open.dataset.row},${open.dataset.col} ${JSON.stringify(cv.state.doc.toString())} at ${cv.state.selection.main.anchor}-${cv.state.selection.main.head}` : 'closed'}`);
  const picked = w ? [...w.querySelectorAll<HTMLElement>('.is-selected')].map((e) => [Number(e.dataset.row), Number(e.dataset.col)]) : [];
  out.push(`selected ${picked.length ? `rows ${Math.min(...picked.map((p) => p[0]))}-${Math.max(...picked.map((p) => p[0]))}, columns ${Math.min(...picked.map((p) => p[1]))}-${Math.max(...picked.map((p) => p[1]))}` : 'none'}`);
  const a = document.activeElement;
  out.push(`focus ${!a || a === document.body ? 'none' : open?.contains(a) ? 'cell' : a === w ? 'table' : v.contentDOM.contains(a) ? 'main' : a.className}`);
  const menu = document.querySelector('.zb-menu');
  if (menu) {
    const items = [...menu.querySelectorAll<HTMLButtonElement>('.zb-menu-item')].map((b) => `${b.textContent}${b.disabled ? ' (disabled)' : ''}${b.getAttribute('aria-checked') === 'true' ? ' (checked)' : ''}`);
    out.push(`menu ${items.join(' | ')}`);
  }
  if (copied.length) out.push(`clipboard ${JSON.stringify(copied.at(-1))}`);
  return out;
}

/** The elements of the grid as text, one per line (the attributes in their order, and the text). */
function dump(node: Node, depth = 0, out: string[] = []): string[] {
  const pad = '  '.repeat(depth);
  if (node.nodeType === Node.TEXT_NODE) {
    if (node.textContent) out.push(pad + JSON.stringify(node.textContent));
    return out;
  }
  if (!(node instanceof Element)) return out;
  if (node.classList.contains('cm-editor')) {
    out.push(`${pad}[cell editor]`);
    return out;
  }
  const attrs = [...node.attributes].filter((a) => a.name !== 'style' || a.value).map((a) => (a.value === '' ? a.name : `${a.name}=${JSON.stringify(a.value)}`));
  out.push(`${pad}<${node.tagName.toLowerCase()}${attrs.length ? ` ${attrs.join(' ')}` : ''}>`);
  for (const child of node.childNodes) dump(child, depth + 1, out);
  return out;
}

const key = (target: Element, k: string, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }));
const press = (target: Element, init: MouseEventInit = {}) =>
  target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ...init }));

type Step = [name: string, act: () => unknown];

/** Run the steps of a scenario and write the state after each one. A line that did not change shows once. */
async function run(doc: string, steps: Step[], csv = false): Promise<string[]> {
  await mount(doc, csv);
  const out: string[] = [];
  let last: string[] = [];
  const write = (name: string) => {
    const now = snapshot();
    out.push(`-- ${name}`);
    for (const line of now) if (!last.includes(line) || line.startsWith('menu') || line.startsWith('clipboard')) out.push(line);
    last = now;
  };
  write('start');
  for (const [name, act] of steps) {
    await act();
    await settle(name);
    write(name);
  }
  return out;
}

const cellKey = (k: string, init: KeyboardEventInit = {}): Step => [k + (init.shiftKey ? ' with Shift' : '') + (init.altKey ? ' with Alt' : ''), () => key(cellView()!.contentDOM, k, init)];
const tableKey = (k: string, init: KeyboardEventInit = {}): Step => [`${k} on the cells${init.shiftKey ? ' with Shift' : ''}${init.ctrlKey ? ' with Ctrl' : ''}`, () => key(widget()!, k, init)];
const click = (r: number, c: number, init: MouseEventInit = {}): Step => [`click ${r},${c}${init.shiftKey ? ' with Shift' : ''}`, () => press(td(r, c), init)];
const type = (text: string): Step => [
  `type ${JSON.stringify(text)}`,
  () => {
    const cv = cellView()!;
    const at = cv.state.selection.main.head;
    cv.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: 'input.type' });
  },
];
const menu = (r: number, c: number): Step => [`menu on ${r},${c}`, () => td(r, c).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))];
const pick = (label: string): Step => [
  `pick ${label}`,
  () => [...document.querySelectorAll<HTMLButtonElement>('.zb-menu-item')].find((b) => b.textContent === label)!.click(),
];
const paste = (text: string, where: 'cell' | 'cells'): Step => [
  `paste ${JSON.stringify(text)} into the ${where}`,
  () => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    (where === 'cell' ? cellView()!.contentDOM : widget()!).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  },
];
const outside = (name: string, find: string, replace: string, userEvent = 'input.agent'): Step => [
  name,
  () => {
    const at = view!.state.doc.toString().indexOf(find);
    view!.dispatch({ changes: { from: at, to: at + find.length, insert: replace }, userEvent });
  },
];
const mainUndo: Step = ['undo in the main view', () => undo(view!)];

const SCENARIOS: Record<string, { csv?: boolean; doc?: string; steps: Step[] }> = {
  'open and type': { steps: [click(2, 0), type('X'), cellKey('Backspace'), type(' more'), cellKey('Enter', { altKey: true }), cellKey('Escape'), tableKey('Escape')] },
  'moves between cells': {
    steps: [click(1, 0), cellKey('Tab'), cellKey('Tab'), cellKey('Tab'), cellKey('Tab', { shiftKey: true }), cellKey('Enter'), cellKey('Enter', { shiftKey: true }), cellKey('ArrowRight'), cellKey('ArrowLeft'), cellKey('ArrowDown'), cellKey('ArrowUp')],
  },
  'leave and enter': { steps: [click(4, 0), cellKey('ArrowDown'), click(0, 1), cellKey('ArrowUp'), click(4, 2), cellKey('ArrowRight')] },
  'Tab at the end adds a row': { steps: [click(4, 2), cellKey('Tab'), type('new'), mainUndo] },
  'Enter in the last row': { steps: [click(4, 0), cellKey('Enter'), cellKey('Enter')] },
  'a short row': { steps: [click(4, 1), type('filled'), cellKey('Tab'), type('too')] },
  'cell selection keys': {
    steps: [
      click(1, 0),
      cellKey('Escape'),
      tableKey('ArrowRight', { shiftKey: true }),
      tableKey('ArrowDown', { shiftKey: true }),
      tableKey('c', { ctrlKey: true }),
      tableKey('Delete'),
      tableKey('a', { ctrlKey: true }),
      tableKey('ArrowUp'),
      tableKey('x', { ctrlKey: true }),
      tableKey('z', { ctrlKey: true }),
      // The undo puts the caret back in the cell, so Escape selects the cell again for the two keys after it.
      cellKey('Escape'),
      tableKey('ArrowDown'),
      tableKey('Q'),
    ],
  },
  'cell selection Enter, F2, Tab': { steps: [click(2, 1), cellKey('Escape'), tableKey('Enter'), cellKey('Escape'), tableKey('F2'), cellKey('Escape'), tableKey('Tab')] },
  // A whole row goes. Body cells of one column are only cleared, each in its own range, so the column keeps the
  // padding of its other rows. The whole column with its header goes.
  'Backspace on whole rows and columns': {
    steps: [
      click(2, 0),
      cellKey('Escape'),
      tableKey('ArrowRight', { shiftKey: true }),
      tableKey('ArrowRight', { shiftKey: true }),
      tableKey('Backspace'),
      click(1, 1),
      cellKey('Escape'),
      tableKey('ArrowDown', { shiftKey: true }),
      tableKey('ArrowDown', { shiftKey: true }),
      tableKey('ArrowDown', { shiftKey: true }),
      tableKey('Backspace'),
      click(0, 2),
      cellKey('Escape'),
      tableKey('ArrowDown', { shiftKey: true }),
      tableKey('ArrowDown', { shiftKey: true }),
      tableKey('ArrowDown', { shiftKey: true }),
      tableKey('Backspace'),
    ],
  },
  'shift-click selects': { steps: [click(1, 0), click(3, 2, { shiftKey: true }), tableKey('Escape')] },
  'context menu, rows': { steps: [menu(2, 1), pick('editor.table.insert_row_above'), menu(2, 1), pick('editor.table.insert_row_below'), menu(3, 0), pick('editor.table.delete_rows#1'), mainUndo] },
  'context menu, columns': { steps: [menu(1, 1), pick('editor.table.insert_column_left'), menu(1, 0), pick('editor.table.insert_column_right'), menu(1, 3), pick('editor.table.delete_columns#1'), mainUndo] },
  'context menu, align and edit as markdown': {
    steps: [menu(1, 0), pick('editor.table.align_right'), menu(1, 2), pick('editor.table.align_center'), menu(0, 0), pick('editor.table.align_left'), menu(2, 2), pick('editor.table.edit_as_markdown')],
  },
  'context menu on a selection': { steps: [click(1, 0), cellKey('Escape'), tableKey('ArrowDown', { shiftKey: true }), menu(2, 0), pick('editor.table.delete_rows#2')] },
  'paste a block': { steps: [click(1, 1), paste('a\tb\nc\td\ne\tf', 'cell'), click(1, 0), cellKey('Escape'), paste('only', 'cells'), click(3, 2), cellKey('Escape'), paste('x\ty\tz\nu\tv\tw', 'cells')] },
  'paste one value in a cell': { steps: [click(1, 0), paste('plain text', 'cell')] },
  'outside edits': {
    steps: [
      click(1, 0),
      outside('an agent edits another cell', '`code`', '`code` and more'),
      outside('an agent edits the open cell', '| one |', '| one changed |'),
      outside('the disk adds a row', '| short |', '| short |\n| added | row | here |', 'input.external'),
      outside('an agent adds a column', '| Name | Kind | Note |\n| --- | :-: | --: |', '| Name | Kind | Note | Extra |\n| --- | :-: | --: | --- |'),
    ],
  },
  'add bars': { steps: [['press the add-row bar', () => press(widget()!.querySelector('.cm-table-add-row')!)], ['press the add-column bar', () => press(widget()!.querySelector('.cm-table-add-col')!)], mainUndo, mainUndo] },
  // ArrowDown from the line above goes into the table. The way back up needs the line heights of a laid out view
  // (EditorView.moveVertically), which happy-dom has not: the test page checks it.
  'arrows in the main view': {
    steps: [
      ['cursor on the line above', () => view!.dispatch({ selection: { anchor: 0 } })],
      ['ArrowDown in the main view', () => key(view!.contentDOM, 'ArrowDown')],
      cellKey('Escape'),
      tableKey('Escape'),
    ],
  },
  'text typed under a table': {
    doc: '| A | B |\n| --- | --- |\n| 1 | 2 |\n\nafter\n',
    steps: [['type on the line under the table', () => view!.dispatch({ changes: { from: 35, insert: 'x' }, selection: { anchor: 36 }, userEvent: 'input.type' })]],
  },
  'CSV grid': {
    csv: true,
    doc: CSV,
    steps: [click(1, 2), type('!'), cellKey('Enter', { altKey: true }), cellKey('Tab'), cellKey('Tab'), cellKey('Tab'), type('delta'), cellKey('Escape'), tableKey('Delete'), menu(2, 1)],
  },
};

describe('the table editor', () => {
  it('draws a GFM grid', async () => {
    await mount(GFM);
    await expect(`${dump(widget()!).join('\n')}\n`).toMatchFileSnapshot('golden/table/grid-gfm.txt');
  });

  it('draws a CSV grid', async () => {
    await mount(CSV, true);
    await expect(`${dump(widget()!).join('\n')}\n`).toMatchFileSnapshot('golden/table/grid-csv.txt');
  });

  it('draws again the cells of an outside edit', async () => {
    await mount(GFM);
    const edit = async (find: string, replace: string) => {
      const before = new Map([...widget()!.querySelectorAll<HTMLElement>('td, th')].map((c) => [`${c.dataset.row},${c.dataset.col}`, c.firstElementChild!.firstChild]));
      const at = view!.state.doc.toString().indexOf(find);
      view!.dispatch({ changes: { from: at, to: at + find.length, insert: replace }, userEvent: 'input.agent' });
      await settle();
      return [...widget()!.querySelectorAll<HTMLElement>('td, th')].filter((c) => before.get(`${c.dataset.row},${c.dataset.col}`) !== c.firstElementChild!.firstChild).map((c) => `${c.dataset.row},${c.dataset.col}`);
    };
    // A change draws again only the cells whose text it changes, also the first change after the grid was drawn.
    const first = await edit('`code`', '`new`');
    const second = await edit('| two |', '| two again |');
    await expect(`first edit: ${first.join(' ')}\nsecond edit: ${second.join(' ')}\n`).toMatchFileSnapshot('golden/table/redraw.txt');
  });

  it('keeps the widths by header and the row heights of a sized table when an outside edit adds a column', async () => {
    const sizes = new SizeStore();
    const header = GFM.split('\n')[2];
    sizes.set(sizeKey(0, header), { w: [100, 200, 300], h: [null, 30, 40, 50, 60] });
    const ctx = { docId: 'sized', dir: () => null, openLink: () => {}, scrollToHeading: () => {}, scrollToAnchor: () => {}, sizes, sizesChanged: () => {}, tableHeights: new Map<string, number>() };
    await mount(GFM, false, [docContext.of(ctx)]);
    const at = view!.state.doc.toString().indexOf(header);
    const delimiter = '| --- | :-: | --: |';
    // The new column goes second, so a width that followed its position and not its header would land wrong.
    view!.dispatch({ changes: { from: at, to: at + header.length + 1 + delimiter.length, insert: '| Name | Extra | Kind | Note |\n| --- | --- | :-: | --: |' }, userEvent: 'input.agent' });
    await settle();
    const moved = sizes.get(sizeKey(0, '| Name | Extra | Kind | Note |'));
    expect(moved?.h, 'the heights under the new key').toEqual([null, 30, 40, 50, 60]);
    expect(moved?.w, 'each old width with its header, and the width of a new column for the new one').toEqual([100, 120, 200, 300]);
  });

  it('clears selected CSV cells with Delete, Backspace and Ctrl+X, and one undo brings the text back', async () => {
    await mount(CSV, true);
    const results: string[] = [];
    for (const [name, init] of [['Delete', { key: 'Delete' }], ['Backspace', { key: 'Backspace' }], ['Ctrl+X', { key: 'x', ctrlKey: true }]] as const) {
      press(td(1, 0));
      await settle();
      key(cellView()!.contentDOM, 'Escape');
      await settle();
      const before = view!.state.doc.toString();
      key(widget()!, init.key, init);
      await settle();
      const cleared = view!.state.doc.toString();
      undo(view!);
      await settle();
      results.push(`${name}: ${JSON.stringify(cleared.split('\n')[1])}, after undo the same text as before: ${view!.state.doc.toString() === before}`);
    }
    expect(results).toEqual([
      'Delete: ",1,\\"with, comma\\"", after undo the same text as before: true',
      'Backspace: ",1,\\"with, comma\\"", after undo the same text as before: true',
      'Ctrl+X: ",1,\\"with, comma\\"", after undo the same text as before: true',
    ]);
  });

  describe('the write of the open cell to the main document', () => {
    /** Open cell (r, c) and give the main view a listener that records the user event of each change. */
    async function open(r: number, c: number) {
      const events: string[] = [];
      view!.dispatch({ effects: StateEffect.appendConfig.of(EditorView.updateListener.of((u) => {
        for (const tr of u.transactions) if (tr.docChanged) events.push(tr.annotation(Transaction.userEvent) ?? '');
      })) });
      press(td(r, c));
      await settle();
      return events;
    }

    it('gives the main change the user event of the cell edit', async () => {
      await mount(GFM);
      const events = await open(2, 0);
      const cv = cellView()!;
      cv.dispatch({ changes: { from: cv.state.doc.length - 1, to: cv.state.doc.length }, userEvent: 'delete.backward' });
      await settle();
      expect(events).toEqual(['delete.backward']);
    });

    it('pads a value typed into an empty cell that touches its pipes', async () => {
      await mount('| A | B | C |\n| --- | --- | --- |\n| x || z |\n');
      await open(1, 1);
      const cv = cellView()!;
      cv.dispatch({ changes: { from: 0, insert: 'y' }, selection: { anchor: 1 }, userEvent: 'input.type' });
      await settle();
      expect(view!.state.doc.line(3).text).toBe('| x | y | z |');
    });

    it('keeps the quotes of a CSV field that had them', async () => {
      await mount('name,count\n"alpha",1\n', true);
      await open(1, 0);
      const cv = cellView()!;
      cv.dispatch({ changes: { from: cv.state.doc.length, insert: 'X' }, selection: { anchor: cv.state.doc.length + 1 }, userEvent: 'input.type' });
      await settle();
      expect(view!.state.doc.line(2).text).toBe('"alphaX",1');
    });

    it('moves the main selection with the caret of the cell, with no step in the undo or selection history', async () => {
      await mount(GFM);
      await open(3, 0);
      const cv = cellView()!;
      const text = cv.state.doc.toString();
      expect(text).toBe('three');
      const depth = undoDepth(view!.state);
      const start = view!.state.doc.toString().indexOf(text);
      for (const [at, want] of [[0, start], [3, start + 3], [text.length, start + text.length]] as const) {
        cv.dispatch({ selection: { anchor: at } });
        await settle();
        expect(view!.state.selection.main.head, `the caret at ${at}`).toBe(want);
      }
      expect(undoDepth(view!.state), 'caret moves are no undo steps').toBe(depth);
      // After an edit and caret moves, one undo takes the edit back, and the selection history has no caret move.
      cv.dispatch({ changes: { from: 0, insert: 'X' }, selection: { anchor: 1 }, userEvent: 'input.type' });
      await settle();
      cellView()!.dispatch({ selection: { anchor: 4 } });
      await settle();
      cellView()!.dispatch({ selection: { anchor: 2 } });
      await settle();
      const caret = view!.state.selection.main.head;
      undoSelection(view!);
      expect(view!.state.selection.main.head, 'no caret move of the cell in the selection history').not.toBe(start + 4);
      expect(caret).toBe(start + 2);
      undo(view!);
      await settle();
      expect(view!.state.doc.toString(), 'one undo takes the edit back').toContain('| three |');
    });

    it('leaves the main selection on a search match that it shows in a cell', async () => {
      await mount(GFM);
      const from = view!.state.doc.toString().indexOf('three') + 1;
      view!.dispatch({ selection: { anchor: from, head: from + 3 }, userEvent: 'select.search' });
      await settle();
      expect(cellView()?.state.selection.main, 'the match is selected in the cell').toMatchObject({ anchor: 1, head: 4 });
      expect(view!.state.selection.main, 'the main selection stays on the match').toMatchObject({ anchor: from, head: from + 3 });
    });
  });

  for (const [name, sc] of Object.entries(SCENARIOS)) {
    it(name, async () => {
      const out = await run(sc.doc ?? GFM, sc.steps, sc.csv);
      await expect(`${out.join('\n')}\n`).toMatchFileSnapshot(`golden/table/${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.txt`);
    }, 30_000);
  }
});
