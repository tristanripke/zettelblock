// The transport of the messages to and from the Shell. protocol.ts types and checks them.
// Transports: Tauri (18.4), or window.chrome.webview, which a WebView2 host
// provides and the test page fakes.
import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { parseShellMessage, type PageMessage, type ShellMessage } from './protocol';

interface WebView {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (e: { data: unknown }) => void): void;
}

declare global {
  interface Window {
    chrome?: { webview?: WebView };
  }
}

/**
 * True in the Tauri shell. Check it before window.chrome.webview: WebView2
 * defines chrome.webview also inside Tauri, and Tauri uses it for its own
 * messages (18.4).
 */
const TAURI = isTauri();
/** True when the page runs in the Tauri app (not in the test page). */
export const IN_TAURI = TAURI;

/**
 * The messages that wait for editor_connect to finish, or null when it is not running. The Shell runs
 * editor_connect on the main thread and editor_message on a worker, so a `ready` sent at once could reach the
 * Shell first. The Shell then sent the whole state into the channel of the page before the reload, and the new
 * page stayed blank.
 */
let waiting: PageMessage[] | null = null;

function send(message: PageMessage) {
  invoke('editor_message', { message }).catch((e) => console.warn('[zettelblock] editor_message failed', e));
}

export function post(message: PageMessage) {
  if (TAURI) {
    if (waiting) waiting.push(message);
    else send(message);
    return;
  }
  const webview = window.chrome?.webview;
  if (webview) webview.postMessage(message);
  else console.debug('[zettelblock] no host for message', message);
}

export function listen(handler: (message: ShellMessage) => void) {
  if (TAURI) {
    // One Channel for all messages from the Shell: it keeps their order (18.4).
    // The Shell queues its messages until `ready`, which post() sends when this call is done.
    const channel = new Channel<unknown>();
    channel.onmessage = (data) => {
      const msg = parseShellMessage(data);
      if (msg) handler(msg);
    };
    // Messages from post(), `ready` first of all, go out after the Shell has the channel, in their order.
    waiting = [];
    invoke('editor_connect', { channel })
      .catch((e) => console.warn('[zettelblock] editor_connect failed', e))
      .finally(() => {
        const queued = waiting ?? [];
        waiting = null;
        for (const m of queued) send(m);
      });
    return;
  }
  const webview = window.chrome?.webview;
  if (!webview) {
    console.warn('[zettelblock] window.chrome.webview is missing. The editor runs without a host.');
    return;
  }
  webview.addEventListener('message', (e) => {
    const msg = parseShellMessage(e.data);
    if (msg) handler(msg);
  });
}
