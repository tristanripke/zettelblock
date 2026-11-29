// What a Settings section gets to draw itself (ARCHITECTURE.md 19.5): the settings, the host and window state, the
// calls to the Shell, and the UI state of the popup while it is open.
import type { PaletteMessage } from '../../palette';
import type { SettingsPatch, ZettelblockSettings } from '../../settings-types';
import type { AgentsInfo, AppMenuState } from '../../shell';
import type { HostInfo, UpdateState, WindowState } from '../state';
import type { shellCall } from '../store';
import type { SpellInfo } from './spell';

/** A reply of the Shell that a section asks for once while the popup is open: on its way, there, or failed. */
export type Loaded<T> = 'loading' | T | { error: string };

/** A chord that the Shortcuts recorder took, which another action has already. */
export interface KeyConflict {
  action: string;
  chord: string;
  other: string;
  otherLabel: string;
}

/** The long text that About shows inside Settings: the license of Zettelblock, or the third-party licenses. */
export interface Reading {
  kind: 'license' | 'notices';
  text: string;
}

/** The UI state of the popup while it is open. Closing the popup clears it. */
export class SettingsLocal {
  /** The error under each row, by the key of the row. `load` is the error of the first read of the settings. */
  readonly errors = new Map<string, string>();
  spellInfo: Loaded<SpellInfo> | undefined;
  agentsInfo: Loaded<AgentsInfo> | undefined;
  /** The entry in the Linux applications menu. */
  appMenu: AppMenuState | 'loading' | undefined;
  /** The filter text of Shortcuts. It stays while the popup is open, also after a redraw. */
  keyFilter = '';
  /** The action whose new chord the Shortcuts recorder waits for. */
  recording: string | null = null;
  conflict: KeyConflict | null = null;
  reading: Reading | null = null;
  /** Each markdown view with the text it shows, so a redraw does not parse the same text again. */
  readonly markdown = new Map<string, { text: string; view: HTMLElement }>();

  clear() {
    this.errors.clear();
    this.spellInfo = undefined;
    this.agentsInfo = undefined;
    this.appMenu = undefined;
    this.keyFilter = '';
    this.recording = null;
    this.conflict = null;
    this.reading = null;
    this.markdown.clear();
  }
}

export interface SettingsCtx {
  s: ZettelblockSettings;
  host: HostInfo | null;
  window: WindowState;
  update: UpdateState | null;
  dark: boolean;
  palette(): PaletteMessage;
  call: typeof shellCall;
  /** Send a settings change. `key` names the row that shows an error. Returns false on an error. */
  apply(patch: SettingsPatch, key: string): Promise<boolean>;
  /** Change agent permissions (8.2) with the page-only setAgentPermissions. Returns false on an error. */
  setPermissions(patch: Record<string, boolean>, key: string): Promise<boolean>;
  local: SettingsLocal;
  rerender(): void;
  /** Show an error under a row (or clear it with null). */
  setError(key: string, message: string | null): void;
  /** Close the popup, for example before About, What's new shows its card. */
  close(): void;
}
