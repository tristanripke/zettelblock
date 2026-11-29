// Requests from the window UI to the Shell (ARCHITECTURE.md 19.4): the web
// layer sends `shellCall { callId, method, params }`, and the Shell answers
// with `shellReply { callId, result }` or `shellReply { callId, error }`.
// The methods are the ones of section 7 plus the window methods of 19.4, so
// the window UI and the agents use one set of rules.
import type { ViewMode } from './modes';
import type { PaneSide } from './panes';
import type { TabInfo } from './protocol';
import type { SettingsPatch } from './settings-types';
import { t } from './i18n';

/** The settings of 11.6. Section 19.5 types the keys. */
export type Settings = Record<string, unknown>;

export type AgentId = 'claude' | 'codex' | 'opencode';

/** Settings, Agents (19.5, 8.1): the coding agents and the state of the Zettelblock skill. */
export interface AgentsInfo {
  agents: { id: AgentId; name: string; detected: boolean; installed: boolean; current: boolean; path: string }[];
  /** The path of zblock. */
  cli: string;
  /** SKILL.md, to copy for another agent. */
  skill: string;
  /** A block for AGENTS.md or CLAUDE.md. */
  agentsMd: string;
  /** The MCP server block for apps without a terminal. */
  mcpJson: string;
}
type Ok = { ok: boolean };
/** The answer of a save or a close. `changedOnDisk`: the Shell found a change on disk first and sent it as `external`. */
type WriteOk = { ok: boolean; changedOnDisk?: boolean };
type None = Record<string, never>;

export interface ShellMethods {
  open: { params: { paths: string[]; create?: boolean; focus?: boolean; mode?: ViewMode }; result: { tabs: TabInfo[] } };
  new: { params: { path?: string }; result: { tab: TabInfo } };
  closeTab: { params: { tabId: string }; result: WriteOk };
  /** The user's choice on the recovery bar (3.2). The Shell then sends recoveryDone. */
  recoveryAction: { params: { tabId: string; action: 'openSeparately' | 'discard' }; result: Ok };
  focusTab: { params: { tabId: string }; result: Ok };
  save: { params: { tabId: string }; result: WriteOk };
  rename: { params: { tabId: string; name: string }; result: { tab: TabInfo } };
  setViewMode: { params: { tabId?: string; mode: ViewMode }; result: { tab: TabInfo } };
  setTheme: { params: { mode?: 'system' | 'light' | 'dark'; name?: string }; result: { mode: string; name: string } };
  getSettings: { params: None; result: Settings };
  updateSettings: { params: SettingsPatch; result: Settings };
  setContentWidth: { params: { width: number | null }; result: { width: number | null } };
  windowCommand: {
    params:
      | { action: 'minimize' | 'maximize' | 'restore' | 'close' | 'startDrag' }
      | { action: 'startResize'; edge: 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw' }
      | { action: 'showMenu'; x: number; y: number };
    result: Ok;
  };
  tabOrder: { params: { order: string[]; activeTabId: string | null }; result: Ok };
  /*
   * The moves of the panes, page-only calls. `side` null joins the pane at the gap `index`
   * of its tab list before the move, the end without one. A side makes a new pane there.
   */
  paneMoveTab: { params: { tabId: string; paneId: string; side: PaneSide | null; index?: number }; result: Ok };
  paneFocus: { params: { paneId: string }; result: Ok };
  paneSizes: { params: { splitId: string; sizes: number[] }; result: Ok };
  /** The page draws only the active pane, in a narrow window. */
  panesCollapsed: { params: { collapsed: boolean }; result: Ok };
  /** The place of a file drop (`fileDrag` phase `drop`). `paneId` null: the Shell opens the files in the focused pane. */
  fileDropPlace: { params: { dropId: string; paneId: string | null; side: PaneSide | null; index?: number }; result: Ok };
  reopenClosedTab: { params: None; result: { tab: TabInfo | null } };
  closeOtherTabs: { params: { tabId: string }; result: Ok };
  revealInFolder: { params: { tabId: string }; result: Ok };
  openDialog: { params: { filters?: { name: string; extensions: string[] }[]; multiple?: boolean }; result: { paths: string[] } };
  saveDialog: { params: { tabId: string; defaultPath?: string | null }; result: { path: string | null } };
  folderDialog: { params: { defaultPath?: string | null }; result: { path: string | null } };
  /** `html`: the copied fragment, or null when the clipboard has none (19.4). A host may leave `html` out. */
  clipboardRead: { params: None; result: { text: string; html?: string | null } };
  /**
   * The user closed or opened the privacy note of `version` (19.5): the Shell stores it and sends it as
   * host.privacyNoticeSeen. A page-only call: no pipe method and no agent can dismiss the note.
   */
  privacyNoticeSeen: { params: { version: string }; result: Ok };
  spellInfo: {
    params: None;
    result: { supported: { tag: string; name: string }[]; addHint: { kind: 'settings' | 'packages' | 'none'; target: string | null } };
  };
  openExternal: { params: { target: string }; result: Ok };
  agentsInfo: { params: None; result: AgentsInfo };
  agentConnect: { params: { agent: AgentId; remove?: boolean }; result: { ok: boolean; path: string | null } };
  /** Agent permissions (8.2): the page-only call of Settings. No pipe method can change the switches. */
  setAgentPermissions: { params: Record<string, boolean>; result: Settings };
  updateCommand: { params: { action: 'check' | 'download' | 'restart' }; result: Ok };
  readNotices: { params: None; result: { text: string } };
  /** Linux AppImage only (18.6): the entry in the applications menu. `available` is false everywhere else. */
  appMenu: { params: { action: 'status' | 'add' | 'remove' }; result: AppMenuState };
}

export interface AppMenuState {
  available?: boolean;
  added: boolean;
  path: string | null;
}

export type ShellMethod = keyof ShellMethods;
export type ShellParams<M extends ShellMethod> = ShellMethods[M]['params'];
export type ShellResult<M extends ShellMethod> = ShellMethods[M]['result'];

export interface ShellCallMessage {
  type: 'shellCall';
  callId: number;
  method: string;
  params: unknown;
}

export interface CallOptions {
  /** 0 waits without a limit. The default: no limit for dialogs, else DEFAULT_TIMEOUT_MS. */
  timeoutMs?: number;
}

/**
 * A call that waits for the user has no time limit: a native dialog, or a
 * close that can ask a save question first (the Shell answers after the dialog, 19.6).
 */
const WAITS_FOR_USER: ReadonlySet<string> = new Set(['openDialog', 'saveDialog', 'folderDialog', 'closeTab', 'closeOtherTabs']);
export const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Why a call failed. `shell`: the Shell answered with an error. `timeout`: no
 * answer in time. `no-shell`: the Shell does not take `shellCall` (it
 * sent no `host`). `closed`: the connection ended.
 */
export class ShellError extends Error {
  constructor(
    message: string,
    readonly method: string,
    readonly code: 'shell' | 'timeout' | 'no-shell' | 'closed',
    /** The technical error behind the message, for the log. */
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'ShellError';
  }
}

interface Pending {
  method: string;
  resolve(result: unknown): void;
  reject(error: ShellError): void;
  timer: ReturnType<typeof setTimeout> | null;
}

function errorText(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') return (error as { message: string }).message;
  return t('editor.shell.zettelblock_could_not_do_that');
}

/** The table of open calls. main.ts keeps one, and tests make their own. */
export class ShellCalls {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  /** True after `host`: only a Shell that sends `host` takes `shellCall`. */
  available = false;

  constructor(private readonly send: (message: ShellCallMessage) => void) {}

  call<M extends ShellMethod>(method: M, params?: ShellParams<M>, options: CallOptions = {}): Promise<ShellResult<M>> {
    if (!this.available) return Promise.reject(new ShellError(`The Shell does not take shellCall (${method}).`, method, 'no-shell'));
    const callId = this.nextId++;
    return new Promise<ShellResult<M>>((resolve, reject) => {
      const limit = options.timeoutMs ?? (WAITS_FOR_USER.has(method) ? 0 : DEFAULT_TIMEOUT_MS);
      const timer =
        limit > 0
          ? setTimeout(() => {
              this.pending.delete(callId);
              // The user reads the message where the call's error shows. The method and the limit are for the log.
              reject(new ShellError(t('editor.shell.zettelblock_did_not_answer'), method, 'timeout', new Error(`no answer to ${method} in ${limit} ms`)));
            }, limit)
          : null;
      this.pending.set(callId, { method, resolve: resolve as (r: unknown) => void, reject, timer });
      try {
        this.send({ type: 'shellCall', callId, method, params: params ?? {} });
      } catch (e) {
        this.settle(callId);
        reject(new ShellError(t('editor.shell.zettelblock_could_not_do_that'), method, 'closed', e));
      }
    });
  }

  /** Handle a `shellReply`. Returns false for an unknown or late `callId`. */
  reply(message: { callId?: unknown; result?: unknown; error?: unknown }): boolean {
    const callId = message.callId;
    if (typeof callId !== 'number') return false;
    const p = this.settle(callId);
    if (!p) return false;
    if (message.error !== undefined && message.error !== null) p.reject(new ShellError(errorText(message.error), p.method, 'shell'));
    else p.resolve(message.result);
    return true;
  }

  /** Fail all open calls, for example when the connection ends. */
  rejectAll(reason: string) {
    for (const [callId, p] of [...this.pending]) {
      this.settle(callId);
      p.reject(new ShellError(reason, p.method, 'closed'));
    }
  }

  get openCalls(): number {
    return this.pending.size;
  }

  private settle(callId: number): Pending | undefined {
    const p = this.pending.get(callId);
    if (!p) return undefined;
    this.pending.delete(callId);
    if (p.timer !== null) clearTimeout(p.timer);
    return p;
  }
}
