// The settings as the page reads them and changes them (ARCHITECTURE.md 11.6 and 19.4): the contract with the
// Shell. ui/settings/model.ts reads the Shell's record into these types and checks every value.
import type { LanguageSetting } from './i18n';

export type ThemeMode = 'system' | 'light' | 'dark';
export type SheetLocation = 'currentFolder' | 'fixedFolder' | 'ask';
export type UpdateMode = 'manual' | 'notify' | 'automatic';

/** The settings of 11.6 and 19.4, with defaults for missing fields. */
export interface ZettelblockSettings {
  mode: ThemeMode;
  name: string;
  colors: Record<string, string | null>;
  /** A factor from 0.5 to 2.0. */
  zoom: number;
  spellcheck: { enabled: boolean; languages: string[]; words: string[] };
  /** Pixels, or null for full width. */
  contentWidth: number | null;
  keymap: Record<string, string | null>;
  newSheet: { location: SheetLocation; folder: string | null };
  /** Null: the system default of 19.2. */
  showLogo: boolean | null;
  /** Linux only. Undefined when the Shell does not know the setting. */
  systemTitleBar?: boolean;
  /** Null before the first-start question. Undefined when the Shell has no updater. */
  updateMode?: UpdateMode | null;
  /** Agent permissions (8.2): one switch for each agent action. Undefined when the Shell does not know them. */
  agentPermissions?: Record<string, boolean>;
  /** Seconds of the highlight on outside and agent changes (3.5): 0 (off), 1, 2, 3, or 5. Undefined when the Shell does not know it. */
  flashSeconds?: number;
  /** The format toolbar near a selection (5.2), default on. Undefined when the Shell does not know it. */
  formatToolbar?: boolean;
  /** Line numbers beside the text (5), default off. Undefined when the Shell does not know it. */
  lineNumbers?: boolean;
  /** The word count bar at the bottom of the tab (5), default off. Undefined when the Shell does not know it. */
  wordCount?: boolean;
  /** Render HTML in markdown (5.1), default on. A tab can keep its own choice. Undefined when the Shell does not know it. */
  renderHtml?: boolean;
  /** The What's new card after an update (19.5), default on. Undefined when the Shell does not know it. */
  whatsNew?: boolean;
  /** The UI language: system, en, or de. Undefined when the Shell does not know it. */
  language?: LanguageSetting;
}

/**
 * A change of settings that the page sends with `updateSettings`: any of the fields, and a part of a group. The
 * keymap takes `'default'` for the default chord of an action, and null for none. The Shell checks every value.
 */
export interface SettingsPatch {
  mode?: ThemeMode;
  name?: string;
  colors?: Record<string, string | null>;
  zoom?: number;
  spellcheck?: Partial<ZettelblockSettings['spellcheck']>;
  contentWidth?: number | null;
  keymap?: Record<string, string | null>;
  /** A new folder is an absolute path. The Shell refuses null there. */
  newSheet?: { location?: SheetLocation; folder?: string };
  /** True or false. The page never sends the system default (null) back. */
  showLogo?: boolean;
  systemTitleBar?: boolean;
  updateMode?: UpdateMode;
  flashSeconds?: number;
  formatToolbar?: boolean;
  lineNumbers?: boolean;
  wordCount?: boolean;
  renderHtml?: boolean;
  whatsNew?: boolean;
  language?: LanguageSetting;
}
