// The parameters of the test page: which Shell it plays, on which platform, and where its sample files live.
import { presetOf } from './platforms';

export const params = new URLSearchParams(location.search);
/** Embedded preview for the theme gallery: the editor only. */
export const EMBED = params.get('embed') === '1';

/**
 * The Shell that the page plays (19.7). `tauri` (the default) sends the window
 * UI messages of 19.4 and answers shellCall. `host-only` sends none of them, so the
 * editor must work without them.
 * It sends `host` and `settingsChanged` and answers the shellCall methods of HOST_ONLY_METHODS.
 * `none` plays a Shell that sends no `host`: shellCall fails at once.
 */
export const SHELL_KIND: 'tauri' | 'host-only' | 'none' = params.get('shell') === 'host-only' ? 'host-only' : params.get('shell') === 'none' ? 'none' : 'tauri';
export const TAURI = SHELL_KIND === 'tauri';
export const HOST_ONLY = SHELL_KIND === 'host-only';
export const NO_HOST = SHELL_KIND === 'none';
export const PRESET = presetOf(params.get('platform'));
/**
 * With `frames=limits` (the runner's --frame-limits), the frame times that a group measures must stay under its
 * limits. Without it a group only reports them: on a busy machine a frame time measures the load, not the code.
 */
export const FRAME_LIMITS = params.get('frames') === 'limits';
export const SEP = TAURI ? PRESET.sep : '\\';

export const SAMPLE_DIR = TAURI ? PRESET.sampleDir : 'C:\\Zettelblock\\web\\samples';
/** The macOS preset: the Command key is `cmd`, and the defaults use it (18.3.8). */
export const MAC = TAURI && PRESET.platform === 'macos';
/** A file in the sample folder, in the path form of the platform. */
export const samplePath = (name: string) => SAMPLE_DIR + SEP + name;
export const dirOf = (path: string | null) => (path ? path.slice(0, path.lastIndexOf(SEP)) : null);
export const baseName = (path: string) => path.slice(path.lastIndexOf(SEP) + 1);
