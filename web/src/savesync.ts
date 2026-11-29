// The save bookkeeping of one file tab (ARCHITECTURE.md 3.2 and 3.3). It has no DOM, so
// Vitest can cross its messages with a fake Shell.
//
// With write acks (`host.writeAcks`), the merge base is the last text the disk is known to hold: the text of the
// last `written`, or the last `external`. A sent `changed` does not move it, because the Shell may refuse that
// write (an outside change came first) or fail it. Without write acks, the base moves when the
// page sends, and then a crossing outside change can lose text.
import { merge3 } from './merge';

export interface ChangedMessage {
  type: 'changed';
  docId: string;
  text: string;
  seq?: number;
  version?: number;
}

/** What `external` asks the editor to do. */
export interface ExternalResult {
  /** The text the editor shows after the merge. */
  target: string;
  /** Hunks where both sides changed the same place. The local text kept them. */
  conflicts: number;
  /** True when the target differs from the disk text, so it must be saved. */
  needsSave: boolean;
}

/** The first retry after a failed write, and the longest wait between retries. */
export const RETRY_FIRST_MS = 2000;
export const RETRY_MAX_MS = 60_000;

export class SaveSync {
  /** The text the disk holds as far as the page knows. */
  private base: string;
  /** The version of the last `external` (or `open`) the page applied. */
  private version: number;
  private seq = 0;
  /** Sent texts that the Shell has not confirmed yet, by seq. */
  private readonly pending = new Map<number, string>();
  /** The last sent text, so an unchanged text is not sent twice while it waits for `written`. */
  private lastSent: string | null = null;
  private failures = 0;

  constructor(
    readonly docId: string,
    text: string,
    readonly acks: boolean,
    version = 0,
  ) {
    this.base = text;
    this.version = version;
  }

  get baseText(): string {
    return this.base;
  }

  /** True while the disk may not hold the text: it differs from the base. */
  isDirty(text: string): boolean {
    return text !== this.base;
  }

  /** True when a sent text still waits for its `written`. */
  get waiting(): boolean {
    return this.pending.size > 0;
  }

  /** The `changed` message for a save, or null when there is nothing to send. */
  save(text: string, force: boolean): ChangedMessage | null {
    if (!this.acks) {
      if (!force && text === this.base) return null;
      this.base = text;
      return { type: 'changed', docId: this.docId, text };
    }
    if (!force && (text === this.base || text === this.lastSent)) return null;
    this.seq += 1;
    this.pending.set(this.seq, text);
    this.lastSent = text;
    return { type: 'changed', docId: this.docId, text, seq: this.seq, version: this.version };
  }

  /** The Shell wrote the text of `seq`. True when the base moved. */
  written(seq: number): boolean {
    const text = this.pending.get(seq);
    if (text === undefined) return false;
    this.base = text;
    for (const s of [...this.pending.keys()]) if (s <= seq) this.pending.delete(s);
    this.failures = 0;
    return true;
  }

  /** The write of `seq` failed. Returns the wait before the next try. */
  writeFailed(seq: number): number | null {
    if (!this.pending.has(seq)) return null;
    this.pending.delete(seq);
    // The same text must go again, so it no longer counts as sent.
    this.lastSent = null;
    const wait = Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** this.failures);
    this.failures += 1;
    return wait;
  }

  /**
   * A disk text arrived (`external`, or `open` of an open tab). The merge base is the text of `ackSeq` when the
   * page still holds it (the last write of the Shell before this disk text), else the base.
   */
  external(local: string, disk: string, version?: number, ackSeq?: number | null): ExternalResult {
    const mergeBase = (ackSeq != null ? this.pending.get(ackSeq) : undefined) ?? this.base;
    let target = disk;
    let conflicts = 0;
    if (local !== mergeBase) {
      const result = merge3(mergeBase, local, disk);
      target = result.text;
      conflicts = result.conflicts;
    }
    this.base = disk;
    if (typeof version === 'number') this.version = version;
    // Every text sent before this one was based on an older disk text: the Shell refused it or wrote it already.
    this.pending.clear();
    this.lastSent = null;
    return { target, conflicts, needsSave: target !== disk };
  }
}
