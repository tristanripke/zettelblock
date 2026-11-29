// The window UI of the fake Shell (ARCHITECTURE.md 19.4, 19.7): `host`, `windowState`, `updateState`, the update
// flow, and the web dialogs. A Shell without the window UI (`host-only`) sends host and settingsChanged only, and
// a Shell with no `host` (`none`) sends none of them.
import { HOST_ONLY, PRESET, TAURI } from '../env';
import { fakeSettings, fakeUpdate, fakeWindow, setWindowNote } from './state';
import { send } from './transport';

export function sendWindowStart() {
  if (HOST_ONLY) {
    // A Shell that draws the window itself: host and the settings only.
    send({ type: 'host', platform: 'windows', version: '0.1.0', fileUrlBase: 'https://file.zettelblock.local/', instance: 'harness' });
    send({ type: 'settingsChanged', ...fakeSettings });
    return;
  }
  send({ type: 'host', platform: PRESET.platform, version: '0.1.0', fileUrlBase: PRESET.fileUrlBase, instance: 'harness' });
  send({ type: 'windowState', ...fakeWindow });
  send({ type: 'updateState', ...fakeUpdate });
  send({ type: 'settingsChanged', ...fakeSettings });
}

export function sendWindowState(patch: Record<string, unknown>, note = '') {
  Object.assign(fakeWindow, patch);
  setWindowNote(note);
  // A Shell sends only the changed fields, and the page merges them (ui/state.ts).
  if (TAURI) send({ type: 'windowState', ...patch });
}

export function sendUpdate(patch: Record<string, unknown>) {
  Object.assign(fakeUpdate, patch);
  if (TAURI) send({ type: 'updateState', ...fakeUpdate });
}

/** Open the settings popup like the cog: the Shell sends `command`. A section name opens that section. */
export function openSettings(section?: string) {
  const modal = (window as unknown as { zettelblock?: { settings?: { isOpen: boolean; show(s: string): void } } }).zettelblock?.settings;
  if (section && modal) return modal.show(section);
  if (!modal?.isOpen) send({ type: 'command', action: 'settings' });
}

/* Web dialogs (19.6): the fake Shell asks, the page answers with dialogResult. */
let dialogSeq = 0;
/** The open questions of the fake Shell, by dialogId: each waits for the answer of the page. */
export const dialogWaits = new Map<string | number, (choice: string) => void>();

/** Send a `dialog` and wait for the answer of the page. */
export function askDialog(spec: Record<string, unknown>): Promise<string> {
  const dialogId = ++dialogSeq;
  send({ type: 'dialog', dialogId, ...spec });
  return new Promise((resolve) => dialogWaits.set(dialogId, resolve));
}

// Release notes as GitHub gives them: markdown with a remote image and raw HTML. The view shows
// the alt text and plain text. It loads nothing and runs no HTML (19.5).
export const NOTES = [
  '## Zettelblock 0.2.0',
  '',
  '**Sample notes** for the check, with a list, a remote image, raw HTML and two links.',
  '',
  '- A first point, with `code` in it.',
  '- A second point.',
  '- A third point.',
  '',
  '![Screenshot of the new tab strip](https://example.com/tabs.png)',
  '',
  '<b>Raw HTML</b> shows as text. <img src="https://example.com/track.gif">',
  '',
  '[Release page](https://zettelblock.app/releases/0.2.0) and [a bad link](javascript:alert(1)).',
].join('\n');

/** The fake update flow (18.8): check, download with progress, restart. */
export function runUpdate(action: unknown) {
  if (action === 'check') {
    sendUpdate({ state: 'checking', error: null });
    setTimeout(() => sendUpdate({ state: 'available', version: '0.2.0', notes: NOTES, lastCheck: new Date().toISOString() }), 600);
  } else if (action === 'download') {
    if (fakeUpdate.state !== 'available') throw new Error('No update to download.');
    let progress = 0;
    sendUpdate({ state: 'downloading', progress });
    const timer = setInterval(() => {
      progress = Math.min(1, progress + 0.2);
      if (progress < 1) return sendUpdate({ progress });
      clearInterval(timer);
      sendUpdate({ state: 'ready', progress: 1 });
    }, 250);
  } else if (action === 'restart') {
    if (fakeUpdate.state !== 'ready') throw new Error('No update is ready.');
    sendUpdate({ state: 'upToDate', current: fakeUpdate.version, version: null, notes: null, progress: null });
  } else {
    throw new Error(`Unknown update action "${String(action)}".`);
  }
}

/* Updates (19.5): each state of updateState, with and without an installer. */
export const UPDATE_BASE = { version: null, notes: null, progress: null, error: null, errorCode: null, canInstall: true, downloadUrl: null };
export const UPDATE_STATES: { label: string; patch: Record<string, unknown> }[] = [
  { label: 'idle (never checked)', patch: { state: 'idle', lastCheck: null } },
  { label: 'checking', patch: { state: 'checking' } },
  { label: 'up to date', patch: { state: 'upToDate' } },
  { label: 'available, with notes', patch: { state: 'available', version: '0.2.0', notes: NOTES } },
  { label: 'downloading 40 %', patch: { state: 'downloading', version: '0.2.0', notes: NOTES, progress: 0.4 } },
  { label: 'ready', patch: { state: 'ready', version: '0.2.0', notes: NOTES, progress: 1 } },
  { label: 'error', patch: { state: 'error', error: 'The update server did not answer.' } },
  {
    label: 'available, no installer (.deb, .rpm, zip)',
    patch: { state: 'available', version: '0.2.0', notes: NOTES, canInstall: false, downloadUrl: 'https://zettelblock.app/download/' },
  },
];
/** The update state that showUpdateState sends next. */
export let updateStep = 0;

/** Send the update state `i` (or the next one) and show About. */
export function showUpdateState(i = updateStep) {
  const s = UPDATE_STATES[i % UPDATE_STATES.length];
  updateStep = (i % UPDATE_STATES.length) + 1;
  sendUpdate({ ...UPDATE_BASE, lastCheck: new Date().toISOString(), ...s.patch });
  openSettings('updates');
  return s.label;
}

type FirstStartHandle = { reset(): void; isShown: boolean };
export const firstStartBar = () => (window as unknown as { zettelblock?: { firstStart?: FirstStartHandle } }).zettelblock?.firstStart;

/** Show the first-start bar again: updateMode null, as at a new start. */
export function askUpdatesAgain() {
  fakeSettings.updateMode = null;
  if (TAURI) {
    sendUpdate({ mode: null });
    send({ type: 'settingsChanged', ...fakeSettings });
  }
  firstStartBar()?.reset();
}
