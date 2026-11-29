import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../src/i18n';
import { DEFAULT_TIMEOUT_MS, ShellCalls, ShellError, type ShellCallMessage } from '../src/shell';

beforeAll(() => setLanguage('en'));

describe('shellCall and shellReply (19.4)', () => {
  let sent: ShellCallMessage[];
  let calls: ShellCalls;

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    calls = new ShellCalls((m) => sent.push(m));
    calls.available = true;
  });
  afterEach(() => vi.useRealTimers());

  it('sends a call with a new callId and resolves with the result', async () => {
    const a = calls.call('closeTab', { tabId: 't1' });
    const b = calls.call('getSettings');
    expect(sent).toEqual([
      { type: 'shellCall', callId: 1, method: 'closeTab', params: { tabId: 't1' } },
      { type: 'shellCall', callId: 2, method: 'getSettings', params: {} },
    ]);
    // Replies can come in any order.
    expect(calls.reply({ callId: 2, result: { theme: 'dark' } })).toBe(true);
    expect(calls.reply({ callId: 1, result: { ok: true } })).toBe(true);
    await expect(a).resolves.toEqual({ ok: true });
    await expect(b).resolves.toEqual({ theme: 'dark' });
    expect(calls.openCalls).toBe(0);
  });

  it('rejects with the message of the Shell error', async () => {
    const p = calls.call('rename', { tabId: 't1', name: 'a/b.md' });
    calls.reply({ callId: 1, error: { message: 'The name contains a slash.' } });
    await expect(p).rejects.toMatchObject({ name: 'ShellError', code: 'shell', method: 'rename', message: 'The name contains a slash.' });
  });

  it('takes an error as a plain string too', async () => {
    const p = calls.call('save', { tabId: 't1' });
    calls.reply({ callId: 1, error: 'Disk full' });
    await expect(p).rejects.toThrow('Disk full');
  });

  it('gives an error without a text the general line', async () => {
    const p = calls.call('save', { tabId: 't1' });
    calls.reply({ callId: 1, error: { code: 7 } });
    await expect(p).rejects.toMatchObject({ code: 'shell', message: 'Zettelblock could not do that. Try again.' });
  });

  it('ignores unknown, late, and second replies', async () => {
    const p = calls.call('focusTab', { tabId: 't1' });
    expect(calls.reply({ callId: 99, result: {} })).toBe(false);
    expect(calls.reply({ callId: '1', result: {} })).toBe(false);
    expect(calls.reply({ callId: 1, result: { ok: true } })).toBe(true);
    expect(calls.reply({ callId: 1, result: { ok: false } })).toBe(false);
    await expect(p).resolves.toEqual({ ok: true });
  });

  it('times out a call that gets no answer', async () => {
    const p = calls.call('clipboardRead');
    const check = expect(p).rejects.toMatchObject({ code: 'timeout', method: 'clipboardRead' });
    vi.advanceTimersByTime(DEFAULT_TIMEOUT_MS);
    await check;
    expect(calls.openCalls).toBe(0);
    // A reply after the timeout changes nothing.
    expect(calls.reply({ callId: 1, result: { text: 'x' } })).toBe(false);
  });

  it('waits without a limit for a native dialog', async () => {
    const p = calls.call('openDialog', { multiple: true });
    vi.advanceTimersByTime(10 * 60_000);
    expect(calls.openCalls).toBe(1);
    calls.reply({ callId: 1, result: { paths: [] } });
    await expect(p).resolves.toEqual({ paths: [] });
  });

  it('takes a time limit from the options', async () => {
    const p = calls.call('openDialog', {}, { timeoutMs: 500 });
    const check = expect(p).rejects.toMatchObject({ code: 'timeout' });
    vi.advanceTimersByTime(500);
    await check;
  });

  it('rejects at once when the Shell sent no host', async () => {
    const noHost = new ShellCalls((m) => sent.push(m));
    await expect(noHost.call('getSettings')).rejects.toBeInstanceOf(ShellError);
    await expect(noHost.call('getSettings')).rejects.toMatchObject({ code: 'no-shell' });
    expect(sent).toEqual([]);
  });

  it('fails all open calls when the connection ends', async () => {
    const a = calls.call('save', { tabId: 't1' });
    const b = calls.call('openDialog', {});
    calls.rejectAll('The Shell closed the connection.');
    await expect(a).rejects.toMatchObject({ code: 'closed' });
    await expect(b).rejects.toMatchObject({ code: 'closed' });
    expect(calls.openCalls).toBe(0);
  });

  it('rejects when the transport throws', async () => {
    const broken = new ShellCalls(() => {
      throw new Error('no channel');
    });
    broken.available = true;
    const error = await broken.call('getSettings').catch((e: ShellError) => e);
    // The user reads the message, so it names no method. The cause keeps the transport's error for the log.
    expect(error).toMatchObject({ code: 'closed', method: 'getSettings', message: 'Zettelblock could not do that. Try again.' });
    expect((error as ShellError).cause).toMatchObject({ message: 'no channel' });
    expect(broken.openCalls).toBe(0);
  });

  it('says in the UI language that the Shell did not answer in time', async () => {
    const p = calls.call('getSettings');
    const check = expect(p).rejects.toMatchObject({
      code: 'timeout',
      method: 'getSettings',
      message: 'Zettelblock did not answer in time. Try again.',
      // The log keeps the method and the limit.
      cause: { message: `no answer to getSettings in ${DEFAULT_TIMEOUT_MS} ms` },
    });
    vi.advanceTimersByTime(DEFAULT_TIMEOUT_MS);
    await check;
    setLanguage('de');
    try {
      const q = calls.call('getSettings');
      const checkDe = expect(q).rejects.toMatchObject({ message: 'Zettelblock hat nicht rechtzeitig geantwortet. Versuche es noch einmal.' });
      vi.advanceTimersByTime(DEFAULT_TIMEOUT_MS);
      await checkDe;
    } finally {
      setLanguage('en');
    }
  });
});
