// The fake host bridge (src/fakebridge.ts) of the test page: it delivers like the app.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installFakeBridge } from '../src/fakebridge';
import type { PageMessage } from '../src/protocol';

type Host = Parameters<typeof installFakeBridge>[1] & object;

const setup = () => {
  const host: Host = {};
  const fromPage: PageMessage[] = [];
  const bridge = installFakeBridge((m) => fromPage.push(m), host);
  const toPage: unknown[] = [];
  host.chrome!.webview!.addEventListener('message', (e) => toPage.push(e.data));
  return { host, bridge, fromPage, toPage };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('the fake host bridge', () => {
  it('delivers a message to the page in a later task, in the order sent', async () => {
    const { bridge, toPage } = setup();
    bridge.send({ type: 'show', docId: 'a' });
    bridge.send({ type: 'close', docId: 'a' });
    expect(toPage).toEqual([]);
    await new Promise((r) => setTimeout(r, 0));
    expect(toPage).toEqual([
      { type: 'show', docId: 'a' },
      { type: 'close', docId: 'a' },
    ]);
  });

  it('runs before and after in the task of the delivery, and after also when a listener throws', () => {
    const { host, bridge, toPage } = setup();
    const steps: string[] = [];
    host.chrome!.webview!.addEventListener('message', () => {
      steps.push('listener');
      throw new Error('a listener fails');
    });
    vi.useFakeTimers();
    bridge.send({ type: 'spellChanged' }, { before: () => steps.push(`before ${toPage.length}`), after: () => steps.push(`after ${toPage.length}`) });
    expect(steps).toEqual([]);
    expect(() => vi.runAllTimers()).toThrow('a listener fails');
    expect(steps).toEqual(['before 0', 'listener', 'after 1']);
  });

  it('passes structured clones both ways', async () => {
    const { host, bridge, fromPage, toPage } = setup();
    const msg = { type: 'external' as const, docId: 'a', text: 'one' };
    bridge.send(msg);
    msg.text = 'changed after send';
    await new Promise((r) => setTimeout(r, 0));
    expect(toPage).toEqual([{ type: 'external', docId: 'a', text: 'one' }]);
    const out = { type: 'dirty' as const, docId: 'a', dirty: true };
    host.chrome!.webview!.postMessage(out);
    out.dirty = false;
    expect(fromPage).toEqual([{ type: 'dirty', docId: 'a', dirty: true }]);
    expect(fromPage[0]).not.toBe(out);
  });

  it('gives a message of the page to the fake host at once', () => {
    const { host, fromPage } = setup();
    host.chrome!.webview!.postMessage({ type: 'ready' });
    expect(fromPage).toEqual([{ type: 'ready' }]);
  });

  it('looks up the task timer when it sends, so a virtual clock times the messages', () => {
    const { bridge, toPage } = setup();
    vi.useFakeTimers();
    bridge.send({ type: 'show', docId: 'a' });
    expect(toPage).toEqual([]);
    vi.runAllTimers();
    expect(toPage).toEqual([{ type: 'show', docId: 'a' }]);
  });
});
