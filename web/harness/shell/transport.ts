// The message channel of the fake Shell: it sends Shell messages to the page, logs both directions in the panel,
// and sends the page the requests of an agent.
import { installFakeBridge } from '../../src/fakebridge';
import type { PageMessage, ShellMessage } from '../../src/protocol';
import { EMBED, params } from '../env';
import { $ } from '../kit';
import { active } from './state';

export type Msg = Record<string, unknown> & { type: string };

let receive: (msg: PageMessage) => void = () => undefined;
/** Hand every message of the page to `handler`. */
export function onPageMessage(handler: (msg: PageMessage) => void) {
  receive = handler;
}

/** The fake host bridge: window.chrome.webview, which delivers like the app (src/fakebridge.ts). */
const bridge = installFakeBridge((msg) => receive(msg));
let reqCounter = 1;
const pending = new Map<string | number, (msg: Msg) => void>();

export function log(dir: 'in' | 'out', msg: PageMessage | ShellMessage) {
  if (EMBED) return;
  const li = document.createElement('li');
  li.className = dir;
  const copy: Record<string, unknown> = { ...msg };
  if (typeof copy.text === 'string' && copy.text.length > 80) copy.text = `${copy.text.slice(0, 80)}... (${copy.text.length} chars)`;
  if (copy.result && typeof copy.result === 'object') {
    const r = { ...(copy.result as Record<string, unknown>) };
    if (typeof r.text === 'string' && r.text.length > 80) r.text = `${r.text.slice(0, 80)}...`;
    copy.result = r;
  }
  if (msg.type === 'palette') copy.themes = '(palette)';
  li.textContent = `${dir === 'in' ? 'Editor >' : 'Shell  >'} ${JSON.stringify(copy)}`;
  const list = $('log');
  list.prepend(li);
  while (list.children.length > 200) list.lastChild?.remove();
}

/*
 * Write acks, as the Tauri shell sends them: each `external` gets the next disk version of
 * its doc and the last seq the fake Shell wrote. A `changed` based on an older version is refused, and a write is
 * confirmed with `written`, or with `writeFailed` while `fakeWrites.fail` is set.
 */
export const fakeWrites = { acks: params.get('writeAcks') !== '0', fail: false, version: new Map<string, number>(), lastSeq: new Map<string, number | null>() };

/** The messages that the fake Shell has sent and the page has not handled yet. */
let inFlight = 0;
/** True when every message that the fake Shell sent has reached the page. */
export const delivered = () => inFlight === 0;

export function send(msg: ShellMessage) {
  if (fakeWrites.acks && msg.type === 'host' && msg.writeAcks === undefined) msg = { ...msg, writeAcks: true };
  if (fakeWrites.acks && msg.type === 'external' && msg.version === undefined) {
    const id = msg.docId as string;
    const version = (fakeWrites.version.get(id) ?? 0) + 1;
    fakeWrites.version.set(id, version);
    msg = { ...msg, version, ackSeq: fakeWrites.lastSeq.get(id) ?? null };
  }
  if (msg.type === 'open') {
    fakeWrites.version.set(msg.docId as string, 0);
    fakeWrites.lastSeq.set(msg.docId as string, null);
  }
  log('out', msg);
  // Count the message after the send returns. When the send throws (a message that cannot be cloned), the count
  // stays right. The delivery runs in a later task, so the count goes up before it comes down.
  bridge.send(msg, { after: () => inFlight-- });
  inFlight++;
}

export function request(op: string, args: Record<string, unknown> = {}, docId = active): Promise<Msg> {
  const reqId = reqCounter++;
  return new Promise((resolve) => {
    pending.set(reqId, resolve);
    send({ type: 'request', reqId, op, docId, args });
  });
}

/** Hand the page's answer to the request that waits for it. */
export function resolveRequest(msg: Extract<PageMessage, { type: 'response' }>) {
  const resolve = pending.get(msg.reqId);
  pending.delete(msg.reqId);
  resolve?.(msg);
}
