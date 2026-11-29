// The tableCellCheck group of the test page: npm run harness -- --only tableCellCheck.
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { MAC } from '../env';
import { disk } from '../shell/state';
import { closeDoc, openDoc, settle, showDoc } from '../shell/tabs';
import { send } from '../shell/transport';

/**
 * The open cell of a table, where a real layout decides: ArrowDown and ArrowUp from the text enter the table in the
 * column under the caret, and in a cell that wraps they stay in the cell until its first or last line. Focus that
 * moves to the text closes the cell, and focus in a menu keeps it. A search step into a cell opens it without focus
 * and selects the match. Undo puts the focus back in the cell of the restored cursor. An outside write that adds a
 * row keeps the cell open, with its focus when it had it. Opening a cell beyond the edge of a wide table's box
 * scrolls the box to it.
 */
export async function tableCellCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  const note = Array.from({ length: 6 }, (_, i) => `Sentence ${i + 1} of a note that wraps over several lines in its column.`).join(' ');
  const wideCols = 24;
  const words = ['north', 'river', 'stone', 'field', 'cloud'];
  const text = [
    '# Cells',
    '',
    // One line that reaches over the Notes column, so that ArrowDown from it goes straight into the table.
    '## A heading over the notes',
    '| Name | Place | Notes |',
    '| --- | --- | --- |',
    '| Ada | London | first |',
    `| Grace | New York | ${note} |`,
    '| Alan | Wilmslow | third |',
    '',
    'Below the table.',
    '',
    `| ${Array.from({ length: wideCols }, (_, i) => `Heading ${i + 1}`).join(' | ')} |`,
    `| ${Array.from({ length: wideCols }, () => '---').join(' | ')} |`,
    ...[0, 1, 2].map((r) => `| ${Array.from({ length: wideCols }, (_, i) => `${words[(i + r) % 5]} ${r + 1}`).join(' | ')} |`),
    '',
    'After the tables.',
    '',
  ].join('\n');
  const id = `cell-doc-${Date.now() % 100000}`;
  openDoc(id, text, `C:\\Cells\\${id}.md`);
  showDoc(id);
  await settle(() => zb.active()?.view.state.doc.toString() === text);
  const view = zb.active()!.view;
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  const widgets = () => [...view.dom.querySelectorAll<HTMLElement>('.cm-table-widget')];
  await settle(() => widgets().length === 2 && widgets().every((w) => w.querySelector('table')?.classList.contains('is-held')));
  const small = () => widgets()[0];
  const wide = () => widgets()[1];
  const cellOf = (w: HTMLElement | undefined, r: number, c: number) => w?.querySelector<HTMLElement>(`[data-row="${r}"][data-col="${c}"]`) ?? null;
  const openCv = (w: HTMLElement | undefined) => {
    const ed = w?.querySelector<HTMLElement>('.cm-editor');
    return ed ? EditorView.findFromDOM(ed) : null;
  };
  /** The row and column of the open cell of a table, or "none". */
  const openAt = (w: HTMLElement | undefined) => {
    const td = w?.querySelector<HTMLElement>('.cm-editor')?.closest<HTMLElement>('[data-row]');
    return td ? `${td.dataset.row},${td.dataset.col}` : 'none';
  };
  const focused = (cv: EditorView | null) => !!cv && cv.contentDOM.contains(document.activeElement);
  const key = (target: Element | null | undefined, k: string, mods: KeyboardEventInit = {}) =>
    target?.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods }));
  const undoKey = { ctrlKey: !MAC, metaKey: MAC };
  /** Open a cell with a click near its right edge, as a person does, and return its editor. */
  const open = async (w: HTMLElement | undefined, r: number, c: number) => {
    const td = cellOf(w, r, c);
    if (!td) return null;
    const b = td.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.top + b.height / 2, button: 0 };
    td.dispatchEvent(new MouseEvent('mousedown', o));
    td.dispatchEvent(new MouseEvent('mouseup', o));
    await settle(() => !!td.querySelector('.cm-editor'));
    return openCv(w);
  };
  /** Close any open cell: the focus goes to the text, with the cursor at the end of the document. */
  const reset = async () => {
    for (const w of widgets()) openCv(w)?.focus();
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    view.focus();
    await settle(() => !view.dom.querySelector('.cm-table-widget .cm-editor'));
  };
  /** The position of `s` in the document, or -1. */
  const at = (s: string) => view.state.doc.toString().indexOf(s);

  // ArrowDown from the heading right above the table, with the caret over the Notes column: the Notes header opens,
  // with the focus.
  await reset();
  small()?.scrollIntoView({ block: 'center' });
  await settle();
  const notesHead = cellOf(small(), 0, 2)?.getBoundingClientRect();
  const headLine = view.state.doc.lineAt(at('## A heading'));
  let over = -1;
  for (let p = headLine.from; p <= headLine.to && notesHead; p++) {
    const x = view.coordsAtPos(p)?.left ?? -1;
    if (x > notesHead.left + 8 && x < notesHead.right - 8) {
      over = p;
      break;
    }
  }
  view.dispatch({ selection: { anchor: over >= 0 ? over : headLine.to } });
  view.focus();
  key(view.contentDOM, 'ArrowDown');
  await settle(() => openAt(small()) !== 'none');
  check(over >= 0 && openAt(small()) === '0,2' && focused(openCv(small())), `ArrowDown from the line above, with the caret over the third column, opens the third header cell with the focus (open ${openAt(small())}, focus ${focused(openCv(small()))})`);

  // ArrowUp from the blank line below the table, with the caret at the line's start: the last row opens in the first
  // column.
  await reset();
  const lastRow = (small()?.querySelectorAll('tr').length ?? 1) - 1;
  view.dispatch({ selection: { anchor: at('\n\nBelow the table.') + 1 } });
  view.focus();
  key(view.contentDOM, 'ArrowUp');
  await settle(() => openAt(small()) !== 'none');
  check(openAt(small()) === `${lastRow},0` && focused(openCv(small())), `ArrowUp from the blank line below opens the last row in the first column with the focus (open ${openAt(small())}, want ${lastRow},0)`);

  // In the note that wraps: ArrowDown moves over its lines and stays in the cell until the last line, then the next
  // ArrowDown opens the cell below. ArrowUp from the end does the same upward.
  await reset();
  const noteCv = await open(small(), 2, 2);
  /** The visual lines of a cell editor: the distinct tops of its characters. */
  const lineCount = (cv: EditorView) => {
    const tops = new Set<number>();
    for (let p = 0; p <= cv.state.doc.length; p++) {
      const c = cv.coordsAtPos(p, 1);
      if (c) tops.add(Math.round(c.top));
    }
    return tops.size;
  };
  const lines = noteCv ? lineCount(noteCv) : 0;
  /** Press `k` until the cell editor `cv` closes, at most `max` times, and count the presses while it stayed. */
  const walk = async (cv: EditorView, k: string, max: number) => {
    let stayed = 0;
    let moved = true;
    for (let i = 0; i < max && cv.dom.isConnected && openAt(small()) === '2,2'; i++) {
      const before = cv.coordsAtPos(cv.state.selection.main.head)?.top ?? 0;
      key(cv.contentDOM, k);
      await settle();
      if (cv.dom.isConnected && openAt(small()) === '2,2') {
        stayed++;
        const now = cv.coordsAtPos(cv.state.selection.main.head)?.top ?? 0;
        if (k === 'ArrowDown' ? now <= before : now >= before) moved = false;
      }
    }
    return { stayed, moved, after: openAt(small()) };
  };
  if (noteCv && lines >= 3) {
    noteCv.dispatch({ selection: { anchor: 0 } });
    const down = await walk(noteCv, 'ArrowDown', lines + 2);
    check(down.stayed === lines - 1 && down.moved && down.after === '3,2', `in a cell of ${lines} lines, ArrowDown stays for ${down.stayed} presses (want ${lines - 1}), each a line down, then opens the cell below (${down.after})`);
    await reset();
    const upCv = await open(small(), 2, 2);
    if (upCv) {
      upCv.dispatch({ selection: { anchor: upCv.state.doc.length } });
      const up = await walk(upCv, 'ArrowUp', lines + 2);
      check(up.stayed === lines - 1 && up.moved && up.after === '1,2', `in the same cell, ArrowUp from the end stays for ${up.stayed} presses (want ${lines - 1}), each a line up, then opens the cell above (${up.after})`);
    } else check(false, 'the note cell opens again for ArrowUp');
  } else check(false, `the note cell opens and wraps to 3 lines or more (${lines} lines)`);

  // Focus that moves to the text closes the open cell. Focus that moves into a menu keeps it.
  await reset();
  const leaveCv = await open(small(), 1, 1);
  const hadFocus = focused(leaveCv);
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  view.focus();
  await settle(() => openAt(small()) === 'none');
  check(hadFocus && openAt(small()) === 'none', `focus that moves from an open cell to the text closes the cell (had focus ${hadFocus}, open ${openAt(small())})`);
  await reset();
  const menuCv = await open(small(), 1, 0);
  if (menuCv) {
    const c = menuCv.coordsAtPos(1)!;
    const target = document.elementFromPoint(c.left + 1, (c.top + c.bottom) / 2) ?? menuCv.contentDOM;
    target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: c.left + 1, clientY: (c.top + c.bottom) / 2, button: 2 }));
    await settle(() => !!document.activeElement?.closest('.zb-menu'));
    const inMenu = !!document.activeElement?.closest('.zb-menu');
    const kept = menuCv.dom.isConnected && openAt(small()) === '1,0';
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle(() => !document.querySelector('.zb-menu'));
    check(inMenu && kept, `a menu that takes the focus from an open cell keeps the cell open (focus in the menu ${inMenu}, open ${openAt(small())})`);
  } else check(false, 'the cell opens for the menu');

  // A search step into a cell opens it without focus and selects the match there. The main selection stays on it.
  await reset();
  const match = at('ondo');
  view.focus();
  view.dispatch({ selection: EditorSelection.single(match, match + 4), userEvent: 'select.search', scrollIntoView: true });
  await settle(() => openAt(small()) !== 'none');
  const matchCv = openCv(small());
  const ms = matchCv?.state.selection.main;
  const main = view.state.selection.main;
  check(
    openAt(small()) === '1,1' && ms?.from === 1 && ms?.to === 5 && !focused(matchCv) && main.from === match && main.to === match + 4,
    `a search step into a cell opens it without focus and selects the match (open ${openAt(small())}, cell selection ${ms?.from}-${ms?.to}, focus ${focused(matchCv)}, main ${main.from - match}-${main.to - match})`,
  );

  // Undo in a cell: after an edit of Ada's cell and a Tab to the next cell, Ctrl+Z gives the text back and puts the
  // focus in Ada's cell, where the cursor was.
  await reset();
  const adaCv = await open(small(), 1, 0);
  if (adaCv) {
    adaCv.dispatch({ changes: { from: adaCv.state.doc.length, insert: ' Lovelace' }, selection: { anchor: adaCv.state.doc.length + 9 }, userEvent: 'input.type' });
    await settle(() => at('Ada Lovelace') >= 0);
    key(adaCv.contentDOM, 'Tab');
    await settle(() => openAt(small()) === '1,1');
    key(openCv(small())?.contentDOM, 'z', undoKey);
    await settle(() => at('Ada Lovelace') < 0 && openAt(small()) === '1,0');
    check(at('Ada Lovelace') < 0 && openAt(small()) === '1,0' && focused(openCv(small())), `Ctrl+Z in the next cell undoes the edit of a cell and opens that cell with the focus (open ${openAt(small())}, focus ${focused(openCv(small()))})`);
  } else check(false, 'the cell of Ada opens for the undo');

  // Undo on a selected cell: after an edit and Esc, Ctrl+Z on the table gives the text back and opens the cell with the
  // focus.
  await reset();
  const selCv = await open(small(), 1, 0);
  if (selCv) {
    selCv.dispatch({ changes: { from: selCv.state.doc.length, insert: ' Byron' }, selection: { anchor: selCv.state.doc.length + 6 }, userEvent: 'input.type' });
    await settle(() => at('Ada Byron') >= 0);
    key(selCv.contentDOM, 'Escape');
    await settle(() => openAt(small()) === 'none' && !!small()?.querySelector('.is-selected'));
    const selected = !!small()?.querySelector('.is-selected');
    key(document.activeElement && small()?.contains(document.activeElement) ? document.activeElement : small(), 'z', undoKey);
    await settle(() => at('Ada Byron') < 0 && openAt(small()) === '1,0');
    check(selected && at('Ada Byron') < 0 && openAt(small()) === '1,0' && focused(openCv(small())), `Ctrl+Z on a selected cell undoes its edit and opens it with the focus (selected ${selected}, open ${openAt(small())}, focus ${focused(openCv(small()))})`);
  } else check(false, 'the cell of Ada opens for the undo on a selected cell');

  // An outside write that adds a row builds the grid again. The open cell stays open, with the focus when it had it.
  const addRow = async (row: string) => {
    const next = view.state.doc.toString().replace('| Alan | Wilmslow | third |', `| Alan | Wilmslow | third |\n${row}`);
    disk.set(id, next);
    send({ type: 'external', docId: id, text: next });
    await settle(() => view.state.doc.toString() === next && openAt(small()) !== 'none');
  };
  await reset();
  const writeCv = await open(small(), 1, 1);
  const rowsBefore = small()?.querySelectorAll('tr').length ?? 0;
  const writeFocus = focused(writeCv);
  await addRow('| Mary | Lyme | fourth |');
  const rebuilt = !!writeCv && !writeCv.dom.isConnected && (small()?.querySelectorAll('tr').length ?? 0) === rowsBefore + 1;
  check(writeFocus && rebuilt && openAt(small()) === '1,1' && focused(openCv(small())), `an outside write that adds a row keeps the focused cell open with its focus (grid built again ${rebuilt}, open ${openAt(small())}, focus ${focused(openCv(small()))})`);
  await reset();
  const quietMatch = at('ondo');
  view.focus();
  view.dispatch({ selection: EditorSelection.single(quietMatch, quietMatch + 4), userEvent: 'select.search' });
  await settle(() => openAt(small()) === '1,1');
  const quietCv = openCv(small());
  await addRow('| Anne | Lyme | fifth |');
  check(!!quietCv && !quietCv.dom.isConnected && openAt(small()) === '1,1' && !focused(openCv(small())), `an outside write that adds a row keeps a cell open without focus as it was (open ${openAt(small())}, focus ${focused(openCv(small()))})`);

  // In the wide table, scrolled to its start: Tab past the right edge of the box scrolls it so that each cell shows.
  // Scrolled to its end, Shift+Tab to a cell left of the box scrolls back to it.
  await reset();
  const w = wide();
  const box = w?.querySelector<HTMLElement>('.cm-table-scroll');
  if (w && box) {
    w.scrollIntoView({ block: 'center' });
    box.scrollLeft = 0;
    await settle();
    const b = box.getBoundingClientRect();
    const heads = [...(w.querySelector('tr')?.children ?? [])];
    const lastIn = heads.reduce((k, h, i) => (h.getBoundingClientRect().right <= b.right + 1 ? i : k), 0);
    const inBox = (td: HTMLElement | null) => {
      const r = td?.getBoundingClientRect();
      const bb = box.getBoundingClientRect();
      return !!r && r.left >= bb.left - 1 && r.right <= bb.right + 1;
    };
    let cv = await open(w, 1, lastIn);
    const steps: string[] = [];
    for (let i = 1; i <= 3 && cv; i++) {
      key(cv.contentDOM, 'Tab');
      await settle(() => openAt(w) === `1,${lastIn + i}`);
      cv = openCv(w);
      steps.push(`${openAt(w)} ${inBox(cellOf(w, 1, lastIn + i)) ? 'in view' : 'cut'} at ${box.scrollLeft}`);
    }
    check(steps.length === 3 && steps.every((s) => s.includes('in view')) && box.scrollLeft > 0, `Tab past the right edge of a wide table scrolls each cell into the box (${steps.join(', ')})`);
    box.scrollLeft = box.scrollWidth;
    await settle();
    const back = lastIn + 2;
    const cutBefore = !inBox(cellOf(w, 1, back));
    key(openCv(w)?.contentDOM, 'Tab', { shiftKey: true });
    await settle(() => openAt(w) === `1,${back}`);
    check(cutBefore && openAt(w) === `1,${back}` && inBox(cellOf(w, 1, back)), `Shift+Tab to a cell left of the box scrolls back to it (open ${openAt(w)}, out of view before ${cutBefore}, scroll ${box.scrollLeft})`);
  } else check(false, 'the wide table is drawn');

  await reset();
  closeDoc(id);
  await settle();
  return out;
}
