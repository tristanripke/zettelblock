// Crossed saves and disk changes. A fake Shell follows the rules of the Shell protocol: it refuses a `changed` based on
// an older disk version, it does not write over a disk text it has not read, and it confirms each write with `written`.
// The messages wait in two queues, so a test can deliver them in any order, as the real channel can.
import { describe, expect, it } from 'vitest';
import { SaveSync, RETRY_FIRST_MS, RETRY_MAX_MS, type ChangedMessage } from '../src/savesync';

type ToPage = { type: 'written'; seq: number } | { type: 'writeFailed'; seq: number } | { type: 'external'; text: string; version: number; ackSeq: number | null };

class FakeShell {
  disk: string;
  /** What the Shell last wrote or sent: a disk text that differs is an outside change it has not read. */
  private known: string;
  private version = 0;
  private lastWritten: number | null = null;
  failWrites = false;
  readonly toPage: ToPage[] = [];

  constructor(
    text: string,
    readonly acks: boolean,
  ) {
    this.disk = text;
    this.known = text;
  }

  /** Another program writes the file. */
  outsideWrite(text: string) {
    this.disk = text;
  }

  /** The watcher reports the outside change: the Shell reads it and sends `external`. */
  watcher() {
    if (this.disk === this.known) return;
    this.known = this.disk;
    this.version += 1;
    this.toPage.push({ type: 'external', text: this.disk, version: this.version, ackSeq: this.lastWritten });
  }

  changed(m: ChangedMessage) {
    if (!this.acks) {
      // A host without write acks: it writes what comes.
      this.disk = m.text;
      this.known = m.text;
      return;
    }
    // Rule 1: the page has not merged the newest disk text yet. The external is on its way.
    if ((m.version ?? 0) < this.version) return;
    // Rule 2: another program changed the file and the watcher has not said so yet.
    if (this.disk !== this.known) {
      this.watcher();
      return;
    }
    if (this.failWrites) {
      this.toPage.push({ type: 'writeFailed', seq: m.seq! });
      return;
    }
    this.disk = m.text;
    this.known = m.text;
    this.lastWritten = m.seq!;
    this.toPage.push({ type: 'written', seq: m.seq! });
  }
}

/** The page: an editor text and its SaveSync. */
class Page {
  text: string;
  readonly sync: SaveSync;
  readonly toShell: ChangedMessage[] = [];
  conflicts = 0;
  retryIn: number | null = null;

  constructor(text: string, acks: boolean) {
    this.text = text;
    this.sync = new SaveSync('d1', text, acks);
  }

  type(text: string) {
    this.text = text;
  }

  autosave(force = false) {
    const m = this.sync.save(this.text, force);
    if (m) this.toShell.push(m);
  }

  receive(m: ToPage) {
    if (m.type === 'written') this.sync.written(m.seq);
    else if (m.type === 'writeFailed') this.retryIn = this.sync.writeFailed(m.seq);
    else {
      const r = this.sync.external(this.text, m.text, m.version, m.ackSeq);
      this.text = r.target;
      this.conflicts += r.conflicts;
      if (r.needsSave) this.autosave();
    }
  }

  get dirty() {
    return this.sync.isDirty(this.text);
  }
}

function deliver(page: Page, shell: FakeShell) {
  for (let i = 0; i < 20 && (page.toShell.length || shell.toPage.length); i++) {
    while (page.toShell.length) shell.changed(page.toShell.shift()!);
    while (shell.toPage.length) page.receive(shell.toPage.shift()!);
  }
}

const O = 'title\n\nfirst line\n\nlast line\n';
const A = 'title\n\nfirst line, typed by the user\n\nlast line\n';
const B = 'title\n\nfirst line\n\nlast line, from an agent\n';
const AB = 'title\n\nfirst line, typed by the user\n\nlast line, from an agent\n';

describe('a save that crosses a disk change', () => {
  it('without write acks, a save that crosses a disk change writes over the outside text', () => {
    const shell = new FakeShell(O, false);
    const page = new Page(O, false);
    page.type(A);
    shell.outsideWrite(B);
    shell.toPage.push({ type: 'external', text: B, version: 1, ackSeq: null });
    page.autosave(); // crosses the external: a Shell without write acks writes A over B
    while (page.toShell.length) shell.changed(page.toShell.shift()!);
    page.receive(shell.toPage.shift()!); // the page's base is A, so it takes B as it is
    expect(page.text).toBe(B);
    expect(page.dirty).toBe(false);
    expect(shell.disk).toBe(A);
    // The next key press saves B with it: the user's A is gone from both.
    page.type(B + 'x');
    page.autosave();
    while (page.toShell.length) shell.changed(page.toShell.shift()!);
    expect(shell.disk.includes('typed by the user')).toBe(false);
  });

  it('with write acks, the external is merged and the saved text keeps both changes', () => {
    const shell = new FakeShell(O, true);
    const page = new Page(O, true);
    page.type(A);
    shell.outsideWrite(B);
    shell.watcher(); // external B (v1) is on its way
    page.autosave(); // changed A (v0) crosses it
    deliver(page, shell);
    expect(page.text).toBe(AB);
    expect(shell.disk).toBe(AB);
    expect(page.dirty).toBe(false);
  });

  it('a save before the watcher noticed the outside change does not write over it', () => {
    const shell = new FakeShell(O, true);
    const page = new Page(O, true);
    page.type(A);
    shell.outsideWrite(B); // no watcher event yet
    page.autosave();
    deliver(page, shell);
    expect([page.text, shell.disk]).toEqual([AB, AB]);
  });

  it('a write the Shell confirmed before the disk change is the merge base (ackSeq)', () => {
    const shell = new FakeShell(O, true);
    const page = new Page(O, true);
    page.type(A);
    page.autosave();
    while (page.toShell.length) shell.changed(page.toShell.shift()!); // written 1 waits in the queue
    shell.outsideWrite(A.replace('last line', 'last line, from an agent'));
    shell.watcher();
    page.type(A + 'more\n');
    // written 1 and the external arrive together, and both are applied in order.
    deliver(page, shell);
    expect(page.text).toBe(AB + 'more\n');
    expect(shell.disk).toBe(AB + 'more\n');
  });

  it('a conflict keeps the local text and reports it', () => {
    const shell = new FakeShell(O, true);
    const page = new Page(O, true);
    page.type(O.replace('first line', 'first line from the user'));
    shell.outsideWrite(O.replace('first line', 'first line from the agent'));
    shell.watcher();
    deliver(page, shell);
    expect(page.conflicts).toBe(1);
    expect(page.text).toContain('from the user');
  });
});

describe('a sent changed is not a save', () => {
  it('stays dirty until written, and is not sent twice while it waits', () => {
    const shell = new FakeShell(O, true);
    const page = new Page(O, true);
    page.type(A);
    page.autosave();
    expect(page.dirty).toBe(true);
    page.autosave();
    expect(page.toShell).toHaveLength(1);
    deliver(page, shell);
    expect(page.dirty).toBe(false);
  });

  it('a failed write stays dirty, waits longer each time, and sends the same text again', () => {
    const shell = new FakeShell(O, true);
    const page = new Page(O, true);
    shell.failWrites = true;
    page.type(A);
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      page.autosave();
      deliver(page, shell);
      waits.push(page.retryIn!);
    }
    expect(page.dirty).toBe(true);
    expect(shell.disk).toBe(O);
    expect(waits).toEqual([RETRY_FIRST_MS, 4000, 8000, 16000, 32000, RETRY_MAX_MS, RETRY_MAX_MS]);
    shell.failWrites = false;
    page.autosave();
    deliver(page, shell);
    expect([page.dirty, shell.disk]).toEqual([false, A]);
    // A good write starts the waits again.
    shell.failWrites = true;
    page.type(A + 'x');
    page.autosave();
    deliver(page, shell);
    expect(page.retryIn).toBe(RETRY_FIRST_MS);
  });

  it('an old written for a text the page no longer waits for changes nothing', () => {
    const page = new Page(O, true);
    expect(page.sync.written(7)).toBe(false);
    expect(page.sync.writeFailed(7)).toBeNull();
  });
});
