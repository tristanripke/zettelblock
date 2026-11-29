// The word count bar at the bottom of a tab (ARCHITECTURE.md 5, setting `wordCount`):
// "1,234 words, 7,890 characters", and with a selection
// "120 of 1,234 words, 640 of 7,890 characters". The tooltip gives the characters without spaces.
//
// Speed: the bar counts after a short pause in the typing, in idle time, in parts of about 64 KB
// that end at a line break (the counts of line ranges add up, count.ts). A new change drops the
// count that runs and starts again, so typing never waits for a count.
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState, Extension, Text } from '@codemirror/state';
import { showPanel, type EditorView, type Panel, type ViewUpdate } from '@codemirror/view';
import { addCounts, cellText, countLine, countText, visibleText, ZERO, type CountLabels, type Counts } from './count';
import { language, onLanguage, t, tn } from './i18n';

/** What the bar counts: the visible markdown text, the plain text, or the cells of a table view. */
export type CountSource = { kind: 'markdown' } | { kind: 'plain' } | { kind: 'table'; rows(text: string): string[][] };

const PART = 64 * 1024;
/** The pause after a change before the count starts, and after a selection change. */
const AFTER_EDIT_MS = 250;
const AFTER_SELECT_MS = 60;
/** The parse time for the markdown tree in one round. A longer parse goes on in the next round. */
const PARSE_MS = 30;

// The plural form follows the total (German "von 1.234 Wörtern"), and {count} gets the formatted total.
const LABELS: CountLabels = {
  words: (n, shown) => tn('ui.countbar.words', n, { count: shown }),
  characters: (n, shown) => tn('ui.countbar.characters', n, { count: shown }),
  wordsOf: (selected, n, shown) => tn('ui.countbar.words_of', n, { selected, count: shown }),
  charactersOf: (selected, n, shown) => tn('ui.countbar.characters_of', n, { selected, count: shown }),
};

type Idle = (work: (hasTime: () => boolean) => void) => () => void;
/** The least work time of one round: a busy page calls back on the timeout with no idle time left. */
const MIN_SLICE_MS = 8;
/** Run in idle time. WebKit has no requestIdleCallback, so it gets a short timer slice. */
const idle: Idle = (work) => {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(
      (d) => {
        const start = performance.now();
        work(() => d.timeRemaining() > 2 || performance.now() - start < MIN_SLICE_MS);
      },
      { timeout: 600 },
    );
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(() => {
    const end = performance.now() + 10;
    work(() => performance.now() < end);
  }, 0);
  return () => clearTimeout(id);
};

/** One count of the text and the selection of one state. `step` does one part and says when it is done. */
class Job {
  private pos = 0;
  private sum: Counts = ZERO;
  private range = 0;
  private selSum: Counts = ZERO;
  /** The tree that the markdown count uses, and whether it covers the whole text. */
  private tree: ReturnType<typeof syntaxTree> | null = null;
  partialTree = false;
  total: Counts | null;
  selection: Counts | null = null;

  constructor(
    readonly state: EditorState,
    private readonly source: CountSource,
    known: Counts | null,
  ) {
    this.total = known;
  }

  private get doc(): Text {
    return this.state.doc;
  }

  private count(from: number, to: number): Counts {
    if (this.source.kind === 'plain') return countText(this.doc.sliceString(from, to));
    if (this.source.kind === 'table') return countText(cellText(this.source.rows(this.doc.sliceString(from, to))));
    if (!this.tree) {
      const full = ensureSyntaxTree(this.state, this.doc.length, PARSE_MS);
      this.tree = full ?? syntaxTree(this.state);
      this.partialTree = !full;
    }
    return countText(visibleText((a, b) => this.doc.sliceString(a, b), this.tree, from, to));
  }

  /** The end of a part that starts at `from`: about PART characters, at a line end. */
  private partEnd(from: number, end: number): number {
    if (this.source.kind === 'table') return end;
    const at = Math.min(end, from + PART);
    return at >= end ? end : Math.min(end, this.doc.lineAt(at).to);
  }

  /** One part of the work. Returns true when the text and the selection are counted. */
  step(): boolean {
    if (!this.total) {
      const end = this.partEnd(this.pos, this.doc.length);
      this.sum = addCounts(this.sum, this.count(this.pos, end));
      this.pos = end;
      if (this.pos >= this.doc.length) this.total = this.sum;
      return false;
    }
    // A table view has no text selection of its own (the cells have their editors).
    const ranges = this.source.kind === 'table' ? [] : this.state.selection.ranges.filter((r) => !r.empty);
    if (this.range >= ranges.length) {
      this.selection = ranges.length ? this.selSum : null;
      return true;
    }
    const r = ranges[this.range];
    const from = Math.max(r.from, this.pos);
    const end = this.partEnd(from, r.to);
    this.selSum = addCounts(this.selSum, this.count(from, end));
    this.pos = end;
    if (end >= r.to) {
      this.range++;
      this.pos = ranges[this.range]?.from ?? 0;
    }
    return false;
  }

  /** Start the selection count at the first range (after the total). */
  startSelection() {
    const first = this.state.selection.ranges.find((r) => !r.empty);
    this.pos = first?.from ?? 0;
  }
}

class CountBar implements Panel {
  readonly dom: HTMLElement;
  readonly top = false;
  private total: Counts | null = null;
  private totalDoc: Text | null = null;
  private selection: Counts | null = null;
  private job: Job | null = null;
  private cancel: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly offLanguage: () => void;

  constructor(
    private readonly view: EditorView,
    private readonly source: CountSource,
  ) {
    this.dom = document.createElement('div');
    this.dom.className = 'zb-countbar';
    this.dom.setAttribute('aria-label', t('ui.countbar.word_count'));
    this.offLanguage = onLanguage(() => this.render());
    this.schedule(0);
  }

  update(u: ViewUpdate) {
    if (u.docChanged) this.schedule(AFTER_EDIT_MS);
    else if (u.selectionSet) this.schedule(AFTER_SELECT_MS);
  }

  private schedule(delay: number) {
    if (this.timer) clearTimeout(this.timer);
    this.cancel?.();
    this.cancel = null;
    this.job = null;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.start();
    }, delay);
  }

  private start() {
    const state = this.view.state;
    const known = this.totalDoc === state.doc ? this.total : null;
    const job = new Job(state, this.source, known);
    if (known) job.startSelection();
    this.job = job;
    this.run(job);
  }

  private run(job: Job) {
    this.cancel = idle((hasTime) => {
      this.cancel = null;
      if (this.job !== job) return;
      // A new state drops the count. A selection change keeps the text count (same doc).
      if (this.view.state !== job.state) {
        this.schedule(AFTER_SELECT_MS);
        return;
      }
      let done = false;
      let first = true;
      let totalBefore = job.total;
      while (!done && (first || hasTime())) {
        first = false;
        done = job.step();
        if (!totalBefore && job.total) {
          totalBefore = job.total;
          job.startSelection();
        }
      }
      if (!done) return this.run(job);
      this.job = null;
      this.total = job.total;
      this.totalDoc = job.state.doc;
      this.selection = job.selection;
      this.render();
      // A large markdown file can still be parsing: count again once the parser has gone on.
      if (job.partialTree) {
        this.totalDoc = null;
        this.timer = setTimeout(() => {
          this.timer = null;
          this.start();
        }, 400);
      }
    });
  }

  private render() {
    if (!this.total) return;
    const nf = new Intl.NumberFormat(language());
    const format = (n: number) => nf.format(n);
    this.dom.textContent = countLine(this.total, this.selection, format, LABELS);
    const shown = this.selection ?? this.total;
    const values = { with: format(shown.chars), without: format(shown.charsNoSpaces) };
    let tip = t('ui.countbar.characters_with_and_without', values);
    if (this.source.kind === 'markdown') tip += `\n${t('ui.countbar.markdown_counts_the_text')}`;
    this.dom.title = tip;
    this.dom.dataset.words = String(this.total.words);
  }

  destroy() {
    if (this.timer) clearTimeout(this.timer);
    this.cancel?.();
    this.offLanguage();
  }
}

/** The count bar for one view mode. Doc puts it in a compartment, so a mode switch makes a new bar. */
export function countBar(source: CountSource): Extension {
  return showPanel.of((view) => new CountBar(view, source));
}
