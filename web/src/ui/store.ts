// The live window UI state of the page and the one table of open shellCalls
// (ARCHITECTURE.md 19.4). main.ts feeds the Shell messages in, and the window UI
// parts (19.2 to 19.6) read `ui` and listen with `onUi`.
import { post } from '../bridge';
import { setMacKeys } from '../keys';
import { setFileUrlBase, setPathStyle } from '../paths';
import { ShellCalls, type CallOptions, type ShellMethod, type ShellParams, type ShellResult } from '../shell';
import { readSettings, type ZettelblockSettings } from './settings/model';
import {
  DEFAULT_WINDOW_STATE,
  parseHost,
  parseTabState,
  parseUpdateState,
  parseWindowState,
  TabModel,
  type HostInfo,
  type UpdateState,
  type WindowState,
} from './state';

export type UiTopic = 'host' | 'window' | 'tabs' | 'settings' | 'update' | 'command';

export const ui = {
  /** Null until the Shell sends `host`. A page without a host (the test page in its no-host mode) keeps null. */
  host: null as HostInfo | null,
  window: DEFAULT_WINDOW_STATE as WindowState,
  /** True after the first `windowState`: the page draws the chrome row (19.2). A Shell that draws its own window sends none. */
  chromeActive: false,
  tabs: new TabModel(),
  /** The settings, parsed once when they arrive. Null until the Shell sends them. */
  settings: null as ZettelblockSettings | null,
  update: null as UpdateState | null,
};

const calls = new ShellCalls((message) => post(message));
/** The settings record as the Shell sent it, to parse again when `host` names the platform. */
let rawSettings: unknown = null;
const listeners = new Set<(topic: UiTopic, detail?: string) => void>();

/** Listen for changes. `detail` is the action of a `command`. Returns the unsubscribe function. */
export function onUi(listener: (topic: UiTopic, detail?: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(topic: UiTopic, detail?: string) {
  for (const l of [...listeners]) {
    try {
      l(topic, detail);
    } catch (e) {
      console.error('[zettelblock] window UI listener failed', e);
    }
  }
}

/** Ask the Shell (19.4). Rejects with a ShellError when the Shell has no `shellCall`. */
export function shellCall<M extends ShellMethod>(method: M, params?: ShellParams<M>, options?: CallOptions): Promise<ShellResult<M>> {
  return calls.call(method, params, options);
}

/** The number of calls that wait for a reply (for the test page). */
export const openCalls = () => calls.openCalls;

const root = () => document.documentElement;

export function onHost(message: unknown) {
  const host = parseHost(message);
  if (!host) return;
  ui.host = host;
  setFileUrlBase(host.fileUrlBase);
  setPathStyle(host.platform);
  // The Command key is the modifier `cmd` on macOS (18.3.8).
  setMacKeys(host.platform === 'macos');
  calls.available = true;
  root().dataset.platform = host.platform;
  // The default chords depend on the platform, so settings that came first are parsed again.
  if (rawSettings !== null) ui.settings = readSettings(rawSettings);
  emit('host');
}

export function onWindowState(message: unknown) {
  ui.window = parseWindowState(message, ui.window);
  ui.chromeActive = true;
  const r = root();
  const w = ui.window;
  r.dataset.titleBar = w.titleBar;
  r.toggleAttribute('data-maximized', w.maximized);
  r.toggleAttribute('data-fullscreen', w.fullscreen);
  r.toggleAttribute('data-tiled', w.tiled);
  r.toggleAttribute('data-unfocused', !w.focused);
  emit('window');
}

export function onTabState(message: unknown) {
  ui.tabs.apply(parseTabState(message));
  emit('tabs');
}

export function onSettingsChanged(message: Record<string, unknown>) {
  const { type: _type, ...settings } = message;
  setSettings(settings);
}

/** Keep the settings from `settingsChanged` or from the reply of `getSettings` and `updateSettings`, parsed. */
export function setSettings(settings: unknown) {
  rawSettings = settings;
  ui.settings = readSettings(settings);
  emit('settings');
}

/** The settings, or their defaults while the Shell has sent none. */
export function currentSettings(): ZettelblockSettings {
  return ui.settings ?? readSettings(null);
}

export function onUpdateState(message: unknown) {
  const update = parseUpdateState(message);
  if (!update) return;
  ui.update = update;
  emit('update');
}

export function onCommand(message: { action?: unknown }) {
  if (typeof message.action === 'string' && message.action !== '') emit('command', message.action);
}

export function onShellReply(message: { callId?: unknown; result?: unknown; error?: unknown }) {
  if (!calls.reply(message)) console.debug('[zettelblock] shellReply without an open call', message.callId);
}

/** Report the order and the active tab after the user changed them (`tabOrder`). */
export function reportTabOrder(): Promise<void> {
  return shellCall('tabOrder', ui.tabs.orderSent())
    .then(
      () => undefined,
      (e) => console.warn('[zettelblock] tabOrder failed', e),
    )
    .finally(() => ui.tabs.orderAnswered());
}
