// The viewOptionsCheck group of the test page: npm run harness -- --only viewOptionsCheck.
import { EditorView } from '@codemirror/view';
import { FRAME_LIMITS } from '../env';
import { $, pace } from '../kit';
import { theme, themeName } from '../shell/state';
import { closeDoc, openDoc, settle, setViewMode, showDoc } from '../shell/tabs';
import { send } from '../shell/transport';
import { openSettings } from '../shell/window';

/**
 * The paste of formatted text: HTML becomes markdown in a
 * markdown view, as one undo step. Plain text, a plain text view, and Paste as plain text stay plain,
 * and nothing unsafe survives.
 */
/**
 * Line numbers and the word count bar (5). Both are off by default.
 * Line numbers do not move the text column or the width handles, show one number for a wrapped
 * line, sit on their lines, show in plain text, and not in a table view. The bar counts the
 * visible markdown text and the selection, stays fast in a large file, uses the separators of the
 * UI language, and follows the key actions and Settings, Editor.
 */
export async function viewOptionsCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  type View = EditorView;
  const zb = (window as unknown as {
    zettelblock: {
      active(): { view: View } | undefined;
      shellCall(m: string, p: Record<string, unknown>): Promise<unknown>;
      width: { width: number | null; set(w: number | null, notify: boolean): void };
      settings: { isOpen: boolean; toggle(): void };
    };
  }).zettelblock;
  // The tab with this id shows.
  const shows = (id: string) => !!zb.active()?.view.dom.closest(`.zb-view[data-doc-id="${id}"]`);
  const host = (id: string) => document.querySelector<HTMLElement>(`.zb-view[data-doc-id="${id}"]`);
  const sentence = 'This line is long enough to wrap at every width of the text column. ';
  const text = `# Title\n\nHello **bold** world.\n${sentence.repeat(6).trim()}\nLast line\n`;
  openDoc('lines-check', text, null, 'markdown');
  showDoc('lines-check');
  await settle(() => shows('lines-check'));
  const v = () => zb.active()!.view;
  const gutter = () => v().dom.querySelector<HTMLElement>('.cm-lineNumbers');
  const numbers = () =>
    [...(gutter()?.querySelectorAll<HTMLElement>('.cm-gutterElement') ?? [])].filter((e) => e.textContent && getComputedStyle(e).visibility !== 'hidden');
  const handle = () => document.querySelector<HTMLElement>('.zb-width-handle-left');
  const bar = () => v().dom.querySelector<HTMLElement>('.zb-countbar');
  const width = zb.width.width;
  try {
    check(!gutter() && !bar(), 'line numbers and the word count are off by default');

    // Line numbers.
    const before = v().contentDOM.getBoundingClientRect();
    const handleBefore = handle()?.style.left;
    await zb.shellCall('updateSettings', { lineNumbers: true });
    await settle(() => !!gutter());
    const after = v().contentDOM.getBoundingClientRect();
    check(!!gutter(), 'the setting turns line numbers on');
    check(
      Math.abs(after.left - before.left) < 0.5 && Math.abs(after.width - before.width) < 0.5 && handle()?.style.left === handleBefore,
      `the text column and the width handles do not move (left ${before.left.toFixed(1)} to ${after.left.toFixed(1)})`,
    );
    check(numbers().map((e) => e.textContent).join() === '1,2,3,4,5,6', `one number for each line (${numbers().map((e) => e.textContent).join()})`);
    const wrapped = v().lineBlockAt(v().state.doc.line(4).from);
    const four = numbers().find((e) => e.textContent === '4');
    check(wrapped.height > 2 * v().defaultLineHeight && !!four && four.getBoundingClientRect().height > 2 * v().defaultLineHeight, 'a wrapped line shows one number, and its gutter cell covers all its rows');
    const aligned = [3, 4, 5].every((n) => {
      const el = numbers().find((e) => e.textContent === String(n));
      const line = v().coordsAtPos(v().state.doc.line(n).from);
      if (!el || !line) return false;
      // The text of the number and of the line share their middle within 3 px.
      const box = el.getBoundingClientRect();
      const lh = parseFloat(getComputedStyle(el).lineHeight);
      return Math.abs(box.top + lh / 2 - (line.top + line.bottom) / 2) < 3;
    });
    check(aligned, 'each number sits on the first row of its line');
    const g = gutter()!.getBoundingClientRect();
    check(g.right <= after.left - 16 && g.right >= after.left - 24, `the gutter ends 20 px left of the column, clear of the table row handles (gap ${(after.left - g.right).toFixed(1)} px)`);
    v().scrollDOM.scrollTop = 0;
    const style = getComputedStyle(gutter()!.parentElement!);
    check(style.backgroundColor === 'rgba(0, 0, 0, 0)' && parseFloat(style.opacity) < 1 && style.borderRightStyle === 'none', 'the gutter is quiet: no background, no border, faded numbers');
    const contrast: string[] = [];
    for (const [mode, name] of [['light', 'blatt'], ['dark', 'blatt'], ['light', 'papier'], ['dark', 'papier']] as const) {
      send({ type: 'theme', mode, name });
      // The page has the theme.
      await settle();
      const c = getComputedStyle(numbers()[0]).color;
      const bg = getComputedStyle(v().dom).backgroundColor;
      if (c === bg) contrast.push(`${mode}/${name}`);
    }
    send({ type: 'theme', mode: theme, name: themeName });
    await settle();
    check(contrast.length === 0, `the numbers stand out from the page in each theme (${contrast.join() || 'all'})`);
    zb.width.set(null, false);
    // The page has drawn the column at its new width.
    await settle();
    const full = gutter()!.getBoundingClientRect();
    check(full.left >= v().scrollDOM.getBoundingClientRect().left && full.right <= v().contentDOM.getBoundingClientRect().left - 16, 'at full width the numbers still fit in the margin');
    zb.width.set(width, false);
    await settle();
    setViewMode('plain', 'lines-check');
    await settle(() => host('lines-check')?.dataset.mode === 'plain' && !!gutter());
    check(!!gutter() && numbers().length === 6, 'the plain text view shows line numbers too');
    setViewMode('markdown', 'lines-check');
    openDoc('lines-table', 'Intro\n\n| a | b |\n|---|---|\n| c | d |\n\nEnd\n', null, 'markdown');
    showDoc('lines-table');
    await settle(() => shows('lines-table') && numbers().length > 0);
    check(numbers().map((e) => e.textContent).join() === '1,2,3,6,7,8', `a table grid shows the number of its first line (${numbers().map((e) => e.textContent).join()})`);
    openDoc('lines-csv', 'name,city\nAda Lovelace,London\n', null, 'table');
    showDoc('lines-csv');
    await settle(() => shows('lines-csv'));
    check(!gutter(), 'the table view keeps its own row numbers (no gutter)');

    // The word count bar, in the table view first: it counts the cells.
    await zb.shellCall('updateSettings', { wordCount: true });
    await settle(() => !!bar()?.textContent);
    check(bar()?.textContent === '5 words, 28 characters', `a table view counts its cells (${bar()?.textContent})`);
    showDoc('lines-check');
    await settle(() => bar()?.dataset.words === '90');
    check(bar()?.textContent === '90 words, 438 characters', `the markdown view counts the text without the marks (${bar()?.textContent})`);
    const barBox = bar()!.getBoundingClientRect();
    const viewBox = v().dom.getBoundingClientRect();
    check(Math.abs(barBox.bottom - viewBox.bottom) < 1 && barBox.height <= 28, `the bar is slim and at the bottom of the tab (${barBox.height.toFixed(0)} px)`);
    // The text starts where the column starts.
    const textRange = document.createRange();
    textRange.selectNodeContents(bar()!);
    const textStart = textRange.getBoundingClientRect().left;
    const columnStart = v().contentDOM.getBoundingClientRect().left;
    check(Math.abs(textStart - columnStart) < 8, `its text starts at the left edge of the column (${textStart.toFixed(0)} and ${columnStart.toFixed(0)})`);
    check(bar()!.title.startsWith('438 characters with spaces, 352 without spaces\nCounts the text that you see'),`the tooltip has the characters without spaces (${bar()!.title.split('\n')[0]})`);
    const hello = text.indexOf('Hello');
    v().dispatch({ selection: { anchor: hello, head: hello + 'Hello **bold**'.length } });
    await settle(() => (bar()?.textContent ?? '').startsWith('2 of'));
    check(bar()?.textContent === '2 of 90 words, 10 of 438 characters', `a selection counts out of the total (${bar()?.textContent})`);
    v().dispatch({ selection: { anchor: 0 } });
    await settle(() => !(bar()?.textContent ?? '').includes(' of '));
    check(bar()?.textContent === '90 words, 438 characters', 'without a selection the bar shows the totals again');

    // A large file: typing does not wait for the count, and the count follows.
    const big = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit.\n'.repeat(60_000);
    openDoc('lines-big', big, null, 'plain');
    showDoc('lines-big');
    await settle(() => shows('lines-big') && bar()?.dataset.words === String(8 * 60_000), 8000);
    check(bar()?.dataset.words === '480000', `a 3.4 MB file gets its count (${bar()?.textContent})`);
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      v().dispatch({ changes: { from: 0, insert: 'word ' }, userEvent: 'input.type' });
      times.push(performance.now() - t0);
      // Paces the typing: keys 30 ms apart.
      await pace(30);
    }
    times.sort((a, b) => a - b);
    check(
      !FRAME_LIMITS || times[2] < 16,
      `typing with the bar on: median ${times[2].toFixed(1)} ms a key (${FRAME_LIMITS ? 'a limit here' : 'information only, a limit with --frame-limits'}: under 16 ms)`,
    );
    await settle(() => bar()?.dataset.words === '480005', 8000);
    check(bar()?.dataset.words === '480005', 'the count follows the typing');
    await zb.shellCall('updateSettings', { language: 'de' });
    await settle(() => /480\.005/.test(bar()?.textContent ?? ''));
    check(/480\.005/.test(bar()?.textContent ?? ''), `German numbers use German separators (${bar()?.textContent})`);
    await zb.shellCall('updateSettings', { language: 'system' });
    await settle(() => /480,005/.test(bar()?.textContent ?? ''));
    // A key with the bar on against a key with it off, in the same large file and in turn, so that the load of the
    // machine hits both alike. The fastest key of each counts. A count run inside the key would add its whole cost.
    const key = () => {
      const t0 = performance.now();
      v().dispatch({ changes: { from: 0, insert: 'w' }, userEvent: 'input.type' });
      return performance.now() - t0;
    };
    const withBar: number[] = [];
    const withoutBar: number[] = [];
    for (let i = 0; i < 5; i++) {
      await settle();
      withBar.push(key());
      send({ type: 'command', action: 'toggleWordCount' });
      await settle(() => !bar());
      await settle();
      withoutBar.push(key());
      send({ type: 'command', action: 'toggleWordCount' });
      await settle(() => !!bar());
    }
    const on = Math.min(...withBar);
    const off = Math.min(...withoutBar);
    check(on <= 3 * off + 2, `a key costs about the same with the bar on as with it off (fastest ${on.toFixed(1)} ms against ${off.toFixed(1)} ms)`);
    showDoc('lines-check');
    await settle(() => shows('lines-check'));

    // The key actions (no default chord): the macOS menu or a chord sends them as commands.
    send({ type: 'command', action: 'toggleWordCount' });
    await settle(() => !bar());
    check(!bar(), 'the action toggleWordCount hides the bar');
    send({ type: 'command', action: 'toggleLineNumbers' });
    await settle(() => !gutter());
    check(!gutter(), 'the action toggleLineNumbers hides the line numbers');
    send({ type: 'command', action: 'toggleWordCount' });
    await settle(() => !!bar());
    check(!!bar(), 'the action shows the bar again');
    await settle(() => !!bar()?.textContent);
    const noGutter = document.createRange();
    noGutter.selectNodeContents(bar()!);
    check(
      !gutter() && Math.abs(noGutter.getBoundingClientRect().left - v().contentDOM.getBoundingClientRect().left) < 8,
      'without line numbers the count still starts at the left edge of the column',
    );

    // Settings, Editor: two switches, found by the search.
    openSettings('editor');
    const sw = (key: string) => document.querySelector<HTMLButtonElement>(`[data-row="${key}"] [data-fk="${key}"]`);
    await settle(() => !!sw('linenumbers') && !!sw('wordcount'));
    check(sw('linenumbers')?.getAttribute('aria-checked') === 'false' && sw('wordcount')?.getAttribute('aria-checked') === 'true', 'Settings, Editor has both switches with their state');
    sw('linenumbers')?.click();
    await settle(() => !!gutter());
    check(!!gutter(), 'the Line numbers switch turns them on');
    const field = document.querySelector<HTMLInputElement>('[data-fk="settings-search"]');
    for (const [query, row] of [['statistics', 'wordcount'], ['character count', 'wordcount'], ['line numbers', 'linenumbers']] as const) {
      if (!field) break;
      field.value = query;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await settle(() => !!document.querySelector(`.zb-settings-result [data-row="${row}"]`));
      check(!!document.querySelector(`.zb-settings-result [data-row="${row}"]`), `the search finds "${query}"`);
    }
  } finally {
    if (zb.settings.isOpen) zb.settings.toggle();
    zb.width.set(width, false);
    await zb.shellCall('updateSettings', { lineNumbers: false, wordCount: false, language: 'system' });
    const ids = ['lines-check', 'lines-table', 'lines-csv', 'lines-big'];
    for (const id of ids) closeDoc(id);
    await settle(() => ids.every((id) => !host(id)));
  }
  $('shell-test').textContent = out.join('\n');
  return out;
}
