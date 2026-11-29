// A fake host bridge for a page that runs without the app, such as the test page. It installs
// window.chrome.webview, the transport of bridge.ts, and delivers the messages the way the app does:
// - A message to the page arrives asynchronously, one task for each message, in the order sent.
// - `around.before` and `around.after` run in the task of the delivery, right before and after the listeners of
//   the page, and `after` runs also when a listener throws.
// - Both directions pass a structured clone, so the page and the fake host never share an object.
// - A message from the page reaches `onPageMessage` at once.
// - The task timer is looked up when a message is sent, so a page that replaces setTimeout (a virtual clock for a
//   recording) times the messages too.
import type { PageMessage, ShellMessage } from './protocol';

type Listener = (e: { data: unknown }) => void;

/** Code to run in the task that delivers one message, around the listeners of the page. */
export interface Around {
  before?: () => void;
  after?: () => void;
}

export interface FakeBridge {
  /** Send a message to the page. */
  send(msg: ShellMessage, around?: Around): void;
}

/** The object that gets `chrome.webview`: the window of the page. */
interface Host {
  chrome?: { webview?: { postMessage(message: unknown): void; addEventListener(type: 'message', listener: Listener): void } };
}

export function installFakeBridge(onPageMessage: (msg: PageMessage) => void, host: Host = window): FakeBridge {
  const listeners: Listener[] = [];
  host.chrome = {
    webview: {
      postMessage: (msg: unknown) => onPageMessage(structuredClone(msg) as PageMessage),
      addEventListener: (_type: 'message', listener: Listener) => {
        listeners.push(listener);
      },
    },
  };
  return {
    send(msg, around) {
      const data = structuredClone(msg);
      globalThis.setTimeout(() => {
        around?.before?.();
        try {
          for (const listener of listeners) listener({ data });
        } finally {
          around?.after?.();
        }
      }, 0);
    },
  };
}
