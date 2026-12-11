// Test page and showcase with a fake `window.chrome.webview`. It plays the
// part of the Shell: it opens sample documents, logs all Editor messages,
// simulates disk changes, agent requests, and the spell checker of the system, and
// lists every design decision with a "Show" button.
import { findNext, openSearchPanel, SearchQuery, setSearchQuery } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import preiseCsv from '../samples/preise.csv?raw';
import { detectDelimiter } from '../src/md/csv';
import { canShowTable, defaultMode, TABLE_LIMIT_CHARS, type ViewMode } from '../src/modes';
import { t } from '../src/i18n';
import { BUILD_HAS_PROMO, setPromoForTest, setReleaseNotesForTest } from '../src/ui/whatsnew';
import { paneOfTab, panesOf, type PaneSide } from '../src/panes';
import { getPathStyle } from '../src/paths';
import { AGENT_ACTIONS } from '../src/ui/settings/model';
import { onUi, openCalls, shellCall, ui } from '../src/ui/store';
import { captureViewState } from '../src/viewstate';
import { LANGUAGES } from './fakespell';
import { PRESETS } from './platforms';
import { $, pace } from './kit';
import { SAMPLE_PROMO } from './promo-sample';
import { dirOf, EMBED, HOST_ONLY, MAC, NO_HOST, PRESET, SAMPLE_DIR, samplePath, SEP, SHELL_KIND, TAURI } from './env';
import { startFakeShell } from './shell/messages';
import { redraw } from './shell/redraw';
import { accent, chromeOf, sendKeymap, sendSettings, sendTheme, setWidth, toggleLanguage } from './shell/settings';
import { active, COLORS, colors, contentWidth, DEFAULT_KEYMAP, disk, ELEMENTS, fakePanesCollapsed, fakePrivacySeen, fakeSettings, fakeTree, fakeUpdate, fakeWindow, lastPalette, lastViewStates, nextFakeId, order, paths, setFakePrivacySeen, setTheme, setThemeName, spell, tabModes, theme, themeName, THEMES, windowNote } from './shell/state';
import { debug, newUntitled, openDoc, openSample, resetFakePanes, SAMPLES, saveAs, scrollToText, settle, setViewMode, showDoc, simulateFileDrag, syncFakeTree, tabStateSoon, view } from './shell/tabs';
import { request, send } from './shell/transport';
import { askDialog, askUpdatesAgain, openSettings, runUpdate, sendWindowState, showUpdateState, UPDATE_STATES, updateStep } from './shell/window';
import { recordingRowCheck } from './checks/recording-row';
import { shortcutsCheck } from './checks/shortcuts';
import { settingsSearchCheck } from './checks/settings-search';
import { permissionsCheck } from './checks/permissions';
import { agentUndoCheck } from './checks/agent-undo';
import { flashCheck } from './checks/flash';
import { updateCheck } from './checks/update';
import { menusAndDialogsCheck } from './checks/menus-and-dialogs';
import { settingsLayoutCheck } from './checks/settings-layout';
import { zoomCheck } from './checks/zoom';
import { focusCheck } from './checks/focus';
import { chromeCheck } from './checks/chrome';
import { transportTest, moveLastTabFirst } from './checks/transport';
import { CHECKS, EVERY_SHELL } from './checks';

if (EMBED) document.body.classList.add('embed');

// The fake Shell asks the panel to draw again through these hooks. Then it starts to answer the page.
Object.assign(redraw, {
  tabs: renderTabs,
  viewAs: renderViewAs,
  decisions: renderDecisions,
  palette: () => {
    renderSwatches();
    renderTiles();
  },
  spell: renderSpellState,
  width: syncWidthControls,
  shellPanel: renderShellPanel,
  whatsNew: () => renderWhatsNewState(wnLastFrom),
});
startFakeShell();

const storedTables = (id = active) => Object.keys(lastViewStates.get(id)?.tables ?? {}).length;

const DATA_FILES = ['config.json', 'settings.yaml', 'config.toml', 'setup.ini', 'feed.xml'];

function renderTabs() {
  if (EMBED) return;
  const tabs = $('tabs');
  tabs.textContent = '';
  for (const id of order) {
    const b = document.createElement('button');
    const m = tabModes.get(id);
    b.textContent = m && m.mode !== defaultMode(m.fileType) ? `${id} (${m.mode})` : id;
    if (id === active) b.classList.add('active');
    b.onclick = () => showDoc(id);
    tabs.appendChild(b);
  }
}

/** The "View as" switch of the panel stands in for the tab context menu of the app. */
function renderViewAs() {
  if (EMBED) return;
  const m = tabModes.get(active);
  for (const b of document.querySelectorAll<HTMLButtonElement>('#view-as button')) {
    const mode = b.dataset.view as ViewMode;
    b.classList.toggle('active', m?.mode === mode);
    b.disabled = mode === 'table' && (!canShowTable(m?.fileType ?? null) || (m?.tooLarge ?? false));
  }
  $('view-as-note').textContent = m ? `${active}: ${m.mode}${m.tooLarge ? ' (too large for table)' : ''}` : '';
}

/** A log that grows while you watch (17.5). */
let logTimer: ReturnType<typeof setInterval> | null = null;
function growLog() {
  openSample('app.log', (v) => {
    v.dispatch({ effects: EditorView.scrollIntoView(v.state.doc.length, { y: 'end' }) });
    if (logTimer) clearInterval(logTimer);
    let n = 0;
    logTimer = setInterval(() => {
      const levels = ['INFO ', 'DEBUG', 'WARN '];
      const line = `2026-10-28 09:01:${String(n).padStart(2, '0')}.000 ${levels[n % 3]} http: GET /api/items/${100 + n} 200 ${3 + (n % 7)}ms\n`;
      const text = (disk.get('app.log') ?? '') + line;
      disk.set('app.log', text);
      send({ type: 'external', docId: 'app.log', text });
      if (++n >= 25) {
        clearInterval(logTimer!);
        logTimer = null;
      }
    }, 250);
  });
}

/** A CSV file over the limit: it opens as plain text with a notice (17.4). */
function openLargeCsv() {
  const name = 'large.csv';
  if (!order.includes(name)) {
    const rows = ['id,name,city,amount,comment'];
    for (let i = 1; rows.join('\n').length <= TABLE_LIMIT_CHARS; ) {
      const block: string[] = [];
      for (let k = 0; k < 1000; k++, i++) block.push(`${i},Customer ${i},City ${i % 97},${(i * 7.31).toFixed(2)},"Order note ${i}, with a comma"`);
      rows.push(...block);
    }
    SAMPLES[name] = rows.join('\n') + '\n';
  }
  openSample(name);
}

let dataIndex = -1;

/** The window UI state as the page sees it (from ui/store.ts), for the panel. */
function shellReport(): string {
  if (!ui.host) return 'host: none. This Shell sends no host message: shellCall rejects at once, paths use the Windows form.';
  const w = ui.window;
  const layout = w.buttonLayout ? `${w.buttonLayout.side} [${w.buttonLayout.buttons.join(' ')}] ${w.buttonLayout.style}` : 'none';
  const tabs = ui.tabs
    .list()
    .map((t) => `${t.title}${t.active ? '*' : ''}${t.dirty ? ' (unsaved)' : ''}${t.mode !== 'markdown' ? ` [${t.mode}]` : ''}`)
    .join(' | ');
  const u = ui.update;
  return [
    `host: ${ui.host.platform} ${ui.host.version ?? ''}, files ${ui.host.fileUrlBase}, paths ${getPathStyle()}`,
    `window: ${w.titleBar} title bar, buttons ${layout}, inset ${w.insetLeft} px, double-click ${w.doubleClick}`,
    `        maximized ${w.maximized ? 'yes' : 'no'}, focused ${w.focused ? 'yes' : 'no'}, tiled ${w.tiled ? 'yes' : 'no'}, accent ${w.accentColor ?? 'none'}`,
    `tabs (web order, * active): ${tabs || 'none'}`,
    `update: ${u ? `${u.state}, mode ${u.mode ?? 'not chosen'}${u.version ? `, new ${u.version}` : ''}${u.progress !== null ? `, ${Math.round(u.progress * 100)} %` : ''}` : 'none'}`,
    `open calls: ${openCalls()}${windowNote ? `; last window action: ${windowNote}` : ''}`,
  ].join('\n');
}

/*
 * The What's new panel (19.5). It plays
 * the first start after an update from 0.9.0 to 1.0.0 with the real notes of publishing/release-notes, in
 * English or German, and a privacy variant whose note waits for its link or Close on every start.
 */
const REAL_NOTES = import.meta.glob<string>('../../publishing/release-notes/*.md', { query: '?raw', import: 'default', eager: true });
const SAMPLE_PRIVACY_LINE: Readonly<Record<'en' | 'de', string>> = {
  en: 'Sample line for the check: the update server has a new address. [Privacy notice](https://zettelblock.app/privacy/)',
  de: 'Beispielzeile für die Prüfung: der Update-Server hat eine neue Adresse. [Datenschutzhinweis](https://zettelblock.app/de/datenschutz/)',
};
let wnVersion = '0.1.0';

/** The updatedFrom of the last simulated start, for the state line. */
let wnLastFrom: string | null = null;

/** The real notes, or the privacy variant: privacy_changed true and the sample line in each language. */
function whatsNewNotes(privacy: boolean): Record<string, string> {
  if (!privacy) return { ...REAL_NOTES };
  const out: Record<string, string> = {};
  for (const [path, text] of Object.entries(REAL_NOTES)) {
    const lang = path.endsWith('.de.md') ? 'de' : 'en';
    out[path] = text.replace(/privacy_changed:\s*false/, `privacy_changed: true\nprivacy_line: ${SAMPLE_PRIVACY_LINE[lang]}`);
  }
  return out;
}

/** One start of the editor as the Shell would send it: a new host message, with or without an update. */
function whatsNewStart(updatedFrom: string | null) {
  const zb = (window as unknown as { zettelblock: { whatsNew: { reset(): void } } }).zettelblock;
  zb.whatsNew.reset();
  send({
    type: 'host',
    platform: PRESET.platform,
    version: wnVersion,
    fileUrlBase: PRESET.fileUrlBase,
    instance: 'harness',
    updatedFrom,
    ...(fakePrivacySeen !== null ? { privacyNoticeSeen: fakePrivacySeen } : {}),
  });
  renderWhatsNewState(updatedFrom);
}

function renderWhatsNewState(updatedFrom: string | null) {
  wnLastFrom = updatedFrom;
  const lang = ui.settings?.language ?? 'system';
  $('wn-state').textContent =
    wnVersion === '0.1.0'
      ? "Settings, About, What's new shows the card again after \"Update from 0.9.0\"."
      : [
          `Version ${wnVersion}${updatedFrom ? `, the first start after ${updatedFrom}` : ', a later start'}.`,
          `Notes: ${$<HTMLInputElement>('wn-privacy').checked ? 'privacy variant' : 'real'} (UI language ${lang}).`,
          `Privacy note seen: ${fakePrivacySeen ?? 'not kept'}.`,
        ].join(' ');
  for (const b of document.querySelectorAll<HTMLButtonElement>('#wn-lang button')) b.classList.toggle('active', b.dataset.lang === lang);
}

/** The panes part of the panel: the moves of the tab menu, and a simulated file drag. */
function setupPanesPanel() {
  const zb = () => (window as unknown as { zettelblock: { panes: { splitTab(tabId: string, side: PaneSide): void } } }).zettelblock;
  const appBox = () => document.querySelector('.zb-app')!.getBoundingClientRect();
  const report = () => {
    const panes = panesOf(fakeTree).length;
    $('pane-state').textContent = `${panes} ${panes === 1 ? 'pane' : 'panes'}${fakePanesCollapsed ? ', a narrow window shows only the active one' : ''}. Drag a tab onto a pane edge, its center or a tab bar. Esc cancels.`;
  };
  // A tab alone in its pane cannot split it: open another one first.
  const split = async (side: PaneSide) => {
    syncFakeTree();
    if ((paneOfTab(fakeTree, active)?.tabIds.length ?? 0) < 2) {
      const n = nextFakeId();
      openDoc(`demo-${n}`, `# Demo ${n}\n\nA tab for the panes.\n\n${'Some text in this pane.\n\n'.repeat(40)}`, `C:\\Demo\\Demo ${n}.md`);
      syncFakeTree();
      await settle(() => ui.tabs.list().length === order.length);
    }
    zb().panes.splitTab(active, side);
  };
  $('pane-right').onclick = () => void split('right');
  $('pane-down').onclick = () => void split('bottom');
  $('pane-reset').onclick = () => resetFakePanes();
  // A short drag to the right edge of the window.
  $('pane-file-edge').onclick = () => {
    const b = appBox();
    const y = b.top + b.height / 2;
    void simulateFileDrag(Array.from({ length: 12 }, (_, i) => [b.left + b.width * (0.6 + 0.035 * i), y] as const), 40);
  };
  // Slowly across the whole window: the highlight glides from zone to zone. Nothing drops.
  $('pane-file-tour').onclick = async () => {
    const b = appBox();
    const stops: [number, number][] = [
      [0.5, 0.5],
      [0.92, 0.5],
      [0.5, 0.5],
      [0.08, 0.5],
      [0.5, 0.5],
      [0.5, 0.92],
      [0.5, 0.5],
      [0.5, 0.08],
      [0.5, 0.5],
    ];
    for (const [x, y] of stops) {
      send({ type: 'fileDrag', phase: 'over', x: b.left + b.width * x, y: b.top + b.height * y });
      // Slow enough for a person to watch the highlight move from zone to zone.
      await pace(650);
    }
    send({ type: 'fileDrag', phase: 'leave' });
  };
  report();
  onUi((topic) => {
    if (topic === 'tabs') report();
  });
}

function setupWhatsNewPanel() {
  $('wn-update').onclick = async () => {
    // After an update the user answered the first-start question long ago. The settings message must
    // arrive before the start below, or the card decides on the old host (messages arrive later).
    if (TAURI && fakeSettings.updateMode === null) {
      fakeSettings.updateMode = 'automatic';
      send({ type: 'settingsChanged', ...fakeSettings });
      await settle();
    }
    wnVersion = '1.0.0';
    const privacy = $<HTMLInputElement>('wn-privacy').checked;
    setReleaseNotesForTest(whatsNewNotes(privacy));
    // The real promo of the build when it has promo files, else the sample, so the layout shows.
    setPromoForTest($<HTMLInputElement>('wn-no-promo').checked ? { files: {}, images: {} } : BUILD_HAS_PROMO ? null : SAMPLE_PROMO);
    // The Shell keeps the last note the user acted on: before this update, 0.9.0.
    setFakePrivacySeen('0.9.0');
    whatsNewStart('0.9.0');
  };
  $('wn-restart').onclick = () => whatsNewStart(null);
  $('wn-privacy').onchange = () => {
    if (wnVersion === '0.1.0') return;
    setReleaseNotesForTest(whatsNewNotes($<HTMLInputElement>('wn-privacy').checked));
    renderWhatsNewState(null);
  };
  for (const b of document.querySelectorAll<HTMLButtonElement>('#wn-lang button')) {
    b.onclick = async () => {
      await shellCall('updateSettings', { language: b.dataset.lang === 'de' ? 'de' : 'en' });
      renderWhatsNewState(null);
    };
  }
  $('wn-reset').onclick = () => {
    wnVersion = '0.1.0';
    setFakePrivacySeen(null);
    setReleaseNotesForTest(null);
    setPromoForTest(null);
    whatsNewStart(null);
  };
}

function renderShellPanel() {
  if (EMBED) return;
  $('shell-state').textContent = shellReport();
  for (const box of document.querySelectorAll<HTMLInputElement>('#win-flags input')) box.checked = fakeWindow[box.dataset.flag!] === true;
}

function reloadWith(key: string, value: string | null) {
  const url = new URL(location.href);
  if (value === null) url.searchParams.delete(key);
  else url.searchParams.set(key, value);
  location.href = url.toString();
}



function topVisibleLine(v: EditorView) {
  const rect = v.scrollDOM.getBoundingClientRect();
  const pos = v.posAtCoords({ x: rect.left + rect.width / 2, y: rect.top + 4 }, false);
  return v.state.doc.lineAt(pos);
}
function bottomVisibleLine(v: EditorView) {
  const rect = v.scrollDOM.getBoundingClientRect();
  const pos = v.posAtCoords({ x: rect.left + rect.width / 2, y: rect.bottom - 4 }, false);
  return v.state.doc.lineAt(pos);
}

/** Measure where a probe text sits before and after an external change. */
function measure(v: EditorView) {
  const line = topVisibleLine(v);
  // Take a line below the top so the probe is fully visible.
  let n = Math.min(v.state.doc.lines, line.number + 1);
  while (n < v.state.doc.lines && v.state.doc.line(n).length < 20) n++;
  const probeLine = v.state.doc.line(n);
  const probe = probeLine.text;
  const top = v.coordsAtPos(probeLine.from)?.top ?? 0;
  const head = v.state.selection.main.head;
  const headLine = v.state.doc.lineAt(head);
  const cursorText = v.state.sliceDoc(Math.max(headLine.from, head - 12), Math.min(headLine.to, head + 12));
  return { probe, top, cursorText, cursorOffset: head - Math.max(headLine.from, head - 12) };
}

function report(v: EditorView, before: ReturnType<typeof measure>, label: string) {
  setTimeout(() => {
    const text = v.state.doc.toString();
    const idx = text.indexOf(before.probe);
    let moved = NaN;
    if (idx >= 0 && before.probe.length > 0) moved = (v.coordsAtPos(idx)?.top ?? NaN) - before.top;
    const head = v.state.selection.main.head;
    const headLine = v.state.doc.lineAt(head);
    const around = v.state.sliceDoc(Math.max(headLine.from, head - 12), Math.min(headLine.to, head + 12));
    const cursorOk = around.includes(before.cursorText.slice(0, before.cursorOffset).slice(-6) || '');
    $('anchor-report').textContent =
      `${label}: probe line moved ${Number.isNaN(moved) ? 'n/a' : moved.toFixed(1) + ' px'}; ` +
      `cursor context ${cursorOk ? 'kept' : 'CHANGED'} ("${around}")`;
    (window as unknown as { lastReport: unknown }).lastReport = { label, moved, cursorOk, around };
  }, 250);
}

function lineStartOffset(text: string, lineNumber: number): number {
  let pos = 0;
  for (let i = 1; i < lineNumber; i++) {
    const nl = text.indexOf('\n', pos);
    if (nl < 0) return text.length;
    pos = nl + 1;
  }
  return pos;
}

function stamp() {
  return new Date().toLocaleTimeString();
}

function externalInsert(where: 'above' | 'below' | 'cursor') {
  const v = view();
  const before = measure(v);
  let text = disk.get(active) ?? '';
  if (where === 'cursor') {
    const head = v.state.selection.main.head;
    const insert = ` [agent ${stamp()}] `;
    // The disk text equals the editor text after autosave. Use the same offset.
    text = text.slice(0, head) + insert + text.slice(head);
  } else {
    const ref = where === 'above' ? topVisibleLine(v).number : bottomVisibleLine(v).number;
    const target = where === 'above' ? Math.max(1, ref - 6) : Math.min(v.state.doc.lines, ref + 6);
    // Insert before a blank line so the new block does not join a list or a table.
    let n = target;
    const lines = text.split('\n');
    while (n < lines.length && lines[n - 1].trim() !== '') n++;
    const at = lineStartOffset(text, n);
    const block = `\n> [!info] Agent note (${where})\n> Written to disk at ${stamp()}.\n> A second line of the note.\n`;
    text = text.slice(0, at) + block + text.slice(at);
  }
  disk.set(active, text);
  send({ type: 'external', docId: active, text });
  report(v, before, `insert ${where}`);
}

function externalDeleteAbove() {
  const v = view();
  const before = measure(v);
  const text = disk.get(active) ?? '';
  const top = topVisibleLine(v).number;
  const lines = text.split('\n');
  // Remove the first non-empty paragraph line that sits at least 4 lines above the top.
  for (let n = Math.max(1, top - 4); n >= 1; n--) {
    if (lines[n - 1].trim() !== '' && !lines[n - 1].startsWith('|') && !lines[n - 1].startsWith('```')) {
      lines.splice(n - 1, 1);
      const next = lines.join('\n');
      disk.set(active, next);
      send({ type: 'external', docId: active, text: next });
      report(v, before, 'delete above');
      return;
    }
  }
}

function agentStream() {
  const v = view();
  const before = measure(v);
  let n = 0;
  const words = 'The agent writes this sentence one word at a time while you read and type elsewhere.'.split(' ');
  const timer = setInterval(async () => {
    if (n < words.length) {
      await request('insert', { text: (n === 0 ? '\n\nStream: ' : ' ') + words[n], at: 'end' });
    } else {
      clearInterval(timer);
      report(v, before, 'agent stream');
    }
    n++;
  }, 300);
}

let tableEdits = 0;
/** Change one table cell on disk: the Notes cell of the "Links" row. */
function externalTableCell() {
  const v = view();
  const text = disk.get(active) ?? '';
  const m = /^\| Links \|.*?(\s*\|)[ \t]*$/m.exec(text);
  if (!m) return;
  // Insert before the closing pipe of the row.
  const at = m.index + m[0].lastIndexOf(m[1]);
  const next = text.slice(0, at) + ` (agent ${++tableEdits})` + text.slice(at);
  disk.set(active, next);
  const before = measure(v);
  send({ type: 'external', docId: active, text: next });
  report(v, before, 'table cell');
}

/** Simulate a restart of one tab: close it, open it again with its view state, and compare. */
async function restoreTest() {
  const id = active;
  // The table sizes come from the last viewState message, like the Shell stores them.
  const before: Record<string, unknown> = { ...captureViewState(view()), tables: lastViewStates.get(id)?.tables };
  const text = ((await request('read')).result as { text: string }).text;
  const path = paths.get(id) ?? null;
  const dir = dirOf(path);
  send({ type: 'close', docId: id });
  send({ type: 'open', docId: id, text, path, dir, viewState: before });
  send({ type: 'show', docId: id });
  setTimeout(() => {
    const after = captureViewState(view());
    const { tables: _tables, ...position } = before;
    const same = JSON.stringify(position) === JSON.stringify(after);
    $('anchor-report').textContent = `restore: ${same ? 'position matched' : 'MISMATCH'}; before ${JSON.stringify(before)}; after ${JSON.stringify(after)}`;
    (window as unknown as { lastRestore: unknown }).lastRestore = { same, before, after };
  }, 600);
}

/* Look */

function syncWidthControls() {
  if (EMBED) return;
  $<HTMLInputElement>('width').value = String(contentWidth ?? 1400);
  $('width-value').textContent = contentWidth === null ? 'full' : String(contentWidth);
}


/** Show the Chrome colors of the active theme and mode from the palette message. */
function renderSwatches() {
  if (EMBED) return;
  const box = $('swatches');
  box.textContent = '';
  const chrome = chromeOf(themeName, theme);
  if (!chrome) return;
  for (const [key, value] of Object.entries(chrome)) {
    const sw = document.createElement('span');
    sw.style.background = value;
    sw.title = `${key} ${value}`;
    box.appendChild(sw);
  }
}

function renderTiles() {
  if (EMBED) return;
  const box = $('tiles');
  box.textContent = '';
  for (const name of THEMES) {
    const c = chromeOf(name, theme);
    const b = document.createElement('button');
    b.className = 'tile' + (name === themeName ? ' active' : '');
    const sw = document.createElement('span');
    sw.className = 'tile-swatch';
    if (c) {
      sw.style.background = c.surface;
      sw.innerHTML = `<i style="background:${c.text}"></i><i style="background:${c.accent}"></i>`;
    }
    b.append(sw, document.createTextNode(name));
    b.onclick = () => {
      setThemeName(name);
      sendTheme();
    };
    box.appendChild(b);
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('#mode button')) b.classList.toggle('active', b.dataset.mode === theme);
}

function renderSpellState() {
  if (EMBED) return;
  $('spell-state').textContent =
    `languages: ${[...spell.languages].join(', ') || 'none'}; added: ${[...spell.words].join(', ') || 'none'}; ignored: ${[...spell.ignored].join(', ') || 'none'}`;
  renderDecisions();
}

/* Demos for the "Show" buttons */


/** Put the cursor into a table cell: the cell editor opens. */
function openCell(text: string) {
  showDoc('sample');
  setTimeout(() => {
    const v = view();
    const pos = v.state.doc.toString().indexOf(text);
    if (pos < 0) return;
    v.focus();
    v.dispatch({ selection: { anchor: pos + text.length }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
  }, 30);
}

function searchFor(text: string) {
  showDoc('sample');
  setTimeout(() => {
    const v = view();
    openSearchPanel(v);
    v.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: text })) });
    findNext(v);
  }, 30);
}

function flashHandles() {
  document.body.classList.add('show-handles');
  setTimeout(() => document.body.classList.remove('show-handles'), 2500);
}

function setNarrow(on: boolean) {
  document.body.classList.toggle('narrow', on);
  $<HTMLInputElement>('narrow').checked = on;
  renderDecisions();
}

/* Decisions panel: one line for each decision, grouped like ARCHITECTURE.md. */

interface Decision {
  text: string;
  value?: () => string;
  show?: () => void;
  label?: string;
}

const overrides = () =>
  Object.entries(colors)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ') || 'theme decides';

const DECISIONS: { group: string; items: Decision[] }[] = [
  {
    group: 'Look (sections 5, 11)',
    items: [
      {
        text: 'Four themes (blatt, papier, moos, tinte), each in light and dark',
        value: () => `${themeName} / ${theme}`,
        label: 'Next',
        show: () => {
          setThemeName(THEMES[(THEMES.indexOf(themeName) + 1) % THEMES.length]);
          sendTheme();
        },
      },
      { text: 'No page look: the text sits directly on the editor background', value: () => 'no sheet, card, or shadow', show: () => scrollToText('# Zettelblock feature tour') },
      { text: 'Column width 750 px by default, 400 px to full width', value: () => (contentWidth === null ? 'full' : `${contentWidth} px`), label: '750', show: () => setWidth(750) },
      { text: 'At least 56 px between the window edge and the text', value: () => '56 px', label: 'Narrow', show: () => setNarrow(!document.body.classList.contains('narrow')) },
      { text: 'Width handles sit 48 px outside the column, clear of table controls', value: () => '48 px', show: flashHandles },
      { text: 'Rounded corners: 8 px tabs and tables, 6 px buttons and menus', value: () => '6 / 8 px', show: () => scrollToText('## Tables') },
    ],
  },
  {
    group: 'Brand',
    items: [
      {
        text: 'Logo green #458E4D is the Zettelblock accent (selection, toggles, table selection)',
        value: () => `accent ${accent()}`,
        show: () => {
          setThemeName('blatt');
          sendTheme();
          scrollToText('This page shows every feature', true);
        },
      },
      { text: 'Links in logo green: #458e4d light, #6ab96d dark', value: () => (theme === 'dark' ? '#6ab96d' : '#458e4d'), show: () => scrollToText('A [markdown link]') },
      { text: 'Properties pills and checkboxes follow the accent', value: () => accent(), show: () => scrollToText('---\ntitle') },
    ],
  },
  {
    group: 'Colors (11.1)',
    items: [
      {
        text: 'Element colors: links, headings, bold, italic, highlight, inline code',
        value: overrides,
        label: 'Demo',
        show: () => {
          const on = colors.headings === null;
          colors.headings = on ? 'blue' : null;
          colors.highlight = on ? 'teal' : null;
          for (const el of ELEMENTS) $<HTMLSelectElement>(`color-${el}`).value = colors[el] ?? 'theme';
          sendSettings();
          renderDecisions();
          scrollToText('## Inline formatting');
        },
      },
    ],
  },
  {
    group: 'Live preview (5)',
    items: [
      { text: 'Syntax shows only on the line with the cursor', show: () => scrollToText('Text can be **bold**', true) },
      { text: 'Headings sized in clear steps, # hidden', show: () => scrollToText('### Heading level 3') },
      { text: 'Bold, italic, strike, ==highlight==, code, escapes', show: () => scrollToText('## Inline formatting') },
      { text: 'Links, wikilinks with alias and heading, bare URLs', show: () => scrollToText('Wikilinks:') },
      { text: 'Lists with bullets and toggling task boxes', show: () => scrollToText('## Lists') },
      { text: 'Callouts of every type, foldable with + and -', show: () => scrollToText('## Block quotes and callouts') },
      { text: 'Frontmatter as a Properties table', show: () => scrollToText('---\ntitle') },
      { text: 'Fenced code with colors, language label, copy button', show: () => scrollToText('## Code') },
      { text: 'Math with KaTeX, inline and block', show: () => scrollToText('## Math') },
      { text: 'Images below the line, sizes, missing image', show: () => scrollToText('## Images') },
    ],
  },
  {
    group: 'Tables (12)',
    items: [
      { text: 'Always a grid: a click edits the cell, and inline syntax shows at the caret', show: () => openCell('| **Bold** in cells') },
      { text: 'A cell edit changes only that cell in the file', value: () => 'see changed in the log', show: () => openCell('| Tables') },
      { text: 'Tab, Enter and the arrows move between cells, and Tab in the last cell adds a row', show: () => openCell('$e^{i\\pi} + 1 = 0$') },
      { text: 'Hover: + bars at the end, + markers between rows and columns', show: () => scrollToText('## Tables') },
      { text: 'Right-click menu: insert, delete, align, edit as markdown', show: () => scrollToText('## Tables') },
      { text: 'Select by drag, Shift+click or the handles, and Backspace deletes rows or columns', show: () => scrollToText('## Tables') },
      { text: 'Drag a row or column handle to move it', show: () => scrollToText('## Tables') },
      {
        text: 'Wide tables scroll sideways in a narrow column',
        value: () => (contentWidth === null ? 'full' : `${contentWidth} px`),
        label: '400 px',
        show: () => {
          setWidth(400);
          scrollToText('### Wide table');
        },
      },
      { text: 'Ctrl+F: a match in a table opens its cell', show: () => searchFor('a cell to edit') },
      { text: 'The box owns the border and the 8 px corners, so a scrolled wide table stays a closed, rounded box', label: '400 px', show: () => { setWidth(400); scrollToText('### Wide table'); } },
      { text: 'Drag a column border to resize it, and double-click fits the column to its text', value: () => 'accent line, col-resize cursor', show: () => scrollToText('## Tables') },
      { text: 'Drag the bottom border of a row to make it taller, and double-click gives the automatic height', value: () => 'never shorter than its content', show: () => scrollToText('## Tables') },
      { text: 'Sizes stay in the view state, never in the file, and they come back after a restart', value: () => `${storedTables()} table(s) with sizes`, label: 'Run', show: () => void restoreTest() },
      { text: 'Cell menu: Reset column widths and row heights', value: () => 'right-click a cell', show: () => scrollToText('## Tables') },
      { text: 'The same sizing in the CSV grid', show: () => openSample('people.csv') },
      { text: 'Agent and disk changes update cells in place', label: 'Run', show: () => externalTableCell() },
    ],
  },
  {
    group: 'File types (17)',
    items: [
      {
        text: 'Each tab has a view mode: markdown, plain text, or table. "View as" above stands in for the tab menu',
        value: () => tabModes.get(active)?.mode ?? '?',
        label: 'Cycle',
        show: () => {
          const m = tabModes.get(active);
          if (!m) return;
          const cycle: ViewMode[] = canShowTable(m.fileType) && !m.tooLarge ? ['markdown', 'plain', 'table'] : ['markdown', 'plain'];
          setViewMode(cycle[(cycle.indexOf(m.mode) + 1) % cycle.length]);
        },
      },
      {
        text: 'Markdown file as plain text: the exact file content, no styling',
        value: () => tabModes.get('sample')?.mode ?? '?',
        label: 'Toggle',
        show: () => {
          showDoc('sample');
          setViewMode(tabModes.get('sample')?.mode === 'plain' ? 'markdown' : 'plain', 'sample');
        },
      },
      { text: 'A switch keeps the cursor and the first visible line', value: () => 'section 15 positions', show: () => scrollToText('## Tables', true) },
      { text: '.txt in plain mode: text font, spell check on all words except URLs, e-mail, paths', show: () => openSample('notes.txt') },
      { text: '.log in plain mode: code font, no spell check', show: () => openSample('app.log') },
      { text: 'A growing log stays at its end while you are at the end', label: 'Run', show: growLog },
      {
        text: 'Data and config with syntax colors: JSON, YAML, TOML, INI, XML',
        value: () => (dataIndex >= 0 ? DATA_FILES[dataIndex] : 'none open'),
        label: 'Next',
        show: () => {
          dataIndex = (dataIndex + 1) % DATA_FILES.length;
          openSample(DATA_FILES[dataIndex]);
          renderDecisions();
        },
      },
      { text: 'CSV opens in the table grid: edit cells, Tab and Enter, add and move rows', show: () => openSample('people.csv') },
      { text: 'Quoted fields keep commas, quotes, and line breaks', show: () => openSample('people.csv') },
      {
        text: 'Delimiter detection: a German Excel CSV uses semicolons',
        value: () => `detected "${detectDelimiter(preiseCsv, 'csv')}"`,
        show: () => openSample('preise.csv'),
      },
      { text: 'TSV uses the tab', show: () => openSample('data.tsv') },
      { text: 'A structural edit writes plain CSV with the same delimiter', value: () => 'see changed in the log', show: () => openSample('preise.csv') },
      { text: 'CSV menu: no Align and no Edit as markdown', value: () => 'right-click a cell', show: () => openSample('people.csv') },
      { text: 'Table mode uses the full width, and the width handles hide', show: () => openSample('data.tsv') },
      {
        text: 'Over 350,000 characters: plain text with a notice, Table is off',
        value: () => `${TABLE_LIMIT_CHARS.toLocaleString('en')} chars`,
        label: 'Run',
        show: openLargeCsv,
      },
      { text: 'Spell check follows the file type: off in logs, data, config, and CSV', show: () => openSample('config.json') },
    ],
  },
  {
    group: 'Collaboration (3, 6)',
    items: [
      { text: 'Disk change above the viewport keeps the scroll position', label: 'Run', show: () => externalInsert('above') },
      { text: 'Disk change below the viewport', label: 'Run', show: () => externalInsert('below') },
      { text: 'Change at the cursor keeps the cursor', label: 'Run', show: () => externalInsert('cursor') },
      { text: 'Agent writes word by word while you type', label: 'Run', show: () => agentStream() },
      { text: 'Changed text flashes for the time of Settings, Advanced (5 s by default)', value: () => `${String(fakeSettings.flashSeconds)} s`, label: 'Run', show: () => externalInsert('below') },
      { text: 'Agent ops: read, replace, insert, outline, scrollTo', label: 'read', show: () => void request('read') },
    ],
  },
  {
    group: 'Spell check (16)',
    items: [
      { text: 'The spell checker of the system, several languages at once (fake here)', value: () => [...spell.languages].join(', ') || 'none', show: () => scrollToText('## Spelling') },
      { text: 'Wavy underline in the theme color --spell, also in table cells', show: () => scrollToText('## Spelling') },
      { text: 'Only prose: code, link targets, math, URLs, HTML stay unchecked', show: () => scrollToText('This paragraph has some deliberate') },
      { text: 'Right-click: suggestions, Add to dictionary, Ignore, Cut, Copy, Paste', value: () => `added ${spell.words.size}, ignored ${spell.ignored.size}`, show: () => scrollToText('## Spelling') },
      {
        text: 'German off: German words get underlines (a word is an error only for all languages)',
        value: () => (spell.languages.has('de-DE') ? 'de-DE on' : 'de-DE off'),
        label: 'Toggle',
        show: () => {
          toggleLanguage('de-DE');
          scrollToText('Dieser Absatz');
        },
      },
      {
        text: 'Spell check off: no underlines and no requests',
        value: () => (EMBED || $<HTMLInputElement>('spellcheck').checked ? 'on' : 'off'),
        label: 'Toggle',
        show: () => {
          const box = $<HTMLInputElement>('spellcheck');
          box.checked = !box.checked;
          sendSettings();
          renderDecisions();
        },
      },
    ],
  },
  {
    group: 'Keys (13)',
    items: [
      { text: 'Shell chords are forwarded, also from table cells (see shortcut in the log)', value: () => 'Ctrl+S, Ctrl+W, ...', show: () => openCell('| Tables') },
      { text: 'Width keys: Ctrl+Alt+Left, Ctrl+Alt+Right, Ctrl+Alt+F', label: 'Narrower', show: () => debug().width.runAction('widthNarrower') },
      { text: 'Chords follow the keyboard layout (German: Ctrl+Alt is AltGr)', value: () => 'ctrl+plus = Ctrl+= or Ctrl++' },
      { text: 'Ctrl+F opens the search panel', label: 'Open', show: () => openSearchPanel(view()) },
    ],
  },
  {
    group: 'View state (15)',
    items: [{ text: 'Scroll and cursor come back after a restart', label: 'Run', show: () => void restoreTest() }],
  },
  {
    group: 'Settings popup (19.5)',
    items: [
      {
        text: 'A modal in the middle of the window, about 80 % of the window (640 x 480 to 1100 x 800), dimmed backdrop, close button',
        value: () => (NO_HOST ? 'needs host' : 'cog, Ctrl+Comma'),
        label: 'Open',
        show: () => openSettings(),
      },
      { text: 'Esc, the close button, a backdrop click, or Ctrl+Comma close it, and the focus goes back to the editor', value: () => 'focus trap inside' },
      { text: 'Appearance: mode, larger theme tiles, the logo (19.2), Linux title bar', label: 'Show', show: () => openSettings('appearance') },
      { text: 'Appearance, Advanced (closed by default): element colors, the highlight duration and color (3.5)', label: 'Show', show: () => openSettings('advanced') },
      { text: 'Editor: zoom and the text column width', label: 'Show', show: () => openSettings('editor') },
      { text: 'Zoom scales only the content (text, column, tables, images), and the UI keeps its size', value: () => (NO_HOST ? 'no host' : PRESET.label), label: 'Run', show: () => void zoomCheck() },
      { text: 'Spell check: the switch, the languages inline (spellInfo), the personal word list', label: 'Show', show: () => openSettings('spell') },
      { text: 'Files: new sheets with the folder picker, the file types (17.2)', label: 'Show', show: () => openSettings('files') },
      {
        text: 'Agents: Connect installs the skill per agent (found, out of date, not found), with an AGENTS.md block, and MCP only under "Other apps"',
        label: 'Show',
        show: () => openSettings('agents'),
      },
      { text: 'Shortcuts: search by name or keys, record a shortcut, conflicts inline (Replace, Cancel), reset each or all', label: 'Show', show: () => openSettings('keyboard') },
      { text: 'Shortcuts: the search filters by name and keys, edits work in the result, Esc clears', label: 'Run', show: () => void shortcutsCheck() },
      { text: 'Settings search: keywords, live controls in the results, Advanced opens, Esc clears', label: 'Run', show: () => void settingsSearchCheck() },
      {
        text: 'Shortcuts: while a row records, the hint has its own line and never covers the label (also narrow)',
        label: 'Run',
        show: () => void recordingRowCheck(),
      },
      { text: 'Updates (its own section): check, download, restart, the mode', label: 'Show', show: () => openSettings('updates') },
      { text: 'About: version, license, website, thank-you note, privacy, third-party licenses', label: 'Show', show: () => openSettings('about') },
      {
        text: 'Each change goes through updateSettings: the Shell checks it, a wrong value shows its error under the row',
        value: () => `zoom ${Math.round((fakeSettings.zoom as number) * 100)} %, theme ${String(fakeSettings.name)}`,
      },
      {
        text: 'Updates: check, available with notes, download with progress, restart (fake states)',
        value: () => String(fakeUpdate.state),
        label: 'Check',
        show: () => {
          openSettings('updates');
          if (TAURI) runUpdate('check');
        },
      },
    ],
  },
  {
    group: 'Updates and licenses (19.5)',
    items: [
      {
        text: 'All update checks: the first-start bar, the dot, each update state, the notes, the licenses',
        value: () => (TAURI ? PRESET.label : `${SHELL_KIND}: licenses only`),
        label: 'Run',
        show: () => void updateCheck(),
      },
      {
        text: 'First start: a small card at the bottom right asks about updates. Automatic (recommended) is preselected, a link opens the privacy notice, and Close sets nothing',
        value: () => (TAURI ? `updateMode ${fakeSettings.updateMode === null ? 'not chosen' : String(fakeSettings.updateMode)}` : 'no updater'),
        label: 'Ask again',
        show: () => askUpdatesAgain(),
      },
      {
        text: 'Each update state in Settings, Updates, with and without an installer (idle, checking, up to date, available, downloading, ready, error, no installer)',
        value: () => (TAURI ? UPDATE_STATES[(updateStep + UPDATE_STATES.length - 1) % UPDATE_STATES.length].label : 'no updater'),
        label: 'Next state',
        show: () => {
          if (TAURI) showUpdateState();
        },
      },
      {
        text: 'The dot on the cog and on Updates in the states available and ready, and no toast while the user writes',
        label: 'Show',
        show: () => {
          if (TAURI) showUpdateState(3);
        },
      },
      {
        text: 'Release notes as markdown: read-only, images as alt text, no HTML, https links open in the browser',
        label: 'Show',
        show: () => {
          if (TAURI) showUpdateState(3);
        },
      },
      {
        text: 'Third-party licenses: the notices file as readable markdown inside the popup, with Back',
        label: 'Show',
        show: () => {
          openSettings('about');
          setTimeout(() => document.querySelector<HTMLButtonElement>('[data-fk="notices"]')?.click(), 60);
        },
      },
    ],
  },
  {
    group: 'Undo agent change and history (3.5)',
    items: [
      { text: 'All checks: undo and redo of an agent edit, a conflict, a change on disk, Ctrl+Z, restore, the edit bar', value: () => (NO_HOST ? 'no host' : PRESET.label), label: 'Run', show: () => void agentUndoCheck() },
      { text: 'Ctrl+Alt+Z takes back the last change by an agent or on disk and keeps later user edits, and Ctrl+Alt+Shift+Z does it again', value: () => (MAC ? 'Cmd+Option+Z' : 'Ctrl+Alt+Z') },
      { text: 'An agent edit (insert at the end) to see the edit bar', label: 'Show', show: () => void request('insert', { text: 'An agent wrote this line.\n', at: 'end' }) },
      { text: 'The History list of the active tab: rounds, diffs, restore (memory only)', label: 'Show', show: () => document.querySelector<HTMLButtonElement>('.zb-view.is-active [data-fk="agentbar:history"]')?.click() },
    ],
  },
  {
    group: 'Agent permissions (8.2)',
    items: [
      {
        text: 'All checks: the switches in five groups, setAgentPermissions, the summary, the refusal of updateSettings',
        value: () => (NO_HOST ? 'no host' : PRESET.label),
        label: 'Run',
        show: () => void permissionsCheck(),
      },
      { text: 'Settings, Advanced: the highlight on agent changes (Off, 1, 2, 3, 5 s, and its color)', value: () => (NO_HOST ? 'no host' : PRESET.label), label: 'Run', show: () => void flashCheck() },
      { text: 'Settings layout: group titles only with more than one group, colors in Advanced, the logo row, the permissions intro', value: () => (NO_HOST ? 'no host' : PRESET.label), label: 'Run', show: () => void settingsLayoutCheck() },
      { text: `Settings, Agent permissions: one switch for each of the ${AGENT_ACTIONS.length} agent actions, all on by default`, label: 'Show', show: () => openSettings('permissions') },
      {
        text: 'Turn replace off (as the user), then see the summary line',
        label: 'Show',
        show: () => {
          fakeSettings.agentPermissions = { ...(fakeSettings.agentPermissions as Record<string, boolean>), replace: false };
          send({ type: 'settingsChanged', ...fakeSettings });
          openSettings('permissions');
        },
      },
      { text: 'An agent call to an action that is off: zblock exits with 3, MCP returns the same text as an error (tests/shell.cs)', value: () => "'replace' is turned off" },
    ],
  },
  {
    group: 'Keyboard and focus (19.2)',
    items: [
      {
        text: 'All keyboard and focus checks: F6 regions, Esc, the Tab order of the row, the focus in Settings, dialogs, menus, and rename',
        value: () => (NO_HOST ? 'no host' : PRESET.label),
        label: 'Run',
        show: () => void focusCheck(),
      },
      { text: 'F6 and Shift+F6 move the focus between the tab strip, the editor, and the first-start card (when it shows)', value: () => (TAURI ? 'on' : 'editor only') },
      { text: 'Esc on a tab, +, or the cog goes back to the editor. Left, Right, Home and End move between tabs, F2 renames, and Shift+F10 opens the tab menu', value: () => 'tablist' },
      { text: 'Tab order of the row: the active tab, +, the cog. The window buttons stay out, as in native windows', value: () => 'focus ring on each' },
      { text: 'Settings, the dialogs, and the menus keep the focus inside and give it back when they close, and F6 waits until then', value: () => 'focus trap' },
      { text: 'The first-start card never takes the focus while the user writes. F6 reaches it, and Esc closes it', value: () => 'no focus steal' },
    ],
  },
  {
    group: 'Dialogs, menus, and the cmd key (19.6, 18.3.8)',
    items: [
      {
        text: 'All menu and dialog checks: the editor menu, the table menu, the dialogs, and on macOS the cmd key',
        value: () => (NO_HOST ? 'no host' : PRESET.label),
        label: 'Run',
        show: () => void menusAndDialogsCheck(),
      },
      {
        text: 'One menu component for the tabs, the tables, spelling, and the editor (Cut, Copy, Paste with clipboardRead, Select all)',
        value: () => (TAURI ? 'web menu' : 'native menu'),
      },
      {
        text: 'Save question when a tab with an untitled text closes (Save first on Windows, last on macOS and Linux)',
        label: 'Show',
        show: () => void askDialog({ kind: 'unsavedClose', name: 'Untitled 2' }),
      },
      { text: 'File deleted on disk: save it again?', label: 'Show', show: () => void askDialog({ kind: 'deletedOnDisk', name: 'plan.md' }) },
      {
        text: 'A save failed: save it somewhere else?',
        label: 'Show',
        show: () => void askDialog({ kind: 'saveFailed', path: samplePath('plan.md'), error: 'Access to the path is denied.' }),
      },
      { text: 'A plain message from the Shell (OK only)', label: 'Show', show: () => void askDialog({ kind: 'message', level: 'error', title: 'Cannot open', text: 'The file is too large.' }) },
      { text: 'macOS: Cmd is a modifier (ctrl, cmd, alt, shift), the defaults use Cmd, and Cmd+1 to Cmd+9 go to a tab', value: () => (MAC ? 'on' : 'not macOS') },
    ],
  },
  {
    group: 'Tab strip and window controls (19.2, 19.3)',
    items: [
      {
        text: 'The chrome row shows with a Tauri preset only, a Shell without the window UI keeps its own strip',
        value: () => (document.querySelector('.zb-chrome') ? `${PRESET.label}` : 'hidden'),
        label: 'Run',
        show: () => void chromeCheck(),
      },
      {
        text: 'Platforms: Windows buttons right, macOS traffic-light room, Linux yaru, breeze, neutral (left), system title bar',
        value: () => PRESET.label,
        label: 'Next',
        show: () => reloadWith('platform', PRESETS[(PRESETS.indexOf(PRESET) + 1) % PRESETS.length].id),
      },
      {
        text: 'Tabs: click, middle-click closes, drag after 4 px reorders, double-click renames, right-click menu',
        label: 'Menu',
        show: () => {
          const tab = document.querySelector<HTMLElement>('.zb-tab.is-active');
          const r = tab?.getBoundingClientRect();
          if (tab && r) tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 12, clientY: r.bottom }));
        },
      },
      {
        text: 'Overflow: arrows at both ends, the wheel scrolls, the active tab stays in view',
        label: 'Open 10',
        show: () => Object.keys(SAMPLES).forEach((n) => openSample(n)),
      },
      {
        text: 'Window state: maximized shows the restore glyph, and unfocused dims the row',
        value: () => `${fakeWindow.maximized ? 'maximized' : 'normal'}, ${fakeWindow.focused ? 'focused' : 'unfocused'}`,
        label: 'Toggle',
        show: () => sendWindowState({ maximized: !fakeWindow.maximized }, 'toggle maximized'),
      },
    ],
  },
  {
    group: 'Window UI transport (19.4)',
    items: [
      {
        text: 'shellCall and shellReply: one callId for each call, a time limit except for native dialogs',
        value: () => `${openCalls()} open`,
        label: 'Run',
        show: () => void transportTest(),
      },
      {
        text: 'host comes first, before open: platform, file URL base, path form (19.9)',
        value: () => (ui.host ? `${TAURI ? PRESET.label : 'host only'}, ${getPathStyle()} paths` : 'none'),
        label: 'Next',
        show: () => reloadWith('platform', PRESETS[(PRESETS.indexOf(PRESET) + 1) % PRESETS.length].id),
      },
      {
        text: 'windowState: maximized, focus, title bar, button layout, accent',
        value: () => (TAURI ? `${ui.window.titleBar}, ${ui.window.maximized ? 'maximized' : 'normal'}` : 'none (the Shell draws the window)'),
        label: 'Maximize',
        show: () => void shellCall('windowCommand', { action: ui.window.maximized ? 'restore' : 'maximize' }).catch(() => undefined),
      },
      {
        text: 'tabState: the Shell owns TabInfo, the web layer owns the order (tabOrder)',
        value: () => ui.tabs.list().map((t) => t.title).join(', ') || 'none',
        label: 'Move',
        show: () => void moveLastTabFirst(),
      },
      {
        text: 'Without host (a Shell that sends no host message) the editor works unchanged, and with host only the settings popup works',
        value: () => `${SHELL_KIND} now`,
        label: 'Next shell',
        show: () => reloadWith('shell', TAURI ? 'host-only' : HOST_ONLY ? 'none' : null),
      },
    ],
  },
];

function renderDecisions() {
  if (EMBED) return;
  const box = $('decisions');
  const open = new Set([...box.querySelectorAll<HTMLDetailsElement>('details.group')].filter((d) => d.open).map((d) => d.dataset.group));
  const first = box.childElementCount === 0;
  box.textContent = '';
  for (const g of DECISIONS) {
    const d = document.createElement('details');
    d.className = 'group';
    d.dataset.group = g.group;
    d.open = first || open.has(g.group);
    const s = document.createElement('summary');
    s.textContent = g.group;
    d.appendChild(s);
    for (const item of g.items) {
      const row = document.createElement('div');
      row.className = 'decision';
      const text = document.createElement('span');
      text.className = 'text';
      text.textContent = item.text;
      row.appendChild(text);
      if (item.show) {
        const b = document.createElement('button');
        b.textContent = item.label ?? 'Show';
        b.onclick = item.show;
        row.appendChild(b);
      }
      if (item.value) {
        const v = document.createElement('span');
        v.className = 'value';
        v.textContent = item.value();
        row.appendChild(v);
      }
      d.appendChild(row);
    }
    box.appendChild(d);
  }
}

/* Theme gallery: the sample in all 8 themes and modes, as live previews. */
function openGallery() {
  const grid = $('gallery-grid');
  grid.textContent = '';
  for (const mode of ['light', 'dark'] as const) {
    for (const name of THEMES) {
      const cell = document.createElement('div');
      cell.className = 'gallery-cell';
      const frame = document.createElement('iframe');
      frame.src = `harness.html?embed=1&mode=${mode}&theme=${name}`;
      frame.title = `${name} ${mode}`;
      const label = document.createElement('label');
      label.textContent = `${name} / ${mode}`;
      cell.append(frame, label);
      grid.appendChild(cell);
    }
  }
  $('gallery').hidden = false;
}

/* Wire the panel. */
if (!EMBED) {
  $('restore-test').onclick = () => void restoreTest();
  $('ext-above').onclick = () => externalInsert('above');
  $('ext-below').onclick = () => externalInsert('below');
  $('ext-cursor').onclick = () => externalInsert('cursor');
  $('ext-delete-above').onclick = () => externalDeleteAbove();
  $('ext-stream').onclick = () => agentStream();
  $('ext-table').onclick = () => externalTableCell();
  $('new-doc').onclick = () => newUntitled();
  $('save-as').onclick = () => void saveAs();
  $('op-read').onclick = () => void request('read');
  $('op-outline').onclick = () => void request('outline');
  $('op-replace').onclick = () => void request('replace', { oldText: 'quick brown fox', newText: 'quick red fox' });
  $('op-insert').onclick = () => void request('insert', { text: '(agent text)', at: 'cursor' });
  $('op-scroll').onclick = () => void request('scrollTo', { heading: 'Tables' });
  $('op-flush').onclick = () => void request('flush');
  $('clear-log').onclick = (e) => {
    e.preventDefault();
    $('log').textContent = '';
  };
  for (const b of document.querySelectorAll<HTMLButtonElement>('#mode button')) {
    b.onclick = () => {
      setTheme(b.dataset.mode as 'light' | 'dark');
      sendTheme();
    };
  }
  $<HTMLInputElement>('narrow').onchange = (e) => setNarrow((e.target as HTMLInputElement).checked);
  $<HTMLInputElement>('spellcheck').onchange = () => {
    sendSettings();
    renderDecisions();
  };
  for (const lang of LANGUAGES) {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = lang;
    box.checked = true;
    box.onchange = () => toggleLanguage(lang);
    label.append(box, document.createTextNode(` ${lang}`));
    $('langs').appendChild(label);
  }
  for (const element of ELEMENTS) {
    const label = document.createElement('label');
    label.textContent = element;
    const select = document.createElement('select');
    select.id = `color-${element}`;
    for (const value of ['theme', ...COLORS]) select.add(new Option(value, value));
    select.onchange = () => {
      colors[element] = select.value === 'theme' ? null : select.value;
      sendSettings();
      renderDecisions();
    };
    label.appendChild(select);
    $('colors').appendChild(label);
  }
  $<HTMLTextAreaElement>('keymap').value = JSON.stringify(DEFAULT_KEYMAP);
  $('keymap-send').onclick = () => sendKeymap();
  $('keymap-reset').onclick = () => {
    $<HTMLTextAreaElement>('keymap').value = JSON.stringify(DEFAULT_KEYMAP);
    sendKeymap();
  };
  $<HTMLInputElement>('width').oninput = (e) => {
    const w = Number((e.target as HTMLInputElement).value);
    setWidth(w >= 1400 ? null : w);
  };
  $('width-full').onclick = () => setWidth(null);
  for (const b of document.querySelectorAll<HTMLButtonElement>('#view-as button')) {
    b.onclick = () => setViewMode(b.dataset.view as ViewMode);
  }
  // The Shell panel (19.7): the shell kind and the platform reload the page,
  // because `host` comes once for each connection.
  for (const b of document.querySelectorAll<HTMLButtonElement>('#shell-kind button')) {
    b.classList.toggle('active', b.dataset.shell === SHELL_KIND);
    b.onclick = () => reloadWith('shell', b.dataset.shell === 'tauri' ? null : (b.dataset.shell ?? null));
  }
  const platformSelect = $<HTMLSelectElement>('platform');
  for (const p of PRESETS) platformSelect.add(new Option(p.label, p.id, false, p.id === PRESET.id));
  platformSelect.disabled = !TAURI;
  platformSelect.onchange = () => reloadWith('platform', platformSelect.value);
  for (const box of document.querySelectorAll<HTMLInputElement>('#win-flags input')) {
    box.disabled = !TAURI;
    box.onchange = () => sendWindowState({ [box.dataset.flag!]: box.checked }, `${box.dataset.flag} ${box.checked ? 'on' : 'off'}`);
  }
  $('send-tabstate').onclick = () => tabStateSoon();
  $('open-settings').onclick = () => openSettings();
  $('transport-test').onclick = () => void transportTest();
  setupWhatsNewPanel();
  setupPanesPanel();
  onUi(() => {
    renderShellPanel();
    renderDecisions();
  });
  renderShellPanel();
  $('gallery-open').onclick = () => openGallery();
  $('gallery-close').onclick = () => {
    $('gallery').hidden = true;
    $('gallery-grid').textContent = '';
  };
  renderDecisions();
  renderSpellState();
}
document.documentElement.dataset.harnessTheme = theme;

// The harness has no Shell to serve local files. Map the image URLs of the
// Shell it plays (host only: https://file.zettelblock.local/, Tauri: 18.3.6) to the
// samples folder of the dev server.
const FILE_HOST = TAURI ? PRESET.fileUrlBase : 'https://file.zettelblock.local/';
new MutationObserver((records) => {
  for (const r of records) {
    r.addedNodes.forEach((node) => {
      if (!(node instanceof HTMLElement)) return;
      const imgs = node instanceof HTMLImageElement ? [node] : [...node.querySelectorAll('img')];
      for (const img of imgs) {
        const src = img.getAttribute('src') ?? '';
        if (!src.startsWith(FILE_HOST)) continue;
        const path = decodeURIComponent(src.slice(FILE_HOST.length));
        img.dataset.originalSrc = src;
        if (path.startsWith(SAMPLE_DIR + SEP)) img.src = '/samples/' + path.slice(SAMPLE_DIR.length + 1).split(SEP).join('/');
      }
    });
  }
}).observe(document.getElementById('app')!, { childList: true, subtree: true });

// Script access for automated checks.
(window as unknown as { harness: unknown }).harness = {
  send,
  request,
  disk,
  showDoc,
  palette: () => lastPalette,
  spell,
  openSample,
  setViewMode,
  tabModes,
  openDoc,
  order,
  askDialog,
  showUpdateState,
  askUpdatesAgain,
  sendWindowState,
  fakeWindow,
  setReleaseNotesForTest,
  ...CHECKS,
  checks: Object.keys(CHECKS).filter((name) => TAURI || EVERY_SHELL.has(name)),
};

await import('../src/main');
