// Accessibility check of the page.
// Opens the harness in headless Chrome, brings the app into each state below, and walks the accessibility tree
// that Chrome gives to screen readers and to Windows UI Automation (CDP Accessibility.getFullAXTree).
// It fails on an interactive element with no name, on an editor text box without role textbox, multiline and a
// name, and when the focus is not on the editor after the window loses and gets the focus back.
//
//   node web/harness/axcheck.mjs [harness url]        (default http://localhost:5310/harness.html, `npm run dev`)
//   ZB_CHROME=<path to chrome or msedge>              (default: Chrome, else Edge, in Program Files)
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { endBrowser } from './browser.mjs';

const url = process.argv[2] || 'http://localhost:5310/harness.html';
const browsers = [
  process.env.ZB_CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);
const browser = browsers.find((p) => existsSync(p));
if (!browser) {
  console.log('FAIL no Chrome or Edge found (set ZB_CHROME)');
  process.exit(1);
}

/** Roles a user can act on or move into. Each needs a name. */
const INTERACTIVE = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'option', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'tab', 'checkbox', 'radio', 'switch', 'slider', 'spinbutton', 'treeitem', 'menu', 'dialog',
  'alertdialog', 'tablist', 'tabpanel',
]);

const profile = mkdtempSync(join(tmpdir(), 'zb-ax-'));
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
/** Run `fn(arg)` in the page and return its value. */
const run = async (fn, arg = null) => {
  const r = await send('Runtime.evaluate', { expression: `(${fn})(${JSON.stringify(arg)})`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
/** The accessibility node of the element that `fn` returns in the page, or null. */
const axOf = async (fn) => {
  const r = await send('Runtime.evaluate', { expression: `(${fn})()`, returnByValue: false });
  if (!r.result?.objectId) return null;
  const { node } = await send('DOM.describeNode', { objectId: r.result.objectId });
  const { nodes } = await send('Accessibility.getPartialAXTree', { backendNodeId: node.backendNodeId, fetchRelatives: false });
  return nodes[0] ?? null;
};
const props = (n) => Object.fromEntries((n?.properties ?? []).map((p) => [p.name, p.value?.value]));
const describe = async (n) => {
  if (!n.backendDOMNodeId) return '?';
  try {
    const { object } = await send('DOM.resolveNode', { backendNodeId: n.backendDOMNodeId });
    const r = await send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      returnByValue: true,
      functionDeclaration: `function () {
        const e = this.nodeType === 1 ? this : this.parentElement;
        if (!e) return '?';
        const cls = String(e.className || '').split(' ').filter(Boolean).slice(0, 3).join('.');
        return e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (cls ? '.' + cls : '') + ' in ' + String(e.parentElement?.className || e.parentElement?.tagName || '').slice(0, 40);
      }`,
    });
    return r.result.value;
  } catch {
    return '?';
  }
};

const out = [];
const check = (ok, text) => out.push(`${ok ? 'PASS' : 'FAIL'} ${text}`);

/** Every interactive element in the tree has a name. */
const audit = async (state, modal = false) => {
  const { nodes } = await send('Accessibility.getFullAXTree');
  // A page left inert (a modal still open) would have nothing to check. Outside a modal the editor must show.
  const live = nodes.filter((n) => !n.ignored);
  if (modal) check(live.some((n) => ['dialog', 'alertdialog'].includes(n.role?.value)), `${state}: the modal is in the tree`);
  else check(live.some((n) => n.role?.value === 'textbox'), `${state}: the page is in the tree (an editor text box shows)`);
  const unnamed = [];
  for (const n of nodes) {
    if (n.ignored || !INTERACTIVE.has(n.role?.value) || (n.name?.value ?? '').trim()) continue;
    unnamed.push(`${n.role.value} ${await describe(n)}`);
  }
  check(unnamed.length === 0, `${state}: every interactive element has a name${unnamed.length ? ` (unnamed: ${[...new Set(unnamed)].join(', ')})` : ''}`);
  return nodes;
};

/** An open menu has its own name, not the fallback "Menu" (a screen reader says "Menu, menu"). */
const menuName = async (state, nodes, name) => {
  const menu = nodes.find((n) => !n.ignored && n.role?.value === 'menu');
  check(menu?.name?.value === name, `${state}: the menu is named "${name}" ("${menu?.name?.value ?? 'none'}")`);
};

/** The text box of an editor: role textbox, multiline, and the expected name. */
const editorBox = async (state, fn, name) => {
  const n = await axOf(fn);
  const p = props(n);
  const ok = !!n && n.role?.value === 'textbox' && p.multiline === true && (n.name?.value ?? '') === name;
  check(ok, `${state}: the editor is a multiline text box named "${name}" (role ${n?.role?.value}, multiline ${p.multiline}, name "${n?.name?.value ?? ''}")`);
};

/** Bring the app into a state. `fn` returns true when the state shows. */
const state = async (name, fn, arg = null) => {
  const shown = await run(fn, arg);
  check(shown === true, `${name}: the state opens`);
  return shown === true;
};

const MAIN = `() => window.zettelblock.active().view.contentDOM`;
// Esc as a user presses it: at the focused element, so it bubbles through the open modal or menu.
const escape = () => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('DOM.enable');
  await send('Accessibility.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  await sleep(2500);
  const ready = await run(async () => {
    // Ready when the editor shows its first document, not only when the test page loaded: on a busy machine the
    // editor comes later.
    for (let i = 0; i < 150 && !(window.harness && window.zettelblock?.active?.()); i++) await new Promise((r) => setTimeout(r, 200));
    // The test panel of the harness is not part of the app.
    document.getElementById('panel')?.setAttribute('aria-hidden', 'true');
    return !!(window.harness && window.zettelblock?.active?.());
  });
  check(ready, 'the harness loads');
  if (!ready) throw new Error('no harness');

  // 1. A markdown file: the editor, a task, a link, a table.
  await state('editor', async () => {
    const h = window.harness;
    h.openDoc('ax', '# Title\n\nSome text with a [link](https://example.com).\n\n- [ ] a task\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n', 'C:\\Ax\\notes.md');
    h.showDoc('ax');
    await new Promise((r) => setTimeout(r, 600));
    return !!window.zettelblock.active()?.view.dom.querySelector('.cm-table-widget');
  });
  const nodes = await audit('editor');
  await editorBox('editor', MAIN, 'notes.md');
  const roles = new Set(nodes.filter((n) => !n.ignored).map((n) => n.role?.value));
  check(roles.has('table') && roles.has('row') && roles.has('cell') && roles.has('columnheader'), 'editor: a drawn table has table, row, column header and cell roles');
  // A tab is named by its title, not by all its text (it read "notes.md Close notes.md").
  const tab = nodes.find((n) => !n.ignored && n.role?.value === 'tab' && props(n).selected === true);
  check(tab?.name?.value === 'notes.md', `editor: the active tab is named by its title ("${tab?.name?.value ?? ''}")`);
  const task = nodes.find((n) => !n.ignored && n.role?.value === 'checkbox');
  check(task?.name?.value === 'a task', `editor: the task checkbox is named by its text ("${task?.name?.value ?? ''}")`);
  check(!nodes.some((n) => !n.ignored && n.role?.value === 'image' && !(n.name?.value ?? '').trim()), 'editor: no unnamed image (decorative icons are hidden)');

  // 2. The window loses the focus and gets it back: the focus stays on the editor (UI Automation follows it).
  const focusKept = await run(async () => {
    const v = window.zettelblock.active().view;
    v.focus();
    window.dispatchEvent(new FocusEvent('blur'));
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((r) => setTimeout(r, 100));
    window.dispatchEvent(new FocusEvent('focus'));
    await new Promise((r) => setTimeout(r, 100));
    return document.activeElement === v.contentDOM;
  });
  check(focusKept, 'window blur and focus: the focus stays in the editor text box');
  const { nodes: afterFocus } = await send('Accessibility.getFullAXTree');
  const focused = afterFocus.find((n) => !n.ignored && props(n).focused === true && n.role?.value === 'textbox');
  check(focused?.name?.value === 'notes.md', `window blur and focus: the focused accessible element is the editor ("${focused?.name?.value ?? 'none'}")`);

  // 3. The cell editor of a table.
  if (
    await state('cell editor', async () => {
      const v = window.zettelblock.active().view;
      const td = v.dom.querySelector('.cm-table-widget td');
      const b = td.getBoundingClientRect();
      for (const type of ['mousedown', 'mouseup']) td.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: b.right - 4, clientY: b.top + 5, button: 0 }));
      await new Promise((r) => setTimeout(r, 300));
      return !!td.querySelector('.cm-editor');
    })
  ) {
    await audit('cell editor');
    const cellName = await run(() => window.zettelblock.active().view.dom.querySelector('.cm-table-widget td .cm-content')?.getAttribute('aria-label') ?? '');
    check(cellName !== '', 'cell editor: has a name');
    await editorBox('cell editor', `() => window.zettelblock.active().view.dom.querySelector('.cm-table-widget td .cm-content')`, cellName);
  }

  // 4. The table menu.
  if (
    await state('table menu', async () => {
      const td = window.zettelblock.active().view.dom.querySelector('.cm-table-widget td');
      const b = td.getBoundingClientRect();
      td.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 5, clientY: b.top + 5, button: 2 }));
      await new Promise((r) => setTimeout(r, 300));
      return !!document.querySelector('.zb-menu[role="menu"]');
    })
  ) {
    const nodes = await audit('table menu');
    await menuName('table menu', nodes, 'Table');
  }

  // 5. The find bar.
  if (
    await state('find bar', async (escape) => {
      eval(escape)();
      await new Promise((r) => setTimeout(r, 150));
      const v = window.zettelblock.active().view;
      v.focus();
      v.dispatch({ selection: { anchor: 3 } });
      window.harness.send({ type: 'command', action: 'find' });
      await new Promise((r) => setTimeout(r, 300));
      return !!document.querySelector('.zb-find-field');
    }, String(escape))
  )
    await audit('find bar');

  // 6. Settings.
  if (
    await state('settings', async (escape) => {
      eval(escape)();
      await new Promise((r) => setTimeout(r, 150));
      window.harness.send({ type: 'command', action: 'settings' });
      await new Promise((r) => setTimeout(r, 600));
      return !!document.querySelector('.zb-settings-dialog');
    }, String(escape))
  ) {
    const nodes = await audit('settings', true);
    check(nodes.some((n) => !n.ignored && n.role?.value === 'dialog' && props(n).modal === true && (n.name?.value ?? '') !== ''), 'settings: a named modal dialog');
  }

  // 7. A question of the Shell (close an unsaved file).
  if (
    await state('question dialog', async (escape) => {
      eval(escape)();
      await new Promise((r) => setTimeout(r, 300));
      void window.harness.askDialog({ kind: 'unsavedClose', name: 'notes.md' });
      await new Promise((r) => setTimeout(r, 400));
      return !!document.querySelector('.zb-dialog');
    }, String(escape))
  ) {
    const nodes = await audit('question dialog', true);
    check(nodes.some((n) => !n.ignored && ['dialog', 'alertdialog'].includes(n.role?.value) && props(n).modal === true && (n.name?.value ?? '') !== ''), 'question dialog: a named modal dialog');
    await run(async () => {
      document.querySelector('.zb-dialog-button:not(.primary)')?.click();
      await new Promise((r) => setTimeout(r, 200));
      return true;
    });
  }

  // 7b. The question of a close that found a change on disk: a named modal, the diff a named region, the focus on a
  // button.
  if (
    await state('close dialog', async (escape) => {
      eval(escape)();
      const shown = () => !!document.querySelector('.zb-dialog .zb-closecheck');
      for (let i = 0; i < 100 && document.querySelector('.zb-dialog'); i++) await new Promise((r) => setTimeout(r, 20));
      const text = window.harness.disk.get('notes') ?? '';
      window.harness.send({ type: 'external', docId: 'notes', text: `${text}\nA line from disk.\n`, reason: 'close' });
      for (let i = 0; i < 150 && !shown(); i++) await new Promise((r) => setTimeout(r, 20));
      return shown();
    }, String(escape))
  ) {
    const nodes = await audit('close dialog', true);
    check(nodes.some((n) => !n.ignored && ['dialog', 'alertdialog'].includes(n.role?.value) && props(n).modal === true && (n.name?.value ?? '') !== ''), 'close dialog: a named modal dialog');
    check(nodes.some((n) => !n.ignored && n.role?.value === 'region' && (n.name?.value ?? '') !== ''), 'close dialog: the diff is a named region');
    check((await run(() => document.activeElement?.tagName === 'BUTTON' && !!document.activeElement.closest('.zb-dialog'))) === true, 'close dialog: the focus is on a button of the dialog');
    await run(async (escape) => {
      eval(escape)();
      for (let i = 0; i < 150 && document.querySelector('.zb-dialog .zb-closecheck'); i++) await new Promise((r) => setTimeout(r, 20));
      return true;
    }, String(escape));
  }

  // 7c. The recovery bar of a tab with kept edits: a named group with three named buttons. Then its difference
  // dialog: a named modal with a named region.
  if (
    await state('recovery bar', async (escape) => {
      eval(escape)();
      for (let i = 0; i < 100 && document.querySelector('.zb-dialog'); i++) await new Promise((r) => setTimeout(r, 20));
      const h = window.harness;
      const id = 'ax-recovery';
      const text = '# Recovery\n\nThe text on disk.\n';
      const path = 'C:\\Notes\\ax-recovery.md';
      if (!h.order.includes(id)) h.openDoc(id, text, path);
      h.showDoc(id);
      h.send({ type: 'open', docId: id, text, path, dir: 'C:\\Notes', recovery: { text: `${text}\nAn edit that was not saved.\n`, cause: 'writeFailed' } });
      const bar = () => document.querySelector('.zb-view.is-active .zb-recoverybar');
      for (let i = 0; i < 150 && !bar(); i++) await new Promise((r) => setTimeout(r, 20));
      return !!bar();
    }, String(escape))
  ) {
    const nodes = await audit('recovery bar');
    check(nodes.some((n) => !n.ignored && n.role?.value === 'group' && /not in it/.test(n.name?.value ?? '')), 'recovery bar: a group named by its line');
    check((await run(() => [...document.querySelectorAll('.zb-view.is-active .zb-recoverybar button')].filter((b) => b.textContent.trim()).length)) === 3, 'recovery bar: three buttons with a text');
    if (
      await state('recovery difference', async () => {
        document.querySelector('.zb-view.is-active [data-fk="recovery:showDifference"]')?.click();
        for (let i = 0; i < 150 && !document.querySelector('.zb-dialog .zb-history-diff'); i++) await new Promise((r) => setTimeout(r, 20));
        return !!document.querySelector('.zb-dialog .zb-history-diff');
      })
    ) {
      const dialogNodes = await audit('recovery difference', true);
      check(dialogNodes.some((n) => !n.ignored && ['dialog', 'alertdialog'].includes(n.role?.value) && props(n).modal === true && (n.name?.value ?? '') !== ''), 'recovery difference: a named modal dialog');
      check(dialogNodes.some((n) => !n.ignored && n.role?.value === 'region' && (n.name?.value ?? '') !== ''), 'recovery difference: the diff is a named region');
      await run(async (escape) => {
        eval(escape)();
        for (let i = 0; i < 150 && document.querySelector('.zb-dialog'); i++) await new Promise((r) => setTimeout(r, 20));
        return true;
      }, String(escape));
    }
  }

  // 8. An agent change: the bar with Undo agent change.
  if (
    await state('agent bar', async () => {
      window.harness.showDoc('ax');
      await new Promise((r) => setTimeout(r, 200));
      window.zettelblock.active().applyText('# Title\n\nChanged by an agent.\n', 'agent');
      await new Promise((r) => setTimeout(r, 500));
      return !!document.querySelector('.zb-agentbar');
    })
  )
    await audit('agent bar');

  // 9. The format bar on a selection.
  if (
    await state('format bar', async () => {
      const v = window.zettelblock.active().view;
      v.focus();
      v.dispatch({ selection: { anchor: 9, head: 16 } });
      v.contentDOM.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 500));
      return !!document.querySelector('.zb-formatbar');
    })
  )
    await audit('format bar');

  // 10. The menu of a tab.
  if (
    await state('tab menu', async () => {
      const tab = document.querySelector('.zb-tab.is-active') || document.querySelector('.zb-tab');
      const r = tab.getBoundingClientRect();
      tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 5, clientY: r.top + 5, button: 2 }));
      await new Promise((r) => setTimeout(r, 300));
      return !!document.querySelector('.zb-menu[role="menu"]');
    })
  ) {
    const nodes = await audit('tab menu');
    await menuName('tab menu', nodes, 'notes.md');
  }

  // 11. The agent history.
  if (
    await state('agent history', async (escape) => {
      eval(escape)();
      await new Promise((r) => setTimeout(r, 150));
      window.harness.send({ type: 'command', action: 'agentHistory' });
      await new Promise((r) => setTimeout(r, 500));
      return !!document.querySelector('.zb-history');
    }, String(escape))
  )
    await audit('agent history', true);

  // 12. What's new after an update.
  if (
    await state("what's new", async (escape) => {
      eval(escape)();
      await new Promise((r) => setTimeout(r, 200));
      document.getElementById('wn-update')?.click();
      // The full modal after an update, or the small card. The dialog element itself is always in the page.
      const shown = () => document.querySelector('.zb-wn-backdrop:not([hidden]), .zb-whatsnew:not([hidden])');
      for (let i = 0; i < 30 && !shown(); i++) await new Promise((r) => setTimeout(r, 100));
      await new Promise((r) => setTimeout(r, 200));
      return !!shown();
    }, String(escape))
  ) {
    const modal = await run(() => !!document.querySelector('.zb-wn-backdrop:not([hidden])'));
    await audit("what's new", modal);
    // Closed, it gives the page back (no element left inert).
    const back = await run(async () => {
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 300));
      // The views of background tabs stay inert, only the page itself counts.
      const left = [...document.querySelectorAll('body > [inert]')].map((e) => e.tagName + '.' + e.className).join(' ');
      return left === '' ? true : left;
    });
    check(back === true, "what's new: Esc closes it and the page is no longer inert");
  }

  // 13. A CSV file in the table view, a plain text file, an untitled file.
  if (
    await state('csv grid', async (escape) => {
      eval(escape)();
      await new Promise((r) => setTimeout(r, 200));
      const h = window.harness;
      h.openDoc('axcsv', 'a,b\n1,2\n', 'C:\\Ax\\data.csv', 'table');
      h.showDoc('axcsv');
      await new Promise((r) => setTimeout(r, 500));
      return !!window.zettelblock.active()?.view.dom.querySelector('.cm-table-widget');
    }, String(escape))
  ) {
    await audit('csv grid');
    await editorBox('csv grid', MAIN, 'data.csv');
  }
  if (
    await state('plain text', async () => {
      const h = window.harness;
      h.openDoc('axtxt', 'A log line.\nAnother line.\n', 'C:\\Ax\\log.txt', 'plain');
      h.showDoc('axtxt');
      await new Promise((r) => setTimeout(r, 400));
      return window.zettelblock.active()?.view.state.doc.toString().startsWith('A log line.') === true;
    })
  ) {
    await audit('plain text');
    await editorBox('plain text', MAIN, 'log.txt');
  }
  if (
    await state('untitled', async () => {
      const h = window.harness;
      h.openDoc('axnew', '', null);
      h.showDoc('axnew');
      await new Promise((r) => setTimeout(r, 300));
      return !!window.zettelblock.active()?.view;
    })
  ) {
    const name = await run(() => window.zettelblock.active().view.contentDOM.getAttribute('aria-label') ?? '');
    await editorBox('untitled', MAIN, name || '(none)');
  }

  // 14. The link popup.
  if (
    await state('link popup', async () => {
      const h = window.harness;
      h.showDoc('ax');
      await new Promise((r) => setTimeout(r, 300));
      const v = window.zettelblock.active().view;
      v.focus();
      v.dispatch({ selection: { anchor: v.state.doc.length } });
      window.harness.send({ type: 'command', action: 'link' });
      await new Promise((r) => setTimeout(r, 400));
      return !!document.querySelector('.zb-linkpop');
    })
  )
    await audit('link popup');
} catch (e) {
  check(false, `the run: ${e.message}`);
} finally {
  ws.close();
  await endBrowser(chrome, profile);
}
const passed = out.filter((l) => l.startsWith('PASS')).length;
console.log(`axCheck ${passed}/${out.length}`);
for (const l of out) console.log(`  ${l}`);
process.exit(passed === out.length ? 0 : 1);
