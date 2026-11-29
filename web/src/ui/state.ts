// The state of the window UI that the Shell sends (ARCHITECTURE.md 19.4):
// `host`, `windowState`, `tabState`, `settingsChanged`, and `updateState`.
// The parsers accept only known values, so a wrong field from a Shell keeps
// the last good value. This module has no DOM code: main.ts applies it.
import { isViewMode } from '../modes';
import { flatTabs, paneById, paneOfTab, panesOf, parseLayout, removeTab, type PaneNode } from '../panes';
import { t } from '../i18n';

export type Platform = 'windows' | 'macos' | 'linux';

export interface HostInfo {
  platform: Platform;
  version: string | null;
  /** The base URL of local files (18.3.6). Null keeps the default base of paths.ts. */
  fileUrlBase: string | null;
  /** ZETTELBLOCK_INSTANCE of the Shell, for example `dev`. Null for the normal app. */
  instance: string | null;
  /** The language of the system, for example "de-DE". Null when the Shell does not send it. */
  locale: string | null;
  /** The sections of the settings popup that the host shows. Null: all. */
  settingsSections: string[] | null;
  /**
   * True: the page opens its editor menu on a right-click (19.6) without the chrome row.
   * With the chrome row the menu is always on.
   */
  editorMenu: boolean;
  /**
   * The version that ran before, on the first start after an update, or null on an install and on every
   * later start. The Shell keeps the last run version in its own state.
   */
  updatedFrom: string | null;
  /**
   * True: the Shell confirms each write of a file tab with `written` or `writeFailed`, and numbers its `external`
   * messages. False: a host without write acks, and the page counts a sent `changed` as saved.
   */
  writeAcks: boolean;
  /**
   * The version of the last privacy note that the user closed or opened (19.5). On an install, it is the
   * installed version. Undefined when the Shell does not keep it: then the note shows once, after the update.
   */
  privacyNoticeSeen?: string;
}

export type ButtonName = 'minimize' | 'maximize' | 'close';
export type ButtonStyle = 'windows' | 'yaru' | 'breeze' | 'neutral';

export interface ButtonLayout {
  side: 'left' | 'right';
  /** The buttons in their order from left to right. */
  buttons: ButtonName[];
  style: ButtonStyle;
}

export interface WindowState {
  maximized: boolean;
  fullscreen: boolean;
  focused: boolean;
  /** Linux: the window manager tiles the window (square corners). */
  tiled: boolean;
  /** `system`: the window manager draws the title bar (Linux setting `systemTitleBar`). */
  titleBar: 'custom' | 'system';
  /** The room for the macOS traffic lights, in px. */
  insetLeft: number;
  /** Null on macOS and with the system title bar. */
  buttonLayout: ButtonLayout | null;
  /** What a double-click on the drag area does. */
  doubleClick: 'maximize' | 'minimize' | 'menu' | 'none';
  accentColor: string | null;
  /** Linux: the window manager gives no resize edges, so the page draws them (19.3). */
  edgeResize: boolean;
}

export type { TabInfo } from '../protocol';
import type { TabInfo } from '../protocol';

export interface TabState {
  tabs: TabInfo[];
  activeTabId: string | null;
  /** The pane tree of the Shell. None: one pane with all tabs. */
  layout?: PaneNode;
}

export type { UpdateMode } from '../settings-types';
import type { UpdateMode } from '../settings-types';
export type UpdatePhase = 'idle' | 'checking' | 'upToDate' | 'available' | 'downloading' | 'ready' | 'error';
export type UpdateErrorCode = 'unreachable' | 'noUpdate' | 'badSignature' | 'failed';
export const UPDATE_ERROR_CODES: readonly UpdateErrorCode[] = ['unreachable', 'noUpdate', 'badSignature', 'failed'];

export interface UpdateState {
  /** Null before the first-start question (19.5). */
  mode: UpdateMode | null;
  state: UpdatePhase;
  current: string | null;
  version: string | null;
  /** The English release notes of the new version (`notes` in latest.json, 18.8). */
  notes: string | null;
  /** The German release notes (`notes_de` in latest.json). Null: Settings shows the English notes. */
  notesDe: string | null;
  progress: number | null;
  /** The Shell's English text, the fallback for an unknown code. */
  error: string | null;
  /** What went wrong, for the catalog text. Null without an error or for an unknown code. */
  errorCode: UpdateErrorCode | null;
  lastCheck: string | null;
  canInstall: boolean;
  downloadUrl: string | null;
}

export const DEFAULT_WINDOW_STATE: WindowState = {
  maximized: false,
  fullscreen: false,
  focused: true,
  tiled: false,
  titleBar: 'custom',
  insetLeft: 0,
  buttonLayout: null,
  doubleClick: 'maximize',
  accentColor: null,
  edgeResize: false,
};

type Obj = Record<string, unknown>;

const PLATFORMS: readonly Platform[] = ['windows', 'macos', 'linux'];
const BUTTONS: readonly ButtonName[] = ['minimize', 'maximize', 'close'];
const STYLES: readonly ButtonStyle[] = ['windows', 'yaru', 'breeze', 'neutral'];
const DOUBLE_CLICK: readonly WindowState['doubleClick'][] = ['maximize', 'minimize', 'menu', 'none'];
const UPDATE_MODES: readonly UpdateMode[] = ['manual', 'notify', 'automatic'];
const UPDATE_PHASES: readonly UpdatePhase[] = ['idle', 'checking', 'upToDate', 'available', 'downloading', 'ready', 'error'];

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
const textOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const COLOR = /^#[0-9a-f]{6}$/i;

/** The `host` message, or null when the platform is not known. */
export function parseHost(msg: unknown): HostInfo | null {
  if (!isObj(msg) || !oneOf(PLATFORMS, msg.platform)) return null;
  return {
    platform: msg.platform,
    version: textOrNull(msg.version),
    fileUrlBase: textOrNull(msg.fileUrlBase),
    instance: textOrNull(msg.instance) || null,
    // The language of the system: "de-DE". Null when the Shell does not send it.
    locale: textOrNull(msg.locale) || null,
    settingsSections: Array.isArray(msg.settingsSections) ? msg.settingsSections.filter((s): s is string => typeof s === 'string') : null,
    editorMenu: msg.editorMenu === true,
    updatedFrom: textOrNull(msg.updatedFrom) || null,
    writeAcks: msg.writeAcks === true,
    ...(typeof msg.privacyNoticeSeen === 'string' && msg.privacyNoticeSeen ? { privacyNoticeSeen: msg.privacyNoticeSeen } : {}),
  };
}

function parseButtonLayout(v: unknown): ButtonLayout | null | undefined {
  if (v === null) return null;
  if (!isObj(v) || (v.side !== 'left' && v.side !== 'right') || !oneOf(STYLES, v.style) || !Array.isArray(v.buttons)) return undefined;
  // A desktop can list other items (an app menu, a spacer). Keep the three buttons, each once.
  const buttons = [...new Set(v.buttons.filter((b): b is ButtonName => oneOf(BUTTONS, b)))];
  return { side: v.side, buttons, style: v.style };
}

/**
 * Merge a `windowState` message into `prev`. A message can carry only the
 * changed fields, and a field with a wrong type keeps its last value.
 */
export function parseWindowState(msg: unknown, prev: WindowState = DEFAULT_WINDOW_STATE): WindowState {
  const next = { ...prev };
  if (!isObj(msg)) return next;
  for (const key of ['maximized', 'fullscreen', 'focused', 'tiled', 'edgeResize'] as const) {
    if (typeof msg[key] === 'boolean') next[key] = msg[key];
  }
  if (msg.titleBar === 'custom' || msg.titleBar === 'system') next.titleBar = msg.titleBar;
  if (typeof msg.insetLeft === 'number' && Number.isFinite(msg.insetLeft) && msg.insetLeft >= 0) next.insetLeft = Math.min(msg.insetLeft, 400);
  const layout = parseButtonLayout(msg.buttonLayout);
  if (layout !== undefined) next.buttonLayout = layout;
  if (oneOf(DOUBLE_CLICK, msg.doubleClick)) next.doubleClick = msg.doubleClick;
  if (msg.accentColor === null || (typeof msg.accentColor === 'string' && COLOR.test(msg.accentColor))) next.accentColor = msg.accentColor;
  return next;
}

/** One TabInfo, or null when `tabId` is missing. */
export function parseTabInfo(v: unknown): TabInfo | null {
  if (!isObj(v) || typeof v.tabId !== 'string' || v.tabId === '') return null;
  const path = textOrNull(v.path);
  const fallbackTitle = path ? (path.split(/[\\/]/).pop() ?? path) : t('ui.state.untitled');
  return {
    tabId: v.tabId,
    path,
    title: typeof v.title === 'string' && v.title !== '' ? v.title : fallbackTitle,
    dirty: v.dirty === true,
    active: v.active === true,
    deletedOnDisk: v.deletedOnDisk === true,
    mode: isViewMode(v.mode) ? v.mode : 'markdown',
    tooLarge: v.tooLarge === true,
  };
}

/** The `tabState` message. Tabs without an id and second copies of an id drop out. */
export function parseTabState(msg: unknown): TabState {
  if (!isObj(msg) || !Array.isArray(msg.tabs)) return { tabs: [], activeTabId: null };
  const seen = new Set<string>();
  const tabs: TabInfo[] = [];
  for (const raw of msg.tabs) {
    const tab = parseTabInfo(raw);
    if (!tab || seen.has(tab.tabId)) continue;
    seen.add(tab.tabId);
    tabs.push(tab);
  }
  const active = typeof msg.activeTabId === 'string' && seen.has(msg.activeTabId) ? msg.activeTabId : (tabs.find((t) => t.active)?.tabId ?? null);
  const layout = parseLayout(msg.layout);
  return { tabs, activeTabId: active, ...(layout ? { layout } : {}) };
}

/** The `updateState` message, or null when `state` is not known. */
export function parseUpdateState(msg: unknown): UpdateState | null {
  if (!isObj(msg) || !oneOf(UPDATE_PHASES, msg.state)) return null;
  const progress = typeof msg.progress === 'number' && Number.isFinite(msg.progress) ? Math.min(1, Math.max(0, msg.progress)) : null;
  return {
    mode: oneOf(UPDATE_MODES, msg.mode) ? msg.mode : null,
    state: msg.state,
    current: textOrNull(msg.current),
    version: textOrNull(msg.version),
    notes: textOrNull(msg.notes),
    notesDe: textOrNull(msg.notesDe),
    progress,
    error: textOrNull(msg.error),
    errorCode: oneOf(UPDATE_ERROR_CODES, msg.errorCode) ? msg.errorCode : null,
    lastCheck: textOrNull(msg.lastCheck),
    canInstall: msg.canInstall !== false,
    downloadUrl: textOrNull(msg.downloadUrl),
  };
}

/**
 * The tabs of the strip. The web layer owns the order and the active tab
 * (19.4), and the Shell owns the TabInfo of each tab. A `tabState` from the Shell
 * keeps the order of the known tabs, drops closed tabs, and puts a new tab
 * after its left neighbor in the list of the Shell. A Shell with panes sends the tree: it
 * then owns the order too, and `order` is the tabs of the panes, one pane after the other.
 */
export class TabModel {
  private order: string[] = [];
  private info = new Map<string, TabInfo>();
  private layout: PaneNode | null = null;
  private changed = new Set<string>();
  /** The order and the active tab that the page sent with `tabOrder`, while the Shell has not answered. */
  private reported: { order: string[]; activeTabId: string | null } | null = null;
  private openReports = 0;
  activeTabId: string | null = null;

  /** Apply a `tabState` from the Shell. */
  apply(state: TabState) {
    const ids = state.tabs.map((t) => t.tabId);
    const known = new Set(ids);
    const order = this.order.filter((id) => known.has(id));
    ids.forEach((id, i) => {
      if (order.includes(id)) return;
      let at = 0;
      for (let j = i - 1; j >= 0; j--) {
        const k = order.indexOf(ids[j]);
        if (k >= 0) {
          at = k + 1;
          break;
        }
      }
      order.splice(at, 0, id);
    });
    this.order = order;
    this.info = new Map(state.tabs.map((t) => [t.tabId, t]));
    for (const id of this.changed) if (!known.has(id)) this.changed.delete(id);
    this.layout = this.fitLayout(state.layout, known, ids);
    if (this.layout) this.order = flatTabs(this.layout);
    if (state.activeTabId && known.has(state.activeTabId)) this.activeTabId = state.activeTabId;
    else if (!this.activeTabId || !known.has(this.activeTabId)) this.activeTabId = this.order[0] ?? null;
    // The Shell may have sent this state before it read the order that the page sent: the page's order wins.
    if (this.reported) this.keepReported(this.reported, known);
  }

  /**
   * Put the tabs that the page reported back in their reported order, in each pane, and the reported active tab back
   * on top. New tabs keep the places the Shell gave them, and a closed tab stays closed.
   */
  private keepReported(reported: { order: string[]; activeTabId: string | null }, known: ReadonlySet<string>) {
    const rank = new Map(reported.order.map((id, i) => [id, i]));
    const byReport = (ids: string[]) => {
      const sorted = ids.filter((id) => rank.has(id)).sort((a, b) => rank.get(a)! - rank.get(b)!);
      let next = 0;
      return ids.map((id) => (rank.has(id) ? sorted[next++] : id));
    };
    if (this.layout) {
      for (const pane of panesOf(this.layout)) pane.tabIds = byReport(pane.tabIds);
      this.order = flatTabs(this.layout);
    } else this.order = byReport(this.order);
    const active = reported.activeTabId;
    if (!active || !known.has(active)) return;
    this.activeTabId = active;
    const pane = this.layout && paneOfTab(this.layout, active);
    if (pane) pane.showing = active;
  }

  /** The tree with the tabs of this tabState: a tab it does not name joins the last pane, so no open tab is lost. */
  private fitLayout(layout: PaneNode | undefined, known: ReadonlySet<string>, ids: readonly string[]): PaneNode | null {
    let tree: PaneNode | null = layout ?? null;
    if (!tree) return null;
    for (const id of flatTabs(tree)) if (!known.has(id)) tree = tree && removeTab(tree, id);
    if (!tree) return null;
    const named = new Set(flatTabs(tree));
    const panes = panesOf(tree);
    for (const id of ids) if (!named.has(id)) panes[panes.length - 1].tabIds.push(id);
    return tree;
  }

  /** The tabs in the order of the strip. The `active` field follows `activeTabId`. */
  list(): TabInfo[] {
    return this.order.map((id) => ({ ...this.info.get(id)!, active: id === this.activeTabId, changed: this.changed.has(id) }));
  }

  /** True when the Shell sends the tree: a tab can then make a new pane. */
  get hasLayout(): boolean {
    return this.layout !== null;
  }

  /** The tree of the Shell. A Shell with no tree has one pane with all tabs. */
  tree(): PaneNode {
    return this.layout ?? { type: 'pane', id: 'main', tabIds: [...this.order], showing: this.activeTabId };
  }

  /** The pane of the active tab. */
  get focusedPaneId(): string {
    const tree = this.tree();
    return (this.activeTabId ? paneOfTab(tree, this.activeTabId)?.id : undefined) ?? panesOf(tree)[0].id;
  }

  /** The tabs of one pane in their order. The `active` field says which tab the pane shows. */
  tabsOfPane(paneId: string): TabInfo[] {
    const pane = paneById(this.tree(), paneId);
    return (pane?.tabIds ?? []).map((id) => ({ ...this.info.get(id)!, active: id === pane?.showing, changed: this.changed.has(id) }));
  }

  /** Make the tab that a pane shows the active tab. Returns false when nothing changes. */
  focusPane(paneId: string): boolean {
    const showing = paneById(this.tree(), paneId)?.showing;
    if (!showing || showing === this.activeTabId) return false;
    this.activeTabId = showing;
    return true;
  }

  /** Keep new divider places until the next tabState. */
  setSizes(splitId: string, sizes: number[]) {
    const find = (node: PaneNode | null) => {
      if (!node || node.type === 'pane') return;
      if (node.id === splitId) node.sizes = [...sizes];
      else node.children.forEach(find);
    };
    find(this.layout);
  }

  /** An agent changed a tab that does not show. The dot goes when the tab shows. */
  markChanged(tabId: string): boolean {
    if (this.changed.has(tabId) || !this.info.has(tabId)) return false;
    this.changed.add(tabId);
    return true;
  }

  clearChanged(tabId: string) {
    this.changed.delete(tabId);
  }

  get(tabId: string): TabInfo | undefined {
    return this.info.get(tabId);
  }

  get size(): number {
    return this.order.length;
  }

  /** Move a tab to `index` (0 = first). Returns false when nothing changes. */
  move(tabId: string, index: number): boolean {
    const from = this.order.indexOf(tabId);
    if (from < 0) return false;
    const to = Math.max(0, Math.min(this.order.length - 1, Math.trunc(index)));
    if (to === from) return false;
    this.order.splice(from, 1);
    this.order.splice(to, 0, tabId);
    // With a tree, the order holds inside each pane.
    if (this.layout) {
      for (const pane of panesOf(this.layout)) pane.tabIds.sort((a, b) => this.order.indexOf(a) - this.order.indexOf(b));
      this.order = flatTabs(this.layout);
    }
    return true;
  }

  /** Make a tab the active tab, and the tab its pane shows. Returns false when nothing changes. */
  activate(tabId: string): boolean {
    if (!this.info.has(tabId) || this.activeTabId === tabId) return false;
    this.activeTabId = tabId;
    const pane = this.layout && paneOfTab(this.layout, tabId);
    if (pane) pane.showing = tabId;
    return true;
  }

  /** The tab `step` places after the active tab, round the end (Ctrl+Tab: 1, Ctrl+Shift+Tab: -1). */
  neighbor(step: number): string | null {
    if (this.order.length === 0) return null;
    const at = this.activeTabId ? this.order.indexOf(this.activeTabId) : 0;
    const n = this.order.length;
    return this.order[(((at + step) % n) + n) % n];
  }

  /** The params of `tabOrder` (19.4). */
  orderParams(): { order: string[]; activeTabId: string | null } {
    return { order: [...this.order], activeTabId: this.activeTabId };
  }

  /** The params of a `tabOrder` that the page sends now. Until the Shell answers, a `tabState` keeps them. */
  orderSent(): { order: string[]; activeTabId: string | null } {
    const params = this.orderParams();
    this.reported = { order: [...params.order], activeTabId: params.activeTabId };
    this.openReports++;
    return params;
  }

  /** The Shell answered a `tabOrder`. After the last answer, each `tabState` applies as it is. */
  orderAnswered() {
    this.openReports = Math.max(0, this.openReports - 1);
    if (this.openReports === 0) this.reported = null;
  }
}
