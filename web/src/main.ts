// Entry point of the Editor. It keeps one Doc (EditorView) per docId and
// handles the messages from the Shell.
import 'katex/dist/katex.min.css';
import { onLanguage, resolveLanguage, setLanguage, setSystemLocale } from './i18n';
import './styles.css';
import './themes.css';
import { runOp } from './agent';
import type { EditorView } from '@codemirror/view';
import { findSelection, openFind } from './search';
import { IN_TAURI, listen, post } from './bridge';
import type { ShellMessage } from './protocol';
import { Doc, type DocHost, type ViewOptions } from './doc';
import { clockTime } from './editbar';
import { editorUi } from './editor-ui';
import { setFlashSeconds } from './flash';
import { FORMAT_ACTIONS, INLINE_FORMATS, toggleBlock, toggleInline, type BlockFormat, type FormatAction, type InlineFormat } from './format';
import { formatBar, formatBarPlugin, setFormatBarHost } from './ui/formatbar';
import { isMarkdownView } from './md/context';
import { LinkPopup } from './ui/linkpopup';
import { chordCaps } from './ui/settings/model';
import { compileKeymap, macKeys, resolveKey, type EditorAction } from './keys';
import { HistoryPopup } from './ui/history';
import { setHistoryOpener, setOutsideRunner } from './ui/historylink';
import { readPalette } from './palette';
import { applyColors, applyTheme, startTheme } from './settings';
import { onSpellChanged, onSpellResult, onSpellSuggestResult, setSpellEnabled } from './spell/spell';
import { onCaptionHover } from './ui/caption';
import { Chrome } from './ui/chrome';
import { PaneHost } from './ui/panes';
import { DialogHost } from './ui/dialog';
import { editorMenuItems, openEditorMenu, openSpellSettings, readClipboard, setEditorMenuHost } from './ui/editmenu';
import { setRenderHtmlHost } from './ui/tabstrip';
import { FirstStartBar } from './ui/firststart';
import { WhatsNewCard } from './ui/whatsnew';
import { claimContextMenu, contextMenuClaimed, menuOpen } from './widgets/menu';
import { isRegionKey, nextRegion, type Region } from './ui/regions';
import { SettingsModal } from './ui/settings/modal';
import { CloseCheck } from './ui/closecheck';
import { RecoveryActions } from './ui/recovery';
import {
  onCommand,
  onHost,
  onUi,
  onSettingsChanged,
  onShellReply,
  onTabState,
  onUpdateState,
  onWindowState,
  openCalls,
  shellCall,
  ui,
} from './ui/store';
import { ContentWidth } from './width';
import { setContentZoom, WheelZoom } from './zoom';
import { t } from './i18n';
import { installKeyboardNavigation } from './ui/keynav';

const container = document.getElementById('app') ?? document.body;
container.classList.add('zb-app');

const docs = new Map<string, Doc>();
let activeId: string | null = null;

const width = new ContentWidth({
  container,
  views: () => [...docs.values()].map((d) => d.view),
  active: () => (activeId ? docs.get(activeId)?.view ?? null : null),
});

// The panes: the Shell owns the tree, and each document lives in the body of its pane.
const panes = new PaneHost({
  container,
  docs,
  activeDoc: () => activeId,
  onFocusTab: (tabId) => {
    activeId = tabId;
    const doc = docs.get(tabId);
    if (doc) container.dataset.activeMode = doc.mode.mode;
    width.position();
  },
  onLayout: () => width.position(),
  onRowChange: () => chrome.render(),
  focusEditor: () => focusEditor(),
  rowReserve: () => chrome.rowReserve(),
});

/**
 * Switch the mode and the theme. A theme can change the font and thus the
 * line heights, so each view keeps its scroll anchor. The selection does not
 * change.
 */
function setTheme(mode: 'light' | 'dark', name: string | undefined) {
  const root = document.documentElement;
  const before = `${root.dataset.theme}/${root.dataset.themeName}`;
  const views = [...docs.values()].map((d) => d.view);
  const snapshots = views.map((v) => v.scrollSnapshot());
  const theme = applyTheme(mode, name ?? root.dataset.themeName);
  if (`${root.dataset.theme}/${theme}` === before) return;
  views.forEach((v, i) => v.dispatch({ effects: snapshots[i] }));
  width.position();
}

// Until the Shell sends `theme`: the mode and theme that <html> carries at load, else the system mode.
startTheme(window.matchMedia('(prefers-color-scheme: dark)').matches);

function show(id: string) {
  const doc = docs.get(id);
  if (!doc) return;
  activeId = id;
  // Each pane shows one document, and this one is the active one. A tab of another pane makes that pane active.
  ui.tabs.activate(id);
  panes.render();
  container.dataset.activeMode = doc.mode.mode;
  doc.show();
  // A click on a tab puts the focus in the editor. While the keys move through the tabs, the focus stays on the tab (19.2 Keyboard).
  if (!chrome.keyboardActive) doc.view.focus();
  // A hidden WebView can skip animation frames, so use a timer as well.
  requestAnimationFrame(() => width.position());
  setTimeout(() => width.position(), 50);
}

// Focus rings only after Tab (19.11).
installKeyboardNavigation();

// The settings popup (19.5). The Shell opens it with `command` (the cog, the settings chord).
const settingsModal = new SettingsModal({
  onClose: () => {
    const doc = activeId ? docs.get(activeId) : undefined;
    doc?.view.focus();
  },
});
onUi((topic, action) => {
  if (topic !== 'command') return;
  if (action === 'settings') settingsModal.toggle();
  // The macOS menu bar takes its chords before the page (18.3.8): the Shell sends the editor actions as commands.
  else if (typeof action === 'string' && EDITOR_COMMANDS.has(action)) runEditorAction(action as EditorAction);
});

const EDITOR_COMMANDS = new Set<string>([
  'find',
  'findReplace',
  'widthNarrower',
  'widthWider',
  'widthFull',
  'undoAgentChange',
  'redoAgentChange',
  'agentHistory',
  // The format actions (5.2): the macOS menu may send them as commands too.
  ...FORMAT_ACTIONS,
  'pastePlainText',
  'toggleLineNumbers',
  'toggleWordCount',
]);

/** The view options of every tab (5). */
let viewOptions: ViewOptions = { lineNumbers: false, wordCount: false, renderHtml: true };

/** The view options (5) from the settings: line numbers and the word count bar, both off by default. */
function applyViewOptions() {
  const s = ui.settings;
  // Render HTML (5.1) is on unless the setting says off. A tab with its own choice keeps it.
  const next = { lineNumbers: s?.lineNumbers === true, wordCount: s?.wordCount === true, renderHtml: s?.renderHtml !== false };
  if (next.lineNumbers === viewOptions.lineNumbers && next.wordCount === viewOptions.wordCount && next.renderHtml === viewOptions.renderHtml) return;
  viewOptions = next;
  for (const doc of docs.values()) doc.applyOptions();
}

/**
 * Show or hide line numbers or the word count (13.1): the page changes the setting, and the Shell
 * sends it back to every window. A Shell without the setting gets no call.
 */
function toggleViewOption(key: 'lineNumbers' | 'wordCount') {
  const value = ui.settings?.[key];
  if (typeof value !== 'boolean') return;
  void shellCall('updateSettings', { [key]: !value }).catch((e) => console.warn(`[zettelblock] ${key} failed`, e));
}

/** An editor action of 13.1, from its chord or from a Shell command (the macOS menu). */
function runEditorAction(action: EditorAction) {
  if (settingsModal.isOpen || historyPopup.isOpen || whatsNew.isModal) return;
  const doc = activeId ? docs.get(activeId) : undefined;
  if (action === 'find' || action === 'findReplace') {
    if (doc) openFind(doc.view, action === 'findReplace');
  } else if (action === 'undoAgentChange' || action === 'redoAgentChange') {
    if (doc) runOutside(doc, action === 'undoAgentChange' ? 'undo' : 'redo');
  } else if (action === 'agentHistory') {
    if (doc) historyPopup.open(doc);
  } else if (FORMAT_ACTIONS.has(action)) {
    if (doc) runFormat(doc, action as FormatAction);
  } else if (action === 'widthNarrower' || action === 'widthWider' || action === 'widthFull') {
    width.runAction(action);
  } else if (action === 'pastePlainText') {
    if (doc) pastePlain(doc.view);
  } else if (action === 'toggleLineNumbers') {
    toggleViewOption('lineNumbers');
  } else if (action === 'toggleWordCount') {
    toggleViewOption('wordCount');
  }
}

/**
 * Paste as plain text (19.6): only the text of the clipboard. A normal paste turns formatted text into
 * markdown (md/paste.ts), but this one never does.
 */
function pastePlain(view: EditorView) {
  if (view.state.readOnly) return;
  view.focus();
  void readClipboard()
    .then((text) => {
      if (text) view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true });
    })
    .catch((e) => console.warn('[zettelblock] paste as plain text failed', e));
}

const linkPopup = new LinkPopup();

// The Render HTML switch in the tab menu (5.1): a tab keeps its own choice from then on.
setRenderHtmlHost({
  get: (tabId) => docs.get(tabId)?.renderHtml ?? viewOptions.renderHtml,
  set: (tabId, on) => docs.get(tabId)?.setRenderHtml(on),
});

setEditorMenuHost({
  editLink: (view) => {
    formatBar.hide();
    linkPopup.open(view, true);
  },
  findSelection: (view) => findSelection(view),
  pastePlain: (view) => pastePlain(view),
  openSpellSettings: () => void settingsModal.open('spell'),
});

/** The chord of an editor action as the user reads it, for menus and the toolbar. */
function actionHint(action: string): string | null {
  for (const [chord, a] of keymap.editor) if (a === action) return chordCaps(chord).join('+');
  return null;
}

setFormatBarHost({
  run: (view, action) => {
    const doc = [...docs.values()].find((d) => d.view === view);
    if (doc) runFormat(doc, action);
  },
  isMarkdown: (view) => isMarkdownView(view),
  enabled: () => ui.settings?.formatToolbar !== false,
  hint: (action) => actionHint(action),
  busy: () => linkPopup.isOpen || menuOpen(),
});

/** A format action (5.2) on the active tab. In plain text and table views it does nothing. */
function runFormat(doc: Doc, action: FormatAction) {
  if (doc.mode.mode !== 'markdown') return;
  const view = doc.view;
  if (action === 'link') {
    formatBar.hide();
    linkPopup.open(view);
    return;
  }
  const spec = (INLINE_FORMATS as readonly string[]).includes(action) ? toggleInline(view.state, action as InlineFormat) : toggleBlock(view.state, action as BlockFormat);
  if (spec) view.dispatch(spec);
  view.focus();
}

/* Undo agent change and the History list (ARCHITECTURE.md 3.5). Only the user starts them, never an agent command. */

const historyPopup = new HistoryPopup({
  onClose: (doc, restored) => {
    if (restored) doc.showBarNote(t('editor.main.restored_text', { time: clockTime(restored.start), undoKey: macKeys() ? 'Cmd+Z' : 'Ctrl+Z' }));
    if (doc.id === activeId) doc.view.focus();
  },
});

function runOutside(doc: Doc, which: 'undo' | 'redo') {
  const result = doc.runOutsideStep(which);
  if (result.ok) {
    const what = result.step.kind === 'agent' ? t('editor.main.agent_change') : t('editor.main.change_on_disk');
    doc.showBarNote(which === 'undo' ? t('editor.main.took_back_the_x_from', { what, time: clockTime(result.step.time) }) : t('editor.main.did_the_x_from_x', { what, time: clockTime(result.step.time) }));
  } else if (result.reason === 'none') {
    doc.showBarNote(which === 'undo' ? t('editor.main.no_agent_change_to_undo') : t('editor.main.no_agent_change_to_redo'));
  } else {
    historyPopup.open(
      doc,
      // One whole sentence for each case, so each language keeps its own word order.
      t(`editor.main.${result.step?.kind === 'external' ? 'disk' : 'agent'}_change_cannot_${which}`, {
        time: result.step ? clockTime(result.step.time) : t('editor.main.before'),
      }),
    );
  }
}

setHistoryOpener((docId) => {
  const doc = docs.get(docId);
  if (doc) historyPopup.open(doc);
});
setOutsideRunner(
  (docId, which) => {
    const doc = docs.get(docId);
    if (doc) runOutside(doc, which);
  },
  (docId, which) => {
    const step = docs.get(docId)?.outsideStep(which);
    return !!step && (step.ok || step.reason === 'conflict');
  },
);

// The web dialogs (19.6). Made before the key handler below, so a dialog gets the keys first.
const dialogs = new DialogHost();
// The dialog of a close that found a change on disk first (3.3).
const closeCheck = new CloseCheck(dialogs, {
  close: (docId) => void shellCall('closeTab', { tabId: docId }).catch((err: unknown) => console.warn('[zettelblock] closeTab failed', err)),
  show: (docId) => panes.activateTab(docId),
});
// The dialogs and calls of the recovery bar (3.2).
const recovery = new RecoveryActions(dialogs);

// The chrome row (19.2, 19.3). It shows after the first windowState. A Shell that draws its own window sends none.
const chrome = new Chrome({ container, toggleSettings: () => settingsModal.toggle(), focusEditor: () => focusEditor(), panes });

function focusEditor(): boolean {
  const doc = activeId ? docs.get(activeId) : undefined;
  doc?.view.focus();
  return !!doc;
}

// F6 and Shift+F6 move the focus between the regions of the window (19.2 Keyboard).
function moveRegion(back: boolean): boolean {
  const available = new Set<Region>();
  if (chrome.active) available.add('tabs');
  if (activeId && docs.has(activeId)) available.add('editor');
  if (firstStart.isShown) available.add('firststart');
  if (whatsNew.isShown) available.add('whatsnew');
  const focused = document.activeElement;
  const current: Region | null = chrome.contains(focused)
    ? 'tabs'
    : firstStart.el.contains(focused)
      ? 'firststart'
      : whatsNew.el.contains(focused)
        ? 'whatsnew'
        : container.contains(focused)
          ? 'editor'
          : null;
  const target = nextRegion(available, current, back);
  if (target === 'tabs') return chrome.focusStrip();
  if (target === 'firststart') return firstStart.focus();
  if (target === 'whatsnew') return whatsNew.focus();
  if (target === 'editor') return focusEditor();
  return false;
}

// The first-start question about updates (19.5). It shows while updateMode is null, and never when the Shell has no updater.
const firstStart = new FirstStartBar({
  container,
  onClose: () => {
    const doc = activeId ? docs.get(activeId) : undefined;
    doc?.view.focus();
  },
  onHidden: () => whatsNew.check(),
});

// The What's new card (19.5): on the first start after an update. It waits while the first-start card shows.
const whatsNew = new WhatsNewCard({
  container,
  onClose: () => {
    const doc = activeId ? docs.get(activeId) : undefined;
    doc?.view.focus();
  },
  blocked: () => firstStart.isShown,
  frame: chrome,
});

/** What every document gets from the page (DocHost): the view options, the window UI and the callbacks. */
const docHost: DocHost = {
  get options() {
    return viewOptions;
  },
  get writeAcks() {
    return ui.host?.writeAcks === true;
  },
  extensions: [
    formatBarPlugin,
    editorUi.of({
      openMenu: (view, x, y) => openEditorMenu(view, x, y),
      menuItems: (view, x, y) => editorMenuItems(view, x, y),
      openSpellSettings: () => openSpellSettings(),
      hideFormatBar: () => formatBar.hide(),
    }),
  ],
  geometryChanged: (doc) => {
    if (doc.id === activeId) width.position();
    formatBar.follow(doc.view);
  },
  undoOutside: (doc) => runOutside(doc, 'undo'),
  showHistory: (doc) => historyPopup.open(doc),
  // The dot on a tab that does not show: else an agent edit there goes unnoticed.
  agentChanged: (doc) => {
    if (!panes.isOnScreen(doc.id) && ui.tabs.markChanged(doc.id)) panes.refresh();
    closeCheck.refresh(doc);
  },
  recoveryAction: (doc, action) => recovery.run(doc, action),
};

function handle(msg: ShellMessage) {
  switch (msg.type) {
    // The window UI messages (19.4). A Shell that draws its own window sends none of them.
    case 'host':
      // Once, before the first document. The image URLs need the base and the path form of the Shell.
      onHost(msg);
      return;
    case 'windowState':
      onWindowState(msg);
      return;
    case 'tabState':
      onTabState(msg);
      return;
    case 'settingsChanged':
      onSettingsChanged(msg);
      return;
    case 'updateState':
      onUpdateState(msg);
      return;
    case 'command':
      onCommand(msg);
      return;
    case 'shellReply':
      onShellReply(msg);
      return;
    case 'dialog':
      dialogs.onMessage(msg);
      return;
    case 'captionHover':
      onCaptionHover(msg);
      return;
    case 'fileDrag':
      if (msg.phase === 'over' && msg.x !== undefined && msg.y !== undefined) panes.fileDragOver(msg.x, msg.y);
      else if (msg.phase === 'leave') panes.fileDragEnd();
      else if (msg.phase === 'drop' && msg.dropId) {
        void shellCall('fileDropPlace', { dropId: msg.dropId, ...panes.fileDropPlace(msg.x, msg.y) }).catch((e) => console.warn('[zettelblock] fileDropPlace failed', e));
      }
      return;
    case 'open': {
      const existing = docs.get(msg.docId);
      if (existing) {
        existing.path = msg.path;
        existing.dir = msg.dir;
        existing.external(msg.text, msg.version, null);
        if (msg.mode !== undefined) existing.setMode(msg);
        if (msg.recovery) existing.offerRecovery(msg.recovery);
        return;
      }
      const doc = new Doc(msg.docId, msg.text, msg.path, msg.dir, panes.defaultBody, docHost, msg.viewState, msg, msg.version);
      docs.set(msg.docId, doc);
      if (msg.recovery) doc.offerRecovery(msg.recovery);
      return;
    }
    case 'recoveryDone':
      docs.get(msg.docId)?.endRecovery();
      // A dialog about edits that the Shell has dropped is out of date.
      recovery.forget(msg.docId);
      return;
    case 'mode': {
      const doc = docs.get(msg.docId);
      if (!doc) return;
      doc.setMode(msg);
      if (msg.docId === activeId) {
        container.dataset.activeMode = doc.mode.mode;
        width.position();
      }
      return;
    }
    case 'show':
      show(msg.docId);
      return;
    case 'close': {
      const doc = docs.get(msg.docId);
      if (!doc) return;
      // The dialogs about this tab are out of date.
      closeCheck.forget(msg.docId);
      recovery.forget(msg.docId);
      doc.destroy();
      docs.delete(msg.docId);
      if (activeId === msg.docId) {
        activeId = null;
        width.position();
      }
      return;
    }
    case 'external': {
      const doc = docs.get(msg.docId);
      if (!doc) return;
      const before = doc.text;
      const { conflicts } = doc.external(msg.text, msg.version, msg.ackSeq);
      if (msg.reason === 'close') closeCheck.ask(doc, before, conflicts);
      else closeCheck.refresh(doc);
      return;
    }
    // The Shell confirms or fails the write of a `changed`.
    case 'written':
      docs.get(msg.docId)?.written(msg.seq);
      return;
    case 'writeFailed':
      // A write without a seq (an untitled tab) waits for no answer, so its failure changes nothing here.
      if (msg.seq !== null) docs.get(msg.docId)?.writeFailed(msg.seq);
      return;
    case 'saved':
      docs.get(msg.docId)?.saved(msg.path, msg.dir);
      return;
    case 'theme':
      setTheme(msg.mode, msg.name);
      return;
    case 'settings': {
      const views = [...docs.values()].map((d) => d.view);
      const snapshots = views.map((v) => v.scrollSnapshot());
      if (typeof msg.spellcheck === 'boolean') setSpellEnabled(msg.spellcheck);
      if (msg.colors !== undefined) applyColors(msg.colors);
      setFlashSeconds(msg.flashSeconds);
      const zoomed = setContentZoom(msg.zoom);
      views.forEach((v, i) => v.dispatch({ effects: snapshots[i] }));
      if (zoomed) width.position();
      return;
    }
    case 'keymap':
      keymap = compileKeymap(msg);
      keymapFromShell = true;
      return;
    case 'spellResult':
      onSpellResult(msg.reqId, msg.results);
      return;
    case 'spellSuggestResult':
      onSpellSuggestResult(msg.reqId, msg.suggestions);
      return;
    case 'spellChanged':
      onSpellChanged();
      return;
    case 'layout':
      width.set(msg.contentWidth, false);
      return;
    case 'request': {
      const doc = docs.get(msg.docId);
      try {
        if (!doc) throw new Error(`No document with docId "${msg.docId}"`);
        const result = runOp(doc, msg.op, msg.args ?? {});
        post({ type: 'response', reqId: msg.reqId, result });
      } catch (e) {
        post({ type: 'response', reqId: msg.reqId, error: e instanceof Error ? e.message : String(e) });
      }
      return;
    }
  }
}

// Key chords (ARCHITECTURE.md 13). The capture phase runs before CodeMirror.
// The defaults apply until the Shell sends `keymap`.
let keymap = compileKeymap(null);
let keymapFromShell = false;
// On macOS the defaults use cmd (18.3.8): compile them again once `host` tells the platform.
onUi((topic) => {
  if (topic === 'host' && !keymapFromShell) keymap = compileKeymap(null);
  // A Shell that sends no flashSeconds in "settings" still sends it in settingsChanged (3.5).
  if (topic === 'settings') {
    setFlashSeconds(ui.settings?.flashSeconds);
    applyZoom(ui.settings?.zoom);
    applyViewOptions();
  }
  // The UI language: the setting, else the language of the system. Times and dates take the system's locale where
  // its language is the UI language.
  if (topic === 'settings' || topic === 'host') {
    const setting = ui.settings?.language;
    setSystemLocale(ui.host?.locale ?? null);
    setLanguage(resolveLanguage(setting, ui.host?.locale ?? navigator.language));
  }
});
// A new UI language redraws the open popup and the tab strip. Menus and dialogs build their texts when they open.
onLanguage(() => {
  settingsModal.render();
  chrome.render();
  formatBar.reset();
});
window.addEventListener(
  'keydown',
  (e) => {
    // The settings popup handles its own keys (Esc, the recorder, the settings chord).
    // The What's new modal (19.5) handles its own keys too (Esc, Tab).
    if (e.isComposing || settingsModal.isOpen || historyPopup.isOpen || whatsNew.isModal) return;
    // F6 moves between the regions, but not while a dialog or a menu holds the focus.
    if (isRegionKey(e) && !dialogs.isOpen && !menuOpen()) {
      if (moveRegion(e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    // With the chrome row, the web layer owns the tab chords and the settings chord (19.4 Keys).
    if (chrome.handleKey(e)) return;
    const hit = resolveKey(e, keymap);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    const doc = activeId ? docs.get(activeId) : undefined;
    if (hit.kind === 'editor') {
      runEditorAction(hit.action);
      return;
    }
    // The Editor does not know which chord is "save", so it sends a pending
    // autosave before every Shell chord. Thus the Shell saves the current text.
    doc?.flush();
    post({ type: 'shortcut', key: hit.chord });
  },
  true,
);

// The editor context menu (19.6). The table and spelling menus handle their own
// right-clicks first. Without the chrome row, the native menu stays.
// Not `defaultPrevented`: a release build of the Tauri shell prevents every contextmenu event first.
container.addEventListener('contextmenu', (e) => {
  if (!(ui.chromeActive || ui.host?.editorMenu) || contextMenuClaimed(e) || !(e.target instanceof Node)) return;
  const doc = [...docs.values()].find((d) => d.view.dom.contains(e.target as Node));
  if (!doc) return;
  claimContextMenu(e);
  // The format toolbar never sits over the menu (it also stays hidden while a menu is open).
  formatBar.hide();
  openEditorMenu(doc.view, e.clientX, e.clientY);
});

/** A new content zoom (11.3): each view keeps its top line, and the width handles follow the column. */
function applyZoom(zoom: unknown) {
  const views = [...docs.values()].map((d) => d.view);
  const snapshots = views.map((v) => v.scrollSnapshot());
  if (!setContentZoom(zoom)) return;
  views.forEach((v, i) => v.dispatch({ effects: snapshots[i] }));
  width.position();
}

// Ctrl+wheel zoom (11.3). The Shell changes the setting and sends it back in "settings".
const wheelZoom = new WheelZoom();
window.addEventListener(
  'wheel',
  (e) => {
    if (!e.ctrlKey || !(e.target instanceof Node) || !container.contains(e.target)) return;
    e.preventDefault();
    const step = wheelZoom.feed(e.deltaY, e.deltaMode, e.timeStamp);
    if (step !== 0) post({ type: 'zoom', step });
  },
  { capture: true, passive: false },
);

// Access for the hosts around the page and for the tests: the harness page (development), any page outside
// the Tauri app, and the tests of the app, which always run a named instance (ZETTELBLOCK_INSTANCE, the `instance` of the host
// message). A normal start of the app has no instance, so the app of a user never has this object.
const exposeForTests = () => {
  (window as unknown as { zettelblock: unknown }).zettelblock = { docs, active: () => (activeId ? docs.get(activeId) : null), width, panes, ui, shellCall, openCalls, settings: settingsModal, chrome, firstStart, whatsNew, dialogs, formatBar, linkPopup };
};
if (import.meta.env.DEV || !IN_TAURI) exposeForTests();
else {
  const stop = onUi((topic) => {
    if (topic !== 'host' || !ui.host?.instance) return;
    exposeForTests();
    stop();
  });
}

listen(handle);
post({ type: 'ready' });
// The Shell colors its own chrome from the theme colors in the CSS.
post(readPalette());
