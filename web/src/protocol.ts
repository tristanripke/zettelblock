// The messages between the Shell and the page (ARCHITECTURE.md sections 6, 11.3, 13.3, 16.3, and 19.4).
// ShellMessage is what the Shell sends, PageMessage what the page sends. parseShellMessage checks one message
// from the Shell and gives it typed, or null. The window UI messages (host, windowState, tabState,
// settingsChanged, updateState, dialog) keep their fields as a record here: the page reads each of them into its
// store with its own parser (ui/state.ts, ui/settings/model.ts, ui/dialogmodel.ts).
import type { EditorAction } from './keys';
import type { ViewMode } from './modes';
import type { TableSizes } from './md/table-sizes';
import type { PaletteMessage } from './palette';
import type { RecoveryOffer } from './recovery';
import type { ShellCallMessage } from './shell';
import type { ViewState } from './viewstate';

/** TabInfo of section 7. */
export interface TabInfo {
  tabId: string;
  path: string | null;
  title: string;
  dirty: boolean;
  active: boolean;
  deletedOnDisk: boolean;
  mode: ViewMode;
  tooLarge: boolean;
  /** An agent changed this tab while it did not show. The page keeps this, and the Shell does not send it. */
  changed?: boolean;
}

/**
 * The view state that the page sends for a tab and the Shell keeps for the next start (15): the cursor and the
 * scroll place, the sizes of its tables (12.1), and the tab's own choice of Render HTML (5.1).
 */
export type SavedViewState = ViewState & { tables?: Record<string, TableSizes>; renderHtml?: boolean };

/** A window UI message: its type, and its fields for the parser of the store. */
type Fields<T extends string> = { type: T } & Record<string, unknown>;

export type ShellMessage =
  | Fields<'host'>
  | Fields<'windowState'>
  | Fields<'tabState'>
  | Fields<'settingsChanged'>
  | Fields<'updateState'>
  | Fields<'dialog'>
  | { type: 'captionHover'; button?: unknown; hover?: unknown; pressed?: unknown }
  | { type: 'command'; action?: unknown }
  | { type: 'shellReply'; callId?: unknown; result?: unknown; error?: unknown }
  | {
      type: 'open';
      docId: string;
      text: string;
      path: string | null;
      dir: string | null;
      viewState?: unknown;
      /** ARCHITECTURE.md 17.6. Missing when the host does not set it. */
      mode?: string;
      fileType?: string | null;
      tooLarge?: boolean;
      /** The disk version of the text. Missing from a host without write acks. */
      version?: number;
      /** Edits that the Shell kept for this file when the app closed, offered on the recovery bar (3.2). */
      recovery?: RecoveryOffer;
    }
  | { type: 'mode'; docId: string; mode: string; fileType?: string | null; tooLarge?: boolean }
  | { type: 'show'; docId: string }
  | { type: 'close'; docId: string }
  /** The Shell no longer keeps edits for this tab (the user chose on the recovery bar), so the bar goes (3.2). */
  | { type: 'recoveryDone'; docId: string }
  /**
   * A disk change. `version` counts them, and `ackSeq` is the last `changed` the Shell wrote before this text.
   * `reason` is "close" when the user closed the tab and the Shell found this change first, so it did not close it.
   */
  | { type: 'external'; docId: string; text: string; version?: number; ackSeq?: number | null; reason?: 'close' }
  | { type: 'written'; docId: string; seq: number }
  /** `seq` is null when the failed write had none: the text of an untitled tab, which the Shell keeps itself. */
  | { type: 'writeFailed'; docId: string; seq: number | null; error?: string }
  /** `dir` is null for a path without a parent folder. */
  | { type: 'saved'; docId: string; path: string; dir: string | null }
  | { type: 'theme'; mode: 'light' | 'dark'; name?: string }
  | { type: 'settings'; spellcheck?: boolean; colors?: Record<string, string | null> | null; flashSeconds?: number; zoom?: number }
  | { type: 'keymap'; forward?: string[]; editor?: Partial<Record<EditorAction, string | null>> }
  | { type: 'layout'; contentWidth: number | null }
  | { type: 'request'; reqId: string | number; op: string; docId: string; args?: Record<string, unknown> }
  | { type: 'spellResult'; reqId: string; results: { id: string; errors: { start: number; length: number }[] }[] }
  | { type: 'spellSuggestResult'; reqId: string; suggestions: string[] }
  | { type: 'spellChanged' }
  /** A file dragged in from outside the window. CSS pixels. A `drop` with no point has no place. */
  | { type: 'fileDrag'; phase: 'over' | 'leave' | 'drop'; x?: number; y?: number; dropId?: string };

export type PageMessage =
  | { type: 'ready' }
  | { type: 'changed'; docId: string; text: string; seq?: number; version?: number }
  | { type: 'dirty'; docId: string; dirty: boolean }
  | { type: 'openLink'; docId: string; kind: 'wiki' | 'file' | 'url'; target: string }
  | { type: 'shortcut'; key: string }
  | { type: 'contentWidth'; width: number | null }
  | { type: 'zoom'; step: -1 | 0 | 1 }
  | { type: 'viewState'; docId: string; state: SavedViewState }
  | PaletteMessage
  | { type: 'response'; reqId: string | number; result?: unknown; error?: string }
  | { type: 'spell'; reqId: string; chunks: { id: string; text: string }[] }
  | { type: 'spellSuggest'; reqId: string; word: string }
  | { type: 'spellAdd'; word: string }
  | { type: 'spellIgnore'; word: string }
  | { type: 'captionRect'; button: 'maximize'; rect: { x: number; y: number; width: number; height: number } | null }
  | { type: 'dialogResult'; dialogId: string | number; choice: 'save' | 'discard' | 'cancel' | 'ok' }
  | ShellCallMessage;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => list.includes(v as T);
/** A text or null. Undefined for any other value. */
const textOrNull = (v: unknown): string | null | undefined => (v === null || isText(v) ? v : undefined);
/** Copy only the defined values, so an optional field that is missing or of the wrong type stays absent. */
const defined = <T extends Obj>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/** One message with a `docId`: the id, or null when it is missing. */
const docIdOf = (m: Obj): string | null => (isText(m.docId) ? m.docId : null);

function parseOpen(m: Obj): ShellMessage | null {
  const docId = docIdOf(m);
  const path = textOrNull(m.path);
  const dir = textOrNull(m.dir);
  if (docId === null || !isText(m.text) || path === undefined || dir === undefined) return null;
  return defined({
    type: 'open' as const,
    docId,
    text: m.text,
    path,
    dir,
    viewState: m.viewState,
    mode: isText(m.mode) ? m.mode : undefined,
    fileType: textOrNull(m.fileType),
    tooLarge: typeof m.tooLarge === 'boolean' ? m.tooLarge : undefined,
    version: isNum(m.version) ? m.version : undefined,
    recovery: parseRecovery(m.recovery),
  });
}

/** The edits that the Shell kept for a file (3.2). A cause it does not know reads as no cause. */
function parseRecovery(v: unknown): RecoveryOffer | undefined {
  if (!isObj(v) || !isText(v.text)) return undefined;
  const cause = v.cause === 'changedOnDisk' || v.cause === 'writeFailed' || v.cause === 'fileDeleted' ? v.cause : null;
  return { text: v.text, cause };
}

function parseMode(m: Obj): ShellMessage | null {
  const docId = docIdOf(m);
  if (docId === null || !isText(m.mode)) return null;
  return defined({
    type: 'mode' as const,
    docId,
    mode: m.mode,
    fileType: textOrNull(m.fileType),
    tooLarge: typeof m.tooLarge === 'boolean' ? m.tooLarge : undefined,
  });
}

function parseExternal(m: Obj): ShellMessage | null {
  const docId = docIdOf(m);
  if (docId === null || !isText(m.text)) return null;
  return defined({
    type: 'external' as const,
    docId,
    text: m.text,
    version: isNum(m.version) ? m.version : undefined,
    ackSeq: m.ackSeq === null || isNum(m.ackSeq) ? m.ackSeq : undefined,
    reason: m.reason === 'close' ? ('close' as const) : undefined,
  });
}

function parseSettings(m: Obj): ShellMessage {
  let colors: Record<string, string | null> | null | undefined;
  if (m.colors === null) colors = null;
  else if (isObj(m.colors)) colors = Object.fromEntries(Object.entries(m.colors).filter(([, v]) => v === null || isText(v))) as Record<string, string | null>;
  return defined({
    type: 'settings' as const,
    spellcheck: typeof m.spellcheck === 'boolean' ? m.spellcheck : undefined,
    colors,
    flashSeconds: isNum(m.flashSeconds) ? m.flashSeconds : undefined,
    zoom: isNum(m.zoom) ? m.zoom : undefined,
  });
}

function parseKeymap(m: Obj): ShellMessage {
  const forward = Array.isArray(m.forward) ? m.forward.filter(isText) : undefined;
  const editor = isObj(m.editor)
    ? (Object.fromEntries(Object.entries(m.editor).filter(([, v]) => v === null || isText(v))) as Partial<Record<EditorAction, string | null>>)
    : undefined;
  return defined({ type: 'keymap' as const, forward, editor });
}

function parseSpellResult(m: Obj): ShellMessage | null {
  if (!(isText(m.reqId) || isNum(m.reqId)) || !Array.isArray(m.results)) return null;
  const results = m.results.filter(isObj).map((r) => ({
    id: String(r.id),
    errors: (Array.isArray(r.errors) ? r.errors : []).filter((e): e is { start: number; length: number } => isObj(e) && isNum(e.start) && isNum(e.length)).map((e) => ({ start: e.start, length: e.length })),
  }));
  return { type: 'spellResult', reqId: String(m.reqId), results };
}

function parseFileDrag(m: Obj): ShellMessage | null {
  if (!oneOf(['over', 'leave', 'drop'] as const, m.phase)) return null;
  return defined({
    type: 'fileDrag' as const,
    phase: m.phase,
    x: isNum(m.x) ? m.x : undefined,
    y: isNum(m.y) ? m.y : undefined,
    dropId: isText(m.dropId) ? m.dropId : undefined,
  });
}

/** The parser of each Shell message type. A message that its parser refuses gives null. */
const PARSERS: Record<ShellMessage['type'], (m: Obj) => ShellMessage | null> = {
  host: (m) => ({ ...m, type: 'host' }),
  windowState: (m) => ({ ...m, type: 'windowState' }),
  tabState: (m) => ({ ...m, type: 'tabState' }),
  settingsChanged: (m) => ({ ...m, type: 'settingsChanged' }),
  updateState: (m) => ({ ...m, type: 'updateState' }),
  dialog: (m) => ({ ...m, type: 'dialog' }),
  captionHover: (m) => ({ type: 'captionHover', button: m.button, hover: m.hover, pressed: m.pressed }),
  command: (m) => ({ type: 'command', action: m.action }),
  shellReply: (m) => ({ type: 'shellReply', callId: m.callId, result: m.result, error: m.error }),
  open: parseOpen,
  mode: parseMode,
  show: (m) => (docIdOf(m) === null ? null : { type: 'show', docId: docIdOf(m)! }),
  close: (m) => (docIdOf(m) === null ? null : { type: 'close', docId: docIdOf(m)! }),
  recoveryDone: (m) => (docIdOf(m) === null ? null : { type: 'recoveryDone', docId: docIdOf(m)! }),
  external: parseExternal,
  written: (m) => (docIdOf(m) === null || !isNum(m.seq) ? null : { type: 'written', docId: docIdOf(m)!, seq: m.seq }),
  writeFailed: (m) =>
    docIdOf(m) === null || !(m.seq === null || isNum(m.seq))
      ? null
      : defined({ type: 'writeFailed' as const, docId: docIdOf(m)!, seq: m.seq, error: isText(m.error) ? m.error : undefined }),
  saved: (m) => {
    const dir = textOrNull(m.dir);
    return docIdOf(m) === null || !isText(m.path) || dir === undefined ? null : { type: 'saved', docId: docIdOf(m)!, path: m.path, dir };
  },
  theme: (m) => (oneOf(['light', 'dark'] as const, m.mode) ? defined({ type: 'theme' as const, mode: m.mode, name: isText(m.name) ? m.name : undefined }) : null),
  settings: parseSettings,
  keymap: parseKeymap,
  layout: (m) => (m.contentWidth === null || isNum(m.contentWidth) ? { type: 'layout', contentWidth: m.contentWidth } : null),
  request: (m) =>
    docIdOf(m) === null || !(isText(m.reqId) || isNum(m.reqId)) || !isText(m.op)
      ? null
      : defined({ type: 'request' as const, reqId: m.reqId, op: m.op, docId: docIdOf(m)!, args: isObj(m.args) ? m.args : undefined }),
  spellResult: parseSpellResult,
  spellSuggestResult: (m) =>
    !(isText(m.reqId) || isNum(m.reqId)) || !Array.isArray(m.suggestions) ? null : { type: 'spellSuggestResult', reqId: String(m.reqId), suggestions: m.suggestions.filter(isText) },
  spellChanged: () => ({ type: 'spellChanged' }),
  fileDrag: parseFileDrag,
};

/** Every message type that the page reads from the Shell. */
export const SHELL_MESSAGE_TYPES = Object.keys(PARSERS) as ShellMessage['type'][];

/**
 * Check one message from the Shell. PostWebMessageAsJson gives an object, and a JSON string is read too. Null for
 * a message of an unknown type or one that misses a field its handler needs.
 */
export function parseShellMessage(data: unknown): ShellMessage | null {
  if (isText(data)) {
    try {
      data = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (!isObj(data) || !isText(data.type) || !Object.hasOwn(PARSERS, data.type)) return null;
  return PARSERS[data.type as ShellMessage['type']](data);
}
