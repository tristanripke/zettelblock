// The fake Shell's handling of each message of the page. startFakeShell connects it to the fake bridge.
import sample from '../../samples/sample.md?raw';
import type { PageMessage } from '../../src/protocol';
import { EMBED, MAC, NO_HOST, samplePath } from '../env';
import { answerShellCall } from './calls';
import { redraw } from './redraw';
import { handleSpell, sendKeymap, sendKeymapFromSettings, sendSettings } from './settings';
import {
  active,
  captionRects,
  contentWidth,
  dirty,
  disk,
  fakeSettings,
  fakeUntitled,
  lastViewStates,
  order,
  paths,
  setContentWidth,
  setLastOpenLink,
  setLastPalette,
  setWindowNote,
  theme,
  themeName,
} from './state';
import { closeWithQuestion, newUntitled, openDoc, saveAs, showDoc, tabStateSoon } from './tabs';
import { fakeWrites, log, onPageMessage, resolveRequest, send } from './transport';
import { dialogWaits, sendWindowStart } from './window';

/** Let the fake Shell answer the page from now on. */
export function startFakeShell() {
  onPageMessage(onEditorMessage);
}

function onEditorMessage(msg: PageMessage) {
  log('in', msg);
  if (handleSpell(msg)) return;
  switch (msg.type) {
    case 'ready':
      // `host` comes first, before `open` (19.4): the image URLs need its base and path form.
      if (!NO_HOST) sendWindowStart();
      openDoc('sample', sample, samplePath('sample.md'));
      if (!EMBED) {
        openDoc(
          'notes',
          '# Second tab\n\nThis tab checks that each view keeps its own scroll position.\n\n' +
            Array.from({ length: 80 }, (_, i) => `Line ${i + 1} of the second tab. [[sample]] and **bold** text.`).join('\n\n'),
          samplePath('notes.md'),
        );
      }
      send({ type: 'theme', mode: theme, name: themeName });
      send({ type: 'layout', contentWidth });
      sendSettings();
      // The macOS preset sends the cmd keymap of its fake settings (18.3.8), as the Tauri shell does.
      if (MAC) sendKeymapFromSettings();
      else sendKeymap();
      showDoc('sample');
      // A preview must not hold the focus: the focused line shows its syntax.
      if (EMBED) setTimeout(() => (document.activeElement as HTMLElement | null)?.blur(), 200);
      break;
    case 'changed': {
      const id = msg.docId;
      // An untitled tab: the Shell keeps the text in its state (ARCHITECTURE.md 14.1).
      if (paths.get(id) === null) {
        disk.set(id, msg.text);
        fakeUntitled.set(id, msg.text);
        break;
      }
      const seq = typeof msg.seq === 'number' ? msg.seq : null;
      // Rule 1: the page has not merged the newest disk text yet. The external is on its way.
      if (seq !== null && (typeof msg.version === 'number' ? msg.version : 0) < (fakeWrites.version.get(id) ?? 0)) break;
      if (seq !== null && fakeWrites.fail) {
        send({ type: 'writeFailed', docId: id, seq, error: 'Access is denied. (os error 5)' });
        break;
      }
      disk.set(id, msg.text);
      if (seq !== null) {
        fakeWrites.lastSeq.set(id, seq);
        send({ type: 'written', docId: id, seq });
      }
      break;
    }
    case 'dirty':
      if (msg.dirty) dirty.add(msg.docId);
      else dirty.delete(msg.docId);
      tabStateSoon();
      break;
    case 'shellCall':
      void answerShellCall(msg);
      break;
    case 'captionRect':
      // Snap layouts (18.3.8): the place of the maximize button, for the native child window.
      captionRects.push(msg.rect);
      break;
    case 'dialogResult': {
      setWindowNote(`dialog ${String(msg.choice)}`);
      const done = dialogWaits.get(msg.dialogId);
      dialogWaits.delete(msg.dialogId);
      done?.(String(msg.choice));
      redraw.decisions();
      break;
    }
    case 'openLink':
      // The Shell opens it (a tab, the browser). The fake Shell notes the last one for the checks.
      setLastOpenLink({ kind: String(msg.kind), target: String(msg.target) });
      break;
    case 'viewState':
      // The fake Shell keeps the last view state of each tab, like settings.json (15).
      lastViewStates.set(msg.docId, msg.state);
      redraw.decisions();
      break;
    case 'palette':
      setLastPalette(msg);
      redraw.palette();
      redraw.decisions();
      break;
    case 'response':
      resolveRequest(msg);
      break;
    case 'zoom': {
      // Like the Shells: a step of the zoom setting (11.3), sent back to the page in "settings".
      const step = msg.step;
      const z = fakeSettings.zoom as number;
      fakeSettings.zoom = step === 0 ? 1 : Math.min(2, Math.max(0.5, Math.round((z + Math.sign(step) * 0.1) * 10) / 10));
      sendSettings();
      if (!NO_HOST) send({ type: 'settingsChanged', ...fakeSettings });
      break;
    }
    case 'contentWidth': {
      setContentWidth(msg.width);
      redraw.width();
      redraw.decisions();
      break;
    }
    case 'shortcut': {
      const key = msg.key.replace(/^cmd\+/, 'ctrl+');
      const idx = order.indexOf(active);
      if (key === 'ctrl+tab') showDoc(order[(idx + 1) % order.length]);
      else if (key === 'ctrl+shift+tab') showDoc(order[(idx - 1 + order.length) % order.length]);
      else if (/^ctrl\+[1-9]$/.test(key)) {
        const n = Number(key.slice(5));
        showDoc(order[Math.min(order.length, n === 9 ? order.length : n) - 1]);
      } else if (key === 'ctrl+n') newUntitled();
      else if (key === 'ctrl+s' && paths.get(active) === null) void saveAs();
      else if (key === 'ctrl+w' && active) void closeWithQuestion(active);
      break;
    }
  }
}
