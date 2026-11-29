// The view state that a document reports to the Shell (ARCHITECTURE.md 15): the selection, the top line, the sizes of
// its tables and its own Render HTML choice. The Shell keeps the last one it got and gives it back when the file opens
// again. A report goes when scroll and selection stay still for a moment, and the same state is not sent twice.
import type { EditorView } from '@codemirror/view';
import { post } from './bridge';
import type { TableSizes } from './md/table-sizes';
import type { SavedViewState } from './protocol';
import { captureViewState } from './viewstate';

/** The Editor sends `viewState` this long after scroll and selection stop changing (ARCHITECTURE.md 15). */
const VIEW_STATE_MS = 1000;

/** What a report reads of its document. */
export interface ViewStateSource {
  docId(): string;
  view(): EditorView;
  /** The sizes of the tables that the document holds now. */
  tables(): Record<string, TableSizes>;
  /** The tab's own Render HTML choice, or null when it follows the setting. */
  renderHtml(): boolean | null;
}

export class ViewStateReporter {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last = '';

  constructor(private readonly source: ViewStateSource) {}

  /**
   * Send `viewState` when scroll and selection stay still for a moment. With `now`, at once: a table size changed
   * (a drag ended, Reset, a row or column edit), and a tab closed right after it kept the old sizes, because the
   * Shell keeps the last viewState it got.
   */
  schedule(now = false) {
    if (this.timer) clearTimeout(this.timer);
    // "At once" is the next task: a size can change inside an editor update, where the view cannot be measured.
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.send();
      },
      now ? 0 : VIEW_STATE_MS,
    );
  }

  /** The document closed: nothing more goes. */
  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private send() {
    const state: SavedViewState = captureViewState(this.source.view());
    const tables = this.source.tables();
    if (Object.keys(tables).length) state.tables = tables;
    const html = this.source.renderHtml();
    if (html !== null) state.renderHtml = html;
    const json = JSON.stringify(state);
    if (json === this.last) return;
    this.last = json;
    post({ type: 'viewState', docId: this.source.docId(), state });
  }
}
