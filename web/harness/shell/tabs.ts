// The documents and tabs of the fake Shell: open, show and close, the view modes, the pane tree, and the tabState
// message that reports them to the page.
import { EditorView } from '@codemirror/view';
import appLog from '../../samples/app.log?raw';
import configJson from '../../samples/config.json?raw';
import configToml from '../../samples/config.toml?raw';
import dataTsv from '../../samples/data.tsv?raw';
import feedXml from '../../samples/feed.xml?raw';
import notesTxt from '../../samples/notes.txt?raw';
import peopleCsv from '../../samples/people.csv?raw';
import preiseCsv from '../../samples/preise.csv?raw';
import settingsYaml from '../../samples/settings.yaml?raw';
import setupIni from '../../samples/setup.ini?raw';
import { defaultMode, fileTypeOf, TABLE_LIMIT_CHARS, type ViewMode } from '../../src/modes';
import { flatTabs, moveTab, paneById, paneOfTab, panesOf, removeTab, type PaneNode, type PaneSide } from '../../src/panes';
import { baseName, dirOf, SAMPLE_DIR, samplePath, TAURI } from '../env';
import { frames, pace, until } from '../kit';
import { redraw } from './redraw';
import {
  active,
  closedTabs,
  dirty,
  disk,
  fakePaneId,
  fakeRecovery,
  fakeTree,
  nextFakeId,
  order,
  paths,
  setActive,
  setFakePaneId,
  setFakeTree,
  tabModes,
  type TabMode,
} from './state';
import { delivered, request, send } from './transport';
import { askDialog } from './window';

/* Access to the editor internals, for the measurements and the demos. */
interface DebugDoc {
  view: EditorView;
}
interface Debug {
  docs: Map<string, DebugDoc>;
  width: { runAction(a: 'widthNarrower' | 'widthWider' | 'widthFull'): void };
}
export const debug = () => (window as unknown as { zettelblock: Debug }).zettelblock;
/** The editor view of the tab that shows. */
export function view(): EditorView {
  return debug().docs.get(active)!.view;
}

/* View modes (ARCHITECTURE.md 17). The fake Shell decides the mode like the
   real one: the default of the extension, a stored choice, and the size limit. */

/** Apply the table size limit (17.4) to a requested mode. */
function decideMode(docId: string, requested: ViewMode): TabMode {
  const fileType = fileTypeOf(paths.get(docId) ?? null);
  const tooLarge = requested === 'table' && (disk.get(docId) ?? '').length > TABLE_LIMIT_CHARS;
  return { mode: tooLarge ? 'plain' : requested, fileType, tooLarge };
}

/** The "View as" item of the tab context menu: send `mode` (17.6). */
export function setViewMode(mode: ViewMode, docId = active) {
  const m = decideMode(docId, mode);
  tabModes.set(docId, m);
  send({ type: 'mode', docId, ...m });
  tabStateSoon();
  redraw.tabs();
  redraw.viewAs();
  redraw.decisions();
}

export const SAMPLES: Record<string, string> = {
  'notes.txt': notesTxt,
  'app.log': appLog,
  'config.json': configJson,
  'settings.yaml': settingsYaml,
  'config.toml': configToml,
  'setup.ini': setupIni,
  'feed.xml': feedXml,
  'people.csv': peopleCsv,
  'preise.csv': preiseCsv,
  'data.tsv': dataTsv,
};

/** Open a sample file in its own tab (or show its tab), then run `then` on its view. */
export function openSample(name: string, then?: (v: EditorView) => void, mode?: ViewMode) {
  if (!order.includes(name)) openDoc(name, SAMPLES[name] ?? '', samplePath(name), mode);
  showDoc(name);
  if (then) setTimeout(() => then(view()), 60);
}

/**
 * Offer the kept edits of an open tab, as the Shell does when it opens a file that has some (3.2): an `open` of the
 * same tab with `recovery`. The page shows the file text and the recovery bar.
 */
export function offerRecovery(docId: string, recovery: { text: string; cause: 'changedOnDisk' | 'writeFailed' | 'fileDeleted' | null }) {
  fakeRecovery.offers.set(docId, recovery);
  const path = paths.get(docId) ?? null;
  send({ type: 'open', docId, text: disk.get(docId) ?? '', path, dir: dirOf(path), ...tabModes.get(docId), recovery });
}

/** Show the sample document, and scroll it so that a text sits near the top. With `select`, select that text. */
export function scrollToText(text: string, select = false) {
  showDoc('sample');
  setTimeout(() => {
    const v = view();
    const pos = v.state.doc.toString().indexOf(text);
    if (pos < 0) return;
    v.dispatch({
      selection: select ? { anchor: pos, head: pos + text.length } : undefined,
      effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 80 }),
    });
    if (select) v.focus();
  }, 30);
}

/** Open a tab. With `viewState`, the open carries the scroll position and the cursor that the Shell stored (15). */
export function openDoc(docId: string, text: string, path: string | null, mode?: ViewMode, viewState?: unknown) {
  disk.set(docId, text);
  paths.set(docId, path);
  order.push(docId);
  const dir = dirOf(path);
  const m = decideMode(docId, mode ?? defaultMode(fileTypeOf(path)));
  tabModes.set(docId, m);
  send({ type: 'open', docId, text, path, dir, ...m, ...(viewState === undefined ? {} : { viewState }) });
  tabStateSoon();
  redraw.tabs();
}

export function showDoc(docId: string | undefined) {
  if (!docId) return;
  setActive(docId);
  send({ type: 'show', docId });
  tabStateSoon();
  redraw.tabs();
  redraw.viewAs();
}

/** Close a tab like the Shell: the editor drops the view, and the next tab shows. */
export function closeDoc(docId: string) {
  const at = order.indexOf(docId);
  if (at < 0) return;
  closedTabs.push({ docId, text: disk.get(docId) ?? '', path: paths.get(docId) ?? null, mode: tabModes.get(docId)?.mode });
  send({ type: 'close', docId });
  // Closing a tab shows its neighbor in the same pane.
  const sibling = removeTab(fakeTree, docId);
  const paneTabs = paneOfTab(fakeTree, docId)?.tabIds ?? [];
  const neighbor = paneTabs.length > 1 ? paneTabs[Math.min(paneTabs.indexOf(docId) + 1, paneTabs.length - 1)] : undefined;
  const inPane = neighbor === docId ? paneTabs[paneTabs.indexOf(docId) - 1] : neighbor;
  setFakeTree(sibling ?? fakeTree);
  order.splice(at, 1);
  disk.delete(docId);
  paths.delete(docId);
  tabModes.delete(docId);
  dirty.delete(docId);
  if (active === docId) {
    setActive('');
    showDoc(inPane ?? order[Math.min(at, order.length - 1)]);
  }
  tabStateSoon();
  redraw.tabs();
}

let untitledCounter = 1;

export function newUntitled() {
  const id = `untitled-${untitledCounter++}`;
  openDoc(id, '', null);
  showDoc(id);
}

export async function saveAs() {
  const res = await request('read');
  const text = (res.result as { text: string }).text;
  const path = samplePath(`${active}.md`);
  disk.set(active, text);
  paths.set(active, path);
  send({ type: 'saved', docId: active, path, dir: SAMPLE_DIR });
  tabStateSoon();
}

let tabStateQueued = false;
/** Send one `tabState` after the current messages, also after a burst of changes. */
export function tabStateSoon() {
  if (!TAURI || tabStateQueued) return;
  tabStateQueued = true;
  setTimeout(() => {
    tabStateQueued = false;
    syncFakeTree();
    send({ type: 'tabState', tabs: order.map(tabInfo), activeTabId: active || null, layout: fakeTree });
  }, 0);
}

/**
 * True when the page has every message of the fake Shell and no tabState waits to go out. A check waits for this
 * before it reads the page's tabs, so that a late tabState cannot change them after the read.
 */
export const settled = () => delivered() && !tabStateQueued;

/**
 * Wait until the fake Shell has settled and `ok` holds, then let the page draw two frames. When the page sent
 * something new meanwhile (a request, a change), wait for its answers too. Returns false after `ms` without that.
 */
export async function settle(ok: () => boolean = () => true, ms = 3000): Promise<boolean> {
  const end = performance.now() + ms;
  for (;;) {
    if (!(await until(() => settled() && ok(), Math.max(0, end - performance.now())))) return false;
    await frames(2);
    if (settled() && ok()) return true;
  }
}

const FAKE_MOVE_IDS = { pane: () => `pane-${nextFakeId()}`, split: () => `split-${nextFakeId()}` };

/** Closed tabs leave the tree, a new tab joins the active pane, and the active tab shows in its pane. */
export function syncFakeTree() {
  let tree: PaneNode | null = fakeTree;
  for (const id of flatTabs(fakeTree)) if (!order.includes(id)) tree = tree && removeTab(tree, id);
  const root: PaneNode = tree ?? { type: 'pane', id: `pane-${nextFakeId()}`, tabIds: [], showing: null };
  const focus = paneById(root, fakePaneId) ?? panesOf(root)[0];
  order.forEach((id, i) => {
    if (paneOfTab(root, id)) return;
    const after = focus.tabIds.indexOf(order[i - 1]);
    focus.tabIds.splice(after >= 0 ? after + 1 : focus.tabIds.length, 0, id);
    focus.showing ??= id;
  });
  for (const pane of panesOf(root)) if (!pane.showing || !pane.tabIds.includes(pane.showing)) pane.showing = pane.tabIds[0] ?? null;
  const current = active ? paneOfTab(root, active) : undefined;
  if (current) {
    current.showing = active;
    setFakePaneId(current.id);
  }
  setFakeTree(root);
  order.splice(0, order.length, ...flatTabs(root));
}

/** The moves of the page, as the Shell takes them. */
export function fakeMove(tabId: string, paneId: string, side: PaneSide | null, index: number | undefined) {
  syncFakeTree();
  const next = moveTab(fakeTree, tabId, paneId, side, index, FAKE_MOVE_IDS);
  if (!next) throw new Error('No room: the limit is 3 panes across and 3 down.');
  setFakeTree(next);
  order.splice(0, order.length, ...flatTabs(next));
  showDoc(tabId);
}

export function resetFakePanes() {
  syncFakeTree();
  const tabs = flatTabs(fakeTree);
  setFakeTree({ type: 'pane', id: 'pane-1', tabIds: tabs, showing: active || tabs[0] });
  setFakePaneId('pane-1');
  tabStateSoon();
}

/** A file dragged in from outside, along a path over the window (the real drag needs the Shell's events). */
let fakeDropCount = 0;
export const fakeDrops = new Map<string, string>();
export async function simulateFileDrag(points: readonly (readonly [number, number])[], stepMs: number): Promise<string> {
  for (const [x, y] of points) {
    send({ type: 'fileDrag', phase: 'over', x, y });
    // The speed of the drag: the time between two points of the path.
    await pace(stepMs);
  }
  const dropId = `drop-${++fakeDropCount}`;
  fakeDrops.set(dropId, `Dropped ${fakeDropCount}.md`);
  const [x, y] = points[points.length - 1];
  send({ type: 'fileDrag', phase: 'drop', x, y, dropId });
  return dropId;
}

export function tabInfo(docId: string) {
  const path = paths.get(docId) ?? null;
  const m = tabModes.get(docId);
  return {
    tabId: docId,
    path,
    title: path ? baseName(path) : 'Untitled',
    dirty: dirty.has(docId),
    active: docId === active,
    deletedOnDisk: false,
    mode: m?.mode ?? 'markdown',
    tooLarge: m?.tooLarge ?? false,
  };
}

export function needTab(tabId: unknown): string {
  const id = tabId === undefined || tabId === null ? active : tabId;
  if (typeof id !== 'string' || !order.includes(id)) throw new Error(`No tab with tabId "${String(id)}".`);
  return id;
}

/** An interactive close (Ctrl+W, the close button): an untitled tab with text asks first. */
export async function closeWithQuestion(id: string): Promise<{ ok: boolean }> {
  // Like the Shell: an untitled tab sends no `changed`, so read its text first.
  const text = paths.get(id) === null ? String(((await request('read', {}, id)).result as { text?: string } | undefined)?.text ?? '') : '';
  if (TAURI && paths.get(id) === null && text !== '') {
    const choice = await askDialog({ kind: 'unsavedClose', name: tabInfo(id).title });
    if (choice === 'cancel') return { ok: false };
    if (choice === 'save') {
      // The real Shell shows the native save dialog here.
      const path = samplePath(`${id}.md`);
      paths.set(id, path);
      send({ type: 'saved', docId: id, path, dir: SAMPLE_DIR });
    }
  }
  closeDoc(id);
  return { ok: true };
}
