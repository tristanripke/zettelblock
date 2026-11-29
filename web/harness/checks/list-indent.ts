// The listIndentCheck group of the test page: npm run harness -- --only listIndentCheck.
import { EditorView } from '@codemirror/view';
import { EMBED, NO_HOST, samplePath } from '../env';
import { $ } from '../kit';
import { order } from '../shell/state';
import { openDoc, settle, showDoc } from '../shell/tabs';

/**
 * Lists have a hanging indent. A wrapped list item continues under the start of its text, for bullets, numbers up to
 * 100 and tasks, nested and in a quote, at 80, 100 and 150 % zoom, and each level sits one step further in. The items
 * of one numbered list start their text at one place, so a number of two or three digits fits its box. A number's
 * width depends on the font, so each zoom is read in three fonts: the page's own, plain Segoe UI (the font of a
 * Windows without Segoe UI Variable), and the serif theme.
 */
export async function listIndentCheck(): Promise<string[]> {
  const out: string[] = [];
  const check = (ok: boolean, text: string) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
  const zb = (window as unknown as {
    zettelblock: {
      active(): { view: EditorView } | null;
      shellCall(m: string, p: unknown): Promise<unknown>;
    };
  }).zettelblock;
  const done = () => {
    if (!EMBED) $('shell-test').textContent = out.join('\n');
    return out;
  };
  const long = 'This is a long list item that wraps over more than one visual line in the column so the hanging indent shows where the second line starts under the text.';
  const text = ['# Lists', '', `- ${long}`, `  - ${long}`, `    - ${long}`, `1. ${long}`, `   1. ${long}`, `10. ${long}`, `- [ ] ${long}`, `  - [x] ${long}`, '', `> - ${long}`, `>   - ${long}`, '', 'A list that counts on.', '', `99. ${long}`, `100. ${long}`, ''].join('\n');
  if (!order.includes('lists')) openDoc('lists', text, samplePath('lists.md'));
  showDoc('lists');
  await settle(() => zb.active()?.view.state.doc.toString() === text);
  const view = zb.active()?.view;
  if (!view) {
    check(false, 'the lists tab shows');
    return done();
  }
  // Put the cursor in the heading, so no list line shows its source marks.
  view.dispatch({ selection: { anchor: 1 } });
  const measure = () => {
    const doc = view.state.doc;
    const rows: { n: number; src: string; textX: number; wrapX: number | null }[] = [];
    for (let n = 1; n <= doc.lines; n++) {
      const line = doc.line(n);
      if (!line.text.includes('long list item')) continue;
      const from = line.from + line.text.indexOf('This');
      const first = view.coordsAtPos(from);
      if (!first) continue;
      let wrapX: number | null = null;
      for (let p = from + 1; p < line.to; p++) {
        const c = view.coordsAtPos(p);
        if (c && c.top > first.top + 3) {
          wrapX = c.left;
          break;
        }
      }
      rows.push({ n, src: line.text.slice(0, line.text.indexOf('This')), textX: first.left, wrapX });
    }
    return rows;
  };
  // The fonts of the passes. The root's own theme name and font come back after them.
  const root = document.documentElement;
  const own = { name: root.getAttribute('data-theme-name'), font: root.style.getPropertyValue('--font-text') };
  const restore = () => {
    if (own.name === null) root.removeAttribute('data-theme-name');
    else root.setAttribute('data-theme-name', own.name);
    if (own.font) root.style.setProperty('--font-text', own.font);
    else root.style.removeProperty('--font-text');
  };
  const fonts: [string, string, () => void][] = [
    ["the page's font", '', () => undefined],
    ['plain Segoe UI', 'Segoe UI', () => root.style.setProperty('--font-text', "'Segoe UI', sans-serif")],
    ['the serif theme', 'Georgia', () => root.setAttribute('data-theme-name', 'papier')],
  ];
  /** The items of one numbered list: each starts its text at the same place. */
  const lists = [['1. ', '10. '], ['99. ', '100. ']];
  try {
    for (const [font, family, apply] of fonts) {
      restore();
      apply();
      const used = getComputedStyle(view.contentDOM).fontFamily;
      // The pass sets the first font of the text, or keeps the page's own.
      const first = used.split(',')[0].replace(/["']/g, '').trim();
      for (const zoom of NO_HOST ? [1] : [1, 0.8, 1.5]) {
        if (!NO_HOST) await zb.shellCall('updateSettings', { zoom });
        await settle();
        const rows = measure();
        const at = `${font}, zoom ${zoom * 100} %`;
        const bad = rows.filter((r) => r.wrapX === null || Math.abs(r.wrapX - r.textX) > 1);
        const x = (src: string) => rows.find((r) => r.src === src)?.textX ?? NaN;
        const apart = lists.filter((l) => !(Math.abs(x(l[1]) - x(l[0])) <= 1)).map((l) => `"${l[0]}" and "${l[1]}" ${Math.round(x(l[1]) - x(l[0]))} px apart`);
        const off = bad.map((r) => `"${r.src}" ${r.wrapX === null ? 'no wrap' : Math.round(r.wrapX - r.textX) + ' px'}`);
        check(
          rows.length === 12 && bad.length === 0 && apart.length === 0 && (!family || first === family),
          `${at}: every wrapped item continues under its text, and the items of a numbered list start their text at one place (${rows.length} items, font ${first}${[...off, ...apart].length ? '; off: ' + [...off, ...apart].join(', ') : ''})`,
        );
        const em = parseFloat(getComputedStyle(view.contentDOM).fontSize);
        const step1 = x('  - ') - x('- ');
        const step2 = x('    - ') - x('  - ');
        check(Math.abs(step1 - step2) <= 1 && step1 >= 1.5 * em, `${at}: each level is one step further in (${Math.round(step1)} px, ${Math.round(step2)} px; ${(step1 / em).toFixed(2)} em)`);
      }
    }
  } finally {
    restore();
    if (!NO_HOST) await zb.shellCall('updateSettings', { zoom: 1 });
  }
  return done();
}
