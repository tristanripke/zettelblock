// The bigTableCheck group of the test page: npm run harness -- --only bigTableCheck.
import { EditorView } from '@codemirror/view';
import { FRAME_LIMITS, MAC } from '../env';
import { pace } from '../kit';
import { closeDoc, openDoc, settle, showDoc, view } from '../shell/tabs';

/**
 * Tables of several printed pages: three tables of 150 rows with long wrapped cells. The checks hold on a busy
 * machine, because they count work instead of timing it: a scroll pass builds each table at most once, a key redraws
 * only the cells it changed and keeps the grid and its other rows, and a key in a table of 240 rows costs at most 8
 * times a key in one of 30 rows. The cell
 * opens, and Ctrl+Z keeps it in view. The times to open, scroll and type are reported, and they are a limit only with
 * --frame-limits.
 */
export async function bigTableCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as { zettelblock: { active(): { view: EditorView } | undefined } }).zettelblock;
  // The time of the next frame, for the measurements below (opening, scrolling, typing, undo). It waits for the real
  // frame however long it takes, so a slow frame counts in full. frames() from the kit ends a frame after 100 ms.
  const frame = () => new Promise<number>((r) => requestAnimationFrame(() => r(performance.now())));
  const words = (n: number, seed: number) => Array.from({ length: n }, (_, i) => ['clause', 'term', 'party', 'section', 'notice', 'period', 'payment', 'scope'][(i + seed) % 8]).join(' ');
  const table = (t: number) => [
    '| No. | Item | Description | Notes |',
    '| --- | --- | --- | --- |',
    ...Array.from({ length: 150 }, (_, i) => `| ${t}.${i + 1} | Item ${t}-${i + 1} | ${words(30, i)} | ${words(12, i + 3)}<br>${words(6, i)} |`),
  ];
  const text = ['# Contract', '', ...[1, 2, 3].flatMap((t) => [`## Part ${t}`, '', words(40, t), '', ...table(t), '']), ''].join('\n');
  const id = `big-doc-${Date.now() % 100000}`;
  const t0 = performance.now();
  openDoc(id, text, `C:\\Big\\${id}.md`);
  showDoc(id);
  for (let i = 0; i < 300 && zb.active()?.view.state.doc.length !== text.length; i++) await frame();
  await frame();
  const view = zb.active()!.view;
  const open = performance.now() - t0;
  const scroller = view.scrollDOM;
  const limit = FRAME_LIMITS ? 'a limit here' : 'information only, a limit with --frame-limits';
  check(!FRAME_LIMITS || open < 1500, `${(text.length / 1024).toFixed(0)} KB with 450 table rows opens in ${open.toFixed(0)} ms (${limit}: under 1500 ms)`);
  await settle();
  /** The table grids that a run of `work` adds to the editor. */
  const built = async (work: () => Promise<unknown>) => {
    let added = 0;
    const mo = new MutationObserver((list) => {
      for (const m of list) for (const n of m.addedNodes) if (n instanceof HTMLElement) added += (n.matches('.cm-table-widget') ? 1 : 0) + n.querySelectorAll('.cm-table-widget').length;
    });
    mo.observe(view.contentDOM, { childList: true, subtree: true });
    await work();
    mo.disconnect();
    return added;
  };
  // Scrolling through the whole document by wheel-sized steps, twice: the first time draws each table as it comes
  // into view.
  const pass = async () => {
    const gaps: number[] = [];
    let last = await frame();
    for (let y = 0; y < scroller.scrollHeight; y += 300) {
      scroller.scrollTop = y;
      const now = await frame();
      gaps.push(now - last);
      last = now;
    }
    gaps.sort((a, b) => a - b);
    return { p95: gaps[Math.floor(gaps.length * 0.95)] ?? 0, max: gaps[gaps.length - 1] ?? 0, steps: gaps.length };
  };
  let first: Awaited<ReturnType<typeof pass>> = { p95: 0, max: 0, steps: 0 };
  let second = first;
  const builtFirst = await built(async () => (first = await pass()));
  const builtSecond = await built(async () => (second = await pass()));
  // The editor builds a table that comes into view, and drops it once far out of view. So a pass builds each table
  // at most once, and a table in view is never built again while the view scrolls over it.
  check(builtFirst <= 3 && builtSecond <= 3, `a scroll pass builds each table at most once (${builtFirst} and ${builtSecond} grids built, 3 tables)`);
  check(
    !FRAME_LIMITS || (first.p95 < 60 && second.p95 < 60 && first.max < 250),
    `scrolling through it: 95 % of frames under ${first.p95.toFixed(0)} ms the first time (the slowest ${first.max.toFixed(0)} ms, a table drawn), ${second.p95.toFixed(0)} ms after (${first.steps} steps, ${limit}: under 60 ms, the slowest under 250 ms)`,
  );
  // A cell near the top of the second table.
  const at = view.state.doc.toString().indexOf('| 2.3 |');
  view.dispatch({ selection: { anchor: view.state.doc.length }, effects: EditorView.scrollIntoView(at, { y: 'start', yMargin: 60 }) });
  const findTd = () => [...view.dom.querySelectorAll<HTMLElement>('.cm-table-widget td')].find((c) => c.textContent === 'Item 2-3');
  // The second table is drawn in view with the cell.
  await settle(() => !!findTd());
  const td = findTd();
  if (td) {
    const r = td.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, clientX: r.right - 4, clientY: r.top + r.height / 2, button: 0 };
    td.dispatchEvent(new MouseEvent('mousedown', o));
    td.dispatchEvent(new MouseEvent('mouseup', o));
    await settle(() => !!td.querySelector('.cm-editor'));
  }
  const ed = view.dom.querySelector<HTMLElement>('.cm-table-widget .cm-editor');
  const cv = ed ? EditorView.findFromDOM(ed) : null;
  check(
    !!cv && cv.state.doc.toString() === 'Item 2-3',
    `a cell near the top of the second table opens (${view.dom.querySelectorAll('.cm-table-widget').length} tables drawn, height ${scroller.scrollHeight} px, doc ${view.state.doc.length}, ${view.dom.querySelectorAll('.cm-table-widget td').length} cells, mode ${view.dom.closest('.zb-view')?.className})`,
  );
  if (cv) {
    // Typing: each key a transaction, about 60 ms apart as a quick typist, and the time until the next frame. A key
    // must not draw every cell again, which would take far longer than a frame in a table this size.
    const keys: number[] = [];
    const redrawn: number[] = [];
    /** What a key built again: nothing, rows, or the whole grid. */
    const rebuilt: string[] = [];
    // The grid of the edited cell.
    const grid = cv.dom.closest<HTMLElement>('.cm-table-widget');
    for (const ch of ' edited text') {
      // The cells other than the edited one whose content a key replaces, or that it adds anywhere in the grid.
      const cells = new Set<Element>();
      const mo = new MutationObserver((list) => {
        for (const m of list) {
          const td = (m.target instanceof Element ? m.target : m.target.parentElement)?.closest('td');
          if (td && !td.contains(cv.dom)) cells.add(td);
          for (const n of m.addedNodes) {
            if (!(n instanceof Element) || n.contains(cv.dom)) continue;
            for (const c of n.matches('td') ? [n] : n.querySelectorAll('td')) if (!c.contains(cv.dom)) cells.add(c);
          }
        }
      });
      if (grid) mo.observe(grid, { childList: true, subtree: true, characterData: true });
      const rowsBefore = grid ? [...grid.querySelectorAll('tr')] : [];
      const s = performance.now();
      cv.dispatch({ changes: { from: cv.state.doc.length, insert: ch }, selection: { anchor: cv.state.doc.length + 1 }, userEvent: 'input.type' });
      await frame();
      keys.push(performance.now() - s);
      mo.disconnect();
      redrawn.push(cells.size);
      // A key keeps the grid and every row but the edited one: the same elements, in the document.
      const active = cv.dom.closest('tr');
      const rowsNow = grid ? [...grid.querySelectorAll('tr')] : [];
      const sameGrid = !!grid && grid.isConnected && cv.dom.isConnected;
      const sameRows = rowsNow.length === rowsBefore.length && rowsBefore.every((tr, i) => tr === active || rowsNow[i] === tr);
      rebuilt.push(!sameGrid ? 'grid' : !sameRows ? 'rows' : '-');
      // The rhythm of a quick typist between two keys.
      await pace(60);
    }
    // The first key after the cell opens counts like the others: the table draws no cell again for it.
    const sorted = [...keys].sort((a, b) => a - b);
    const slowest = sorted[sorted.length - 1] ?? 0;
    const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
    check(keys.length === 12, `each of the 12 keys is timed (${keys.length})`);
    check(
      !FRAME_LIMITS || (keys.length === 12 && median < 60 && slowest < 120),
      `typing in the cell: median ${median.toFixed(0)} ms a key until the next frame, the slowest ${slowest.toFixed(0)} ms, the first key ${(keys[0] ?? 0).toFixed(0)} ms (${limit}: median under 60 ms, the slowest under 120 ms)`,
    );
    // Every key, the first included, redraws only cells whose text or marks changed, a few at most.
    check(redrawn.length === 12 && Math.max(...redrawn) <= 2, `every key redraws at most 2 other cells (per key: ${redrawn.join(', ')})`);
    check(rebuilt.every((r) => r === '-'), `no key builds the grid or its other rows again (per key: ${rebuilt.join(', ')})`);
    await settle();
    const before = scroller.scrollTop;
    const s = performance.now();
    cv.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: !MAC, metaKey: MAC, bubbles: true, cancelable: true }));
    await frame();
    const undo = performance.now() - s;
    // The typing is undone and the cell editor is open again.
    await settle(() => view.state.doc.toString().includes('| Item 2-3 |') && !!view.dom.querySelector('.cm-table-widget .cm-editor'));
    const ed2 = view.dom.querySelector<HTMLElement>('.cm-table-widget .cm-editor');
    const er = ed2?.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    const inView = !!er && er.bottom > box.top && er.top < box.bottom;
    check(view.state.doc.toString().includes('| Item 2-3 |') && Math.abs(scroller.scrollTop - before) < 80 && inView, `Ctrl+Z takes ${undo.toFixed(0)} ms and keeps the edited cell in view (scroll ${Math.round(before)} to ${Math.round(scroller.scrollTop)} px)`);
  }
  closeDoc(id);
  await settle();

  // A key in a table of N rows against a key in a table of 8N rows, in turn, so that the load of the machine hits
  // both alike. The fastest key of each counts. A key has a fixed part, so work that follows the rows stays well under
  // 8 times, while work that grows with the square of the rows (each cell looking over the whole table) goes far above.
  const rowsOf = (t: number, n: number) => ['| No. | Text |', '| --- | --- |', ...Array.from({ length: n }, (_, i) => `| ${t}.${i + 1} | ${words(8, i)} teh wrod ${i} |`)];
  const scaleText = ['# Scale', '', ...rowsOf(1, 30), '', 'Between the tables.', '', ...rowsOf(2, 240), ''].join('\n');
  const sid = `big-scale-${Date.now() % 100000}`;
  openDoc(sid, scaleText, `C:\\Big\\${sid}.md`);
  showDoc(sid);
  await settle(() => zb.active()?.view.state.doc.length === scaleText.length);
  const sv = zb.active()!.view;
  /** Open the text cell of row "t.3" of table t and return its editor. */
  const openCell = async (t: number) => {
    const label = `${t}.3`;
    const at = sv.state.doc.toString().indexOf(`| ${label} |`);
    sv.dispatch({ effects: EditorView.scrollIntoView(at, { y: 'center' }) });
    const find = () => [...sv.dom.querySelectorAll<HTMLElement>('.cm-table-widget td')].find((c) => c.textContent === label)?.nextElementSibling as HTMLElement | null | undefined;
    await settle(() => !!find());
    const cell = find();
    if (!cell) {
      out.push(`INFO no cell ${label}: ${[...sv.dom.querySelectorAll<HTMLElement>('.cm-table-widget td')].filter((c) => c.textContent?.startsWith(`${t}.`)).length} cells of table ${t}`);
      return null;
    }
    const r = cell.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, clientX: r.right - 4, clientY: r.top + r.height / 2, button: 0 };
    cell.dispatchEvent(new MouseEvent('mousedown', o));
    cell.dispatchEvent(new MouseEvent('mouseup', o));
    await settle(() => !!cell.querySelector('.cm-editor'));
    const ed = cell.querySelector<HTMLElement>('.cm-editor');
    if (!ed) out.push(`INFO cell ${label} did not open (connected ${cell.isConnected}, editors ${sv.dom.querySelectorAll('.cm-table-widget .cm-editor').length})`);
    return ed ? EditorView.findFromDOM(ed) : null;
  };
  const small: number[] = [];
  const large: number[] = [];
  for (let i = 0; i < 7; i++) {
    for (const [t, into] of [[1, small], [2, large]] as const) {
      const ce = await openCell(t);
      if (!ce) continue;
      await settle();
      // The work of the key itself: the cell's change and the table's update run inside the dispatch.
      const s = performance.now();
      ce.dispatch({ changes: { from: ce.state.doc.length, insert: 'x' }, selection: { anchor: ce.state.doc.length + 1 }, userEvent: 'input.type' });
      into.push(performance.now() - s);
    }
  }
  const fastSmall = Math.min(...small);
  const fastLarge = Math.min(...large);
  check(
    small.length >= 5 && large.length >= 5 && fastLarge <= 8 * fastSmall + 1,
    `a key in a table of 240 rows costs at most 8 times a key in one of 30 rows (fastest ${fastLarge.toFixed(1)} ms against ${fastSmall.toFixed(1)} ms, ${(fastLarge / Math.max(fastSmall, 0.01)).toFixed(1)} times)`,
  );
  closeDoc(sid);
  await settle();
  return out;
}
