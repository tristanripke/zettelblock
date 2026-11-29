// The parsers of the Shell messages (src/protocol.ts) against real messages of the app: the golden samples of
// shell-tauri/tests/golden/page_messages.json, one for each type, with the values masked and the types kept.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseShellMessage, SHELL_MESSAGE_TYPES } from '../src/protocol';
import { parseDialog } from '../src/ui/dialogmodel';
import { readSettings } from '../src/ui/settings/model';
import { parseHost, parseTabState, parseUpdateState, parseWindowState } from '../src/ui/state';

const golden = JSON.parse(readFileSync(fileURLToPath(new URL('../../shell-tauri/tests/golden/page_messages.json', import.meta.url)), 'utf8')) as {
  messages: Record<string, Record<string, unknown>>;
  notCaptured: Record<string, string>;
};

/** The fields that the handler of each document message reads, as the parser must give them on. */
const READS: Record<string, string[]> = {
  open: ['docId', 'text', 'path', 'dir', 'mode', 'fileType', 'tooLarge', 'version', 'recovery'],
  mode: ['docId', 'mode', 'fileType', 'tooLarge'],
  show: ['docId'],
  close: ['docId'],
  recoveryDone: ['docId'],
  external: ['docId', 'text', 'version', 'ackSeq', 'reason'],
  written: ['docId', 'seq'],
  writeFailed: ['docId', 'seq', 'error'],
  saved: ['docId', 'path', 'dir'],
  theme: ['mode', 'name'],
  settings: ['spellcheck', 'colors', 'flashSeconds', 'zoom'],
  keymap: ['forward', 'editor'],
  layout: ['contentWidth'],
  request: ['reqId', 'op', 'docId', 'args'],
  spellResult: ['results'],
  spellSuggestResult: ['suggestions'],
  fileDrag: ['phase', 'x', 'y', 'dropId'],
  command: ['action'],
  shellReply: ['callId', 'result'],
};

describe('the Shell messages (protocol.ts)', () => {
  it('has a golden sample for each type it reads, apart from the ones the capture cannot make', () => {
    const sampled = Object.keys(golden.messages).sort();
    const expected = SHELL_MESSAGE_TYPES.filter((t) => !(t in golden.notCaptured)).sort();
    expect(sampled).toEqual(expected);
  });

  for (const [type, sample] of Object.entries(golden.messages)) {
    it(`reads the ${type} message of the app`, () => {
      const msg = parseShellMessage(sample) as Record<string, unknown> | null;
      expect(msg?.type).toBe(type);
      for (const key of READS[type] ?? []) if (key in sample) expect([key, msg?.[key]]).toEqual([key, sample[key]]);
    });
  }

  it('keeps every field of a window UI message for the parser of the store', () => {
    for (const type of ['host', 'windowState', 'tabState', 'settingsChanged', 'updateState', 'dialog']) expect(parseShellMessage(golden.messages[type])).toEqual(golden.messages[type]);
  });

  it('reads a saved message with no folder, as the Shell sends it for a path without a parent', () => {
    expect(parseShellMessage({ type: 'saved', docId: 'd', path: 'a.md', dir: null })).toEqual({ type: 'saved', docId: 'd', path: 'a.md', dir: null });
    expect(parseShellMessage({ type: 'saved', docId: 'd', path: 'a.md' })).toBeNull();
  });

  it('gives each window UI message to a parser of the store that reads it', () => {
    const m = (type: string) => parseShellMessage(golden.messages[type]) as Record<string, unknown>;
    expect(parseHost(m('host'))?.platform).toBe(golden.messages.host.platform);
    expect(parseWindowState(m('windowState')).titleBar).toBe(golden.messages.windowState.titleBar);
    expect(parseTabState(m('tabState')).tabs).toEqual([]);
    expect(parseUpdateState(m('updateState'))?.state).toBe(golden.messages.updateState.state);
    expect(readSettings(m('settingsChanged')).name).toBe(golden.messages.settingsChanged.name);
    expect(parseDialog(m('dialog'))?.dialogId).toBe(golden.messages.dialog.dialogId);
  });

  it('keeps the reason "close" of a disk change, and leaves out any other reason', () => {
    expect(parseShellMessage({ type: 'external', docId: 'd', text: 't', version: 2, ackSeq: null, reason: 'close' })).toEqual({
      type: 'external',
      docId: 'd',
      text: 't',
      version: 2,
      ackSeq: null,
      reason: 'close',
    });
    expect(parseShellMessage({ type: 'external', docId: 'd', text: 't', reason: 'save' })).toEqual({ type: 'external', docId: 'd', text: 't' });
  });

  it('keeps the version and the ackSeq of a plain disk change', () => {
    // The golden sample of external is a held close with ackSeq null, so a number is checked here.
    expect(parseShellMessage({ type: 'external', docId: 'd', text: 't', version: 2, ackSeq: 5 })).toEqual({
      type: 'external',
      docId: 'd',
      text: 't',
      version: 2,
      ackSeq: 5,
    });
  });

  it('reads a failed write without a seq, as the Shell sends it for an untitled tab', () => {
    expect(parseShellMessage({ type: 'writeFailed', docId: 'd', seq: null })).toEqual({ type: 'writeFailed', docId: 'd', seq: null });
  });

  it('reads a message as a JSON string too', () => {
    expect(parseShellMessage(JSON.stringify(golden.messages.show))).toEqual(golden.messages.show);
  });

  it('gives the request ids of the spell replies as text', () => {
    expect(parseShellMessage({ type: 'spellSuggestResult', reqId: 2, suggestions: ['a', 3] })).toEqual({ type: 'spellSuggestResult', reqId: '2', suggestions: ['a'] });
    expect(parseShellMessage({ type: 'spellResult', reqId: 'r1', results: [{ id: 'c1', errors: [{ start: 1, length: 2 }, { start: 'x' }] }] })).toEqual({
      type: 'spellResult',
      reqId: 'r1',
      results: [{ id: 'c1', errors: [{ start: 1, length: 2 }] }],
    });
  });

  it('leaves out an optional field of the wrong type, and keeps the message', () => {
    expect(parseShellMessage({ type: 'open', docId: 'd', text: 't', path: null, dir: null, mode: 3, version: 'x' })).toEqual({ type: 'open', docId: 'd', text: 't', path: null, dir: null });
    expect(parseShellMessage({ type: 'settings', zoom: '2', colors: { links: 'blue', headings: 4 } })).toEqual({ type: 'settings', colors: { links: 'blue' } });
  });

  it('refuses a message without a field that its handler needs', () => {
    for (const bad of [
      null,
      'not json',
      [],
      { docId: 'd' },
      { type: 'unknownType' },
      { type: 'show' },
      { type: 'open', docId: 'd', path: null, dir: null },
      { type: 'written', docId: 'd' },
      { type: 'theme', mode: 'system' },
      { type: 'layout', contentWidth: '750' },
      { type: 'request', docId: 'd', reqId: 1 },
      { type: 'fileDrag', phase: 'enter' },
    ]) {
      expect([bad, parseShellMessage(bad)]).toEqual([bad, null]);
    }
  });
});
