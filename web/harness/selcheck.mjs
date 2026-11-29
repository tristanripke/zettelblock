// No browser selection colour in a document: a select-all in a cell editor must not show a blue highlight on top of
// the green one. The editor draws its selection in the
// highlight colour, and the browser's own (blue) selection must never show on top.
// Opens the harness in headless Chrome, selects with real mouse and key input (CDP Input) in a table cell, the main
// editor, plain text and a CSV grid, and counts the blue pixels of a screenshot before and after each selection.
//
//   node web/harness/selcheck.mjs [harness url]       (default http://localhost:5310/harness.html, `npm run dev`)
//   ZB_CHROME=<path to chrome or msedge>
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { endBrowser } from './browser.mjs';

const url = process.argv[2] || 'http://localhost:5310/harness.html';
const browser = [
  process.env.ZB_CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
]
  .filter(Boolean)
  .find((p) => existsSync(p));
if (!browser) {
  console.log('FAIL no Chrome or Edge found (set ZB_CHROME)');
  process.exit(1);
}
/** Blue pixels a selection may add before it counts (anti-aliasing at the edges of the text). */
const ALLOWED = 12;

const profile = mkdtempSync(join(tmpdir(), 'zb-sel-'));
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 80 && !target; i++) {
  await sleep(250);
  try {
    target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
  } catch {}
}
if (!target) {
  await endBrowser(chrome, profile);
  console.log(`FAIL the browser did not open its debugging port (${browser})`);
  process.exit(1);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let seq = 0;
const waiting = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && waiting.has(m.id)) {
    waiting.get(m.id)(m);
    waiting.delete(m.id);
  }
};
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const n = ++seq;
    waiting.set(n, (m) => (m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result)));
    ws.send(JSON.stringify({ id: n, method, params }));
  });
const run = async (fn, arg = null) => {
  const r = await send('Runtime.evaluate', { expression: `(${fn})(${JSON.stringify(arg)})`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};

/* Real input. */
const MAC = process.platform === 'darwin';
const MOD = MAC ? 4 : 2;
const SHIFT = 8;
const mouse = (type, x, y, clickCount = 1) =>
  send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount, buttons: type === 'mousePressed' ? 1 : 0 });
const click = async (x, y, count = 1) => {
  await mouse('mouseMoved', x, y);
  for (let c = 1; c <= count; c++) {
    await mouse('mousePressed', x, y, c);
    await mouse('mouseReleased', x, y, c);
  }
};
const drag = async (x1, y1, x2, y2) => {
  await mouse('mouseMoved', x1, y1);
  await mouse('mousePressed', x1, y1);
  for (let i = 1; i <= 8; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1 + ((x2 - x1) * i) / 8, y: y1 + ((y2 - y1) * i) / 8, button: 'left', buttons: 1 });
  await mouse('mouseReleased', x2, y2);
};
const KEYS = { a: ['KeyA', 65], ArrowRight: ['ArrowRight', 39], ArrowDown: ['ArrowDown', 40], Home: ['Home', 36], End: ['End', 35], Escape: ['Escape', 27] };
const key = async (k, modifiers = 0, times = 1) => {
  const [code, vk] = KEYS[k];
  for (let i = 0; i < times; i++) {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
  }
};

/** The blue pixels in the app area of a screenshot (the browser's selection colour, never a theme colour here). */
const blue = async () => {
  const box = await run(() => {
    const r = document.getElementById('stage').getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  });
  const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { ...box, scale: 1 } });
  const count = await run(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i + 2] >= 150 && px[i + 2] - px[i] >= 80 && px[i + 2] - px[i + 1] >= 40) n++;
    return n;
  }, data);
  return { count, data };
};

/** The pixels that differ between two screenshots of the app area in a band (page coordinates). */
const changed = (a, b, band) =>
  run(async ({ a, b, band }) => {
    const load = async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      return g.getImageData(0, 0, c.width, c.height);
    };
    const [x, y] = await Promise.all([load(a), load(b)]);
    const stage = document.getElementById('stage').getBoundingClientRect();
    let n = 0;
    for (let row = Math.round(band.top - stage.top); row < Math.round(band.bottom - stage.top); row++) {
      for (let col = Math.round(band.left - stage.left); col < Math.round(band.right - stage.left); col++) {
        const i = (row * x.width + col) * 4;
        if (Math.abs(x.data[i] - y.data[i]) + Math.abs(x.data[i + 1] - y.data[i + 1]) + Math.abs(x.data[i + 2] - y.data[i + 2]) > 30) n++;
      }
    }
    return n;
  }, { a, b, band });

/** In the open cell: for each row of its text, the band after the text to the cell's right edge. */
const rowGaps = () =>
  run(() => {
    const ed = window.zettelblock.active().view.dom.querySelector('.cm-table-widget .cm-editor');
    // The boxes of the text only (an element's box spans the whole line).
    const rects = [];
    const walker = document.createTreeWalker(ed.querySelector('.cm-content'), NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const r = document.createRange();
      r.selectNodeContents(n);
      rects.push(...[...r.getClientRects()].filter((x) => x.width > 0));
    }
    const rows = new Map();
    for (const x of rects) {
      const key = Math.round((x.top + x.bottom) / 2);
      const row = [...rows.keys()].find((k) => Math.abs(k - key) < 4);
      if (row === undefined) rows.set(key, x.right);
      else rows.set(row, Math.max(rows.get(row), x.right));
    }
    const box = ed.getBoundingClientRect();
    return [...rows.entries()].map(([mid, right]) => ({ left: right + 3, right: box.right - 3, top: mid - 3, bottom: mid + 3, width: box.right - right - 6 }));
  });

const out = [];
const check = (ok, text) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);
const shots = process.env.ZB_SEL_SHOTS;

/** Do `act` from a state set by `prepare`, and count the blue that the selection added. */
const way = async (name, prepare, act, selected, hug = false) => {
  await prepare();
  await sleep(250);
  const before = await blue();
  await act();
  await sleep(350);
  const after = await blue();
  const sel = await run(selected);
  // A wrapped cell: each row is highlighted up to its last letter, like the main text. CodeMirror's own layer
  // filled each wrapped row to the cell's right edge.
  if (hug) {
    const gaps = (await rowGaps()).filter((g) => g.width > 4);
    let n = 0;
    for (const g of gaps) n += await changed(before.data, after.data, g);
    if (shots && n > 0) {
      writeFileSync(join(shots, `hug-before-${name.replace(/[^a-z0-9]+/gi, '-')}.png`), Buffer.from(before.data, 'base64'));
      writeFileSync(join(shots, `hug-after-${name.replace(/[^a-z0-9]+/gi, '-')}.png`), Buffer.from(after.data, 'base64'));
    }
    check(gaps.length > 1 && n === 0, `${name}: each row is highlighted only up to its text (${gaps.length} rows with room after the text, ${n} pixels highlighted there)`);
  }
  const added = after.count - before.count;
  if (shots && added > ALLOWED) writeFileSync(join(shots, `${name.replace(/[^a-z0-9]+/gi, '-')}.png`), Buffer.from(after.data, 'base64'));
  check(sel > 0 && added <= ALLOWED, `${name}: ${sel} characters selected, ${added} browser-blue pixels added`);
};

/* Where things are, in the page. */
const cellBox = (row) =>
  run((row) => {
    const v = window.zettelblock.active().view;
    const td = v.dom.querySelector(`.cm-table-widget [data-row="${row}"][data-col="1"]`);
    const r = td.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  }, row);
const lineBox = (text) =>
  run((text) => {
    const v = window.zettelblock.active().view;
    const line = [...v.contentDOM.querySelectorAll(':scope > .cm-line')].find((l) => l.textContent.includes(text));
    const r = line.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.left + Math.min(r.width, 300), bottom: r.bottom };
  }, text);
const cellSelected = () => {
  const ed = window.zettelblock.active().view.dom.querySelector('.cm-table-widget .cm-editor');
  // The focused cell editor keeps the browser selection on its own selection.
  const s = getSelection();
  return ed && s.anchorNode && ed.contains(s.anchorNode) ? s.toString().length : 0;
};
const mainSelected = () => {
  const s = window.zettelblock.active().view.state.selection.main;
  return s.to - s.from;
};

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await sleep(2500);
  const ready = await run(async () => {
    // Ready when the editor shows its first document, not only when the test page loaded: on a busy machine the
    // editor comes later.
    for (let i = 0; i < 150 && !(window.harness && window.zettelblock?.active?.()); i++) await new Promise((r) => setTimeout(r, 200));
    return !!(window.harness && window.zettelblock?.active?.());
  });
  check(ready, 'the harness loads');
  if (!ready) throw new Error('no harness');

  // A markdown file with a table whose cell holds HTML.
  const md = [
    '# Selection',
    '',
    'An intro line with some words in it.',
    '',
    '| Key | Text |',
    '| --- | --- |',
    '| one | <p>first paragraph with several words</p><br><p>second paragraph here</p> |',
    '| two | plain words in a cell |',
    '| three | a cell with many words that wrap over the width of this column and then end on a much shorter second row of words, the end |',
    '',
    'A line after the table with words.',
    '',
    '```js',
    'const value = 42; // a code line with some words',
    '```',
    '',
  ].join('\n');
  await run(async (md) => {
    window.harness.openDoc('sel-md', md, 'C:\\Sel\\selection.md');
    window.harness.showDoc('sel-md');
    await new Promise((r) => setTimeout(r, 600));
  }, md);

  // In a cell. Each way starts from a click into the cell (the cell editor opens, nothing selected).
  // An open cell changes the layout of the table: each way measures its cell after closing the last one.
  let c = await cellBox(1);
  const intoCell = async () => {
    await key('Escape');
    await key('Escape');
    await sleep(150);
    c = await cellBox(1);
    await click(c.left + 30, c.top + 12);
  };
  await way('cell, Ctrl+A', intoCell, () => key('a', MOD), cellSelected);
  await way('cell, Shift+arrows', intoCell, async () => {
    await key('ArrowRight', SHIFT, 8);
    await key('ArrowDown', SHIFT);
  }, cellSelected);
  await way('cell, Shift+End and Shift+Home', intoCell, async () => {
    await key('End', SHIFT);
    await key('Home', SHIFT);
    await key('End', SHIFT);
  }, cellSelected);
  await way('cell, double click', intoCell, () => click(c.left + 60, c.top + 12, 2), cellSelected);
  await way('cell, triple click', intoCell, () => click(c.left + 60, c.top + 12, 3), cellSelected);
  await way('cell, mouse drag', intoCell, () => drag(c.left + 14, c.top + 12, c.left + 160, c.top + 36), cellSelected);

  // A cell that wraps: the highlight hugs the text of each row.
  let w = await cellBox(3);
  const intoWrapped = async () => {
    await key('Escape');
    await key('Escape');
    await sleep(150);
    w = await cellBox(3);
    await click(w.left + 30, w.top + 12);
  };
  await way('wrapped cell, Ctrl+A', intoWrapped, () => key('a', MOD), cellSelected, true);
  await way('wrapped cell, triple click', intoWrapped, () => click(w.left + 60, w.top + 12, 3), cellSelected, true);
  await way('wrapped cell, mouse drag', intoWrapped, () => drag(w.left + 14, w.top + 12, w.right - 20, w.bottom - 10), cellSelected, true);

  // The main editor.
  const toText = async () => {
    await key('Escape');
    await key('Escape');
    const l = await lineBox('An intro line');
    await click(l.left + 5, (l.top + l.bottom) / 2);
  };
  const intro = await lineBox('An intro line');
  await way('text, Ctrl+A (over the table too)', toText, () => key('a', MOD), mainSelected);
  await way('text, Shift+arrows', toText, () => key('ArrowRight', SHIFT, 10), mainSelected);
  await way('text, Shift+End', toText, () => key('End', SHIFT), mainSelected);
  await way('text, double click', toText, () => click(intro.left + 40, (intro.top + intro.bottom) / 2, 2), mainSelected);
  await way('text, triple click', toText, () => click(intro.left + 40, (intro.top + intro.bottom) / 2, 3), mainSelected);
  const after = await lineBox('A line after');
  await way('text, mouse drag across the table', toText, () => drag(intro.left + 5, (intro.top + intro.bottom) / 2, after.left + 120, (after.top + after.bottom) / 2), mainSelected);

  // A code block: its line has a background of its own, so the selection there is a mark with the selection
  // color (md/selection.ts). The glyph probe: what lies at a selected letter is inside that mark.
  const codeLine = await lineBox('const value');
  const onCode = () =>
    run(() => {
      const v = window.zettelblock.active().view;
      const color = getComputedStyle(v.dom).getPropertyValue('--selection').replace(/\s/g, '');
      const line = [...v.contentDOM.querySelectorAll('.cm-line')].find((l) => l.textContent.includes('const value'));
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.textContent.indexOf('value');
        if (i < 0) continue;
        const r = document.createRange();
        r.setStart(n, i + 1);
        r.setEnd(n, i + 2);
        const b = r.getBoundingClientRect();
        const mark = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest('.zb-selected-on-bg');
        return !!mark && getComputedStyle(mark).backgroundColor.replace(/\s/g, '') === color;
      }
      return false;
    });
  const toCode = async () => {
    await key('Escape');
    await key('Escape');
    await click(codeLine.left + 4, (codeLine.top + codeLine.bottom) / 2);
    await sleep(150);
  };
  await toCode();
  await key('ArrowRight', SHIFT, 12);
  await sleep(300);
  check(await onCode(), 'code block, Shift+arrows: the selection color shows over the code line');
  await toCode();
  await drag(codeLine.left + 20, (codeLine.top + codeLine.bottom) / 2, codeLine.left + 260, (codeLine.top + codeLine.bottom) / 2);
  await sleep(300);
  check(await onCode(), 'code block, mouse drag: the selection color shows over the code line');
  await toCode();
  await key('a', MOD);
  await sleep(300);
  check(await onCode(), 'code block, Ctrl+A: the selection color shows over the code line');

  // Plain text.
  await run(async () => {
    window.harness.openDoc('sel-txt', 'A plain text line with words.\nAnother line of plain text.\n', 'C:\\Sel\\notes.txt', 'plain');
    window.harness.showDoc('sel-txt');
    await new Promise((r) => setTimeout(r, 500));
  });
  const p = await lineBox('A plain text');
  const toPlain = () => click(p.left + 5, (p.top + p.bottom) / 2);
  await way('plain text, Ctrl+A', toPlain, () => key('a', MOD), mainSelected);
  await way('plain text, mouse drag', toPlain, () => drag(p.left + 5, (p.top + p.bottom) / 2, p.left + 200, p.bottom + 14), mainSelected);
  await way('plain text, double click', toPlain, () => click(p.left + 40, (p.top + p.bottom) / 2, 2), mainSelected);

  // A CSV file in the table view.
  await run(async () => {
    window.harness.openDoc('sel-csv', 'name,text\nalpha,some words in a cell\nbeta,more words here\n', 'C:\\Sel\\data.csv', 'table');
    window.harness.showDoc('sel-csv');
    await new Promise((r) => setTimeout(r, 500));
  });
  let k = await cellBox(1);
  const intoCsv = async () => {
    await key('Escape');
    await key('Escape');
    await sleep(150);
    k = await cellBox(1);
    await click(k.left + 20, k.top + 10);
  };
  await way('csv cell, Ctrl+A', intoCsv, () => key('a', MOD), cellSelected);
  await way('csv cell, mouse drag', intoCsv, () => drag(k.left + 10, k.top + 10, k.right - 10, k.bottom - 8), cellSelected);
  await way('csv cell, double click', intoCsv, () => click(k.left + 30, k.top + 10, 2), cellSelected);
} catch (e) {
  check(false, `the run: ${e.message}`);
} finally {
  ws.close();
  await endBrowser(chrome, profile);
}
const passed = out.filter((l) => l.startsWith('PASS')).length;
console.log(`selCheck ${passed}/${out.length}`);
for (const l of out) console.log(`  ${l}`);
process.exit(passed === out.length ? 0 : 1);
